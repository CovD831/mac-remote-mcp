import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PROJECT_ROOT } from "./config.js";
import { getAntigravityDataDir, getAntigravityTelemetryOverview } from "./antigravity-telemetry.js";
import { readLiveSessionFromSqlite } from "./antigravity-sqlite.js";
import { listCompanionExtensions } from "./extensions-registry.js";
import { getExternalModelsPublicState } from "./external-models.js";
import { getDispatchOverview } from "./session-dispatch.js";
import { listQueueTasks } from "./tools/queue.js";

const execFileAsync = promisify(execFile);

export interface InjectorStatus {
  connected: boolean;
  port: number | null;
  targetTitle: string;
  injectedCount: number;
  lastSyncAt: string;
  lastError: string;
}

const CANDIDATE_PORTS = [
  Number(process.env.ANTIGRAVITY_CDP_PORT) || 0,
  9222,
  9223,
  9333,
].filter((p, idx, arr) => p > 0 && arr.indexOf(p) === idx);

let lastStatus: InjectorStatus = {
  connected: false,
  port: null,
  targetTitle: "",
  injectedCount: 0,
  lastSyncAt: "",
  lastError: "",
};

interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

async function discoverAntigravityTargets(): Promise<{ port: number; targets: CdpTarget[] } | null> {
  for (const port of CANDIDATE_PORTS) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 750);
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const list = (await resp.json()) as CdpTarget[];
      if (!Array.isArray(list)) continue;
      const pages = list.filter((t) => {
        if (t.type !== "page" || !t.webSocketDebuggerUrl) return false;
        const url = String(t.url || "");
        if (url.startsWith("devtools://") || url.startsWith("data:")) return false;
        // Antigravity 2.x main chat UI runs on https://127.0.0.1:<port>/... (or file:// / app://)
        // Exclude embedded http:// previews (e.g. localhost dev servers like :4320) and external https sites
        if (/^https:\/\/(127\.0\.0\.1|localhost):\d+\//i.test(url)) return true;
        if (url.startsWith("file://") || url.startsWith("app://") || url.startsWith("vscode-file://")) return true;
        return false;
      });
      if (pages.length > 0) {
        return { port, targets: pages };
      }
    } catch {
      // try next port
    }
  }
  return null;
}

let cachedFullI18nBundle: string | null = null;

function loadFullI18nBundle(): string {
  if (cachedFullI18nBundle !== null) return cachedFullI18nBundle;
  try {
    const p = path.join(PROJECT_ROOT, "src", "vendor", "agy-native-i18n.js");
    if (fs.existsSync(p)) {
      cachedFullI18nBundle = fs.readFileSync(p, "utf8");
      return cachedFullI18nBundle;
    }
  } catch {
    // ignore
  }
  cachedFullI18nBundle = "";
  return "";
}

async function cdpEvaluate(wsUrl: string, expression: string): Promise<unknown> {
  const WS = globalThis.WebSocket;
  if (typeof WS !== "function") {
    throw new Error("Node runtime lacks built-in WebSocket support");
  }
  return new Promise((resolve, reject) => {
    const ws = new WS(wsUrl);
    let settled = false;
    const done = (err?: Error, val?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        ws.close();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(val);
    };
    const timeout = setTimeout(() => done(new Error("CDP evaluate timeout")), 4500);
    ws.addEventListener("open", () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: {
            expression,
            awaitPromise: false,
            returnByValue: true,
          },
        })
      );
    });
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          error?: { message?: string };
          result?: {
            result?: { value?: unknown };
            exceptionDetails?: { text?: string; exception?: { description?: string } };
          };
        };
        if (msg.id === 1) {
          if (msg.error) {
            done(new Error(msg.error.message || "CDP error"));
          } else if (msg.result?.exceptionDetails) {
            const desc = msg.result.exceptionDetails.exception?.description || msg.result.exceptionDetails.text || "JS exception";
            done(new Error(desc));
          } else if (typeof msg.result?.result?.value === "string" && msg.result.result.value.startsWith("err:")) {
            done(new Error(msg.result.result.value));
          } else {
            done(undefined, msg.result?.result?.value);
          }
        }
      } catch {
        // ignore non-matching frames
      }
    });
    ws.addEventListener("error", () => done(new Error("CDP WebSocket connection failed")));
  });
}

