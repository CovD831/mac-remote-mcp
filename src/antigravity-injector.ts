import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PROJECT_ROOT } from "./config.js";
import { listCompanionExtensions, CompanionExtensionItem } from "./extensions-registry.js";
import {
  AntigravityTelemetryOverview,
  getAntigravityDataDir,
  getAntigravityTelemetryOverview,
} from "./antigravity-telemetry.js";
import { LiveSessionTelemetry, readLiveSessionFromSqlite } from "./antigravity-sqlite.js";
import { getDispatchOverview } from "./session-dispatch.js";
import {
  ExternalModelsPublicState,
  getExternalModelsPublicState,
} from "./external-models.js";
import { getCompanionPluginStatus } from "./plugin-installer.js";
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

export interface CompanionStatePayload {
  version: 2;
  adminPort: number;
  companionToken: string;
  enabledIds: string[];
  extensions: CompanionExtensionItem[];
  dispatch: ReturnType<typeof getDispatchOverview>;
  pendingQueueCount: number;
  externalModels: ExternalModelsPublicState;
  telemetry: AntigravityTelemetryOverview;
  liveSession: LiveSessionTelemetry | null;
  pluginInstalled: boolean;
  pluginUpToDate: boolean;
  updatedAt: string;
}

const CANDIDATE_PORTS = [
  Number(process.env.ANTIGRAVITY_CDP_PORT) || 0,
  9222,
  9223,
  9229,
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

let cachedCompanionToken = "";
let syncInFlight = false;

export function getInjectorStatus(): InjectorStatus {
  return { ...lastStatus };
}

export interface CdpTarget {
  id: string;
  title: string;
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpVersionInfo {
  Browser?: string;
  "User-Agent"?: string;
}

const APP_SHELL_PROTOCOLS = new Set(["app:", "vscode-file:", "file:", "plugin:", "agy-mcp-app:"]);

export function isAntigravityVersionInfo(info?: CdpVersionInfo | null): boolean {
  if (!info) return true;
  const combined = `${info.Browser || ""} ${info["User-Agent"] || ""}`.trim();
  if (!combined) return true;
  if (/\b(Edg|EdgA|EdgiOS|OPR|Opera|Vivaldi|Brave|Firefox|SamsungBrowser|YaBrowser)\//i.test(combined)) {
    return false;
  }
  return true;
}

export function isAntigravityCdpTarget(t: CdpTarget): boolean {
  if (!t || t.type !== "page" || !t.webSocketDebuggerUrl || !t.url) return false;
  if (/^(devtools|about|chrome|edge|chrome-extension|moz-extension|data|blob):/i.test(t.url)) {
    return false;
  }
  try {
    const u = new URL(t.url);
    if (APP_SHELL_PROTOCOLS.has(u.protocol)) {
      return true;
    }
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
    }
    return false;
  } catch {
    return false;
  }
}

export async function getListeningPidsForPort(port: number): Promise<number[]> {
  if (process.platform !== "darwin" || !Number.isInteger(port) || port <= 0) return [];
  try {
    const { stdout } = await execFileAsync(
      "/usr/sbin/lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-F", "p"],
      { timeout: 1500 }
    );
    const pids = new Set<number>();
    for (const raw of stdout.split(/\r?\n/)) {
      if (raw.startsWith("p")) {
        const pid = Number(raw.slice(1).trim());
        if (Number.isInteger(pid) && pid > 0) pids.add(pid);
      }
    }
    return Array.from(pids);
  } catch {
    return [];
  }
}

