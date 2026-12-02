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

export const COMPANION_RUNTIME_VERSION = 4;

export interface CompanionStatePayload {
  version: 4;
  adminPort: number;
  companionToken: string;
  requestedConversationId: string;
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

export function extractConversationIdFromUrl(rawHref: string): string {
  const input = String(rawHref || "").trim();
  if (!input) return "";
  try {
    const u = new URL(input, "https://127.0.0.1");
    const m = u.pathname.match(
      /\/(?:c|chat|conversation|conversations)\/([a-f0-9]{8}-[a-f0-9-]{12,}|[a-zA-Z0-9_-]{12,})/i
    );
    return m ? m[1] : "";
  } catch {
    return "";
  }
}

export function isPrimaryAntigravityPage(t: CdpTarget): boolean {
  if (!isAntigravityCdpTarget(t)) return false;
  try {
    const u = new URL(t.url);
    if (
      u.protocol === "app:" ||
      u.protocol === "vscode-file:" ||
      u.protocol === "file:" ||
      u.protocol === "https:"
    ) {
      return true;
    }
    return /Antigravity/i.test(t.title || "");
  } catch {
    return false;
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
        const primary = pages.filter((t) => isPrimaryAntigravityPage(t));
        return { port, targets: primary.length > 0 ? primary : pages };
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
  activeConversationId = "",
  allowFallbackLatest = false
): CompanionStatePayload {
  const effectiveToken = companionToken || cachedCompanionToken;
  const extensions = listCompanionExtensions();
  const enabledIds = extensions.filter((e) => e.enabled).map((e) => e.id);
  const dispatch = getDispatchOverview();
  const externalModels = getExternalModelsPublicState();
  const telemetry = getAntigravityTelemetryOverview();
  const liveSession = readLiveSessionFromSqlite(
    getAntigravityDataDir(),
    activeConversationId || undefined,
    { allowFallbackLatest }
  );
  const pluginStatus = getCompanionPluginStatus();
  const pendingQueueCount = listQueueTasks(30).filter((t) => t.status === "pending").length;

  return {
    version: COMPANION_RUNTIME_VERSION,
    adminPort,
    companionToken: effectiveToken,
    requestedConversationId: activeConversationId,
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
 * Generates an idempotent v4 DOM runtime with strictly zero markup string assignment.
 * Anchors inside Antigravity 2.0's .agy-composer-footer right after the native model selector,
 * tracks SPA route changes instantaneously via pushState/replaceState/popstate hooks + fast local fetch,
 * matches DESIGN.md Apple minimalist frosted styling, and never drifts to window edges.
 */
export function buildCompanionRuntimeBootstrapScript(): string {
  return `(() => {
  const TARGET_VERSION = ${COMPANION_RUNTIME_VERSION};
  if (window.__mrmCompanion && window.__mrmCompanion.version === TARGET_VERSION) {
    return "already_mounted";
  }
  if (window.__mrmCompanion && typeof window.__mrmCompanion.unmount === "function") {
    try { window.__mrmCompanion.unmount(); } catch {}
  }

  const STYLE_ID = "mac-remote-mcp-style-v4";
  const LEGACY_STYLE_IDS = ["mac-remote-mcp-style-v3", "mac-remote-mcp-style-v2", "mac-remote-mcp-style-v1"];
  const BAR_ID = "mac-remote-mcp-bar";
  const EXT_BTN_ID = "mac-remote-mcp-ext-btn";
  const CTX_BTN_ID = "mac-remote-mcp-ctx-btn";
  const Q_BTN_ID = "mac-remote-mcp-qbtn";
  const EXT_POP_ID = "mac-remote-mcp-ext-pop";
  const CTX_POP_ID = "mac-remote-mcp-ctx-pop";
  const TOAST_ID = "mac-remote-mcp-toast";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const CAT_COLORS = ["#0a84ff", "#bf5af2", "#30d158", "#ff9f0a", "#64d2ff"];

  function extractConvId(href) {
    if (!href) return "";
    let pathname = "";
    try {
      if (typeof URL === "function") {
        pathname = new URL(String(href), "https://127.0.0.1").pathname;
      } else {
        pathname = String(href).replace(/^[a-zA-Z0-9+.-]+:\\/\\/[^/?#]+/, "").split(/[?#]/)[0];
      }
    } catch {
      pathname = String(href).split(/[?#]/)[0];
    }
    const m = pathname.match(/\\/(?:c|chat|conversation|conversations)\\/([a-f0-9]{8}-[a-f0-9-]{12,}|[a-zA-Z0-9_-]{12,})/i);
    return m ? m[1] : "";
  }

  function currentHref() {
    try {
      if (typeof location !== "undefined" && location && typeof location.href === "string") {
        return location.href;
      }
      if (window.location && typeof window.location.href === "string") {
        return window.location.href;
      }
    } catch {}
    return "";
  }

  let currentState = null;
  let extPopOpen = false;
  let ctxPopOpen = false;
  let observer = null;
  let observerTimer = null;
  let toastTimer = null;
  let docPointerListener = null;
  let docKeyListener = null;
  let winResizeListener = null;

  let lastSeenHref = currentHref();
  let activeConvId = extractConvId(lastSeenHref);
  let liveFetchSeq = 0;
  let liveLoading = false;
  const sessionCache = new Map();
  let routePollTimer = null;
  let liveRefreshTimer = null;
  let popstateListener = null;
  let hashchangeListener = null;
  let hookedHistory = null;
  let origPushState = null;
  let origReplaceState = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        node.setAttribute(k, String(attrs[k]));
      }
    }
    return node;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function childEls(node) {
    return node && node.children ? Array.from(node.children) : [];
  }

  function lastEl(node) {
    const kids = childEls(node);
    return kids.length > 0 ? kids[kids.length - 1] : null;
  }

  function isVisible(node) {
    if (!node) return false;
    if (typeof node.getBoundingClientRect === "function") {
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }
    return true;
  }

  function createChevronSvg() {
    const svg = svgEl("svg", { class: "mrm-chevron", width: "10", height: "10", viewBox: "0 0 12 12", fill: "none" });
    const path = svgEl("path", {
      d: "M3 4.5L6 7.5L9 4.5",
      stroke: "currentColor",
      "stroke-width": "1.35",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    svg.appendChild(path);
    return svg;
  }

  function createQueueSvg() {
    const svg = svgEl("svg", { width: "11", height: "11", viewBox: "0 0 14 14", fill: "none" });
    const p1 = svgEl("path", {
      d: "M2.5 7H11.5M11.5 7L7.75 3.25M11.5 7L7.75 10.75",
      stroke: "currentColor",
      "stroke-width": "1.3",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });
    svg.appendChild(p1);
    return svg;
  }

  function ensureStyles() {
    for (const oldId of LEGACY_STYLE_IDS) {
      const oldNode = document.getElementById(oldId);
      if (oldNode) oldNode.remove();
    }
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      document.head.appendChild(style);
    }
    const darkSelector = "body.dark, body.theme-dark, body.dark-theme, html.dark, html[data-theme='dark']";
    const lightVars = [
      "--mrm-fg:#1d1d1f;",
      "--mrm-fg-muted:#6e6e73;",
      "--mrm-fg-subtle:rgba(29,29,31,0.56);",
      "--mrm-chip-bg:rgba(0,0,0,0.036);",
      "--mrm-chip-hover:rgba(0,0,0,0.072);",
      "--mrm-chip-active:rgba(0,0,0,0.10);",
      "--mrm-chip-border:rgba(0,0,0,0.08);",
      "--mrm-hairline:rgba(0,0,0,0.08);",
      "--mrm-pop-bg:rgba(252,252,254,0.94);",
      "--mrm-pop-border:rgba(0,0,0,0.09);",
      "--mrm-pop-highlight:rgba(255,255,255,0.85);",
      "--mrm-pop-shadow:0 18px 46px rgba(0,0,0,0.14),0 2px 8px rgba(0,0,0,0.06);",
      "--mrm-surface:rgba(0,0,0,0.042);",
      "--mrm-track:rgba(0,0,0,0.065);",
      "--mrm-seg-active:#ffffff;",
      "--mrm-seg-active-fg:#1d1d1f;",
      "--mrm-seg-shadow:0 1px 3px rgba(0,0,0,0.10),0 0 0 0.5px rgba(0,0,0,0.06);",
      "--mrm-select-bg:rgba(255,255,255,0.92);",
      "--mrm-badge-bg:rgba(0,0,0,0.085);",
    ].join("");
    const darkVars = [
      "--mrm-fg:#f5f5f7;",
      "--mrm-fg-muted:#8e8e93;",
      "--mrm-fg-subtle:rgba(245,245,247,0.62);",
      "--mrm-chip-bg:rgba(255,255,255,0.032);",
      "--mrm-chip-hover:var(--secondary,rgba(255,255,255,0.085));",
      "--mrm-chip-active:rgba(255,255,255,0.125);",
      "--mrm-chip-border:rgba(255,255,255,0.085);",
      "--mrm-hairline:rgba(255,255,255,0.09);",
      "--mrm-pop-bg:rgba(22,22,26,0.92);",
      "--mrm-pop-border:rgba(255,255,255,0.115);",
      "--mrm-pop-highlight:rgba(255,255,255,0.085);",
      "--mrm-pop-shadow:0 22px 54px rgba(0,0,0,0.56),0 2px 10px rgba(0,0,0,0.32);",
      "--mrm-surface:rgba(255,255,255,0.045);",
      "--mrm-track:rgba(255,255,255,0.08);",
      "--mrm-seg-active:rgba(255,255,255,0.18);",
      "--mrm-seg-active-fg:#ffffff;",
      "--mrm-seg-shadow:inset 0 0.5px 0 rgba(255,255,255,0.28),0 1px 2px rgba(0,0,0,0.24);",
      "--mrm-select-bg:rgba(36,36,41,0.96);",
      "--mrm-badge-bg:rgba(255,255,255,0.12);",
    ].join("");

    style.textContent = [
      ":root{" + lightVars + "}",
      darkSelector + "{" + darkVars + "}",
      "@media (prefers-color-scheme: dark){body:not(.light):not(.theme-light):not(.light-theme){" + darkVars + "}}",
      "@keyframes mrmPopIn{from{opacity:0;transform:translateY(5px) scale(0.985);}to{opacity:1;transform:translateY(0) scale(1);}}",
      "#" + BAR_ID + "{display:inline-flex;align-items:center;gap:4px;margin-left:6px;padding-left:6px;border-left:1px solid var(--mrm-hairline);min-width:0;flex-shrink:1;overflow:hidden;height:28px;font-family:inherit;}",
      ".mrm-chip{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 8px;border-radius:9999px;border:1px solid transparent;background:transparent;color:var(--secondary-foreground,var(--mrm-fg-subtle));font-size:11.5px;font-weight:450;letter-spacing:-0.01em;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;line-height:1;flex-shrink:0;transition:background .14s ease,color .14s ease,border-color .14s ease;}",
      ".mrm-chip:hover{background:var(--mrm-chip-hover);color:var(--foreground,var(--mrm-fg));border-color:var(--mrm-chip-border);}",
      ".mrm-chip.is-open{background:var(--mrm-chip-active);color:var(--foreground,var(--mrm-fg));border-color:var(--mrm-chip-border);}",
      ".mrm-chip.mrm-active{background:var(--mrm-chip-bg);color:var(--foreground,var(--mrm-fg));border-color:var(--mrm-chip-border);}",
      ".mrm-chip.mrm-warn{color:#ff9f0a;}",
      ".mrm-chip.mrm-crit{color:#ff453a;}",
      ".mrm-chip-text{display:inline-block;max-width:118px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".mrm-chip-sub{color:var(--mrm-fg-muted);font-size:11px;font-weight:400;}",
      ".mrm-dot{width:6px;height:6px;border-radius:9999px;background:var(--mrm-fg-muted);opacity:0.65;flex-shrink:0;transition:background .15s ease,opacity .15s ease;}",
      ".mrm-dot.is-on{background:#30d158;opacity:1;}",
      ".mrm-dot.is-warn{background:#ff9f0a;opacity:1;}",
      ".mrm-chevron{opacity:0.62;transition:transform .16s cubic-bezier(0.22,1,0.36,1);flex-shrink:0;}",
      ".mrm-chip.is-open .mrm-chevron{transform:rotate(180deg);opacity:0.92;}",
      ".mrm-q-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:15px;padding:0 4px;border-radius:9999px;background:var(--mrm-badge-bg);color:var(--foreground,var(--mrm-fg));font-size:10px;font-weight:500;line-height:1;font-variant-numeric:tabular-nums;}",
      ".mrm-pop{position:fixed;left:24px;bottom:72px;width:324px;max-height:min(460px,calc(100vh - 96px));overflow-y:auto;padding:14px;border-radius:18px;background:var(--mrm-pop-bg);color:var(--mrm-fg);border:1px solid var(--mrm-pop-border);box-shadow:var(--mrm-pop-shadow),inset 0 1px 0 var(--mrm-pop-highlight);backdrop-filter:blur(28px) saturate(160%);-webkit-backdrop-filter:blur(28px) saturate(160%);z-index:2147483645;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',system-ui,sans-serif;font-size:12px;display:none;}",
      ".mrm-pop.is-open{display:block;animation:mrmPopIn .15s cubic-bezier(0.22,1,0.36,1);}",
      ".mrm-pop-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid var(--mrm-hairline);}",
      ".mrm-pop-head-left{display:flex;align-items:center;gap:7px;min-width:0;}",
      ".mrm-pop-title{font-size:13px;font-weight:600;letter-spacing:-0.015em;}",
      ".mrm-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:9999px;background:var(--mrm-surface);border:1px solid var(--mrm-hairline);color:var(--mrm-fg-muted);font-size:10.5px;font-weight:500;white-space:nowrap;}",
      ".mrm-close-btn{width:22px;height:22px;border-radius:9999px;border:0;background:transparent;color:var(--mrm-fg-muted);font-size:14px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;transition:background .12s ease,color .12s ease;}",
      ".mrm-close-btn:hover{background:var(--mrm-chip-hover);color:var(--mrm-fg);}",
      ".mrm-section-lbl{font-size:10.5px;font-weight:500;color:var(--mrm-fg-muted);margin:10px 0 5px;}",
      ".mrm-seg{display:grid;grid-template-columns:repeat(3,1fr);gap:3px;padding:3px;border-radius:10px;background:var(--mrm-track);border:1px solid var(--mrm-hairline);margin-bottom:10px;}",
      ".mrm-seg-btn{height:26px;padding:0 6px;border-radius:7px;border:0;background:transparent;color:var(--mrm-fg-muted);font-size:11.5px;font-weight:500;cursor:pointer;transition:background .14s ease,color .14s ease,box-shadow .14s ease;}",
      ".mrm-seg-btn:hover{color:var(--mrm-fg);}",
      ".mrm-seg-btn.is-active{background:var(--mrm-seg-active);color:var(--mrm-seg-active-fg);box-shadow:var(--mrm-seg-shadow);font-weight:500;}",
      ".mrm-select{width:100%;height:34px;padding:0 10px;border-radius:10px;border:1px solid var(--mrm-hairline);background:var(--mrm-select-bg);color:var(--mrm-fg);font-size:12px;outline:none;margin-bottom:8px;cursor:pointer;}",
      ".mrm-select:focus{border-color:rgba(255,255,255,0.28);}",
      ".mrm-hint-box{padding:9px 10px;border-radius:10px;background:var(--mrm-surface);border:1px solid var(--mrm-hairline);color:var(--mrm-fg-muted);font-size:11px;line-height:1.45;margin-bottom:8px;}",
      ".mrm-foot-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;margin-top:4px;border-top:1px solid var(--mrm-hairline);font-size:11px;color:var(--mrm-fg-muted);}",
      ".mrm-foot-left{display:flex;align-items:center;gap:6px;min-width:0;}",
      ".mrm-hero{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:7px;}",
      ".mrm-hero-pct{font-size:16px;font-weight:600;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;}",
      ".mrm-hero-tok{font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--mrm-fg-muted);font-variant-numeric:tabular-nums;}",
      ".mrm-segbar{display:flex;width:100%;height:6px;border-radius:999px;background:var(--mrm-track);overflow:hidden;gap:1px;margin-bottom:10px;}",
      ".mrm-segbar-fill{height:100%;min-width:2px;transition:width .2s ease;}",
      ".mrm-cat-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;font-size:11.5px;}",
      ".mrm-cat-left{display:flex;align-items:center;gap:6px;min-width:0;color:var(--mrm-fg-subtle);}",
      ".mrm-cat-dot{width:6px;height:6px;border-radius:9999px;flex-shrink:0;}",
      ".mrm-cat-right{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--mrm-fg);font-variant-numeric:tabular-nums;}",
      ".mrm-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:10px 0 4px;}",
      ".mrm-tile{padding:7px 8px;border-radius:10px;background:var(--mrm-surface);border:1px solid var(--mrm-hairline);display:flex;flex-direction:column;gap:2px;}",
      ".mrm-tile.is-warn{border-color:rgba(255,159,10,0.42);background:rgba(255,159,10,0.08);}",
      ".mrm-tile-k{font-size:10px;color:var(--mrm-fg-muted);}",
      ".mrm-tile-v{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;}",
      ".mrm-spark{width:100%;height:28px;margin-top:6px;display:block;}",
      ".mrm-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;font-size:11px;}",
      ".mrm-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;}",
      ".mrm-muted{color:var(--mrm-fg-muted);}",
      "#" + TOAST_ID + "{position:fixed;left:50%;bottom:88px;transform:translateX(-50%);padding:7px 14px;border-radius:9999px;background:var(--mrm-pop-bg);color:var(--mrm-fg);border:1px solid var(--mrm-pop-border);box-shadow:var(--mrm-pop-shadow);backdrop-filter:blur(24px) saturate(160%);-webkit-backdrop-filter:blur(24px) saturate(160%);font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',system-ui,sans-serif;font-size:11.5px;font-weight:500;white-space:nowrap;z-index:2147483647;display:none;}",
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
    const anchor = findComposerAnchor();
    const refEl = anchor?.card || anchor?.container || document.getElementById(BAR_ID);
    if (refEl && typeof refEl.getBoundingClientRect === "function") {
      const r = refEl.getBoundingClientRect();
      if (r && r.width > 0) {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const cx = Math.max(120, Math.min(vw - 120, Math.round(r.left + r.width / 2)));
        toast.style.left = cx + "px";
        toast.style.bottom = Math.max(24, Math.round(vh - r.top + 12)) + "px";
      }
    }
    toast.style.display = "block";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.style.display = "none";
    }, 2600);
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

  function findModelDirectChild(container, modelBtn) {
    let slot = modelBtn;
    while (slot && slot.parentElement && slot.parentElement !== container) {
      slot = slot.parentElement;
    }
    return slot && slot.parentElement === container ? slot : null;
  }

  function findComposerAnchor() {
    if (typeof document.querySelectorAll !== "function") return null;

    // Priority 1: Native Antigravity 2.0 composer footer left flex row (present during both idle and generating)
    const footers = Array.from(document.querySelectorAll(".agy-composer-footer"));
    const footer = footers.find((f) => isVisible(f)) || footers[0];
    if (footer) {
      const kids = childEls(footer);
      const leftGroup = kids[0];
      if (leftGroup) {
        const modelBtn = typeof leftGroup.querySelector === "function"
          ? leftGroup.querySelector("button[aria-label^='Select model'], button[aria-label*='选择模型'], button[aria-label*='模型']")
          : null;
        const modelSlot = findModelDirectChild(leftGroup, modelBtn);
        return {
          container: leftGroup,
          afterNode: modelSlot || lastEl(leftGroup),
          card: typeof footer.closest === "function" ? footer.closest(".surface-composer-card") || footer : footer,
        };
      }
    }

    // Priority 2: Resilient model-selector anchor if footer class is renamed
    const modelButtons = Array.from(
      document.querySelectorAll("button[aria-label^='Select model'], button[aria-label*='选择模型']")
    );
    const modelBtn = modelButtons.find((b) => isVisible(b)) || modelButtons[0];
    if (modelBtn) {
      let cur = modelBtn.parentElement;
      for (let i = 0; i < 4 && cur && cur !== document.body; i++) {
        if (childEls(cur).length >= 2) {
          const slot = findModelDirectChild(cur, modelBtn);
          return { container: cur, afterNode: slot || lastEl(cur), card: cur.parentElement || cur };
        }
        cur = cur.parentElement;
      }
    }

    // Priority 3: Legacy/test minimal composer fallback (never document.body)
    const legacySels = [
      "form button[type='submit']",
      "[data-testid='composer-send-button']",
      "button[aria-label*='Send']",
      "button[aria-label*='发送']",
    ];
    for (const sel of legacySels) {
      const btn = typeof document.querySelector === "function" ? document.querySelector(sel) : null;
      if (btn && btn.parentElement && btn.parentElement !== document.body) {
        return { container: btn.parentElement, afterNode: null, card: btn.parentElement };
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

  function resolveExtChipInfo(state) {
    const r = state?.externalModels?.routing;
    if (!r || r.mode === "off") return { active: false, label: "外脑" };
    if (r.mode === "single") {
      return {
        active: true,
        label: r.singleModel?.modelId ? "单模 · " + r.singleModel.modelId : "单模型",
      };
    }
    return {
      active: true,
      label: r.executorModel?.modelId ? "双脑 · " + r.executorModel.modelId : "双脑协同",
    };
  }

  function resolveModeTitle(mode) {
    if (mode === "single") return "单模型";
    if (mode === "orchestrator") return "双脑协同";
    return "纯原生";
  }

  function positionPopover(pop, anchorBtn) {
    if (!pop || !anchorBtn || typeof anchorBtn.getBoundingClientRect !== "function") return;
    const r = anchorBtn.getBoundingClientRect();
    if (!r || (r.width === 0 && r.height === 0)) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const popW = pop.offsetWidth || 324;
    const left = Math.max(12, Math.min(vw - popW - 12, Math.round(r.left)));
    const bottom = Math.max(16, Math.round(vh - r.top + 10));
    pop.style.left = left + "px";
    pop.style.right = "auto";
    pop.style.bottom = bottom + "px";
  }

  function closeAllPopovers() {
    extPopOpen = false;
    ctxPopOpen = false;
    const ep = document.getElementById(EXT_POP_ID);
    const cp = document.getElementById(CTX_POP_ID);
    if (ep) ep.classList.remove("is-open");
    if (cp) cp.classList.remove("is-open");
    const eb = document.getElementById(EXT_BTN_ID);
    const cb = document.getElementById(CTX_BTN_ID);
    if (eb) eb.classList.remove("is-open");
    if (cb) cb.classList.remove("is-open");
  }

  function updateQuotaChipVisual(btn, state) {
    clearChildren(btn);
    const live = state?.liveSession;
    const pct = liveLoading ? 0 : Math.max(0, Math.min(100, Math.round(live?.context?.pct || 0)));
    const tps = liveLoading ? 0 : Number(live?.latestTurn?.tps || 0);
    const recent = Array.isArray(live?.recentTurns) ? live.recentTurns : [];
    const cacheDrop = !liveLoading && Boolean(recent.length > 0 && recent[recent.length - 1]?.cacheDrop);
    const strokeColor = liveLoading
      ? "currentColor"
      : (pct >= 90 ? "#ff453a" : (pct >= 75 || cacheDrop ? "#ff9f0a" : (live ? "#30d158" : "currentColor")));

    const svg = svgEl("svg", { width: "13", height: "13", viewBox: "0 0 18 18" });
    const r = 6.5;
    const c = 2 * Math.PI * r;
    svg.appendChild(svgEl("circle", {
      cx: "9", cy: "9", r: String(r), fill: "none",
      stroke: "currentColor", "stroke-opacity": "0.18", "stroke-width": "1.9",
    }));
    svg.appendChild(svgEl("circle", {
      cx: "9", cy: "9", r: String(r), fill: "none",
      stroke: strokeColor, "stroke-width": "1.9", "stroke-linecap": "round",
      "stroke-dasharray": c.toFixed(2),
      "stroke-dashoffset": (c * (1 - pct / 100)).toFixed(2),
      transform: "rotate(-90 9 9)",
    }));
    btn.appendChild(svg);

    const primaryText = liveLoading
      ? "…"
      : (live ? pct + "%" : "0%");
    btn.appendChild(el("span", "", primaryText));
    if (!liveLoading && live && tps > 0) {
      btn.appendChild(el("span", "mrm-chip-sub", "· " + Math.round(tps) + "/s"));
    }
    btn.classList.toggle("mrm-crit", !liveLoading && pct >= 90);
    btn.classList.toggle("mrm-warn", !liveLoading && pct < 90 && (pct >= 75 || cacheDrop));
    btn.classList.toggle("is-open", ctxPopOpen);
  }

  function renderExtPopoverContents(pop, state) {
    clearChildren(pop);
    const r = state.externalModels?.routing || {
      mode: "off",
      singleModel: { providerId: "", modelId: "" },
      plannerModel: { providerId: "native", modelId: "Antigravity Native" },
      executorModel: { providerId: "", modelId: "" },
    };
    const models = Array.isArray(state.externalModels?.availableModels)
      ? state.externalModels.availableModels
      : [];

    const head = el("div", "mrm-pop-head");
    const headLeft = el("div", "mrm-pop-head-left");
    headLeft.appendChild(el("span", "mrm-pop-title", "外脑子代理"));
    headLeft.appendChild(el("span", "mrm-pill", resolveModeTitle(r.mode)));
    head.appendChild(headLeft);

    const closeBtn = el("button", "mrm-close-btn", "×");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      closeAllPopovers();
    });
    head.appendChild(closeBtn);
    pop.appendChild(head);

    pop.appendChild(el("div", "mrm-section-lbl", "调度模式"));
    const seg = el("div", "mrm-seg");
    const modes = [
      { key: "off", label: "纯原生" },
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
      if (models.length === 0) {
        pop.appendChild(
          el(
            "div",
            "mrm-hint-box",
            "暂无可用外部模型 · 请在 Mac Remote MCP 桌面端启动 Magpie 或添加 API 供应商"
          )
        );
        return;
      }
      const sel = el("select", "mrm-select");
      const noneOpt = el("option", "", "— 请选择外部模型 —");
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
            showToast("已更新子代理目标模型");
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
      buildModelSelect("Executor 执行子代理", r.executorModel, "executorModel");
    }

    const foot = el("div", "mrm-foot-row");
    const footLeft = el("div", "mrm-foot-left");
    const footDot = el("span", "mrm-dot " + (state.pluginInstalled ? "is-on" : "is-warn"), "");
    footLeft.appendChild(footDot);
    footLeft.appendChild(
      el("span", "", state.pluginInstalled ? "Companion MCP 已就绪" : "Companion MCP 未安装")
    );
    foot.appendChild(footLeft);
    foot.appendChild(el("span", "mrm-mono", String(models.length) + " 模型"));
    pop.appendChild(foot);
  }

  function renderSparklineSvg(values) {
    const nums = values.map((v) => Number(v) || 0).filter((v) => v >= 0);
    if (nums.length < 2) return null;
    const w = 294;
    const h = 28;
    const maxV = Math.max(1, ...nums);
    const minV = Math.min(...nums);
    const span = Math.max(1, maxV - minV);
    const pts = nums.map((v, i) => {
      const x = (i / (nums.length - 1)) * (w - 4) + 2;
      const y = h - 4 - ((v - minV) / span) * (h - 8);
      return x.toFixed(1) + "," + y.toFixed(1);
    });
    const svg = svgEl("svg", { class: "mrm-spark", viewBox: "0 0 " + w + " " + h, fill: "none" });
    svg.appendChild(svgEl("polyline", {
      points: pts.join(" "),
      stroke: "#30d158",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-opacity": "0.85",
    }));
    const lastPt = pts[pts.length - 1].split(",");
    svg.appendChild(svgEl("circle", {
      cx: lastPt[0], cy: lastPt[1], r: "2.4", fill: "#30d158",
    }));
    return svg;
  }

  function renderCtxPopoverContents(pop, state) {
    clearChildren(pop);
    const live = state.liveSession;

    const head = el("div", "mrm-pop-head");
    const headLeft = el("div", "mrm-pop-head-left");
    headLeft.appendChild(el("span", "mrm-pop-title", "上下文与性能"));
    if (live?.totals?.compactions > 0) {
      headLeft.appendChild(el("span", "mrm-pill", "已压缩 " + String(live.totals.compactions) + " 次"));
    }
    head.appendChild(headLeft);

    const closeBtn = el("button", "mrm-close-btn", "×");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      closeAllPopovers();
    });
    head.appendChild(closeBtn);
    pop.appendChild(head);

    if (live) {
      const pctNum = Math.max(0, Math.min(100, Number(live.context.pct) || 0));
      const hero = el("div", "mrm-hero");
      hero.appendChild(el("span", "mrm-hero-pct", "已使用 " + pctNum.toFixed(1) + "%"));
      hero.appendChild(
        el(
          "span",
          "mrm-hero-tok",
          formatCompactTokens(live.context.usedTokens) + " / " + formatCompactTokens(live.context.maxTokens)
        )
      );
      pop.appendChild(hero);

      const segbar = el("div", "mrm-segbar");
      const cats = Array.isArray(live.context.categories) ? live.context.categories : [];
      const maxTok = Math.max(1, Number(live.context.maxTokens) || 1);
      if (cats.length > 0) {
        cats.slice(0, 5).forEach((cat, idx) => {
          const wPct = Math.max(0.8, ((Number(cat.tokens) || 0) / maxTok) * 100);
          const fill = el("div", "mrm-segbar-fill");
          fill.style.width = wPct.toFixed(2) + "%";
          fill.style.background = CAT_COLORS[idx % CAT_COLORS.length];
          segbar.appendChild(fill);
        });
      } else {
        const fill = el("div", "mrm-segbar-fill");
        fill.style.width = Math.max(1, pctNum).toFixed(1) + "%";
        fill.style.background = pctNum >= 90 ? "#ff453a" : (pctNum >= 75 ? "#ff9f0a" : "#30d158");
        segbar.appendChild(fill);
      }
      pop.appendChild(segbar);

      if (cats.length > 0) {
        cats.slice(0, 5).forEach((cat, idx) => {
          const row = el("div", "mrm-cat-row");
          const left = el("div", "mrm-cat-left");
          const dot = el("span", "mrm-cat-dot");
          dot.style.background = CAT_COLORS[idx % CAT_COLORS.length];
          left.appendChild(dot);
          left.appendChild(el("span", "", cat.label));
          row.appendChild(left);
          const share = (((Number(cat.tokens) || 0) / maxTok) * 100).toFixed(1) + "%";
          row.appendChild(el("span", "mrm-cat-right", formatCompactTokens(cat.tokens) + " · " + share));
          pop.appendChild(row);
        });
      }

      const tiles = el("div", "mrm-tiles");
      const addTile = (k, v, warn) => {
        const t = el("div", "mrm-tile" + (warn ? " is-warn" : ""));
        t.appendChild(el("span", "mrm-tile-k", k));
        t.appendChild(el("span", "mrm-tile-v", v));
        tiles.appendChild(t);
      };
      addTile("TTFT", Math.round(live.latestTurn.ttftMs) + " ms", false);
      addTile("生成速度", Math.round(live.latestTurn.tps) + " tok/s", false);
      addTile("缓存命中", Math.round(live.latestTurn.cacheHitPct) + "%", Boolean(live.totals?.cacheDropCount > 0));
      pop.appendChild(tiles);

      if (Array.isArray(live.speedHistory) && live.speedHistory.length >= 2) {
        const spark = renderSparklineSvg(live.speedHistory.slice(-16));
        if (spark) pop.appendChild(spark);
      }

      if (Array.isArray(live.perModel) && live.perModel.length > 0) {
        pop.appendChild(el("div", "mrm-section-lbl", "模型明细"));
        for (const m of live.perModel.slice(0, 3)) {
          const mRow = el("div", "mrm-row");
          mRow.appendChild(el("span", "mrm-muted", m.modelName));
          mRow.appendChild(
            el(
              "span",
              "mrm-mono",
              String(m.requests) + "次 · " + Math.round(m.avgTps) + "t/s · " + Math.round(m.cacheHitPct) + "%"
            )
          );
          pop.appendChild(mRow);
        }
      }
    } else {
      const msg = liveLoading
        ? "正在切换并读取当前会话上下文..."
        : (!activeConvId
          ? "新会话尚未开始，发送首条消息后将自动显示实时上下文与性能"
          : "当前会话暂无活跃 SQLite 遥测记录");
      pop.appendChild(el("div", "mrm-hint-box", msg));
    }

    const w5 = state.telemetry?.window5h;
    if (w5) {
      const foot = el("div", "mrm-foot-row");
      foot.appendChild(el("span", "", "近 5 小时: " + w5.turns + " 轮 · " + w5.toolCalls + " 工具"));
      foot.appendChild(el("span", "mrm-mono", "~" + formatCompactTokens(w5.estimatedTokens) + " tok"));
      pop.appendChild(foot);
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

  function ensureGlobalListeners() {
    if (!docPointerListener && typeof document.addEventListener === "function") {
      docPointerListener = (ev) => {
        if (!extPopOpen && !ctxPopOpen) return;
        const t = ev && ev.target;
        const bar = document.getElementById(BAR_ID);
        const ep = document.getElementById(EXT_POP_ID);
        const cp = document.getElementById(CTX_POP_ID);
        if ((bar && bar.contains && bar.contains(t)) ||
            (ep && ep.contains && ep.contains(t)) ||
            (cp && cp.contains && cp.contains(t))) {
          return;
        }
        closeAllPopovers();
      };
      document.addEventListener("pointerdown", docPointerListener, true);
    }
    if (!docKeyListener && typeof document.addEventListener === "function") {
      docKeyListener = (ev) => {
        if (ev && ev.key === "Escape" && (extPopOpen || ctxPopOpen)) {
          closeAllPopovers();
        }
      };
      document.addEventListener("keydown", docKeyListener, true);
    }
    if (!winResizeListener && typeof window.addEventListener === "function") {
      winResizeListener = () => {
        if (extPopOpen) {
          positionPopover(document.getElementById(EXT_POP_ID), document.getElementById(EXT_BTN_ID));
        }
        if (ctxPopOpen) {
          positionPopover(document.getElementById(CTX_POP_ID), document.getElementById(CTX_BTN_ID));
        }
      };
      window.addEventListener("resize", winResizeListener);
    }
  }

  function ensureBarAttached() {
    const anchor = findComposerAnchor();
    let bar = document.getElementById(BAR_ID);
    if (!anchor) {
      if (bar) bar.remove();
      closeAllPopovers();
      return null;
    }
    if (!bar) {
      bar = el("div", "");
      bar.id = BAR_ID;
    }
    bar.classList.remove("mrm-floating");
    const kids = childEls(anchor.container);
    const barIdx = kids.indexOf(bar);
    const afterIdx = anchor.afterNode ? kids.indexOf(anchor.afterNode) : -1;
    const alreadyPlaced = bar.parentElement === anchor.container && (afterIdx >= 0 ? barIdx === afterIdx + 1 : true);
    if (!alreadyPlaced) {
      const refNode = afterIdx >= 0 ? (kids[afterIdx + 1] || null) : null;
      anchor.container.insertBefore(bar, refNode);
    }
    return bar;
  }

  function updateExtButtonVisual(btn, state) {
    let dot = btn.querySelector ? btn.querySelector(".mrm-dot") : null;
    let labelSpan = btn.querySelector ? btn.querySelector(".mrm-chip-text") : null;
    let chev = btn.querySelector ? btn.querySelector(".mrm-chevron") : null;
    if (!dot || !labelSpan || !chev) {
      clearChildren(btn);
      dot = el("span", "mrm-dot", "");
      labelSpan = el("span", "mrm-chip-text", "");
      chev = createChevronSvg();
      btn.appendChild(dot);
      btn.appendChild(labelSpan);
      btn.appendChild(chev);
    }
    const info = resolveExtChipInfo(state);
    dot.className = "mrm-dot" + (info.active ? " is-on" : "");
    labelSpan.textContent = info.label;
    btn.title = info.active ? "外脑子代理已启用: " + info.label : "外脑子代理（当前纯原生）";
    btn.classList.toggle("mrm-active", info.active);
    btn.classList.toggle("is-open", extPopOpen);
  }

  function updateQueueButtonVisual(btn, state) {
    let labelSpan = btn.querySelector ? btn.querySelector(".mrm-q-label") : null;
    let badge = btn.querySelector ? btn.querySelector(".mrm-q-badge") : null;
    if (!labelSpan) {
      clearChildren(btn);
      btn.appendChild(createQueueSvg());
      labelSpan = el("span", "mrm-q-label", "队列");
      btn.appendChild(labelSpan);
      badge = el("span", "mrm-q-badge", "");
      btn.appendChild(badge);
    }
    const count = Number(state.pendingQueueCount || 0);
    if (badge) {
      badge.textContent = count > 0 ? String(count) : "";
      badge.style.display = count > 0 ? "inline-flex" : "none";
    }
    btn.title = count > 0 ? "向 Gemini Web 快捷派单（" + count + " 个待处理）" : "向 Gemini Web 快捷派单";
  }

  function cacheSessionEntry(convId, liveSession) {
    if (!convId) return;
    if (sessionCache.has(convId)) sessionCache.delete(convId);
    sessionCache.set(convId, liveSession || null);
    if (sessionCache.size > 24) {
      const oldest = sessionCache.keys().next().value;
      if (oldest) sessionCache.delete(oldest);
    }
  }

  function repaintContextUi() {
    if (!currentState) return;
    const ctxBtn = document.getElementById(CTX_BTN_ID);
    if (ctxBtn) updateQuotaChipVisual(ctxBtn, currentState);
    if (ctxPopOpen) {
      const pop = document.getElementById(CTX_POP_ID);
      if (pop) {
        renderCtxPopoverContents(pop, currentState);
        if (ctxBtn) positionPopover(pop, ctxBtn);
      }
    }
  }

  async function fetchLiveSession(convId, showLoadingIfCold) {
    if (!currentState || !convId) {
      liveLoading = false;
      if (currentState) currentState.liveSession = null;
      repaintContextUi();
      return;
    }
    const seq = ++liveFetchSeq;
    const hasCached = sessionCache.has(convId);
    if (showLoadingIfCold && !hasCached) {
      currentState.liveSession = null;
      liveLoading = true;
      repaintContextUi();
    }
    try {
      const url = "http://127.0.0.1:" + currentState.adminPort + "/api/companion/live-session?conversationId=" + encodeURIComponent(convId);
      const headers = {};
      if (currentState.companionToken) {
        headers["X-Companion-Token"] = currentState.companionToken;
      }
      const resp = await fetch(url, { method: "GET", headers, cache: "no-store" });
      const out = await resp.json();
      if (seq !== liveFetchSeq || convId !== activeConvId) return;
      liveLoading = false;
      if (out && out.ok) {
        const live = out.liveSession || null;
        cacheSessionEntry(convId, live);
        if (currentState) {
          currentState.liveSession = live;
          currentState.requestedConversationId = convId;
        }
      }
      repaintContextUi();
    } catch {
      if (seq !== liveFetchSeq || convId !== activeConvId) return;
      liveLoading = false;
      repaintContextUi();
    }
  }

  function handleRouteMaybeChanged() {
    const href = currentHref();
    if (href === lastSeenHref) return;
    lastSeenHref = href;
    const nextConvId = extractConvId(href);
    if (nextConvId === activeConvId) return;
    activeConvId = nextConvId;
    liveFetchSeq++;
    if (!currentState) return;

    if (!nextConvId) {
      liveLoading = false;
      currentState.liveSession = null;
      currentState.requestedConversationId = "";
      repaintContextUi();
      return;
    }
    if (sessionCache.has(nextConvId)) {
      currentState.liveSession = sessionCache.get(nextConvId) || null;
      currentState.requestedConversationId = nextConvId;
      liveLoading = false;
      repaintContextUi();
      void fetchLiveSession(nextConvId, false);
      return;
    }
    void fetchLiveSession(nextConvId, true);
  }

  function ensureRouteWatchers() {
    const hist = typeof history !== "undefined" ? history : window.history;
    if (hist && !hookedHistory && typeof hist.pushState === "function") {
      hookedHistory = hist;
      origPushState = hist.pushState;
      origReplaceState = hist.replaceState;
      hist.pushState = function () {
        const ret = origPushState.apply(this, arguments);
        handleRouteMaybeChanged();
        return ret;
      };
      if (typeof origReplaceState === "function") {
        hist.replaceState = function () {
          const ret = origReplaceState.apply(this, arguments);
          handleRouteMaybeChanged();
          return ret;
        };
      }
    }
    if (!popstateListener && typeof window.addEventListener === "function") {
      popstateListener = () => handleRouteMaybeChanged();
      window.addEventListener("popstate", popstateListener);
    }
    if (!hashchangeListener && typeof window.addEventListener === "function") {
      hashchangeListener = () => handleRouteMaybeChanged();
      window.addEventListener("hashchange", hashchangeListener);
    }
    if (!routePollTimer) {
      routePollTimer = setInterval(handleRouteMaybeChanged, 250);
    }
    if (!liveRefreshTimer) {
      liveRefreshTimer = setInterval(() => {
        if (typeof document !== "undefined" && Boolean(document.hidden)) return;
        if (!currentState || !activeConvId) return;
        const enabled = new Set(currentState.enabledIds || []);
        if (!enabled.has("ag-quota-ring")) return;
        void fetchLiveSession(activeConvId, false);
      }, 2500);
    }
  }

  function syncControls(state) {
    ensureStyles();
    ensureGlobalListeners();
    ensureRouteWatchers();
    const enabled = new Set(state.enabledIds || []);

    const compactEnabled = enabled.has("ag-i18n-compact");
    document.documentElement.classList.toggle("mrm-compact-mode", compactEnabled);
    if (!compactEnabled && window.__agyLocalization && typeof window.__agyLocalization.dispose === "function") {
      try { window.__agyLocalization.dispose(); } catch {}
      window.__agyLocalization = null;
    }

    const showBar =
      enabled.has("ag-quota-ring") ||
      enabled.has("ag-external-models") ||
      enabled.has("ag-sidebar-dispatch");

    if (!showBar) {
      const existingBar = document.getElementById(BAR_ID);
      if (existingBar) existingBar.remove();
      closeAllPopovers();
      return;
    }

    const bar = ensureBarAttached();
    if (!bar) return;

    // 1. Context & Speed Ring Chip
    let ctxBtn = document.getElementById(CTX_BTN_ID);
    if (enabled.has("ag-quota-ring")) {
      if (!ctxBtn) {
        ctxBtn = el("button", "mrm-chip", "");
        ctxBtn.id = CTX_BTN_ID;
        ctxBtn.type = "button";
        ctxBtn.addEventListener("click", (ev) => {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          const nextOpen = !ctxPopOpen;
          closeAllPopovers();
          ctxPopOpen = nextOpen;
          ctxBtn.classList.toggle("is-open", ctxPopOpen);
          const pop = ensurePopover(CTX_POP_ID);
          if (ctxPopOpen && currentState) {
            renderCtxPopoverContents(pop, currentState);
            pop.classList.add("is-open");
            positionPopover(pop, ctxBtn);
          }
        });
        bar.appendChild(ctxBtn);
      }
      updateQuotaChipVisual(ctxBtn, state);
      if (ctxPopOpen) {
        const pop = document.getElementById(CTX_POP_ID);
        if (pop) {
          renderCtxPopoverContents(pop, state);
          positionPopover(pop, ctxBtn);
        }
      }
    } else if (ctxBtn) {
      ctxBtn.remove();
    }

    // 2. External Subagent Chip
    let extBtn = document.getElementById(EXT_BTN_ID);
    if (enabled.has("ag-external-models")) {
      if (!extBtn) {
        extBtn = el("button", "mrm-chip", "");
        extBtn.id = EXT_BTN_ID;
        extBtn.type = "button";
        extBtn.addEventListener("click", (ev) => {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          const nextOpen = !extPopOpen;
          closeAllPopovers();
          extPopOpen = nextOpen;
          extBtn.classList.toggle("is-open", extPopOpen);
          const pop = ensurePopover(EXT_POP_ID);
          if (extPopOpen && currentState) {
            renderExtPopoverContents(pop, currentState);
            pop.classList.add("is-open");
            positionPopover(pop, extBtn);
          }
        });
        bar.appendChild(extBtn);
      }
      updateExtButtonVisual(extBtn, state);
      if (extPopOpen) {
        const pop = document.getElementById(EXT_POP_ID);
        if (pop) positionPopover(pop, extBtn);
      }
    } else if (extBtn) {
      extBtn.remove();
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
      updateQueueButtonVisual(qBtn, state);
    } else if (qBtn) {
      qBtn.remove();
    }

    // Keep exact Apple hierarchy order regardless of toggle sequence: ctx -> ext -> queue
    const desiredOrder = [ctxBtn, extBtn, qBtn].filter((n) => n && n.parentElement === bar);
    for (let idx = 0; idx < desiredOrder.length; idx++) {
      const node = desiredOrder[idx];
      const currentAt = childEls(bar)[idx] || null;
      if (node !== currentAt) {
        bar.insertBefore(node, currentAt);
      }
    }
  }

  function startObserver() {
    if (observer || !document.body || typeof MutationObserver !== "function") return;
    observer = new MutationObserver(() => {
      if (!currentState) return;
      if (observerTimer) clearTimeout(observerTimer);
      observerTimer = setTimeout(() => {
        const existing = document.getElementById(BAR_ID);
        const enabled = new Set(currentState.enabledIds || []);
        const needsBar =
          enabled.has("ag-quota-ring") ||
          enabled.has("ag-external-models") ||
          enabled.has("ag-sidebar-dispatch");
        const anchor = needsBar ? findComposerAnchor() : null;
        if (needsBar && anchor && (!existing || existing.parentElement !== anchor.container)) {
          syncControls(currentState);
        } else if ((!needsBar || !anchor) && existing && existing.isConnected) {
          existing.remove();
          closeAllPopovers();
        }
      }, 150);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  window.__mrmCompanion = {
    version: TARGET_VERSION,
    update(nextState) {
      const href = currentHref();
      lastSeenHref = href;
      const curUrlConvId = extractConvId(href);
      activeConvId = curUrlConvId;
      const pushedConvId = typeof nextState?.requestedConversationId === "string"
        ? nextState.requestedConversationId
        : "";
      const isStaleSessionPush = Boolean(
        currentState &&
        typeof nextState?.requestedConversationId === "string" &&
        pushedConvId !== curUrlConvId
      );

      if (isStaleSessionPush) {
        const preservedLive = curUrlConvId
          ? (sessionCache.has(curUrlConvId) ? sessionCache.get(curUrlConvId) : currentState.liveSession)
          : null;
        currentState = {
          ...nextState,
          requestedConversationId: curUrlConvId,
          liveSession: preservedLive || null,
        };
        if (curUrlConvId) {
          void fetchLiveSession(curUrlConvId, false);
        }
      } else {
        liveLoading = false;
        currentState = nextState;
        if (curUrlConvId && pushedConvId === curUrlConvId) {
          cacheSessionEntry(curUrlConvId, nextState.liveSession || null);
        } else if (!curUrlConvId && !nextState?.liveSession) {
          currentState.liveSession = null;
        }
      }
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
      if (routePollTimer) {
        clearInterval(routePollTimer);
        routePollTimer = null;
      }
      if (liveRefreshTimer) {
        clearInterval(liveRefreshTimer);
        liveRefreshTimer = null;
      }
      if (hookedHistory) {
        if (origPushState) hookedHistory.pushState = origPushState;
        if (origReplaceState) hookedHistory.replaceState = origReplaceState;
        hookedHistory = null;
        origPushState = null;
        origReplaceState = null;
      }
      if (popstateListener && typeof window.removeEventListener === "function") {
        window.removeEventListener("popstate", popstateListener);
        popstateListener = null;
      }
      if (hashchangeListener && typeof window.removeEventListener === "function") {
        window.removeEventListener("hashchange", hashchangeListener);
        hashchangeListener = null;
      }
      if (docPointerListener && typeof document.removeEventListener === "function") {
        document.removeEventListener("pointerdown", docPointerListener, true);
        docPointerListener = null;
      }
      if (docKeyListener && typeof document.removeEventListener === "function") {
        document.removeEventListener("keydown", docKeyListener, true);
        docKeyListener = null;
      }
      if (winResizeListener && typeof window.removeEventListener === "function") {
        window.removeEventListener("resize", winResizeListener);
        winResizeListener = null;
      }
      sessionCache.clear();
      liveFetchSeq++;
      liveLoading = false;
      extPopOpen = false;
      ctxPopOpen = false;
      for (const id of [BAR_ID, EXT_POP_ID, CTX_POP_ID, TOAST_ID, STYLE_ID, ...LEGACY_STYLE_IDS]) {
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
          activeConvId = extractConversationIdFromUrl(rawHref);
        }
      } catch {
        // ignore URL inspection errors
      }

      const payload = buildCompanionStatePayload(adminPort, effectiveToken, activeConvId, false);
      const wantI18n = payload.enabledIds.includes("ag-i18n-compact");

      const probe = await evaluateOnCdpPage(
        target.webSocketDebuggerUrl,
        `({ mounted: Boolean(window.__mrmCompanion && window.__mrmCompanion.version === ${COMPANION_RUNTIME_VERSION}), hasI18n: Boolean(window.__agyLocalization) })`,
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