function buildHotInjectScript(
  adminPort: number,
  activeConversationId?: string,
  companionToken = ""
): string {
  const extensions = listCompanionExtensions();
  const enabledIds = extensions.filter((e) => e.enabled).map((e) => e.id);
  const telemetry = getAntigravityTelemetryOverview();
  const liveSession = activeConversationId
    ? readLiveSessionFromSqlite(getAntigravityDataDir(), activeConversationId) || telemetry.liveSession
    : telemetry.liveSession;
  const dispatch = getDispatchOverview();
  const externalModels = getExternalModelsPublicState();
  const queueTasks = listQueueTasks()
    .filter((t) => t.status === "pending" || t.status === "running")
    .slice(0, 6)
    .map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      progress: t.progress ?? 0,
      stage: t.stage || "",
    }));

  const payload = {
    adminBase: `http://127.0.0.1:${adminPort}`,
    companionToken,
    enabledIds,
    window5h: telemetry.window5h,
    windowWeekly: telemetry.windowWeekly,
    liveSession,
    dispatchMode: dispatch.dispatchMode,
    queueTasks,
    externalModels: {
      routing: externalModels.routing,
      availableModels: externalModels.availableModels.slice(0, 60),
    },
    sessions: dispatch.sessions.slice(0, 12).map((s) => ({
      agSessionId: s.agSessionId,
      label: s.label,
      routeKey: s.routeKey,
      generation: s.generation,
      status: s.status,
      dispatchCount: s.dispatchCount,
      health: s.health,
      healthReason: s.healthReason,
    })),
    updatedAt: new Date().toISOString(),
  };

  return `(() => {
    try {
      const state = ${JSON.stringify(payload)};
      const enabled = new Set(state.enabledIds || []);
      const showExternal = enabled.has("ag-external-models");
      const showQuota = enabled.has("ag-quota-ring");
      const showDispatch = enabled.has("ag-sidebar-dispatch");
      const showCompactI18n = enabled.has("ag-i18n-compact");
      const showComposerBar = showExternal || showQuota || showDispatch;

      const STYLE_ID = "mac-remote-mcp-companion-style";
      const BAR_ID = "mac-remote-mcp-composer-bar";
      const MONITOR_ID = "mac-remote-mcp-sidebar-monitor";
      const OLD_FLOAT_ID = "mac-remote-mcp-capsule";
      const oldFloat = document.getElementById(OLD_FLOAT_ID);
      if (oldFloat) oldFloat.remove();

      // 1. Compact layout toggle (full Chinese i18n is managed by agy-native-i18n.js in syncInjectedPlugins)
      if (window.__mrmI18nObserver) {
        try { window.__mrmI18nObserver.disconnect(); } catch {}
        window.__mrmI18nObserver = null;
      }
      document.documentElement.classList.toggle("mrm-compact-mode", showCompactI18n);

      // 2. Style injection (Liquid Glass + Compact Layout)
      let styleEl = document.getElementById(STYLE_ID);
      if (!showComposerBar && !showCompactI18n) {
        if (styleEl) styleEl.remove();
        const existingBar = document.getElementById(BAR_ID);
        if (existingBar) existingBar.remove();
        return "unmounted";
      }
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = STYLE_ID;
        document.head.appendChild(styleEl);
      }

      styleEl.textContent = [
        "#" + BAR_ID + " {",
        "  display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0;",
        "  padding: 0; margin: 0 4px; background: transparent; border: none; box-shadow: none;",
        "  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', sans-serif;",
        "  font-size: 11px; line-height: 1; color: inherit; user-select: none; position: relative;",
        "}",
        "#" + BAR_ID + " .mrm-pill-btn {",
        "  position: relative; display: inline-flex; align-items: center; gap: 5px; height: 24px;",
        "  border: 0.5px solid rgba(128,128,136,0.22); border-radius: 999px;",
        "  padding: 0 8px; font-size: 11px; font-weight: 500; cursor: pointer; letter-spacing: -0.01em;",
        "  color: inherit; background: rgba(128,128,136,0.09);",
        "  font-variant-numeric: tabular-nums;",
        "  transition: background 140ms ease, border-color 140ms ease, transform 100ms ease;",
        "}",
        "#" + BAR_ID + " .mrm-pill-btn:hover { background: rgba(128,128,136,0.17); border-color: rgba(128,128,136,0.34); }",
        "#" + BAR_ID + " .mrm-pill-btn:active { transform: scale(0.97); }",
        "#" + BAR_ID + " .mrm-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex-shrink: 0; }",
        "@keyframes mrmPopIn { from { opacity: 0; transform: translateY(5px) scale(0.985); } to { opacity: 1; transform: translateY(0) scale(1); } }",
        ".mrm-popover {",
        "  position: fixed; z-index: 2147483001; border-radius: 18px; padding: 14px;",
        "  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', sans-serif;",
        "  font-size: 11.5px; line-height: 1.4; font-variant-numeric: tabular-nums;",
        "  backdrop-filter: blur(28px) saturate(180%); -webkit-backdrop-filter: blur(28px) saturate(180%);",
        "  animation: mrmPopIn 150ms cubic-bezier(0.2, 0.9, 0.2, 1) forwards;",
        "}",
        ".mrm-popover.mrm-dark {",
        "  color: rgba(248,248,250,0.94); background: rgba(24,24,27,0.84);",
        "  border: 0.5px solid rgba(255,255,255,0.14);",
        "  box-shadow: 0 18px 44px rgba(0,0,0,0.44), inset 0 0.5px 0 rgba(255,255,255,0.18);",
        "  --mrm-sub: rgba(235,235,245,0.56); --mrm-card: rgba(255,255,255,0.045);",
        "  --mrm-line: rgba(255,255,255,0.09); --mrm-bar-bg: rgba(255,255,255,0.10);",
        "  --mrm-bar-fg: rgba(245,245,247,0.78); --mrm-seg-bg: rgba(255,255,255,0.07);",
        "  --mrm-seg-act-bg: rgba(255,255,255,0.92); --mrm-seg-act-fg: #111113;",
        "  --mrm-input-bg: rgba(255,255,255,0.08);",
        "}",
        ".mrm-popover.mrm-light {",
        "  color: rgba(24,24,28,0.92); background: rgba(250,250,252,0.88);",
        "  border: 0.5px solid rgba(0,0,0,0.10);",
        "  box-shadow: 0 18px 44px rgba(0,0,0,0.14), inset 0 0.5px 0 rgba(255,255,255,0.85);",
        "  --mrm-sub: rgba(60,60,67,0.60); --mrm-card: rgba(0,0,0,0.035);",
        "  --mrm-line: rgba(0,0,0,0.08); --mrm-bar-bg: rgba(0,0,0,0.08);",
        "  --mrm-bar-fg: rgba(28,28,32,0.76); --mrm-seg-bg: rgba(0,0,0,0.055);",
        "  --mrm-seg-act-bg: rgba(24,24,28,0.90); --mrm-seg-act-fg: #ffffff;",
        "  --mrm-input-bg: rgba(0,0,0,0.05);",
        "}",
        ".mrm-popover .mrm-title { font-size: 12.5px; font-weight: 600; letter-spacing: -0.02em; }",
        ".mrm-popover .mrm-sub { color: var(--mrm-sub); font-size: 10.5px; }",
        ".mrm-popover .mrm-card { background: var(--mrm-card); border: 0.5px solid var(--mrm-line); border-radius: 12px; padding: 9px 10px; }",
        ".mrm-popover .mrm-seg { display: flex; gap: 2px; padding: 2px; border-radius: 999px; background: var(--mrm-seg-bg); margin: 10px 0; }",
        ".mrm-popover .mrm-seg button { flex: 1; border: none; border-radius: 999px; padding: 4px 8px; font-size: 11px; font-weight: 500; cursor: pointer; background: transparent; color: var(--mrm-sub); transition: background 150ms ease, color 150ms ease; }",
        ".mrm-popover .mrm-seg button.active { background: var(--mrm-seg-act-bg); color: var(--mrm-seg-act-fg); }",
        ".mrm-popover .mrm-bar-track { height: 3.5px; border-radius: 99px; background: var(--mrm-bar-bg); overflow: hidden; }",
        ".mrm-popover .mrm-bar-fill { height: 100%; border-radius: 99px; background: var(--mrm-bar-fg); }",
        ".mrm-popover select { width: 100%; margin-top: 5px; padding: 6px 9px; border-radius: 10px; background: var(--mrm-input-bg); color: inherit; border: 0.5px solid var(--mrm-line); font-size: 11.5px; outline: none; }",
        ".mrm-popover table { width: 100%; border-collapse: collapse; font-size: 10.5px; }",
        ".mrm-popover th { text-align: left; font-weight: 500; color: var(--mrm-sub); padding: 0 0 5px; border-bottom: 0.5px solid var(--mrm-line); }",
        ".mrm-popover td { padding: 4.5px 0; border-bottom: 0.5px solid var(--mrm-line); }",
        ".mrm-popover tr:last-child td { border-bottom: none; }",
        "#" + MONITOR_ID + " {",
        "  margin: 4px 8px 8px; border-radius: 12px; padding: 0;",
        "  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif;",
        "  font-size: 11px; color: inherit; background: rgba(128,128,136,0.08);",
        "  border: 0.5px solid rgba(128,128,136,0.18); overflow: hidden; user-select: none;",
        "}",
        "#" + MONITOR_ID + " .mrm-mon-head {",
        "  width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 6px;",
        "  padding: 6px 9px; border: none; background: transparent; color: inherit;",
        "  font-size: 11px; font-weight: 500; cursor: pointer; text-align: left;",
        "}",
        "#" + MONITOR_ID + " .mrm-mon-head:hover { background: rgba(128,128,136,0.08); }",
        "#" + MONITOR_ID + " .mrm-mon-body { padding: 0 7px 7px; display: flex; flex-direction: column; gap: 3px; }",
        "#" + MONITOR_ID + " .mrm-mon-row {",
        "  display: flex; align-items: center; justify-content: space-between; gap: 6px;",
        "  padding: 4px 6px; border-radius: 8px; cursor: pointer; font-size: 10.5px;",
        "  background: rgba(128,128,136,0.06); transition: background 120ms ease;",
        "}",
        "#" + MONITOR_ID + " .mrm-mon-row:hover { background: rgba(128,128,136,0.15); }",
        "@keyframes mrmPulseDot { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }",
        "#" + MONITOR_ID + " .mrm-pulse { animation: mrmPulseDot 1.6s ease-in-out infinite; }",
        "html.mrm-compact-mode main p, html.mrm-compact-mode .markdown-body p, html.mrm-compact-mode [data-testid='message-content'] p { line-height: 1.44 !important; margin-bottom: 0.38em !important; }",
        "html.mrm-compact-mode main li, html.mrm-compact-mode .markdown-body li { line-height: 1.42 !important; margin-top: 0.14em !important; margin-bottom: 0.14em !important; }",
        "html.mrm-compact-mode main pre, html.mrm-compact-mode .markdown-body pre { padding: 8px 10px !important; margin: 0.4em 0 !important; border-radius: 10px !important; }",
        "html.mrm-compact-mode main h1, html.mrm-compact-mode main h2, html.mrm-compact-mode main h3 { margin-top: 0.7em !important; margin-bottom: 0.3em !important; }",
        "html.mrm-compact-mode .bg-sidebar a, html.mrm-compact-mode .bg-sidebar button { padding-top: 3px !important; padding-bottom: 3px !important; }"
      ].join("\\n");

      // 3. Locate Antigravity's native composer toolbar (exact agy-powertools anchor strategy)
      let bar = document.getElementById(BAR_ID);
      if (!showComposerBar) {
        if (bar) bar.remove();
        return "style-i18n-only";
      }

      const composerCard =
        document.querySelector('.surface-composer-card') ||
        document.querySelector('[data-testid="agent-input-box"]') ||
        document.querySelector('[aria-label="Message input"]')?.closest('form, section, div[class*="rounded"]');

      let toolbarTarget = null;
      if (composerCard) {
        // Look for the bottom action bar inside composerCard that hosts buttons (send / model picker / attach)
        const candidates = Array.from(composerCard.querySelectorAll("div")).filter((el) => {
          if (el.id === BAR_ID || el.closest("#" + BAR_ID)) return false;
          const style = window.getComputedStyle(el);
          if (style.display !== "flex" && style.display !== "inline-flex") return false;
          const btns = el.querySelectorAll("button");
          return btns.length >= 2 && el.getBoundingClientRect().height <= 56 && el.getBoundingClientRect().width >= 160;
        });
        // Pick the bottom-most flex toolbar row inside the composer card
        candidates.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
        toolbarTarget = candidates[0] || null;
      }

      if (!bar) {
        bar = document.createElement("div");
        bar.id = BAR_ID;
      }

      if (toolbarTarget) {
        bar.classList.remove("mrm-floating-fallback");
        if (bar.parentElement !== toolbarTarget) {
          const lastChild = toolbarTarget.lastElementChild;
          if (lastChild && lastChild !== bar) {
            toolbarTarget.insertBefore(bar, lastChild);
          } else {
            toolbarTarget.appendChild(bar);
          }
        }
      } else {
        // Never leak a floating fallback onto non-chat or embedded preview pages
        if (bar.parentElement) bar.remove();
        return "no-composer-target";
      }

      const detectThemeClass = () => {
        try {
          const bg = getComputedStyle(document.body).backgroundColor || "";
          const m = bg.match(/\\d+/g);
          if (m && m.length >= 3) {
            const lum = (Number(m[0]) * 299 + Number(m[1]) * 587 + Number(m[2]) * 114) / 1000;
            return lum > 145 ? "mrm-light" : "mrm-dark";
          }
        } catch {}
        return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "mrm-light" : "mrm-dark";
      };

      // 4. Render compact composer inline items
      const rawTitle = (document.title || "Antigravity").replace(/\\s*-\\s*Antigravity.*$/i, "").trim() || "default";
      const matched = (state.sessions || []).find(s => s.label === rawTitle || s.agSessionId === rawTitle) || (state.sessions || [])[0] || null;
      const ls = state.liveSession || null;
      const ctxPct = ls ? Math.min(100, Math.round(ls.context?.pct || 0)) : Math.min(100, Math.round(((state.window5h?.estimatedTokens || 0) / 400000) * 100));
      const ctxStroke = ctxPct >= 85 ? "#ff5c5c" : (ctxPct >= 70 ? "#f5a623" : "currentColor");
      const rCtx = 8.2, cCtx = 2 * Math.PI * rCtx, oCtx = cCtx * (1 - ctxPct / 100);
      const cachePct = ls?.latestTurn?.cacheHitPct ?? ls?.totals?.cacheHitPct ?? 0;
      const rCache = 5.0, cCache = 2 * Math.PI * rCache, oCache = cCache * (1 - Math.min(100, cachePct) / 100);

      const fmtTok = (n) => n >= 1000000 ? (n / 1000000).toFixed(2) + "M" : (n >= 1000 ? (n >= 10000 ? Math.round(n / 1000) + "K" : (n / 1000).toFixed(1) + "K") : String(n || 0));
      const fmtMs = (ms) => !ms ? "-" : (ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : Math.round(ms) + "ms");
      const speeds = (ls?.speedHistory || []).slice(-14);
      let sparkHtml = "";
      if (speeds.length >= 2) {
        const maxS = Math.max(1, ...speeds);
        const pts = speeds.map((v, idx) => {
          const x = (idx / (speeds.length - 1)) * 30 + 1;
          const y = 12 - (v / maxS) * 9;
          return x.toFixed(1) + "," + y.toFixed(1);
        }).join(" ");
        sparkHtml = '<svg width="32" height="14" viewBox="0 0 32 14" style="display:block;opacity:0.65;"><polyline fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" points="' + pts + '"/></svg>';
      }

      const tpsVal = ls?.latestTurn?.tps || ls?.totals?.avgTps || 0;
      const quotaHtml = showQuota ? (
        '<button class="mrm-pill-btn" id="mrm-ctx-btn" title="点击查看完整上下文拆解、多模型统计、TTFT 与吞吐趋势" style="gap:5px;">' +
        '<svg width="16" height="16" viewBox="0 0 24 24">' +
        '<circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-opacity="0.18" stroke-width="2.2"/>' +
        '<circle cx="12" cy="12" r="8.2" fill="none" stroke="' + ctxStroke + '" stroke-opacity="' + (ctxPct >= 70 ? '0.95' : '0.82') + '" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="' + cCtx.toFixed(1) + '" stroke-dashoffset="' + oCtx.toFixed(1) + '" transform="rotate(-90 12 12)"/>' +
        '<circle cx="12" cy="12" r="5.0" fill="none" stroke="currentColor" stroke-opacity="0.12" stroke-width="1.8"/>' +
        '<circle cx="12" cy="12" r="5.0" fill="none" stroke="currentColor" stroke-opacity="0.38" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="' + cCache.toFixed(1) + '" stroke-dashoffset="' + oCache.toFixed(1) + '" transform="rotate(-90 12 12)"/>' +
        '</svg>' +
        '<span>' + (ls ? (ctxPct + '% · ' + fmtTok(ls.context.usedTokens)) : ('5h ' + fmtTok(state.window5h?.estimatedTokens || 0))) + '</span>' +
        (tpsVal > 0 ? '<span style="opacity:0.64;">' + tpsVal.toFixed(0) + ' t/s</span>' : '') +
        sparkHtml +
        '</button>'
      ) : "";

      let dispatchHtml = "";
      if (showDispatch) {
        const health = matched?.health || "healthy";
        const pendingQ = (state.queueTasks || []).filter(t => t.status === "pending");
        const runningQ = (state.queueTasks || []).filter(t => t.status === "running");
        const dotColor = health === "rotate" ? "#ff5c5c" : (health === "warn" || pendingQ.length > 0 ? "#f5a623" : (runningQ.length > 0 || matched?.status === "active" ? "#30b870" : "rgba(255,255,255,0.5)"));
        const actionType = (health === "rotate" || health === "warn")
          ? "global_rotate"
          : (pendingQ.length > 0 ? "quick_claim" : "global_setup");
        const btnLabel = (health === "rotate" || health === "warn")
          ? ("换新调度 v" + ((matched?.generation || 1) + 1) + " ↗")
          : (runningQ.length > 0
              ? ("Web 运行中 " + (runningQ[0].progress || 0) + "%")
              : (pendingQ.length > 0
                  ? ("领 Web 任务 (" + pendingQ.length + ") ↗")
                  : ("Web 队列 · " + (matched?.dispatchCount || 0) + "/40")));
        dispatchHtml =
          '<button class="mrm-pill-btn" id="mrm-dispatch-btn" title="' + (matched?.healthReason || "一键复制领任务口令并跳转 Gemini Web") + '" data-action="' + actionType + '" data-session="global" data-label="global">' +
          '<span class="mrm-dot" style="background:' + dotColor + ';"></span>' +
          '<span>' + btnLabel + '</span>' +
          '</button>';
      }

      let extHtml = "";
      if (showExternal) {
        const em = state.externalModels || { routing: { mode: "off" }, availableModels: [] };
        const r = em.routing || { mode: "off" };
        const isActive = r.mode === "single" || r.mode === "orchestrator";
        const extLabel = r.mode === "single"
          ? ((r.singleModel?.modelId || "原生").replace(/^auto\\//, "").slice(0, 16))
          : (r.mode === "orchestrator"
              ? ("执行 · " + (r.executorModel?.modelId || "原生").replace(/^auto\\//, "").slice(0, 13))
              : "模型 · 原生");
        extHtml =
          '<button class="mrm-pill-btn" id="mrm-ext-btn" title="选择外部模型（自动同步本机 Magpie 与自定义 URL）">' +
          '<span class="mrm-dot" style="background:' + (isActive ? "#30b870" : "rgba(150,150,160,0.55)") + ';"></span>' +
          '<span>' + extLabel + '</span>' +
          '</button>';
      }

      bar.innerHTML = extHtml + quotaHtml + dispatchHtml;

      const ctxBtn = bar.querySelector("#mrm-ctx-btn");
      if (ctxBtn) {
        ctxBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          const POP_ID = "mac-remote-mcp-ctx-pop";
          const existing = document.getElementById(POP_ID);
          if (existing) { existing.remove(); return; }
          document.getElementById("mac-remote-mcp-ext-pop")?.remove();
          const rect = ctxBtn.getBoundingClientRect();
          const pop = document.createElement("div");
          pop.id = POP_ID;
          pop.className = "mrm-popover " + detectThemeClass();
          pop.style.width = "360px";
          pop.style.left = Math.max(12, Math.min(window.innerWidth - 374, rect.left - 80)) + "px";
          pop.style.bottom = Math.max(12, window.innerHeight - rect.top + 8) + "px";

          let activeTab = "overview";
          const usd = ls?.totals?.estimatedCostUsd || 0;
          const cny = (usd * 7.25).toFixed(2);
          const remTok = ls?.context?.remainingTokens ?? Math.max(0, (ls?.context?.maxTokens || 0) - (ls?.context?.usedTokens || 0));
          const barFillStyle = ctxPct >= 85 ? "background:#ff5c5c;" : (ctxPct >= 70 ? "background:#f5a623;" : "");

          const renderCtxPop = () => {
            const headerHtml =
              '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;">' +
              '<div class="mrm-title" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + (ls?.modelName || "Antigravity 会话遥测") + '</div>' +
              '<div class="mrm-sub" style="flex-shrink:0;">' + (ls ? (fmtTok(ls.context.usedTokens) + ' / ' + fmtTok(ls.context.maxTokens) + ' · 剩 ' + fmtTok(remTok)) : '本地实时') + '</div>' +
              '</div>' +
              '<div class="mrm-bar-track" style="margin-top:8px;"><div class="mrm-bar-fill" style="width:' + ctxPct + '%;' + barFillStyle + '"></div></div>' +
              '<div class="mrm-seg">' +
              '<button data-tab="overview" class="' + (activeTab === "overview" ? "active" : "") + '">概览</button>' +
              '<button data-tab="context" class="' + (activeTab === "context" ? "active" : "") + '">上下文与模型</button>' +
              '<button data-tab="trends" class="' + (activeTab === "trends" ? "active" : "") + '">速度与记录</button>' +
              '</div>';

            let bodyHtml = "";
            if (activeTab === "overview") {
              const dropBadge = (ls?.totals?.cacheDropCount || 0) > 0
                ? '<span style="margin-left:4px;color:#f5a623;font-size:10px;">· 骤降 ' + ls.totals.cacheDropCount + '次</span>'
                : '';
              const w5Pct = Math.min(100, Math.round(((state.window5h?.estimatedTokens || 0) / 400000) * 100));
              const w7Pct = Math.min(100, Math.round(((state.windowWeekly?.estimatedTokens || 0) / 3000000) * 100));
              bodyHtml =
                '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">' +
                '<div class="mrm-card"><div class="mrm-sub">缓存命中' + dropBadge + '</div><div style="font-size:15px;font-weight:600;margin-top:2px;">' + cachePct + '%</div><div class="mrm-sub" style="margin-top:1px;">累计 ' + (ls?.totals?.cacheHitPct ?? 0) + '% · 读 ' + fmtTok(ls?.totals?.cacheReadTokens || 0) + '</div></div>' +
                '<div class="mrm-card"><div class="mrm-sub">生成吞吐</div><div style="font-size:15px;font-weight:600;margin-top:2px;">' + (tpsVal ? tpsVal.toFixed(1) + ' t/s' : '-') + '</div><div class="mrm-sub" style="margin-top:1px;">均值 ' + (ls?.totals?.avgTps || 0) + ' · 峰值 ' + (ls?.totals?.peakTps || 0) + '</div></div>' +
                '<div class="mrm-card"><div class="mrm-sub">首字延迟 TTFT</div><div style="font-size:15px;font-weight:600;margin-top:2px;">' + fmtMs(ls?.latestTurn?.ttftMs || 0) + '</div><div class="mrm-sub" style="margin-top:1px;">均值 ' + fmtMs(ls?.totals?.avgTtftMs || 0) + ' · 流式 ' + fmtMs(ls?.latestTurn?.streamingMs || 0) + '</div></div>' +
                '<div class="mrm-card"><div class="mrm-sub">估算花费（等效 API）</div><div style="font-size:15px;font-weight:600;margin-top:2px;">$' + usd.toFixed(2) + '</div><div class="mrm-sub" style="margin-top:1px;">约 ¥' + cny + ' · ' + (ls?.totals?.requests || 0) + ' 请求 / ' + (ls?.totals?.compactions || 0) + ' 压缩</div></div>' +
                '</div>' +
                '<div class="mrm-card" style="margin-bottom:10px;">' +
                '<div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span style="font-weight:500;">Token 构成</span><span class="mrm-sub">本轮 / 会话累计</span></div>' +
                '<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;font-size:11px;">' +
                '<div style="display:flex;justify-content:space-between;"><span class="mrm-sub">新输入</span><span>' + fmtTok(ls?.latestTurn?.inputTokens || 0) + ' / ' + fmtTok(ls?.totals?.inputTokens || 0) + '</span></div>' +
                '<div style="display:flex;justify-content:space-between;"><span class="mrm-sub">缓存读</span><span>' + fmtTok(ls?.latestTurn?.cacheReadTokens || 0) + ' / ' + fmtTok(ls?.totals?.cacheReadTokens || 0) + '</span></div>' +
                '<div style="display:flex;justify-content:space-between;"><span class="mrm-sub">总输出</span><span>' + fmtTok(ls?.latestTurn?.outputTokens || 0) + ' / ' + fmtTok(ls?.totals?.outputTokens || 0) + '</span></div>' +
                '<div style="display:flex;justify-content:space-between;"><span class="mrm-sub">思考链</span><span>' + fmtTok(ls?.latestTurn?.thinkingTokens || 0) + ' / ' + fmtTok(ls?.totals?.thinkingTokens || 0) + '</span></div>' +
                '</div></div>' +
                '<div class="mrm-card">' +
                '<div style="display:flex;justify-content:space-between;font-size:10.5px;"><span>5 小时窗口</span><span class="mrm-sub">' + (state.window5h?.turns || 0) + ' 轮 · ' + fmtTok(state.window5h?.estimatedTokens || 0) + '</span></div>' +
                '<div class="mrm-bar-track" style="margin:4px 0 8px;"><div class="mrm-bar-fill" style="width:' + w5Pct + '%;"></div></div>' +
                '<div style="display:flex;justify-content:space-between;font-size:10.5px;"><span>7 天周期</span><span class="mrm-sub">' + (state.windowWeekly?.turns || 0) + ' 轮 · ' + fmtTok(state.windowWeekly?.estimatedTokens || 0) + '</span></div>' +
                '<div class="mrm-bar-track" style="margin-top:4px;"><div class="mrm-bar-fill" style="width:' + w7Pct + '%;"></div></div>' +
                '</div>';
            } else if (activeTab === "context") {
              const rawCats = ls?.context?.categories || [];
              const sumCats = rawCats.reduce((acc, c) => acc + (c.tokens || 0), 0);
              const totalUsed = Math.max(1, ls?.context?.usedTokens || sumCats || 1);
              const cats = rawCats.slice(0, 8).map(c => ({ label: c.label, tokens: c.tokens }));
              if (ls && ls.context.usedTokens > sumCats + 500) {
                cats.push({ label: "对话历史与工具输出", tokens: ls.context.usedTokens - sumCats });
                cats.sort((a, b) => b.tokens - a.tokens);
              }
              const catHtml = cats.length
                ? cats.map(c => {
                    const p = Math.min(100, Math.round((c.tokens / totalUsed) * 100));
                    return '<div style="margin-top:6px;"><div style="display:flex;justify-content:space-between;font-size:11px;"><span>' + c.label + '</span><span>' + fmtTok(c.tokens) + ' <span class="mrm-sub">(' + p + '%)</span></span></div><div class="mrm-bar-track" style="margin-top:3px;"><div class="mrm-bar-fill" style="width:' + Math.max(2, p) + '%;"></div></div></div>';
                  }).join("")
                : '<div class="mrm-sub">等待下一次回复生成分类拆解</div>';

              const pm = ls?.perModel || [];
              const pmHtml = pm.length
                ? pm.map(m =>
                    '<div style="display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:0.5px solid var(--mrm-line);font-size:11px;">' +
                    '<div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-right:8px;">' + m.modelName + '</div>' +
                    '<div class="mrm-sub" style="flex-shrink:0;">' + m.requests + '次 · 缓存' + m.cacheHitPct + '% · ' + (m.avgTps ? m.avgTps + 't/s' : '-') + '</div>' +
                    '</div>'
                  ).join("")
                : '<div class="mrm-sub">暂无多模型记录</div>';

              bodyHtml =
                '<div class="mrm-card" style="margin-bottom:10px;"><div style="font-weight:500;">上下文分类拆解</div>' + catHtml + '</div>' +
                '<div class="mrm-card"><div style="font-weight:500;margin-bottom:4px;">会话内模型分布（含 Orchestrator）</div>' + pmHtml + '</div>';
            } else {
              let bigSpark = '<div class="mrm-sub" style="padding:14px 0;text-align:center;">请求数不足以绘制趋势图</div>';
              if (speeds.length >= 2) {
                const maxS = Math.max(1, ...speeds);
                const w = 310, h = 64;
                const pts = speeds.map((v, idx) => {
                  const x = (idx / (speeds.length - 1)) * (w - 8) + 4;
                  const y = (h - 8) - (v / maxS) * (h - 16);
                  return [x.toFixed(1), y.toFixed(1)];
                });
                const linePts = pts.map(p => p.join(",")).join(" ");
                const areaPts = "4," + (h - 4) + " " + linePts + " " + (w - 4) + "," + (h - 4);
                bigSpark =
                  '<svg width="100%" height="68" viewBox="0 0 ' + w + ' ' + h + '" style="display:block;margin-top:6px;">' +
                  '<polygon fill="currentColor" fill-opacity="0.08" points="' + areaPts + '"/>' +
                  '<polyline fill="none" stroke="currentColor" stroke-opacity="0.82" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" points="' + linePts + '"/>' +
                  '</svg>';
              }
              const turns = (ls?.recentTurns || []).slice(0, 6);
              const rowsHtml = turns.length
                ? turns.map(t =>
                    '<tr>' +
                    '<td>#' + t.index + (t.cacheDrop ? ' <span style="color:#f5a623;" title="缓存命中骤降">●</span>' : '') + '</td>' +
                    '<td>' + t.cacheHitPct + '%</td>' +
                    '<td>' + (t.tps ? t.tps.toFixed(0) + ' t/s' : '-') + '</td>' +
                    '<td>' + fmtMs(t.ttftMs) + '</td>' +
                    '<td style="text-align:right;">' + fmtTok(t.outputTokens) + '</td>' +
                    '</tr>'
                  ).join("")
                : '<tr><td colspan="5" class="mrm-sub">暂无请求记录</td></tr>';

              bodyHtml =
                '<div class="mrm-card" style="margin-bottom:10px;">' +
                '<div style="display:flex;justify-content:space-between;align-items:baseline;"><span style="font-weight:500;">近 ' + speeds.length + ' 次吞吐趋势</span><span class="mrm-sub">峰 ' + (ls?.totals?.peakTps || 0) + ' · 均 ' + (ls?.totals?.avgTps || 0) + ' · 谷 ' + (ls?.totals?.minTps || 0) + ' t/s</span></div>' +
                bigSpark +
                '</div>' +
                '<div class="mrm-card">' +
                '<div style="font-weight:500;margin-bottom:6px;">最近请求明细</div>' +
                '<table><thead><tr><th>轮次</th><th>缓存</th><th>速度</th><th>TTFT</th><th style="text-align:right;">输出</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>' +
                '</div>';
            }

            pop.innerHTML = headerHtml + bodyHtml;
            pop.querySelectorAll(".mrm-seg button").forEach((b) => {
              b.onclick = (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                activeTab = b.getAttribute("data-tab") || "overview";
                renderCtxPop();
              };
            });
          };

          renderCtxPop();
          document.body.appendChild(pop);
          const closeOnOutside = (ev) => {
            if (!pop.contains(ev.target) && ev.target !== ctxBtn && !ctxBtn.contains(ev.target)) {
              pop.remove();
              document.removeEventListener("mousedown", closeOnOutside);
            }
          };
          setTimeout(() => document.addEventListener("mousedown", closeOnOutside), 20);
        };
      }

      const extBtn = bar.querySelector("#mrm-ext-btn");
      if (extBtn) {
        extBtn.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          const POP_ID = "mac-remote-mcp-ext-pop";
          const existingPop = document.getElementById(POP_ID);
          if (existingPop) { existingPop.remove(); return; }
          document.getElementById("mac-remote-mcp-ctx-pop")?.remove();
          const rect = extBtn.getBoundingClientRect();
          const pop = document.createElement("div");
          pop.id = POP_ID;
          pop.className = "mrm-popover " + detectThemeClass();
          pop.style.width = "308px";
          pop.style.left = Math.max(12, Math.min(window.innerWidth - 322, rect.left)) + "px";
          pop.style.bottom = Math.max(12, window.innerHeight - rect.top + 8) + "px";

          const em = state.externalModels || { routing: { mode: "off" }, availableModels: [] };
          const routing = JSON.parse(JSON.stringify(em.routing || { mode: "off", singleModel: {}, plannerModel: { providerId: "native", modelId: "Antigravity Native" }, executorModel: {} }));
          const models = em.availableModels || [];

          const renderPop = () => {
            const optsHtml = (selected, nativeLabel) => {
              let out = '<option value="native::"' + (!selected?.providerId || selected.providerId === "native" ? ' selected' : '') + '>' + nativeLabel + '</option>';
              for (const m of models) {
                const val = m.providerId + "::" + m.modelId;
                const isSel = selected?.providerId === m.providerId && selected?.modelId === m.modelId;
                out += '<option value="' + val.replace(/"/g, "&quot;") + '"' + (isSel ? ' selected' : '') + '>' + m.displayLabel + '</option>';
              }
              return out;
            };
            const singleSel = routing.mode === "single" ? routing.singleModel : { providerId: "native", modelId: "" };
            const execSel = routing.mode === "orchestrator" ? routing.executorModel : { providerId: "native", modelId: "" };

            pop.innerHTML =
              '<div style="display:flex;flex-direction:column;gap:9px;">' +
              '<div><div style="opacity:0.72;font-size:10.5px;">单模型选择</div><select id="mrm-sel-single">' + optsHtml(singleSel, "Antigravity 原生") + '</select></div>' +
              '<div><div style="opacity:0.72;font-size:10.5px;">Orchestrator 执行模型（原生规划 + 外部并发执行）</div><select id="mrm-sel-exec">' + optsHtml(execSel, "跟随原生（不混搭）") + '</select></div>' +
              '</div>' +
              (models.length === 0 ? '<div style="margin-top:8px;opacity:0.62;font-size:10.5px;">未检测到本机 Magpie 或自定义 URL 模型，可在 Mac Remote MCP 中添加。</div>' : '');

            const updatePillNow = () => {
              const isAct = routing.mode === "single" || routing.mode === "orchestrator";
              const lbl = routing.mode === "single"
                ? ((routing.singleModel?.modelId || "原生").replace(/^auto\\//, "").slice(0, 16))
                : (routing.mode === "orchestrator"
                    ? ("执行 · " + (routing.executorModel?.modelId || "原生").replace(/^auto\\//, "").slice(0, 13))
                    : "模型 · 原生");
              const dot = extBtn.querySelector(".mrm-dot");
              const span = extBtn.querySelector("span:last-child");
              if (dot) dot.style.background = isAct ? "#30b870" : "rgba(150,150,160,0.55)";
              if (span) span.textContent = lbl;
            };
            const pushRouting = () => {
              updatePillNow();
              fetch(state.adminBase + "/api/external-models/routing", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "X-Companion-Token": state.companionToken || "",
                },
                body: JSON.stringify(routing)
              }).catch(() => {});
            };
            const elSingle = pop.querySelector("#mrm-sel-single");
            const elExec = pop.querySelector("#mrm-sel-exec");
            if (elSingle) {
              elSingle.onchange = () => {
                const parts = String(elSingle.value || "native::").split("::");
                const pid = parts[0] || "native";
                const mid = parts.slice(1).join("::") || "";
                if (pid === "native" || !mid) {
                  routing.singleModel = { providerId: "", modelId: "" };
                  routing.mode = routing.executorModel?.providerId && routing.executorModel?.modelId ? "orchestrator" : "off";
                } else {
                  routing.singleModel = { providerId: pid, modelId: mid };
                  routing.executorModel = { providerId: "", modelId: "" };
                  routing.mode = "single";
                }
                pushRouting();
                renderPop();
              };
            }
            if (elExec) {
              elExec.onchange = () => {
                const parts = String(elExec.value || "native::").split("::");
                const pid = parts[0] || "native";
                const mid = parts.slice(1).join("::") || "";
                if (pid === "native" || !mid) {
                  routing.executorModel = { providerId: "", modelId: "" };
                  routing.mode = routing.singleModel?.providerId && routing.singleModel?.modelId ? "single" : "off";
                } else {
                  routing.executorModel = { providerId: pid, modelId: mid };
                  routing.singleModel = { providerId: "", modelId: "" };
                  routing.plannerModel = { providerId: "native", modelId: "Antigravity Native" };
                  routing.mode = "orchestrator";
                }
                pushRouting();
                renderPop();
              };
            }
          };
          renderPop();
          document.body.appendChild(pop);
          const closeOnOutside = (ev) => {
            if (!pop.contains(ev.target) && ev.target !== extBtn && !extBtn.contains(ev.target)) {
              pop.remove();
              document.removeEventListener("mousedown", closeOnOutside);
            }
          };
          setTimeout(() => document.addEventListener("mousedown", closeOnOutside), 20);
        };
      }

      const btn = bar.querySelector("#mrm-dispatch-btn");
      if (btn) {
        btn.onclick = async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const action = btn.getAttribute("data-action") || "bind";
          const sid = decodeURIComponent(btn.getAttribute("data-session") || "default");
          const label = decodeURIComponent(btn.getAttribute("data-label") || sid);
          const span = btn.querySelector("span:last-child");
          const orig = span ? span.textContent : "";
          if (span) span.textContent = "处理中...";
          try {
            const resp = await fetch(state.adminBase + "/api/dispatch/quick-open", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Companion-Token": state.companionToken || "",
              },
              body: JSON.stringify({ action, agSessionId: sid, label })
            });
            const data = await resp.json();
            if (span) span.textContent = data.ok ? "已复制 · 去 Gemini ⌘V" : "失败，请重试";
          } catch {
            if (span) span.textContent = "服务未连接";
          }
          setTimeout(() => { if (span) span.textContent = orig; }, 2600);
        };
      }

      // 5. Sidebar Running / Waiting-Approval Pinned Monitor Group
      const existingMon = document.getElementById(MONITOR_ID);
      if (!showDispatch) {
        if (existingMon) existingMon.remove();
      } else {
        // Locate the left sidebar scroll container hosting Projects / 项目
        const projLabel = Array.from(document.querySelectorAll("div, span, button")).find((el) => {
          const t = (el.textContent || "").trim();
          const r = el.getBoundingClientRect();
          return (t === "Projects" || t === "项目") && r.left >= 0 && r.left < 120 && r.width > 0 && r.height > 0 && r.height < 40;
        });
        let sidebarHost = null;
        if (projLabel) {
          let cur = projLabel.parentElement;
          for (let i = 0; i < 6 && cur && cur !== document.body; i++) {
            const cls = String(cur.className || "");
            const r = cur.getBoundingClientRect();
            if (r.left <= 12 && r.width >= 180 && r.width <= 360 && cls.includes("flex-col") && cur.children.length >= 2) {
              sidebarHost = cur;
              break;
            }
            cur = cur.parentElement;
          }
        }
        if (sidebarHost) {
          let mon = existingMon;
          if (!mon) {
            mon = document.createElement("div");
            mon.id = MONITOR_ID;
          }
          if (mon.parentElement !== sidebarHost) {
            sidebarHost.insertBefore(mon, sidebarHost.firstElementChild);
          }

          // Detect running / waiting-approval items in left sidebar DOM
          const liveItems = [];
          const seenKeys = new Set();
          document.querySelectorAll("[class*='animate-spin'], [class*='animate-pulse'], [data-status]").forEach((ind) => {
            if (ind.closest("#" + MONITOR_ID)) return;
            const r = ind.getBoundingClientRect();
            if (r.left < 0 || r.left > 270 || r.width === 0) return;
            const row = ind.closest("a, button, div[role='button']");
            if (!row || row.closest("#" + MONITOR_ID)) return;
            const label = (row.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 32);
            if (!label || seenKeys.has(label)) return;
            seenKeys.add(label);
            const isWait = /approval|审批|allow|允许|confirm/i.test(row.textContent || "");
            liveItems.push({ kind: isWait ? "wait" : "run", label, href: row.getAttribute("href") || "", el: row });
          });

          const qTasks = (state.queueTasks || []).slice(0, 4);
          const activeSessions = (state.sessions || []).filter((s) => s.status === "active" || s.health === "warn" || s.health === "rotate").slice(0, 4);
          const activeCount = liveItems.length + qTasks.length;
          if (typeof window.__mrmMonitorOpen !== "boolean") {
            window.__mrmMonitorOpen = activeCount > 0;
          }
          const isOpen = window.__mrmMonitorOpen;
          const headDot = liveItems.some((i) => i.kind === "wait") ? "#f5a623" : (activeCount > 0 ? "#30b870" : "rgba(150,150,160,0.45)");
          const headStatus = activeCount > 0 ? (activeCount + " 进行中") : (activeSessions.length ? (activeSessions.length + " 路由就绪") : "空闲");

          let rowsHtml = "";
          for (let i = 0; i < liveItems.length; i++) {
            const it = liveItems[i];
            const dc = it.kind === "wait" ? "#f5a623" : "#30b870";
            const badge = it.kind === "wait" ? "待审批" : "运行中";
            rowsHtml +=
              '<div class="mrm-mon-row" data-mon-idx="' + i + '">' +
              '<span style="display:flex;align-items:center;gap:6px;min-width:0;"><span class="mrm-dot mrm-pulse" style="background:' + dc + ';"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + it.label + '</span></span>' +
              '<span style="opacity:0.65;flex-shrink:0;font-size:10px;">' + badge + '</span>' +
              '</div>';
          }
          for (const qt of qTasks) {
            const dc = qt.status === "running" ? "#30b870" : "#f5a623";
            const badge = qt.status === "running" ? ((qt.progress || 0) + "%") : "排队";
            rowsHtml +=
              '<div class="mrm-mon-row" title="' + (qt.stage || qt.title).replace(/"/g, "&quot;") + '">' +
              '<span style="display:flex;align-items:center;gap:6px;min-width:0;"><span class="mrm-dot mrm-pulse" style="background:' + dc + ';"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Web · ' + String(qt.title || "").slice(0, 24) + '</span></span>' +
              '<span style="opacity:0.65;flex-shrink:0;font-size:10px;">' + badge + '</span>' +
              '</div>';
          }
          if (!rowsHtml && activeSessions.length > 0) {
            for (const s of activeSessions) {
              const dc = s.health === "rotate" ? "#ff5c5c" : (s.health === "warn" ? "#f5a623" : "#30b870");
              rowsHtml +=
                '<div class="mrm-mon-row" title="' + String(s.healthReason || s.routeKey).replace(/"/g, "&quot;") + '">' +
                '<span style="display:flex;align-items:center;gap:6px;min-width:0;"><span class="mrm-dot" style="background:' + dc + ';"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + String(s.label || s.routeKey).slice(0, 24) + '</span></span>' +
                '<span style="opacity:0.62;flex-shrink:0;font-size:10px;">' + s.dispatchCount + '/45</span>' +
                '</div>';
            }
          }
          if (!rowsHtml) {
            rowsHtml = '<div style="padding:4px 6px;opacity:0.55;font-size:10.5px;">暂无运行中或待审批任务</div>';
          }

          mon.innerHTML =
            '<button class="mrm-mon-head" id="mrm-mon-toggle">' +
            '<span style="display:flex;align-items:center;gap:6px;"><span class="mrm-dot' + (activeCount > 0 ? ' mrm-pulse' : '') + '" style="background:' + headDot + ';"></span><span>任务监控</span></span>' +
            '<span style="display:flex;align-items:center;gap:5px;opacity:0.65;font-size:10px;"><span>' + headStatus + '</span><span style="display:inline-block;transition:transform 150ms ease;transform:rotate(' + (isOpen ? '180deg' : '0deg') + ');">▾</span></span>' +
            '</button>' +
            (isOpen ? '<div class="mrm-mon-body">' + rowsHtml + '</div>' : '');

          const toggleBtn = mon.querySelector("#mrm-mon-toggle");
          if (toggleBtn) {
            toggleBtn.onclick = (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              window.__mrmMonitorOpen = !window.__mrmMonitorOpen;
              const body = mon.querySelector(".mrm-mon-body");
              if (window.__mrmMonitorOpen) {
                if (!body) {
                  const div = document.createElement("div");
                  div.className = "mrm-mon-body";
                  div.innerHTML = rowsHtml;
                  mon.appendChild(div);
                }
              } else if (body) {
                body.remove();
              }
              const chev = toggleBtn.querySelector("span:last-child span:last-child");
              if (chev) chev.style.transform = "rotate(" + (window.__mrmMonitorOpen ? "180deg" : "0deg") + ")";
            };
          }
          mon.querySelectorAll(".mrm-mon-row[data-mon-idx]").forEach((rowEl) => {
            rowEl.onclick = () => {
              const idx = Number(rowEl.getAttribute("data-mon-idx"));
              const item = liveItems[idx];
              if (item?.el) item.el.click();
            };
          });
        }
      }

      return toolbarTarget ? "mounted-composer" : "mounted-fallback";
    } catch (e) {
      return "err:" + String(e);
    }
  })()`;
}