export async function isPortOwnedByAntigravity(port: number): Promise<boolean> {
  const pids = await getListeningPidsForPort(port);
  if (pids.length === 0) return false;
  try {
    const { stdout } = await execFileAsync(
      "/bin/ps",
      ["-p", pids.join(","), "-o", "comm="],
      { timeout: 1500 }
    );
    for (const raw of stdout.split(/\r?\n/)) {
      const comm = raw.trim();
      if (!comm) continue;
      if (
        /\/Antigravity\.app\/Contents\/MacOS\/Antigravity/i.test(comm) ||
        path.basename(comm) === "Antigravity"
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export async function pickAvailableDebugPort(preferredPort = 9222): Promise<number> {
  const candidates = [preferredPort, 9223, 9229, 9333].filter(
    (p, idx, arr) => Number.isInteger(p) && p > 0 && arr.indexOf(p) === idx
  );
  for (const p of candidates) {
    const pids = await getListeningPidsForPort(p);
    if (pids.length === 0) return p;
  }
  return preferredPort;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 1200): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverAntigravityTargets(
  ports: number[] = CANDIDATE_PORTS
): Promise<{ port: number; targets: CdpTarget[] } | null> {
  const skipOsPidCheck = process.env.NODE_ENV === "test";
  for (const port of ports) {
    if (!skipOsPidCheck && process.platform === "darwin") {
      if (!(await isPortOwnedByAntigravity(port))) continue;
    }
    const ver = await fetchJsonWithTimeout<CdpVersionInfo>(`http://127.0.0.1:${port}/json/version`, 800);
    if (ver && !isAntigravityVersionInfo(ver)) continue;

    const list = await fetchJsonWithTimeout<CdpTarget[]>(`http://127.0.0.1:${port}/json/list`, 900);
    if (Array.isArray(list) && list.length > 0) {
      const pages = list.filter((t) => isAntigravityCdpTarget(t));
      if (pages.length > 0) {
        return { port, targets: pages };
      }
    }
  }
  return null;
}

async function evaluateOnCdpPage(wsUrl: string, expression: string, timeoutMs = 5000): Promise<unknown> {
  const WS = globalThis.WebSocket;
  if (!WS) {
    throw new Error("Node runtime lacks built-in WebSocket support");
  }

  return await new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WS(wsUrl);
    const msgId = 1;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error("CDP Runtime.evaluate timeout"));
    }, timeoutMs);

    const done = (err?: Error, value?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(value);
    };

    ws.addEventListener("open", () => {
      ws.send(
        JSON.stringify({
          id: msgId,
          method: "Runtime.evaluate",
          params: {
            expression,
            returnByValue: true,
            awaitPromise: false,
          },
        })
      );
    });

    ws.addEventListener("message", (event) => {
      try {
        const data = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
        if (data.id === msgId) {
          if (data.exceptionDetails) {
            done(new Error(data.exceptionDetails.text || "CDP evaluation exception"));
            return;
          }
          done(undefined, data.result?.result?.value);
        }
      } catch (e) {
        done(e instanceof Error ? e : new Error(String(e)));
      }
    });

    ws.addEventListener("error", () => done(new Error("CDP WebSocket connection failed")));
  });
}

let cachedI18nBundle = "";
function getNativeI18nBundle(): string {
  if (cachedI18nBundle) return cachedI18nBundle;
  try {
    const p = path.join(PROJECT_ROOT, "src", "vendor", "agy-native-i18n.js");
    if (fs.existsSync(p)) {
      cachedI18nBundle = fs.readFileSync(p, "utf8");
    }
  } catch {
    cachedI18nBundle = "";
  }
  return cachedI18nBundle;
}