export function getInjectorStatus(): InjectorStatus {
  return { ...lastStatus };
}

let cachedCompanionToken = "";

export async function syncInjectedPlugins(
  adminPort = 3848,
  companionToken = ""
): Promise<InjectorStatus> {
  if (companionToken) cachedCompanionToken = companionToken;
  const effectiveToken = companionToken || cachedCompanionToken;

  const found = await discoverAntigravityTargets();
  if (!found) {
    lastStatus = {
      connected: false,
      port: null,
      targetTitle: "",
      injectedCount: 0,
      lastSyncAt: new Date().toISOString(),
      lastError: "未检测到 Antigravity 调试端口（点击「一键启用实时热注入」带参拉起即可）",
    };
    return getInjectorStatus();
  }

  let injectedCount = 0;
  let lastError = "";

  const extensions = listCompanionExtensions();
  const i18nEnabled = extensions.some((e) => e.id === "ag-i18n-compact" && e.enabled);
  const fullI18nBundle = i18nEnabled ? loadFullI18nBundle() : "";

  for (const target of found.targets.slice(0, 4)) {
    if (!target.webSocketDebuggerUrl) continue;
    const convMatch = String(target.url || "").match(/\/c\/([a-zA-Z0-9_-]+)/);
    const script = buildHotInjectScript(adminPort, convMatch?.[1], effectiveToken);
    try {
      await cdpEvaluate(target.webSocketDebuggerUrl, script);
      if (i18nEnabled && fullI18nBundle) {
        const alreadyLoaded = await cdpEvaluate(
          target.webSocketDebuggerUrl,
          "Boolean(globalThis.__mrmFullI18nLoaded && globalThis.__agyLocalization)"
        );
        if (!alreadyLoaded) {
          await cdpEvaluate(
            target.webSocketDebuggerUrl,
            `${fullI18nBundle}\nglobalThis.__mrmFullI18nLoaded = true; globalThis.__agyLocalization?.apply('zh-CN', false, true);`
          );
        }
      } else if (!i18nEnabled) {
        await cdpEvaluate(
          target.webSocketDebuggerUrl,
          "if (globalThis.__agyLocalization) { globalThis.__agyLocalization.dispose(); globalThis.__mrmFullI18nLoaded = false; }"
        );
      }
      injectedCount++;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  lastStatus = {
    connected: injectedCount > 0,
    port: found.port,
    targetTitle: found.targets[0]?.title || "Antigravity",
    injectedCount,
    lastSyncAt: new Date().toISOString(),
    lastError,
  };
  return getInjectorStatus();
}

export async function launchAntigravityWithDebugPort(
  adminPort = 3848,
  debugPort = 9222,
  companionToken = ""
): Promise<{ ok: boolean; status: InjectorStatus; error?: string }> {
  if (companionToken) cachedCompanionToken = companionToken;
  const effectiveToken = companionToken || cachedCompanionToken;
  try {
    const existing = await discoverAntigravityTargets();
    if (existing) {
      const st = await syncInjectedPlugins(adminPort, effectiveToken);
      return { ok: true, status: st };
    }

    try {
      await execFileAsync("/usr/bin/osascript", ["-e", 'quit app "Antigravity"'], { timeout: 6000 });
    } catch {
      // app may not be running
    }
    await new Promise((r) => setTimeout(r, 1200));

    await execFileAsync(
      "/usr/bin/open",
      ["-a", "Antigravity", "--args", `--remote-debugging-port=${debugPort}`],
      { timeout: 10000 }
    );

    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const found = await discoverAntigravityTargets();
      if (found) {
        const st = await syncInjectedPlugins(adminPort, effectiveToken);
        return { ok: true, status: st };
      }
    }

    const st = await syncInjectedPlugins(adminPort, effectiveToken);
    return {
      ok: st.connected,
      status: st,
      ...(st.connected ? {} : { error: "Antigravity 已重启，但尚未探测到调试端口，请稍候点击同步" }),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: getInjectorStatus(), error: msg };
  }
}

let bgTimer: NodeJS.Timeout | null = null;

export function startInjectorAutoSyncLoop(adminPort = 3848, companionToken = ""): void {
  if (companionToken) cachedCompanionToken = companionToken;
  if (bgTimer || process.env.NODE_ENV === "test") return;
  bgTimer = setInterval(() => {
    void syncInjectedPlugins(adminPort, cachedCompanionToken);
  }, 12_000);
  bgTimer.unref?.();
}