export function buildCompanionStatePayload(
  adminPort = 3848,
  companionToken = "",
  activeConversationId = ""
): CompanionStatePayload {
  const effectiveToken = companionToken || cachedCompanionToken;
  const extensions = listCompanionExtensions();
  const enabledIds = extensions.filter((e) => e.enabled).map((e) => e.id);
  const dispatch = getDispatchOverview();
  const externalModels = getExternalModelsPublicState();
  const telemetry = getAntigravityTelemetryOverview();
  const liveSession = readLiveSessionFromSqlite(getAntigravityDataDir(), activeConversationId || undefined);
  const pluginStatus = getCompanionPluginStatus();
  const pendingQueueCount = listQueueTasks(30).filter((t) => t.status === "pending").length;

  return {
    version: 2,
    adminPort,
    companionToken: effectiveToken,
    enabledIds,
    extensions,
    dispatch,
    pendingQueueCount,
    externalModels,
    telemetry,
    liveSession,
    pluginInstalled: pluginStatus.installed,
    pluginUpToDate: pluginStatus.upToDate,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Generates an idempotent v2 DOM runtime with strictly zero markup string assignment.
 * Every node is built via document.createElement / createElementNS / textContent.
 */
export function buildCompanionRuntimeBootstrapScript(): string {
  return `(() => {
  if (window.__mrmCompanion && window.__mrmCompanion.version === 2) {
    return "already_mounted";
  }
  if (window.__mrmCompanion && typeof window.__mrmCompanion.unmount === "function") {
    try { window.__mrmCompanion.unmount(); } catch {}
  }

  const STYLE_ID = "mac-remote-mcp-style-v2";
  const BAR_ID = "mac-remote-mcp-bar";
  const EXT_BTN_ID = "mac-remote-mcp-ext-btn";
  const CTX_BTN_ID = "mac-remote-mcp-ctx-btn";
  const Q_BTN_ID = "mac-remote-mcp-qbtn";
  const EXT_POP_ID = "mac-remote-mcp-ext-pop";
  const CTX_POP_ID = "mac-remote-mcp-ctx-pop";
  const TOAST_ID = "mac-remote-mcp-toast";
  const SVG_NS = "http://www.w3.org/2000/svg";

  let currentState = null;
  let extPopOpen = false;
  let ctxPopOpen = false;
  let observer = null;
  let observerTimer = null;
  let toastTimer = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function ensureStyles() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }
    style.textContent = [
      ":root{--mrm-bg:rgba(28,28,32,0.96);--mrm-float-bg:rgba(28,28,32,0.86);--mrm-fg:#f5f5f7;--mrm-muted:#98989d;--mrm-border:rgba(255,255,255,0.14);--mrm-divider:rgba(255,255,255,0.10);--mrm-surface:rgba(255,255,255,0.05);--mrm-select-bg:rgba(44,44,48,0.95);--mrm-track:rgba(255,255,255,0.10);--mrm-shadow:0 16px 40px rgba(0,0,0,0.42);}",
      "@media (prefers-color-scheme: light){:root{--mrm-bg:rgba(250,250,252,0.96);--mrm-float-bg:rgba(248,248,250,0.92);--mrm-fg:#1d1d1f;--mrm-muted:#6e6e73;--mrm-border:rgba(0,0,0,0.10);--mrm-divider:rgba(0,0,0,0.08);--mrm-surface:rgba(0,0,0,0.045);--mrm-select-bg:rgba(255,255,255,0.96);--mrm-track:rgba(0,0,0,0.08);--mrm-shadow:0 16px 40px rgba(0,0,0,0.14);}}",
      "#" + BAR_ID + "{display:inline-flex;align-items:center;gap:6px;font-family:-apple-system,BlinkMacSystemFont,SF Pro Text,sans-serif;font-size:12px;z-index:2147483640;}",
      "#" + BAR_ID + ".mrm-floating{position:fixed;right:18px;bottom:18px;padding:4px 6px;border-radius:999px;background:var(--mrm-float-bg);color:var(--mrm-fg);backdrop-filter:blur(12px);border:1px solid var(--mrm-border);}",
      ".mrm-chip{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:999px;border:1px solid rgba(128,128,140,0.28);background:rgba(128,128,140,0.12);color:inherit;font-size:11px;font-weight:500;cursor:pointer;line-height:1;transition:background .15s ease,border-color .15s ease;}",
      ".mrm-chip:hover{background:rgba(128,128,140,0.22);border-color:rgba(128,128,140,0.45);}",
      ".mrm-chip.mrm-active{border-color:rgba(10,132,255,0.55);background:rgba(10,132,255,0.14);}",
      ".mrm-chip.mrm-warn{border-color:rgba(255,159,10,0.65);}",
      ".mrm-pop{position:fixed;right:20px;bottom:56px;width:340px;max-height:460px;overflow-y:auto;padding:12px;border-radius:14px;background:var(--mrm-bg);color:var(--mrm-fg);border:1px solid var(--mrm-border);box-shadow:var(--mrm-shadow);backdrop-filter:blur(20px);z-index:2147483645;font-family:-apple-system,BlinkMacSystemFont,SF Pro Text,sans-serif;font-size:12px;display:none;}",
      ".mrm-pop.is-open{display:block;}",
      ".mrm-pop-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid var(--mrm-divider);}",
      ".mrm-pop-title{font-size:13px;font-weight:600;}",
      ".mrm-close-btn{background:transparent;border:0;color:var(--mrm-muted);font-size:15px;cursor:pointer;padding:2px 6px;}",
      ".mrm-section-lbl{font-size:10px;text-transform:uppercase;letter-spacing:0.04em;color:var(--mrm-muted);margin:8px 0 4px;}",
      ".mrm-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-bottom:8px;}",
      ".mrm-seg-btn{padding:6px 4px;border-radius:8px;border:1px solid var(--mrm-border);background:var(--mrm-surface);color:var(--mrm-fg);font-size:11px;cursor:pointer;}",
      ".mrm-seg-btn.is-active{background:#0a84ff;border-color:#0a84ff;color:#fff;font-weight:600;}",
      ".mrm-select{width:100%;padding:6px 8px;border-radius:8px;border:1px solid var(--mrm-border);background:var(--mrm-select-bg);color:var(--mrm-fg);font-size:12px;margin-bottom:6px;}",
      ".mrm-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;font-size:11px;}",
      ".mrm-muted{color:var(--mrm-muted);}",
      ".mrm-stat-bar{height:5px;border-radius:999px;background:var(--mrm-track);overflow:hidden;margin:3px 0 6px;}",
      ".mrm-stat-fill{height:100%;background:#0a84ff;border-radius:999px;}",
      "#" + TOAST_ID + "{position:fixed;right:20px;bottom:60px;padding:8px 12px;border-radius:10px;background:var(--mrm-bg);color:var(--mrm-fg);border:1px solid var(--mrm-border);box-shadow:var(--mrm-shadow);font-size:12px;z-index:2147483647;display:none;}",
      "html.mrm-compact-mode .prose p{margin-top:0.35em;margin-bottom:0.35em;}",
      "html.mrm-compact-mode .prose pre{margin-top:0.4em;margin-bottom:0.4em;}"
    ].join("\\n");
  }

  function showToast(msg) {
    let toast = document.getElementById(TOAST_ID);
    if (!toast) {
      toast = el("div", "", "");
      toast.id = TOAST_ID;
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.display = "block";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.style.display = "none";
    }, 2800);
  }

  async function postCompanionApi(pathSuffix, payload) {
    if (!currentState) return null;
    const url = "http://127.0.0.1:" + currentState.adminPort + pathSuffix;
    const headers = { "Content-Type": "application/json" };
    if (currentState.companionToken) {
      headers["X-Companion-Token"] = currentState.companionToken;
    }
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload || {}),
    });
    return await resp.json();
  }

  function findComposerToolbar() {
    const selectors = [
      "form button[type='submit']",
      "[data-testid='composer-send-button']",
      "button[aria-label*='Send']",
      "button[aria-label*='发送']",
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.parentElement) {
        return btn.parentElement;
      }
    }
    return null;
  }

  function formatCompactTokens(n) {
    const num = Number(n) || 0;
    if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + "M";
    if (num >= 1_000) return Math.round(num / 1_000) + "k";
    return String(num);
  }

  function resolveExtChipLabel(state) {
    const r = state?.externalModels?.routing;
    if (!r || r.mode === "off") return "Subagent: Native";
    if (r.mode === "single") {
      return r.singleModel?.modelId ? "Subagent: " + r.singleModel.modelId : "Subagent: Single";
    }
    return r.executorModel?.modelId ? "Exec: " + r.executorModel.modelId : "Orchestrator";
  }

  function updateQuotaChipVisual(btn, state) {
    clearChildren(btn);
    const live = state?.liveSession;
    const pct = Math.max(0, Math.min(100, Math.round(live?.context?.pct || 0)));
    const tps = Number(live?.latestTurn?.tps || 0);
    const cacheDrop = Boolean(live?.recentTurns?.[live.recentTurns.length - 1]?.cacheDrop);

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("viewBox", "0 0 18 18");
    const r = 6.5;
    const c = 2 * Math.PI * r;

    const bg = document.createElementNS(SVG_NS, "circle");
    bg.setAttribute("cx", "9");
    bg.setAttribute("cy", "9");
    bg.setAttribute("r", String(r));
    bg.setAttribute("fill", "none");
    bg.setAttribute("stroke", "currentColor");
    bg.setAttribute("stroke-opacity", "0.22");
    bg.setAttribute("stroke-width", "2.2");

    const fg = document.createElementNS(SVG_NS, "circle");
    fg.setAttribute("cx", "9");
    fg.setAttribute("cy", "9");
    fg.setAttribute("r", String(r));
    fg.setAttribute("fill", "none");
    fg.setAttribute("stroke", pct >= 85 ? "#ff9f0a" : "#0a84ff");
    fg.setAttribute("stroke-width", "2.2");
    fg.setAttribute("stroke-linecap", "round");
    fg.setAttribute("stroke-dasharray", c.toFixed(2));
    fg.setAttribute("stroke-dashoffset", (c * (1 - pct / 100)).toFixed(2));
    fg.setAttribute("transform", "rotate(-90 9 9)");

    svg.appendChild(bg);
    svg.appendChild(fg);
    btn.appendChild(svg);

    const labelText = live
      ? pct + "%" + (tps > 0 ? " · " + Math.round(tps) + "/s" : "")
      : String(state?.telemetry?.window5h?.turns || 0) + "轮";
    btn.appendChild(el("span", "", labelText));
    btn.classList.toggle("mrm-warn", pct >= 85 || cacheDrop);
  }

  function renderExtPopoverContents(pop, state) {
    clearChildren(pop);
    const head = el("div", "mrm-pop-head");
    head.appendChild(el("span", "mrm-pop-title", "外脑子代理路由"));
    const closeBtn = el("button", "mrm-close-btn", "×");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      extPopOpen = false;
      pop.classList.remove("is-open");
    });
    head.appendChild(closeBtn);
    pop.appendChild(head);

    const r = state.externalModels?.routing || {
      mode: "off",
      singleModel: { providerId: "", modelId: "" },
      plannerModel: { providerId: "native", modelId: "Antigravity Native" },
      executorModel: { providerId: "", modelId: "" },
    };
    const models = Array.isArray(state.externalModels?.availableModels)
      ? state.externalModels.availableModels
      : [];

    pop.appendChild(el("div", "mrm-section-lbl", "调度模式"));
    const seg = el("div", "mrm-seg");
    const modes = [
      { key: "off", label: "Native 关" },
      { key: "single", label: "单模型" },
      { key: "orchestrator", label: "双脑协同" },
    ];
    for (const m of modes) {
      const b = el("button", "mrm-seg-btn" + (r.mode === m.key ? " is-active" : ""), m.label);
      b.type = "button";
      b.addEventListener("click", async () => {
        try {
          const out = await postCompanionApi("/api/external-models/routing", { mode: m.key });
          if (out?.externalModels) {
            currentState.externalModels = out.externalModels;
            renderExtPopoverContents(pop, currentState);
            syncControls(currentState);
          }
        } catch (err) {
          showToast("切换失败: " + (err?.message || err));
        }
      });
      seg.appendChild(b);
    }
    pop.appendChild(seg);

    const buildModelSelect = (title, currentRef, fieldKey) => {
      pop.appendChild(el("div", "mrm-section-lbl", title));
      const sel = el("select", "mrm-select");
      const noneOpt = el("option", "", "— 未选择 —");
      noneOpt.value = "";
      sel.appendChild(noneOpt);
      const curVal = currentRef?.providerId && currentRef?.modelId
        ? currentRef.providerId + "::" + currentRef.modelId
        : "";
      for (const item of models) {
        const opt = el("option", "", item.displayLabel);
        opt.value = item.providerId + "::" + item.modelId;
        if (opt.value === curVal) opt.selected = true;
        sel.appendChild(opt);
      }
      if (curVal && !Array.from(sel.options).some((o) => o.value === curVal)) {
        const fallback = el("option", "", currentRef.modelId);
        fallback.value = curVal;
        fallback.selected = true;
        sel.appendChild(fallback);
      }
      sel.addEventListener("change", async () => {
        const val = sel.value;
        const idx = val.indexOf("::");
        const nextRef = idx > 0
          ? { providerId: val.slice(0, idx), modelId: val.slice(idx + 2) }
          : { providerId: "", modelId: "" };
        try {
          const out = await postCompanionApi("/api/external-models/routing", { [fieldKey]: nextRef });
          if (out?.externalModels) {
            currentState.externalModels = out.externalModels;
            syncControls(currentState);
            showToast("已更新子代理目标");
          }
        } catch (err) {
          showToast("保存模型失败: " + (err?.message || err));
        }
      });
      pop.appendChild(sel);
    };

    if (r.mode === "single") {
      buildModelSelect("默认外部子代理模型", r.singleModel, "singleModel");
    } else if (r.mode === "orchestrator") {
      buildModelSelect("执行模型 (Executor)", r.executorModel, "executorModel");
    }

    const statusLine = el(
      "div",
      "mrm-row mrm-muted",
      state.pluginInstalled
        ? "Companion MCP: 已就绪 (" + models.length + " 个可选模型)"
        : "Companion MCP 未安装，请在控制面板点击一键安装"
    );
    pop.appendChild(statusLine);
  }

  function renderCtxPopoverContents(pop, state) {
    clearChildren(pop);
    const head = el("div", "mrm-pop-head");
    head.appendChild(el("span", "mrm-pop-title", "实时上下文与遥测"));
    const closeBtn = el("button", "mrm-close-btn", "×");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      ctxPopOpen = false;
      pop.classList.remove("is-open");
    });
    head.appendChild(closeBtn);
    pop.appendChild(head);

    const live = state.liveSession;
    if (live) {
      const topRow = el("div", "mrm-row");
      topRow.appendChild(el("span", "", live.modelName || "Active Session"));
      topRow.appendChild(
        el(
          "span",
          "",
          formatCompactTokens(live.context.usedTokens) +
            " / " +
            formatCompactTokens(live.context.maxTokens) +
            " (" +
            Math.round(live.context.pct) +
            "%)"
        )
      );
      pop.appendChild(topRow);

      const bar = el("div", "mrm-stat-bar");
      const fill = el("div", "mrm-stat-fill");
      fill.style.width = Math.max(0, Math.min(100, live.context.pct)) + "%";
      bar.appendChild(fill);
      pop.appendChild(bar);

      const perf = el("div", "mrm-row mrm-muted");
      perf.appendChild(el("span", "", "TTFT: " + Math.round(live.latestTurn.ttftMs) + "ms"));
      perf.appendChild(el("span", "", "速度: " + Math.round(live.latestTurn.tps) + " tok/s"));
      perf.appendChild(el("span", "", "缓存命中: " + Math.round(live.latestTurn.cacheHitPct) + "%"));
      pop.appendChild(perf);

      if (Array.isArray(live.context.categories) && live.context.categories.length > 0) {
        pop.appendChild(el("div", "mrm-section-lbl", "上下文分类占比"));
        for (const cat of live.context.categories.slice(0, 5)) {
          const row = el("div", "mrm-row");
          row.appendChild(el("span", "mrm-muted", cat.label));
          row.appendChild(el("span", "", formatCompactTokens(cat.tokens)));
          pop.appendChild(row);
        }
      }
    } else {
      pop.appendChild(el("div", "mrm-muted", "暂无活跃 SQLite 会话遥测数据"));
    }

    const w5 = state.telemetry?.window5h;
    if (w5) {
      pop.appendChild(el("div", "mrm-section-lbl", "5 小时窗口汇总"));
      const wRow = el("div", "mrm-row mrm-muted");
      wRow.appendChild(el("span", "", w5.turns + " 轮 / " + w5.toolCalls + " 工具调用"));
      wRow.appendChild(el("span", "", formatCompactTokens(w5.estimatedTokens) + " tok"));
      pop.appendChild(wRow);
    }
  }

  function ensurePopover(id) {
    let pop = document.getElementById(id);
    if (!pop) {
      pop = el("div", "mrm-pop");
      pop.id = id;
      document.body.appendChild(pop);
    }
    return pop;
  }

  function ensureBarAttached() {
    let bar = document.getElementById(BAR_ID);
    if (!bar) {
      bar = el("div", "");
      bar.id = BAR_ID;
    }
    const toolbar = findComposerToolbar();
    if (toolbar) {
      if (bar.parentElement !== toolbar) {
        bar.classList.remove("mrm-floating");
        toolbar.insertBefore(bar, toolbar.firstChild);
      }
    } else if (bar.parentElement !== document.body) {
      bar.classList.add("mrm-floating");
      document.body.appendChild(bar);
    }
    return bar;
  }

  function syncControls(state) {
    ensureStyles();
    const enabled = new Set(state.enabledIds || []);

    const compactEnabled = enabled.has("ag-i18n-compact");
    document.documentElement.classList.toggle("mrm-compact-mode", compactEnabled);
    if (!compactEnabled && window.__agyLocalization && typeof window.__agyLocalization.dispose === "function") {
      try { window.__agyLocalization.dispose(); } catch {}
      window.__agyLocalization = null;
    }

    const showBar =
      enabled.has("ag-external-models") ||
      enabled.has("ag-quota-ring") ||
      enabled.has("ag-sidebar-dispatch");

    const existingBar = document.getElementById(BAR_ID);
    if (!showBar) {
      if (existingBar) existingBar.remove();
      const ep = document.getElementById(EXT_POP_ID);
      const cp = document.getElementById(CTX_POP_ID);
      if (ep) ep.classList.remove("is-open");
      if (cp) cp.classList.remove("is-open");
      extPopOpen = false;
      ctxPopOpen = false;
      return;
    }

    const bar = ensureBarAttached();

    // 1. External Subagent Model Chip
    let extBtn = document.getElementById(EXT_BTN_ID);
    if (enabled.has("ag-external-models")) {
      if (!extBtn) {
        extBtn = el("button", "mrm-chip", "");
        extBtn.id = EXT_BTN_ID;
        extBtn.type = "button";
        extBtn.addEventListener("click", () => {
          const pop = ensurePopover(EXT_POP_ID);
          const ctxPop = document.getElementById(CTX_POP_ID);
          if (ctxPop) {
            ctxPop.classList.remove("is-open");
            ctxPopOpen = false;
          }
          extPopOpen = !extPopOpen;
          if (extPopOpen && currentState) {
            renderExtPopoverContents(pop, currentState);
            pop.classList.add("is-open");
          } else {
            pop.classList.remove("is-open");
          }
        });
        bar.appendChild(extBtn);
      }
      extBtn.textContent = resolveExtChipLabel(state);
      const mode = state.externalModels?.routing?.mode || "off";
      extBtn.classList.toggle("mrm-active", mode !== "off");
      if (!extPopOpen) {
        const pop = document.getElementById(EXT_POP_ID);
        if (pop) pop.classList.remove("is-open");
      }
    } else if (extBtn) {
      extBtn.remove();
    }

    // 2. Context & Quota Ring Chip
    let ctxBtn = document.getElementById(CTX_BTN_ID);
    if (enabled.has("ag-quota-ring")) {
      if (!ctxBtn) {
        ctxBtn = el("button", "mrm-chip", "");
        ctxBtn.id = CTX_BTN_ID;
        ctxBtn.type = "button";
        ctxBtn.addEventListener("click", () => {
          const pop = ensurePopover(CTX_POP_ID);
          const extPop = document.getElementById(EXT_POP_ID);
          if (extPop) {
            extPop.classList.remove("is-open");
            extPopOpen = false;
          }
          ctxPopOpen = !ctxPopOpen;
          if (ctxPopOpen && currentState) {
            renderCtxPopoverContents(pop, currentState);
            pop.classList.add("is-open");
          } else {
            pop.classList.remove("is-open");
          }
        });
        bar.appendChild(ctxBtn);
      }
      updateQuotaChipVisual(ctxBtn, state);
      if (ctxPopOpen) {
        const pop = document.getElementById(CTX_POP_ID);
        if (pop) renderCtxPopoverContents(pop, state);
      }
    } else if (ctxBtn) {
      ctxBtn.remove();
    }

    // 3. Gemini Web Quick-Claim Chip
    let qBtn = document.getElementById(Q_BTN_ID);
    if (enabled.has("ag-sidebar-dispatch")) {
      if (!qBtn) {
        qBtn = el("button", "mrm-chip", "");
        qBtn.id = Q_BTN_ID;
        qBtn.type = "button";
        qBtn.addEventListener("click", async () => {
          try {
            const out = await postCompanionApi("/api/dispatch/quick-open", { action: "quick_claim" });
            showToast(out?.ok ? "已复制领任务口令并跳转 Gemini Web" : "快捷派单请求完成");
          } catch (err) {
            showToast("派单失败: " + (err?.message || err));
          }
        });
        bar.appendChild(qBtn);
      }
      qBtn.textContent = "队列: " + String(state.pendingQueueCount || 0);
    } else if (qBtn) {
      qBtn.remove();
    }
  }

  function startObserver() {
    if (observer || !document.body) return;
    observer = new MutationObserver(() => {
      if (!currentState) return;
      if (observerTimer) clearTimeout(observerTimer);
      observerTimer = setTimeout(() => {
        const existing = document.getElementById(BAR_ID);
        const enabled = new Set(currentState.enabledIds || []);
        const needsBar =
          enabled.has("ag-external-models") ||
          enabled.has("ag-quota-ring") ||
          enabled.has("ag-sidebar-dispatch");
        if (needsBar && (!existing || !existing.isConnected)) {
          syncControls(currentState);
        }
      }, 250);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  window.__mrmCompanion = {
    version: 2,
    update(nextState) {
      currentState = nextState;
      syncControls(currentState);
      startObserver();
      return "ok";
    },
    unmount() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (observerTimer) {
        clearTimeout(observerTimer);
        observerTimer = null;
      }
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      extPopOpen = false;
      ctxPopOpen = false;
      for (const id of [BAR_ID, EXT_POP_ID, CTX_POP_ID, TOAST_ID, STYLE_ID]) {
        const node = document.getElementById(id);
        if (node) node.remove();
      }
      document.documentElement.classList.remove("mrm-compact-mode");
      if (window.__agyLocalization && typeof window.__agyLocalization.dispose === "function") {
        try { window.__agyLocalization.dispose(); } catch {}
        window.__agyLocalization = null;
      }
      delete window.__mrmCompanion;
    },
  };
  return "mounted";
})();`;
}

export function buildCompanionPushExpression(payload: CompanionStatePayload): string {
  return `(() => {
  if (window.__mrmCompanion && typeof window.__mrmCompanion.update === "function") {
    return window.__mrmCompanion.update(${JSON.stringify(payload)});
  }
  return "not_mounted";
})();`;
}

export async function syncInjectedPlugins(
  adminPort = 3848,
  companionToken = ""
): Promise<InjectorStatus> {
  if (companionToken) cachedCompanionToken = companionToken;
  const effectiveToken = companionToken || cachedCompanionToken;
  if (syncInFlight) return getInjectorStatus();
  syncInFlight = true;

  try {
    const found = await discoverAntigravityTargets();
    if (!found) {
      lastStatus = {
        ...lastStatus,
        connected: false,
        port: null,
        targetTitle: "",
        injectedCount: 0,
        lastSyncAt: new Date().toISOString(),
        lastError: "未发现开启 --remote-debugging-port=9222 的 Antigravity 窗口",
      };
      return getInjectorStatus();
    }

    const i18nBundle = getNativeI18nBundle();
    let injectedCount = 0;

    for (const target of found.targets) {
      if (!target.webSocketDebuggerUrl) continue;
      let activeConvId = "";
      try {
        const rawHref = await evaluateOnCdpPage(target.webSocketDebuggerUrl, "location.href", 1200);
        if (typeof rawHref === "string") {
          const m = rawHref.match(/([a-f0-9]{8}-[a-f0-9-]{12,}|[a-zA-Z0-9_-]{8,})/);
          if (m) activeConvId = m[1];
        }
      } catch {
        // ignore URL inspection errors
      }

      const payload = buildCompanionStatePayload(adminPort, effectiveToken, activeConvId);
      const wantI18n = payload.enabledIds.includes("ag-i18n-compact");

      const probe = await evaluateOnCdpPage(
        target.webSocketDebuggerUrl,
        `({ mounted: Boolean(window.__mrmCompanion && window.__mrmCompanion.version === 2), hasI18n: Boolean(window.__agyLocalization) })`,
        1500
      ) as { mounted?: boolean; hasI18n?: boolean } | null;

      if (!probe?.mounted) {
        await evaluateOnCdpPage(
          target.webSocketDebuggerUrl,
          buildCompanionRuntimeBootstrapScript(),
          4000
        );
      }

      if (wantI18n && !probe?.hasI18n && i18nBundle) {
        await evaluateOnCdpPage(target.webSocketDebuggerUrl, i18nBundle, 4000);
      }

      await evaluateOnCdpPage(
        target.webSocketDebuggerUrl,
        buildCompanionPushExpression(payload),
        3000
      );
      injectedCount++;
    }

    lastStatus = {
      connected: true,
      port: found.port,
      targetTitle: found.targets[0]?.title || "Antigravity",
      injectedCount,
      lastSyncAt: new Date().toISOString(),
      lastError: "",
    };
  } catch (err) {
    lastStatus = {
      ...lastStatus,
      connected: false,
      lastSyncAt: new Date().toISOString(),
      lastError: err instanceof Error ? err.message : String(err),
    };
  } finally {
    syncInFlight = false;
  }

  return getInjectorStatus();
}

export async function findAntigravityMainPids(): Promise<number[]> {
  try {
    const { stdout } = await execFileAsync("/bin/ps", ["-axo", "pid=,comm="], { timeout: 2500 });
    const pids: number[] = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const m = line.match(/^(\d+)\s+(.+)$/);
      if (!m) continue;
      const pid = Number(m[1]);
      const comm = m[2].trim();
      if (Number.isInteger(pid) && pid > 0 && comm.endsWith("/Antigravity.app/Contents/MacOS/Antigravity")) {
        pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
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

    let mainPids = await findAntigravityMainPids();
    if (mainPids.length > 0) {
      try {
        await execFileAsync("/usr/bin/osascript", ["-e", 'quit app "Antigravity"'], { timeout: 3000 });
      } catch {
        // AppleEvents Automation TCC may deny osascript; fall back to SIGTERM after brief poll
      }

      for (let i = 0; i < 5; i++) {
        await new Promise((r) => setTimeout(r, 500));
        mainPids = await findAntigravityMainPids();
        if (mainPids.length === 0) break;
      }

      if (mainPids.length > 0) {
        for (const pid of mainPids) {
          try {
            process.kill(pid, "SIGTERM");
          } catch {
            // process may have exited already
          }
        }
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 500));
          mainPids = await findAntigravityMainPids();
          if (mainPids.length === 0) break;
        }
      }

      if (mainPids.length > 0) {
        const errMsg =
          "无法自动退出当前 Antigravity 实例，请手动 ⌘Q 退出 Antigravity 后再点击「一键启用热注入」，或复制终端命令手动启动";
        lastStatus = {
          ...lastStatus,
          connected: false,
          lastSyncAt: new Date().toISOString(),
          lastError: errMsg,
        };
        return { ok: false, status: getInjectorStatus(), error: errMsg };
      }
    }

    const targetPort = await pickAvailableDebugPort(debugPort);

    await execFileAsync(
      "/usr/bin/open",
      ["-a", "Antigravity", "--args", `--remote-debugging-port=${targetPort}`],
      { timeout: 10000 }
    );

    const searchPorts = [targetPort, ...CANDIDATE_PORTS].filter(
      (p, idx, arr) => p > 0 && arr.indexOf(p) === idx
    );
    for (let i = 0; i < 24; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const found = await discoverAntigravityTargets(searchPorts);
      if (found) {
        const st = await syncInjectedPlugins(adminPort, effectiveToken);
        return { ok: true, status: st };
      }
    }

    const st = await syncInjectedPlugins(adminPort, effectiveToken);
    if (!st.connected) {
      const errMsg = `Antigravity 已重启，但 12 秒内未探测到调试端口 ${targetPort}，请等待窗口完全加载后点击「立即同步」或使用终端命令启动`;
      lastStatus = {
        ...st,
        connected: false,
        lastSyncAt: new Date().toISOString(),
        lastError: errMsg,
      };
      return {
        ok: false,
        status: getInjectorStatus(),
        error: errMsg,
      };
    }
    return {
      ok: true,
      status: st,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    lastStatus = {
      ...lastStatus,
      connected: false,
      lastSyncAt: new Date().toISOString(),
      lastError: msg,
    };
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
