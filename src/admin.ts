import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import express, { Express, NextFunction, Request, Response } from "express";
import {
  getActiveAdminPort,
  getDataDir,
  loadPolicy,
  loadTunnelConfig,
  PROJECT_ROOT,
  readAudit,
  saveTunnelConfig,
  updatePolicy,
} from "./config.js";
import { OAuthStore } from "./oauth.js";
import { runHelper } from "./tools/macos.js";
import {
  addWorkspaceChatFromAdmin,
  addWorkspaceFromAdmin,
  listWorkspacesForAdmin,
  removeWorkspaceChatFromAdmin,
  removeWorkspaceFromAdmin,
} from "./tools/projects.js";
import { completeQueueTaskLocal, dismissQueueTask, listQueueTasks, submitQueueTask } from "./tools/queue.js";
import {
  exportTaskToDriveInbox,
  getDriveBridgeStatus,
  saveDriveBridgeConfig,
  syncDriveOutboxIfNeeded,
} from "./queue-drive.js";
import {
  getEffectiveNotifyParams,
  loadQueueNotifyConfig,
  notifyQueueTaskSubmitted,
  recordQueueNotifyTestResult,
  saveQueueNotifyConfig,
  sendSmtpTrigger,
} from "./queue-notify.js";
import {
  bindOrGetSessionDispatcher,
  generateInstantClaimPrompt,
  getDispatchOverview,
  recordGlobalDispatchSubmitted,
  rotateGlobalDispatcher,
  rotateSessionDispatcher,
  setDispatchMode,
} from "./session-dispatch.js";
import {
  getAntigravityDataDir,
  getAntigravityTelemetryOverview,
  searchAntigravityTranscripts,
} from "./antigravity-telemetry.js";
import { readLiveSessionFromSqlite } from "./antigravity-sqlite.js";
import { listCompanionExtensions, toggleCompanionExtension } from "./extensions-registry.js";
import {
  getInjectorStatus,
  launchAntigravityWithDebugPort,
  syncInjectedPlugins,
} from "./antigravity-injector.js";
import {
  deleteExternalProvider,
  ExternalProviderKind,
  getExternalModelsPublicState,
  syncExternalProviderModels,
  updateExternalRouting,
  upsertExternalProvider,
} from "./external-models.js";
import {
  getCompanionPluginStatus,
  installCompanionPlugin,
  uninstallCompanionPlugin,
} from "./plugin-installer.js";
import { ApprovalMode, AuditEntry, ServerConfig, ToolGroup } from "./types.js";

const execFileAsync = promisify(execFile);

const LAUNCH_AGENTS_DIR = path.join(os.homedir(), "Library", "LaunchAgents");
const SERVER_PLIST = path.join(LAUNCH_AGENTS_DIR, "com.mac-remote-mcp.server.plist");
const NGROK_PLIST = path.join(LAUNCH_AGENTS_DIR, "com.mac-remote-mcp.ngrok.plist");

function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[::1]")) {
    const rest = trimmed.slice(5);
    return rest === "" || /^:\d+$/.test(rest);
  }
  const hostname = trimmed.split(":")[0];
  return hostname === "127.0.0.1" || hostname === "localhost";
}

function isLoopbackOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  try {
    const u = new URL(originHeader);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

function findBinary(candidates: string[]): string | null {
  for (const bin of candidates) {
    if (bin.includes("/") && fs.existsSync(bin)) return bin;
  }
  return null;
}

function hasNgrokTokenConfigured(): boolean {
  const paths = [
    path.join(os.homedir(), "Library", "Application Support", "ngrok", "ngrok.yml"),
    path.join(os.homedir(), ".config", "ngrok", "ngrok.yml"),
    path.join(os.homedir(), ".ngrok2", "ngrok.yml"),
  ];
  for (const p of paths) {
    try {
      if (fs.existsSync(p) && fs.readFileSync(p, "utf8").includes("authtoken:")) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

async function restartNgrokLaunchAgent(domain: string, mcpPort: number): Promise<void> {
  const ngrokBin =
    findBinary(["/opt/homebrew/bin/ngrok", "/usr/local/bin/ngrok"]) || "ngrok";
  const dataDir = getDataDir();
  fs.mkdirSync(LAUNCH_AGENTS_DIR, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.mac-remote-mcp.ngrok</string>
  <key>ProgramArguments</key>
  <array>
    <string>${ngrokBin}</string>
    <string>http</string>
    <string>--url=https://${domain}</string>
    <string>http://127.0.0.1:${mcpPort}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${PROJECT_ROOT}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${path.join(dataDir, "ngrok.log")}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(dataDir, "ngrok.log")}</string>
</dict>
</plist>
`;
  fs.writeFileSync(NGROK_PLIST, plistContent, "utf8");
  const uid = process.getuid ? process.getuid() : 501;
  await execFileAsync("/bin/launchctl", ["bootout", `gui/${uid}`, NGROK_PLIST]).catch(() => {});
  await execFileAsync("/bin/launchctl", ["bootstrap", `gui/${uid}`, NGROK_PLIST]);
}

const COMPANION_SCOPED_PATHS = new Set([
  "/api/companion/live-session",
  "/api/external-models",
  "/api/external-models/routing",
  "/api/dispatch/quick-open",
]);

function timingSafeTokenEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

function isAntigravityOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    const u = new URL(originHeader);
    if (u.protocol === "app:" || u.protocol === "vscode-file:") return true;
    if (u.protocol === "https:") {
      return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
    }
    return false;
  } catch {
    return false;
  }
}

export function createAdminApp(
  config: ServerConfig,
  store: OAuthStore,
  tokens?: { adminToken?: string; companionToken?: string }
): Express {
  const adminToken = tokens?.adminToken || crypto.randomBytes(32).toString("hex");
  const companionToken = tokens?.companionToken || crypto.randomBytes(24).toString("hex");

  const app = express();
  app.use(express.json({ limit: "256kb" }));

  // Loopback-only Host + Origin + Local Token guard (zero open CORS for arbitrary localhost ports)
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isLoopbackHost(req.get("host"))) {
      res.status(403).json({ error: "Forbidden: invalid Host header for local admin console" });
      return;
    }
    const origin = req.get("origin");
    const isCompanionPath = COMPANION_SCOPED_PATHS.has(req.path);

    if (isCompanionPath && origin && isAntigravityOrigin(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, X-Companion-Token, X-Admin-Token, Authorization"
      );
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      const originAllowed = isCompanionPath
        ? !origin || isAntigravityOrigin(origin) || isLoopbackOrigin(origin)
        : isLoopbackOrigin(origin);
      const referer = req.get("referer");
      const refererAllowed = isCompanionPath
        ? !referer || isAntigravityOrigin(referer) || isLoopbackOrigin(referer)
        : isLoopbackOrigin(referer);
      if (!originAllowed || !refererAllowed) {
        res.status(403).json({ error: "Forbidden: cross-origin admin mutation blocked" });
        return;
      }
    }

    if (req.path.startsWith("/api/") && req.path !== "/api/health") {
      const authHeader = req.get("authorization") || "";
      const bearer = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : "";
      const xAdminToken = (req.get("x-admin-token") || bearer).trim();
      const xCompanionToken = (req.get("x-companion-token") || "").trim();

      const validAdmin = timingSafeTokenEqual(xAdminToken, adminToken);
      const validCompanion = isCompanionPath && timingSafeTokenEqual(xCompanionToken, companionToken);

      if (!validAdmin && !validCompanion) {
        res.status(401).json({
          ok: false,
          error: "Unauthorized: missing or invalid local admin token",
        });
        return;
      }
    }

    next();
  });

  app.get("/api/health", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, service: "mac-remote-mcp-admin" });
  });

  let cachedPerms: { accessibility: boolean; screenRecording: boolean; error?: string } = {
    accessibility: false,
    screenRecording: false,
  };
  let cachedPermsAt = 0;

  app.get("/api/state", async (_req: Request, res: Response) => {
    const nowPerm = Date.now();
    if (nowPerm - cachedPermsAt > 15_000 || (!cachedPerms.accessibility || !cachedPerms.screenRecording)) {
      if (nowPerm - cachedPermsAt > 4_000) {
        cachedPermsAt = nowPerm;
        cachedPerms = (await runHelper(["check-permissions"]).catch((e) => ({
          accessibility: false,
          screenRecording: false,
          error: e instanceof Error ? e.message : String(e),
        }))) as { accessibility: boolean; screenRecording: boolean; error?: string };
      }
    }
    const permissions = cachedPerms;
    const tunnel = loadTunnelConfig();
    const companionPlugin = getCompanionPluginStatus();

    const auditAll = readAudit(500);
    const nowMs = Date.now();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayMs = todayStart.getTime();
    const weekMs = nowMs - 7 * 24 * 3600 * 1000;

    let todayTokens = 0;
    let weekTokens = 0;
    let todayCalls = 0;
    let weekCalls = 0;
    const toolMap = new Map<string, { tokens: number; calls: number }>();

    for (const entry of auditAll) {
      const t = Date.parse(entry.ts);
      if (!Number.isFinite(t) || t < weekMs) continue;
      const est = entry.estimatedTokens ?? Math.max(1, Math.ceil((entry.summary || "").length * 0.4));
      weekTokens += est;
      weekCalls += 1;
      if (t >= todayMs) {
        todayTokens += est;
        todayCalls += 1;
      }
      const prev = toolMap.get(entry.tool) || { tokens: 0, calls: 0 };
      toolMap.set(entry.tool, { tokens: prev.tokens + est, calls: prev.calls + 1 });
    }

    const topTools = Array.from(toolMap.entries())
      .map(([tool, v]) => ({ tool, tokens: v.tokens, calls: v.calls }))
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 5);

    res.json({
      policy: loadPolicy(),
      oauth: store.getStats(),
      credentials: {
        ownerPassphrase: config.ownerPassphrase,
        staticClientId: config.staticClientId,
        staticClientSecret: config.staticClientSecret,
      },
      tunnel: tunnel
        ? {
            ...tunnel,
            mcpUrl: tunnel.domain ? `https://${tunnel.domain}/mcp` : "",
            healthUrl: tunnel.domain ? `https://${tunnel.domain}/health` : "",
          }
        : null,
      environment: {
        hasNgrok: Boolean(findBinary(["/opt/homebrew/bin/ngrok", "/usr/local/bin/ngrok"])),
        hasNgrokToken: hasNgrokTokenConfigured(),
        hasCloudflared: Boolean(
          findBinary(["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"])
        ),
        hasTailscale: Boolean(
          findBinary([
            "/opt/homebrew/bin/tailscale",
            "/usr/local/bin/tailscale",
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
          ])
        ),
        autostartEnabled: fs.existsSync(SERVER_PLIST),
        ngrokAgentRunning: fs.existsSync(NGROK_PLIST),
        antigravitySkillInstalled: fs.existsSync(
          path.join(os.homedir(), ".gemini", "antigravity", "skills", "gemini-web-delegate", "SKILL.md")
        ),
        companionPluginInstalled: companionPlugin.installed,
      },
      ports: {
        mcpPort: config.mcpPort,
        adminPort: config.adminPort,
      },
      permissions,
      projects: listWorkspacesForAdmin(),
      queue: (() => {
        const tasks = listQueueTasks(20);
        const synced = syncDriveOutboxIfNeeded(tasks, (taskId, summary, resultMarkdown) => {
          completeQueueTaskLocal({ taskId, summary, resultMarkdown, mirrorToDrive: false });
        });
        return synced > 0 ? listQueueTasks(20) : tasks;
      })(),
      driveBridge: getDriveBridgeStatus(),
      dispatch: getDispatchOverview(),
      extensions: listCompanionExtensions(),
      injector: getInjectorStatus(),
      companionPlugin,
      externalModels: getExternalModelsPublicState(),
      queueNotify: (() => {
        const n = loadQueueNotifyConfig();
        const eff = getEffectiveNotifyParams(n);
        return {
          enabled: n.enabled,
          gmailUser: eff.senderEmail,
          hasAppPassword: Boolean(eff.senderPassword),
          senderEmail: eff.senderEmail,
          recipientEmail: n.recipientEmail,
          detectedRecipientEmail: eff.detectedRecipientEmail,
          effectiveRecipientEmail: eff.recipientEmail,
          smtpHost: n.smtpHost,
          smtpPort: n.smtpPort,
          inferredHost: eff.inferredHost,
          inferredProvider: eff.inferredProvider,
          subjectTag: n.subjectTag,
          lastTestStatus: n.lastTestStatus,
          lastTestAt: n.lastTestAt,
          lastTestMessage: n.lastTestMessage,
        };
      })(),
      usage: {
        source: "local_estimate",
        todayTokens,
        weekTokens,
        todayCalls,
        weekCalls,
        topTools,
      },
      audit: auditAll.slice(0, 100),
    });
  });

  app.post("/api/policy", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const patch: Parameters<typeof updatePolicy>[0] = {};

    if (body.approvalMode !== undefined) {
      if (
        body.approvalMode !== "strict" &&
        body.approvalMode !== "auto" &&
        body.approvalMode !== "turbo"
      ) {
        res.status(400).json({ error: "approvalMode must be 'strict', 'auto', or 'turbo'" });
        return;
      }
      patch.approvalMode = body.approvalMode as ApprovalMode;
    }
    if (typeof body.paused === "boolean") patch.paused = body.paused;
    if (Array.isArray(body.allowedRoots)) {
      patch.allowedRoots = body.allowedRoots.map((v) => String(v).trim()).filter(Boolean);
    }
    if (typeof body.protectSensitivePaths === "boolean") {
      patch.protectSensitivePaths = body.protectSensitivePaths;
    }
    if (typeof body.blockCatastrophicCommands === "boolean") {
      patch.blockCatastrophicCommands = body.blockCatastrophicCommands;
    }
    if (typeof body.dialogTimeoutSeconds === "number") {
      patch.dialogTimeoutSeconds = body.dialogTimeoutSeconds;
    }
    if (Array.isArray(body.disabledToolGroups)) {
      patch.disabledToolGroups = body.disabledToolGroups.map((v) => String(v).trim()) as ToolGroup[];
    }
    if (typeof body.tempMediaEnabled === "boolean") {
      patch.tempMediaEnabled = body.tempMediaEnabled;
    }
    if (typeof body.tempMediaTtlSeconds === "number") {
      patch.tempMediaTtlSeconds = body.tempMediaTtlSeconds;
    }
    if (typeof body.tempMediaMaxItems === "number") {
      patch.tempMediaMaxItems = body.tempMediaMaxItems;
    }

    const updated = updatePolicy(patch);
    res.json({ ok: true, policy: updated });
  });

  app.post("/api/tokens/revoke-all", (_req: Request, res: Response) => {
    const revokedCount = store.revokeAllTokens();
    res.json({ ok: true, revokedCount, oauth: store.getStats() });
  });

  app.post("/api/open-settings", async (req: Request, res: Response) => {
    const pane = String((req.body as Record<string, unknown>)?.pane || "");
    const targetUrl =
      pane === "accessibility"
        ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        : pane === "screenRecording"
          ? "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
          : "";
    if (!targetUrl) {
      res.status(400).json({ error: "pane must be 'accessibility' or 'screenRecording'" });
      return;
    }
    try {
      await execFileAsync("/usr/bin/open", [targetUrl], { timeout: 5000 });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/open-url", async (req: Request, res: Response) => {
    const raw = String((req.body as Record<string, unknown>)?.url || "").trim();
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" && u.protocol !== "http:") {
        res.status(400).json({ error: "Only http/https URLs are allowed" });
        return;
      }
      await execFileAsync("/usr/bin/open", [u.toString()], { timeout: 5000 });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/tunnel/config", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const provider =
      body.provider === "cloudflared" || body.provider === "tailscale" ? body.provider : "ngrok";
    let domain = typeof body.domain === "string"
      ? body.domain
          .trim()
          .replace(/^https?:\/\//i, "")
          .replace(/\/.*$/, "")
          .replace(/\.$/, "")
          .replace(/\s+/g, "")
      : "";
    const token = typeof body.token === "string" ? body.token.trim() : "";
    const autoStart = body.autoStart !== false;
    const forceRestart = body.forceRestart === true;
    const prevTunnel = loadTunnelConfig();

    try {
      if (provider === "ngrok") {
        if (!domain) {
          res.status(400).json({ error: "请填写有效的 ngrok 固定域名（例如 xxx.ngrok-free.app）" });
          return;
        }
        const ngrokBin =
          findBinary(["/opt/homebrew/bin/ngrok", "/usr/local/bin/ngrok"]) || "ngrok";
        if (token) {
          await execFileAsync(ngrokBin, ["config", "add-authtoken", token], { timeout: 10000 });
        }
        const saved = saveTunnelConfig(domain, "ngrok");
        let agentStarted = false;
        let skippedRestart = false;
        if (autoStart) {
          const sameConfig =
            !forceRestart &&
            !token &&
            prevTunnel?.provider === "ngrok" &&
            prevTunnel.domain === saved.domain;
          if (sameConfig) {
            try {
              const probe = await fetch(`https://${saved.domain}/health`, {
                headers: { "ngrok-skip-browser-warning": "1" },
                signal: AbortSignal.timeout(3000),
              });
              if (probe.ok) {
                agentStarted = true;
                skippedRestart = true;
              }
            } catch {
              // Tunnel not reachable, proceed to restart
            }
          }
          if (!skippedRestart) {
            try {
              await restartNgrokLaunchAgent(saved.domain, config.mcpPort);
              agentStarted = true;
            } catch {
              agentStarted = false;
            }
          }
        }
        res.json({
          ok: true,
          agentStarted,
          skippedRestart,
          tunnel: {
            ...saved,
            mcpUrl: `https://${saved.domain}/mcp`,
            healthUrl: `https://${saved.domain}/health`,
          },
        });
        return;
      }

      if (provider === "tailscale") {
        const tsBin =
          findBinary([
            "/opt/homebrew/bin/tailscale",
            "/usr/local/bin/tailscale",
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
          ]) || "tailscale";
        if (!domain) {
          const { stdout } = await execFileAsync(tsBin, ["status", "--json"], { timeout: 8000 });
          const parsed = JSON.parse(stdout) as { Self?: { DNSName?: string } };
          domain = (parsed.Self?.DNSName || "").replace(/\.$/, "");
        }
        if (!domain) {
          res.status(400).json({ error: "未检测到 Tailscale 域名，请先登录 Tailscale 或手动填写 *.ts.net 域名" });
          return;
        }
        const saved = saveTunnelConfig(domain, "tailscale");
        let funnelStarted = false;
        if (autoStart) {
          try {
            await execFileAsync(tsBin, ["funnel", "--bg", String(config.mcpPort)], {
              timeout: 12000,
            });
            funnelStarted = true;
          } catch {
            funnelStarted = false;
          }
        }
        res.json({
          ok: true,
          agentStarted: funnelStarted,
          tunnel: {
            ...saved,
            mcpUrl: `https://${saved.domain}/mcp`,
            healthUrl: `https://${saved.domain}/health`,
          },
        });
        return;
      }

      // cloudflared
      const saved = saveTunnelConfig(domain, "cloudflared");
      res.json({
        ok: true,
        agentStarted: false,
        tunnel: {
          ...saved,
          mcpUrl: saved.domain ? `https://${saved.domain}/mcp` : "",
          healthUrl: saved.domain ? `https://${saved.domain}/health` : "",
        },
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/tunnel/test", async (_req: Request, res: Response) => {
    const tunnel = loadTunnelConfig();
    if (!tunnel?.domain) {
      res.status(400).json({ ok: false, reason: "尚未配置公网域名", error: "尚未配置公网域名" });
      return;
    }
    const start = Date.now();
    // 1. Check local MCP server first for accurate diagnostics
    try {
      const localResp = await fetch(`http://127.0.0.1:${config.mcpPort}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (!localResp.ok) {
        res.json({ ok: false, latencyMs: Date.now() - start, reason: "本地 MCP 服务异常" });
        return;
      }
    } catch {
      res.json({ ok: false, latencyMs: Date.now() - start, reason: "本地 MCP 服务未启动" });
      return;
    }

    // 2. Probe public tunnel URL
    try {
      const resp = await fetch(`https://${tunnel.domain}/health`, {
        headers: { "ngrok-skip-browser-warning": "1" },
        signal: AbortSignal.timeout(7000),
      });
      const latencyMs = Date.now() - start;
      if (resp.ok) {
        res.json({ ok: true, status: resp.status, latencyMs, url: `https://${tunnel.domain}/health` });
      } else {
        const reason =
          resp.status === 404 || resp.status === 502 || resp.status === 503
            ? `公网隧道未就绪（HTTP ${resp.status}）`
            : `公网返回 HTTP ${resp.status}`;
        res.json({ ok: false, status: resp.status, latencyMs, reason, url: `https://${tunnel.domain}/health` });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const reason = /timeout|abort/i.test(msg)
        ? "公网连接超时，请检查网络或重启通道"
        : "公网域名无法解析或不可达";
      res.json({
        ok: false,
        latencyMs: Date.now() - start,
        reason,
        error: msg,
      });
    }
  });

  app.post("/api/autostart", async (req: Request, res: Response) => {
    const enabled = Boolean((req.body as Record<string, unknown>)?.enabled);
    const uid = process.getuid ? process.getuid() : 501;
    try {
      if (enabled) {
        const nodeBin = process.execPath;
        const appWrapper = "/Applications/Mac Remote MCP.app/Contents/MacOS/MacRemoteMCP";
        const progArgsXml = fs.existsSync(appWrapper)
          ? `    <string>${appWrapper}</string>\n    <string>--server-only</string>`
          : `    <string>${nodeBin}</string>\n    <string>${path.join(PROJECT_ROOT, "dist", "index.js")}</string>`;
        const dataDir = getDataDir();
        fs.mkdirSync(LAUNCH_AGENTS_DIR, { recursive: true });
        fs.mkdirSync(dataDir, { recursive: true });
        const serverPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.mac-remote-mcp.server</string>
  <key>ProgramArguments</key>
  <array>
${progArgsXml}
  </array>
  <key>WorkingDirectory</key>
  <string>${PROJECT_ROOT}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>MCP_PORT</key>
    <string>${config.mcpPort}</string>
    <key>ADMIN_PORT</key>
    <string>${config.adminPort}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${path.join(dataDir, "server.log")}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(dataDir, "server.log")}</string>
</dict>
</plist>
`;
        fs.writeFileSync(SERVER_PLIST, serverPlist, "utf8");
        res.json({ ok: true, autostartEnabled: true });
      } else {
        for (const p of [SERVER_PLIST, NGROK_PLIST]) {
          if (fs.existsSync(p)) {
            await execFileAsync("/bin/launchctl", ["bootout", `gui/${uid}`, p]).catch(() => {});
            fs.rmSync(p, { force: true });
          }
        }
        res.json({ ok: true, autostartEnabled: false });
      }
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/audit", (req: Request, res: Response) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));
    res.json({ entries: readAudit(limit) });
  });

  app.get("/api/queue", (_req: Request, res: Response) => {
    const tasks = listQueueTasks(30);
    const synced = syncDriveOutboxIfNeeded(tasks, (taskId, summary, resultMarkdown) => {
      completeQueueTaskLocal({ taskId, summary, resultMarkdown, mirrorToDrive: false });
    });
    res.json({
      ok: true,
      tasks: synced > 0 ? listQueueTasks(30) : tasks,
      driveBridge: getDriveBridgeStatus(),
    });
  });

  app.post("/api/queue/drive-config", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawMode = typeof body.mode === "string" ? body.mode.trim() : undefined;
    if (rawMode !== undefined && rawMode !== "tunnel" && rawMode !== "drive" && rawMode !== "hybrid") {
      res.status(400).json({ ok: false, error: "mode must be 'tunnel', 'drive', or 'hybrid'" });
      return;
    }
    saveDriveBridgeConfig({
      ...(rawMode ? { mode: rawMode } : {}),
      ...(typeof body.driveRoot === "string" ? { driveRoot: body.driveRoot } : {}),
      ...(typeof body.folderName === "string" ? { folderName: body.folderName } : {}),
    });
    const status = getDriveBridgeStatus();
    res.json({ ok: true, driveBridge: status });
  });

  app.post("/api/queue/submit", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const title = String(body.title || "").trim();
    const prompt = String(body.prompt || "").trim();
    const project = typeof body.project === "string" ? body.project.trim() : undefined;
    const agSessionId = typeof body.agSessionId === "string" ? body.agSessionId.trim() : undefined;
    const source = typeof body.source === "string" ? body.source.trim() : "antigravity";
    const skipNotify = body.skipNotify === true;
    const rawSubTasks = Array.isArray(body.subTasks)
      ? body.subTasks
          .map((item) => {
            const obj = (item || {}) as Record<string, unknown>;
            const label = String(obj.label || obj.title || "").trim();
            if (!label) return null;
            return { label, status: "pending" as const };
          })
          .filter((v): v is { label: string; status: "pending" } => Boolean(v))
      : undefined;
    if (!prompt) {
      res.status(400).json({ ok: false, error: "prompt is required" });
      return;
    }
    const dispatcher = recordGlobalDispatchSubmitted();
    const task = submitQueueTask({
      title: title || prompt.slice(0, 40),
      prompt,
      project,
      agSessionId,
      source,
      subTasks: rawSubTasks,
    });
    const driveStatus = getDriveBridgeStatus();
    const driveRes = exportTaskToDriveInbox(task);
    let emailTriggered = false;
    let emailError: string | undefined;
    if (!skipNotify) {
      const notifyRes = await notifyQueueTaskSubmitted({
        id: task.id,
        title: task.title,
        project: task.project,
        driveMode: driveStatus.mode,
        driveFolderName: driveStatus.folderName,
      });
      emailTriggered = notifyRes.sent;
      emailError = notifyRes.error;
    }
    res.json({
      ok: true,
      task,
      ...(dispatcher ? { dispatcher } : {}),
      driveMode: driveStatus.mode,
      driveExported: driveRes.exported,
      ...(driveRes.filePath ? { driveFilePath: driveRes.filePath } : {}),
      ...(driveRes.error ? { driveError: driveRes.error } : {}),
      emailTriggered,
      ...(emailError ? { emailError } : {}),
      tasks: listQueueTasks(20),
    });
  });

  app.get("/api/dispatch", (_req: Request, res: Response) => {
    res.json({ ok: true, ...getDispatchOverview() });
  });

  app.post("/api/dispatch/mode", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawMode = String(body.mode || "").trim();
    if (rawMode !== "safe_semi_auto" && rawMode !== "experimental_auto") {
      res.status(400).json({ ok: false, error: "mode must be 'safe_semi_auto' or 'experimental_auto'" });
      return;
    }
    const result = setDispatchMode({
      mode: rawMode,
      riskAccepted: typeof body.riskAccepted === "boolean" ? body.riskAccepted : undefined,
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error, ...getDispatchOverview() });
      return;
    }
    res.json({ ok: true, ...getDispatchOverview() });
  });

  app.post("/api/dispatch/bind", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const agSessionId = String(body.agSessionId || "").trim();
    const label = typeof body.label === "string" ? body.label.trim() : undefined;
    if (!agSessionId) {
      res.status(400).json({ ok: false, error: "agSessionId is required" });
      return;
    }
    const bound = bindOrGetSessionDispatcher({ agSessionId, label });
    res.json({ ok: true, ...bound, overview: getDispatchOverview() });
  });

  app.post("/api/dispatch/global/rotate", (_req: Request, res: Response) => {
    const rotated = rotateGlobalDispatcher();
    res.json({ ...rotated, overview: getDispatchOverview() });
  });

  app.post("/api/dispatch/quick-claim", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const explicitTaskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
    const pending = listQueueTasks(20).find((t) => t.status === "pending");
    const taskId = explicitTaskId || pending?.id || "";
    const prompt = generateInstantClaimPrompt(taskId || undefined);
    const geminiUrl = "https://gemini.google.com/app";

    if (process.env.NODE_ENV !== "test") {
      try {
        await new Promise<void>((resolve, reject) => {
          const cp = spawn("/usr/bin/pbcopy");
          cp.on("error", reject);
          cp.on("close", () => resolve());
          cp.stdin.write(prompt);
          cp.stdin.end();
        });
        if (body.openBrowser !== false) {
          await execFileAsync("/usr/bin/open", [geminiUrl], { timeout: 6000 });
        }
      } catch {
        // non-fatal
      }
    }

    res.json({ ok: true, taskId: taskId || null, prompt, geminiUrl, copied: true });
  });

  app.post("/api/dispatch/rotate", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const agSessionId = String(body.agSessionId || "global").trim() || "global";
    const rotated = rotateSessionDispatcher(agSessionId);
    res.json({ ...rotated, overview: getDispatchOverview() });
  });

  app.get("/api/telemetry/overview", (_req: Request, res: Response) => {
    res.json({ ok: true, telemetry: getAntigravityTelemetryOverview() });
  });

  app.get("/api/telemetry/search", (req: Request, res: Response) => {
    const q = String(req.query.q || "").trim();
    const limit = Math.max(1, Math.min(40, Number(req.query.limit) || 20));
    res.json({ ok: true, query: q, hits: searchAntigravityTranscripts(q, limit) });
  });

  app.get("/api/extensions", (_req: Request, res: Response) => {
    res.json({ ok: true, extensions: listCompanionExtensions(), injector: getInjectorStatus() });
  });

  app.post("/api/extensions/toggle", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    const enabled = Boolean(body.enabled);
    const out = toggleCompanionExtension(id, enabled);
    if (!out.ok) {
      res.status(404).json(out);
      return;
    }
    const injector = process.env.NODE_ENV === "test"
      ? getInjectorStatus()
      : await syncInjectedPlugins(getActiveAdminPort() || config.adminPort, companionToken);
    res.json({ ...out, injector });
  });

  app.get("/api/extensions/injector/status", (_req: Request, res: Response) => {
    res.json({ ok: true, injector: getInjectorStatus() });
  });

  app.post("/api/extensions/injector/sync", async (_req: Request, res: Response) => {
    const injector = await syncInjectedPlugins(getActiveAdminPort() || config.adminPort, companionToken);
    res.json({ ok: injector.connected, injector });
  });

  app.post("/api/extensions/injector/launch-debug", async (_req: Request, res: Response) => {
    const result = await launchAntigravityWithDebugPort(getActiveAdminPort() || config.adminPort, 9222, companionToken);
    res.status(result.ok ? 200 : 500).json(result);
  });

  app.post("/api/dispatch/quick-open", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const action = String(body.action || "quick_claim").trim();
    const taskId = typeof body.taskId === "string" ? body.taskId.trim() : "";

    let prompt = "";
    let geminiUrl = "https://gemini.google.com/app";
    let routeKey = "global";

    if (action === "rotate" || action === "global_rotate") {
      const rot = rotateGlobalDispatcher();
      prompt = rot.wakeupPrompt;
      geminiUrl = rot.geminiUrl || geminiUrl;
      routeKey = rot.global.routeKey;
    } else if (action === "bind" || action === "global_setup") {
      const bound = bindOrGetSessionDispatcher({ agSessionId: "global", label: "全局邮件调度" });
      prompt = bound.wakeupPrompt;
      geminiUrl = bound.geminiUrl;
      routeKey = bound.record.routeKey;
    } else {
      const pending = listQueueTasks(20).find((t) => t.status === "pending");
      prompt = generateInstantClaimPrompt(taskId || pending?.id || undefined);
      routeKey = getDispatchOverview().global.routeKey;
    }

    if (process.env.NODE_ENV !== "test") {
      try {
        await new Promise<void>((resolve, reject) => {
          const cp = spawn("/usr/bin/pbcopy");
          cp.on("error", reject);
          cp.on("close", () => resolve());
          cp.stdin.write(prompt);
          cp.stdin.end();
        });
        await execFileAsync("/usr/bin/open", [geminiUrl], { timeout: 6000 });
      } catch {
        // non-fatal
      }
    }

    res.json({ ok: true, routeKey, geminiUrl, prompt, copied: true });
  });

  app.get("/api/companion/live-session", (req: Request, res: Response) => {
    const rawId = typeof req.query.conversationId === "string" ? req.query.conversationId.trim() : "";
    if (rawId && !/^[a-zA-Z0-9_-]{6,120}$/.test(rawId)) {
      res.status(400).json({ ok: false, error: "Invalid conversationId" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    const liveSession = rawId
      ? readLiveSessionFromSqlite(getAntigravityDataDir(), rawId, { allowFallbackLatest: false })
      : null;
    res.json({ ok: true, conversationId: rawId, liveSession });
  });

  app.get("/api/external-models", (_req: Request, res: Response) => {
    res.json({ ok: true, externalModels: getExternalModelsPublicState() });
  });

  app.post("/api/external-models/provider", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawKind = String(body.kind || "openai").trim();
    const kind: ExternalProviderKind =
      rawKind === "magpie" ||
      rawKind === "anthropic" ||
      rawKind === "gemini" ||
      rawKind === "codex_cli"
        ? rawKind
        : "openai";
    const rawModels = Array.isArray(body.models)
      ? body.models.map((v) => String(v).trim()).filter(Boolean)
      : typeof body.modelsText === "string"
        ? body.modelsText
            .split(/[\n,]+/)
            .map((v) => v.trim())
            .filter(Boolean)
        : undefined;

    const saved = upsertExternalProvider({
      id: typeof body.id === "string" ? body.id : undefined,
      name: String(body.name || ""),
      kind,
      baseUrl: String(body.baseUrl || ""),
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      enabled: typeof body.enabled === "boolean" ? body.enabled : true,
      models: rawModels,
    });
    if (!saved.ok || !saved.provider) {
      res.status(400).json(saved);
      return;
    }

    let syncResult: { ok: boolean; error?: string } | undefined;
    if (body.autoSync !== false && process.env.NODE_ENV !== "test") {
      syncResult = await syncExternalProviderModels(saved.provider.id);
    }
    if (process.env.NODE_ENV !== "test") {
      void syncInjectedPlugins(getActiveAdminPort() || config.adminPort, companionToken);
    }
    res.json({
      ok: true,
      provider: saved.provider,
      ...(syncResult ? { synced: syncResult.ok, syncError: syncResult.error } : {}),
      externalModels: getExternalModelsPublicState(),
    });
  });

  app.post("/api/external-models/provider/delete", (req: Request, res: Response) => {
    const id = String((req.body as Record<string, unknown>)?.id || "").trim();
    if (!id) {
      res.status(400).json({ ok: false, error: "id is required" });
      return;
    }
    const out = deleteExternalProvider(id);
    if (process.env.NODE_ENV !== "test") {
      void syncInjectedPlugins(getActiveAdminPort() || config.adminPort, companionToken);
    }
    res.json({ ok: out.ok, externalModels: out.state });
  });

  app.post("/api/external-models/provider/sync", async (req: Request, res: Response) => {
    const id = String((req.body as Record<string, unknown>)?.id || "").trim();
    if (!id) {
      res.status(400).json({ ok: false, error: "id is required" });
      return;
    }
    const out = await syncExternalProviderModels(id);
    if (process.env.NODE_ENV !== "test") {
      void syncInjectedPlugins(getActiveAdminPort() || config.adminPort, companionToken);
    }
    res.status(out.ok ? 200 : 500).json({
      ok: out.ok,
      models: out.models,
      ...(out.error ? { error: out.error } : {}),
      externalModels: out.state,
    });
  });

  app.post("/api/external-models/routing", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const state = updateExternalRouting({
      ...(typeof body.mode === "string"
        ? { mode: body.mode as "off" | "single" | "orchestrator" }
        : {}),
      ...(body.singleModel && typeof body.singleModel === "object"
        ? { singleModel: body.singleModel as { providerId: string; modelId: string } }
        : {}),
      ...(body.plannerModel && typeof body.plannerModel === "object"
        ? { plannerModel: body.plannerModel as { providerId: string; modelId: string } }
        : {}),
      ...(body.executorModel && typeof body.executorModel === "object"
        ? { executorModel: body.executorModel as { providerId: string; modelId: string } }
        : {}),
    });
    if (process.env.NODE_ENV !== "test") {
      void syncInjectedPlugins(getActiveAdminPort() || config.adminPort, companionToken);
    }
    res.json({ ok: true, externalModels: state });
  });

  app.post("/api/queue/notify-config", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const saved = saveQueueNotifyConfig({
      enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      senderEmail:
        typeof body.senderEmail === "string"
          ? body.senderEmail
          : typeof body.gmailUser === "string"
            ? body.gmailUser
            : undefined,
      senderPassword:
        typeof body.senderPassword === "string"
          ? body.senderPassword
          : typeof body.gmailAppPassword === "string"
            ? body.gmailAppPassword
            : undefined,
      recipientEmail: typeof body.recipientEmail === "string" ? body.recipientEmail : undefined,
      smtpHost: typeof body.smtpHost === "string" ? body.smtpHost : undefined,
      smtpPort: typeof body.smtpPort === "number" ? body.smtpPort : undefined,
      subjectTag: typeof body.subjectTag === "string" ? body.subjectTag : undefined,
    });
    const eff = getEffectiveNotifyParams(saved);
    res.json({
      ok: true,
      queueNotify: {
        enabled: saved.enabled,
        gmailUser: eff.senderEmail,
        hasAppPassword: Boolean(eff.senderPassword),
        senderEmail: eff.senderEmail,
        recipientEmail: saved.recipientEmail,
        detectedRecipientEmail: eff.detectedRecipientEmail,
        effectiveRecipientEmail: eff.recipientEmail,
        smtpHost: saved.smtpHost,
        smtpPort: saved.smtpPort,
        inferredHost: eff.inferredHost,
        inferredProvider: eff.inferredProvider,
        subjectTag: saved.subjectTag,
        lastTestStatus: saved.lastTestStatus,
        lastTestAt: saved.lastTestAt,
        lastTestMessage: saved.lastTestMessage,
      },
    });
  });

  app.post("/api/queue/notify-test", async (_req: Request, res: Response) => {
    const cfg = loadQueueNotifyConfig();
    const eff = getEffectiveNotifyParams(cfg);
    if (!eff.senderEmail || !eff.senderPassword) {
      res.status(400).json({ ok: false, error: "请先保存发件邮箱与 SMTP 授权码" });
      return;
    }
    try {
      await sendSmtpTrigger({
        senderEmail: eff.senderEmail,
        senderPassword: eff.senderPassword,
        recipientEmail: eff.recipientEmail,
        smtpHost: eff.smtpHost,
        smtpPort: eff.smtpPort,
        subject: `${cfg.subjectTag} 测试连通性`,
        body: "这是一封来自 Mac Remote MCP 的 SMTP 自动唤醒测试邮件。如果您在 Gemini 账号收件箱收到此邮件，说明自动唤醒链路已配置成功。",
      });
      const recorded = recordQueueNotifyTestResult(true, `${eff.senderEmail} → ${eff.recipientEmail}`);
      res.json({
        ok: true,
        lastTestStatus: recorded.lastTestStatus,
        lastTestAt: recorded.lastTestAt,
        lastTestMessage: recorded.lastTestMessage,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const recorded = recordQueueNotifyTestResult(false, errMsg);
      res.status(500).json({
        ok: false,
        error: errMsg,
        lastTestStatus: recorded.lastTestStatus,
        lastTestAt: recorded.lastTestAt,
        lastTestMessage: recorded.lastTestMessage,
      });
    }
  });

  app.post("/api/queue/notify-save-and-test", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const current = loadQueueNotifyConfig();
    const enabled = typeof body.enabled === "boolean" ? body.enabled : true;
    const rawSender =
      typeof body.senderEmail === "string"
        ? body.senderEmail.trim()
        : typeof body.gmailUser === "string"
          ? body.gmailUser.trim()
          : current.senderEmail;
    const rawPass =
      typeof body.senderPassword === "string"
        ? body.senderPassword.replace(/\s+/g, "")
        : typeof body.gmailAppPassword === "string"
          ? body.gmailAppPassword.replace(/\s+/g, "")
          : "";
    const rawRecipient =
      typeof body.recipientEmail === "string" ? body.recipientEmail.trim() : current.recipientEmail;
    const rawHost = typeof body.smtpHost === "string" ? body.smtpHost.trim() : current.smtpHost;
    const rawPort =
      typeof body.smtpPort === "number" && Number.isFinite(body.smtpPort) && body.smtpPort > 0
        ? Math.floor(body.smtpPort)
        : current.smtpPort || 465;
    const subjectTag =
      typeof body.subjectTag === "string" && body.subjectTag.trim()
        ? body.subjectTag.trim()
        : current.subjectTag || "[MCP-QUEUE]";

    const buildPayload = (saved: ReturnType<typeof saveQueueNotifyConfig>) => {
      const eff = getEffectiveNotifyParams(saved);
      return {
        enabled: saved.enabled,
        gmailUser: eff.senderEmail,
        hasAppPassword: Boolean(eff.senderPassword),
        senderEmail: eff.senderEmail,
        recipientEmail: saved.recipientEmail,
        detectedRecipientEmail: eff.detectedRecipientEmail,
        effectiveRecipientEmail: eff.recipientEmail,
        smtpHost: saved.smtpHost,
        smtpPort: saved.smtpPort,
        inferredHost: eff.inferredHost,
        inferredProvider: eff.inferredProvider,
        subjectTag: saved.subjectTag,
        lastTestStatus: saved.lastTestStatus,
        lastTestAt: saved.lastTestAt,
        lastTestMessage: saved.lastTestMessage,
      };
    };

    if (!enabled) {
      const saved = saveQueueNotifyConfig({
        enabled: false,
        senderEmail: rawSender,
        ...(rawPass ? { senderPassword: rawPass } : {}),
        recipientEmail: rawRecipient,
        smtpHost: rawHost,
        smtpPort: rawPort,
        subjectTag,
      });
      res.json({
        ok: true,
        saved: true,
        tested: false,
        queueNotify: buildPayload(saved),
      });
      return;
    }

    if (!rawSender || !rawSender.includes("@")) {
      res.status(400).json({ ok: false, error: "请填写有效的发件邮箱（如 name@qq.com / name@163.com / name@gmail.com）" });
      return;
    }
    const effectivePass = rawPass || current.senderPassword;
    if (!effectivePass) {
      res.status(400).json({ ok: false, error: "请填写发件邮箱的 SMTP 授权码或应用专用密码" });
      return;
    }

    const saved = saveQueueNotifyConfig({
      enabled: true,
      senderEmail: rawSender,
      senderPassword: effectivePass,
      recipientEmail: rawRecipient,
      smtpHost: rawHost,
      smtpPort: rawPort,
      subjectTag,
    });
    const eff = getEffectiveNotifyParams(saved);

    try {
      await sendSmtpTrigger({
        senderEmail: eff.senderEmail,
        senderPassword: eff.senderPassword,
        recipientEmail: eff.recipientEmail,
        smtpHost: eff.smtpHost,
        smtpPort: eff.smtpPort,
        subject: `${saved.subjectTag} 测试连通性`,
        body: `这是一封来自 Mac Remote MCP 的 SMTP 触发测试邮件（发件箱：${eff.senderEmail} → 接收箱：${eff.recipientEmail}）。配置已热加载生效，提交异步任务时将自动发送唤醒邮件。`,
      });
      const recorded = recordQueueNotifyTestResult(true, `${eff.senderEmail} → ${eff.recipientEmail}`);
      res.json({
        ok: true,
        saved: true,
        tested: true,
        queueNotify: buildPayload(recorded),
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const recorded = recordQueueNotifyTestResult(false, errMsg);
      res.status(500).json({
        ok: false,
        saved: true,
        tested: false,
        error: errMsg,
        queueNotify: buildPayload(recorded),
      });
    }
  });

  app.get("/api/plugin/status", (_req: Request, res: Response) => {
    res.json({ ok: true, plugin: getCompanionPluginStatus() });
  });

  app.post("/api/plugin/install", (_req: Request, res: Response) => {
    const out = installCompanionPlugin();
    res.status(out.ok ? 200 : 500).json(out);
  });

  app.post("/api/plugin/uninstall", (_req: Request, res: Response) => {
    const out = uninstallCompanionPlugin();
    res.status(out.ok ? 200 : 500).json(out);
  });

  app.post("/api/skills/install-antigravity", async (_req: Request, res: Response) => {
    const scriptPath = path.join(PROJECT_ROOT, "scripts", "install-antigravity-skill.sh");
    if (!fs.existsSync(scriptPath)) {
      res.status(404).json({ ok: false, installed: false, error: "未找到安装脚本 install-antigravity-skill.sh" });
      return;
    }
    try {
      let stdout = "";
      if (process.env.NODE_ENV !== "test") {
        const resExec = await execFileAsync("/bin/bash", [scriptPath], {
          cwd: PROJECT_ROOT,
          timeout: 15000,
        });
        stdout = resExec.stdout.trim();
      }
      const pluginRes = installCompanionPlugin();
      res.json({
        ok: pluginRes.ok,
        installed: pluginRes.ok,
        output: stdout,
        companionPlugin: pluginRes.plugin,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        installed: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post("/api/queue/dismiss", (req: Request, res: Response) => {
    const id = String((req.body as Record<string, unknown>)?.id || "").trim();
    if (!id) {
      res.status(400).json({ ok: false, error: "id is required" });
      return;
    }
    const ok = dismissQueueTask(id);
    res.json({ ok, tasks: listQueueTasks(20) });
  });

  app.post("/api/projects/add", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const dirPath = String(body.path || "").trim();
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const aliases = Array.isArray(body.aliases) ? body.aliases.map((v) => String(v).trim()).filter(Boolean) : [];
    if (!dirPath) {
      res.status(400).json({ error: "path is required" });
      return;
    }
    try {
      const item = addWorkspaceFromAdmin(dirPath, name, aliases);
      res.json({ ok: true, project: item, projects: listWorkspacesForAdmin() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/projects/remove", (req: Request, res: Response) => {
    const id = String((req.body as Record<string, unknown>)?.id || "").trim();
    if (!id) {
      res.status(400).json({ error: "id is required" });
      return;
    }
    const removed = removeWorkspaceFromAdmin(id);
    res.json({ ok: removed, projects: listWorkspacesForAdmin() });
  });

  app.post("/api/projects/chat/add", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = String(body.projectId || "").trim();
    const title = String(body.title || "").trim();
    const url = String(body.url || "").trim();
    if (!projectId || !url) {
      res.status(400).json({ error: "projectId and url are required" });
      return;
    }
    try {
      const chat = addWorkspaceChatFromAdmin(projectId, title, url);
      res.json({ ok: true, chat, projects: listWorkspacesForAdmin() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/projects/chat/remove", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = String(body.projectId || "").trim();
    const chatId = String(body.chatId || "").trim();
    if (!projectId || !chatId) {
      res.status(400).json({ error: "projectId and chatId are required" });
      return;
    }
    const removed = removeWorkspaceChatFromAdmin(projectId, chatId);
    res.json({ ok: removed, projects: listWorkspacesForAdmin() });
  });

  async function isMacAppRunning(processName: string): Promise<boolean> {
    try {
      await execFileAsync("/usr/bin/pgrep", ["-x", processName], { timeout: 2000 });
      return true;
    } catch {
      return false;
    }
  }

  async function queryRunningBrowsers(mode: "active" | "all"): Promise<string[]> {
    const lines: string[] = [];
    // Only query browsers that are actually running (avoids macOS "Choose Application" dialog for uninstalled apps)
    const chromiumApps: Array<{ app: string; proc: string }> = [
      { app: "Google Chrome", proc: "Google Chrome" },
      { app: "Microsoft Edge", proc: "Microsoft Edge" },
    ];

    for (const { app, proc } of chromiumApps) {
      if (!(await isMacAppRunning(proc))) continue;
      const script =
        mode === "active"
          ? `tell application "${app}"
               if (count of windows) > 0 then
                 set tUrl to URL of active tab of front window
                 set tTitle to title of active tab of front window
                 if tUrl contains "gemini.google.com" then
                   return tUrl & "|||" & tTitle
                 end if
               end if
               return ""
             end tell`
          : `tell application "${app}"
               set outLines to ""
               repeat with w in windows
                 repeat with t in tabs of w
                   set tUrl to URL of t
                   if tUrl contains "gemini.google.com/app" then
                     set outLines to outLines & tUrl & "|||" & (title of t) & linefeed
                   end if
                 end repeat
               end repeat
               return outLines
             end tell`;
      try {
        const { stdout } = await execFileAsync("/usr/bin/osascript", ["-e", script], { timeout: 4000 });
        for (const l of stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          lines.push(l);
        }
        if (mode === "active" && lines.length > 0) return lines;
      } catch {
        // ignore individual browser errors
      }
    }

    if (await isMacAppRunning("Safari")) {
      const script =
        mode === "active"
          ? `tell application "Safari"
               if (count of windows) > 0 then
                 set tUrl to URL of current tab of front window
                 set tTitle to name of current tab of front window
                 if tUrl contains "gemini.google.com" then
                   return tUrl & "|||" & tTitle
                 end if
               end if
               return ""
             end tell`
          : `tell application "Safari"
               set outLines to ""
               repeat with w in windows
                 repeat with t in tabs of w
                   set tUrl to URL of t
                   if tUrl contains "gemini.google.com/app" then
                     set outLines to outLines & tUrl & "|||" & (name of t) & linefeed
                   end if
                 end repeat
               end repeat
               return outLines
             end tell`;
      try {
        const { stdout } = await execFileAsync("/usr/bin/osascript", ["-e", script], { timeout: 4000 });
        for (const l of stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          lines.push(l);
        }
      } catch {
        // ignore
      }
    }

    return lines;
  }

  app.post("/api/projects/chat/capture-browser", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = String(body.projectId || "").trim();
    const requireChatId = body.requireChatId === true;
    if (!projectId) {
      res.status(400).json({ error: "projectId is required" });
      return;
    }

    try {
      const found = await queryRunningBrowsers("active");
      const [rawUrl = "", rawTitle = ""] = (found[0] || "").split("|||");
      const url = rawUrl.trim();
      const title = rawTitle.replace(/\s*[-–|]\s*Google Gemini\s*$/i, "").trim() || "Gemini 对话";
      if (!url || !url.includes("gemini.google.com")) {
        res.json({ ok: false, found: false, reason: "当前浏览器前沿标签页不是 Gemini 对话页面" });
        return;
      }
      if (requireChatId && !/gemini\.google\.com\/app\/[a-zA-Z0-9_-]{6,}/.test(url)) {
        res.json({ ok: false, found: false, pending: true, reason: "新会话尚未生成固定链接" });
        return;
      }
      const chat = addWorkspaceChatFromAdmin(projectId, title, url);
      res.json({ ok: true, found: true, chat, projects: listWorkspacesForAdmin() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/projects/chat/scan-browser", async (req: Request, res: Response) => {
    const autoAssign = (req.body as Record<string, unknown>)?.autoAssign !== false;
    try {
      const rawLines = await queryRunningBrowsers("all");
      const seen = new Set<string>();
      const workspaces = listWorkspacesForAdmin();
      const linkedUrls = new Set<string>();
      for (const w of workspaces) {
        for (const c of w.chats || []) linkedUrls.add(c.url);
      }

      let autoAssignedCount = 0;
      const tabs: Array<{
        title: string;
        url: string;
        matchedProjectId: string | null;
        matchedProjectName: string | null;
        alreadyLinked: boolean;
      }> = [];

      for (const line of rawLines) {
        const [rawUrl = "", rawTitle = ""] = line.split("|||");
        const url = rawUrl.trim();
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const title = rawTitle.replace(/\s*[-–|]\s*Google Gemini\s*$/i, "").trim() || "Gemini 对话";
        const titleLower = title.toLowerCase();

        // Match against workspace name or aliases
        let matched = workspaces.find((w) => {
          const keys = [w.name, ...(w.aliases || [])].filter((k) => k.trim().length >= 2);
          return keys.some((k) => titleLower.includes(k.toLowerCase()));
        });

        let alreadyLinked = linkedUrls.has(url);
        if (autoAssign && matched && !alreadyLinked) {
          try {
            addWorkspaceChatFromAdmin(matched.id, title, url);
            linkedUrls.add(url);
            alreadyLinked = true;
            autoAssignedCount++;
          } catch {
            // ignore
          }
        }

        tabs.push({
          title,
          url,
          matchedProjectId: matched?.id || null,
          matchedProjectName: matched?.name || null,
          alreadyLinked,
        });
      }

      res.json({
        ok: true,
        totalTabs: tabs.length,
        autoAssignedCount,
        tabs,
        projects: listWorkspacesForAdmin(),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  function readLocalPkgInfo(): { version: string; repo: string } {
    try {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8")
      ) as { version?: string; repository?: string | { url?: string } };
      const rawRepo =
        process.env.MAC_REMOTE_MCP_REPO ||
        (typeof pkg.repository === "string"
          ? pkg.repository
          : pkg.repository?.url || "CovD831/mac-remote-mcp");
      const repo = rawRepo
        .replace(/^https?:\/\/github\.com\//i, "")
        .replace(/\.git$/i, "")
        .trim();
      return {
        version: (pkg.version || "1.0.0").replace(/^v/i, ""),
        repo: repo || "CovD831/mac-remote-mcp",
      };
    } catch {
      return { version: "1.0.0", repo: process.env.MAC_REMOTE_MCP_REPO || "CovD831/mac-remote-mcp" };
    }
  }

  function compareSemver(a: string, b: string): number {
    const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff;
    }
    return 0;
  }

  app.get("/api/update/check", async (_req: Request, res: Response) => {
    const { version: currentVersion, repo } = readLocalPkgInfo();
    let currentCommit = "";
    try {
      const { stdout } = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], {
        cwd: PROJECT_ROOT,
        timeout: 3000,
      });
      currentCommit = stdout.trim();
    } catch {
      // Not a git repo (zip install)
    }

    const headers = {
      "User-Agent": "mac-remote-mcp-updater",
      Accept: "application/vnd.github+json",
    };

    try {
      // 1. Check latest GitHub Release via HTML redirect first (immune to api.github.com 60/hr 403 rate limit)
      let latestVersion = "";
      let releaseUrl = `https://github.com/${repo}`;
      let releaseNotes = "";
      let source: "release" | "main" = "main";

      try {
        const redir = await fetch(`https://github.com/${repo}/releases/latest`, {
          headers: { "User-Agent": "mac-remote-mcp-updater" },
          redirect: "manual",
          signal: AbortSignal.timeout(6000),
        });
        const loc = redir.headers.get("location") || "";
        const tagMatch = loc.match(/\/releases\/tag\/([^/?#]+)/i);
        if (tagMatch?.[1]) {
          latestVersion = decodeURIComponent(tagMatch[1]).replace(/^v/i, "");
          releaseUrl = loc.startsWith("http") ? loc : `https://github.com${loc}`;
          source = "release";
        }
      } catch {
        // ignore and fall back to raw package.json
      }

      // 2. Also fetch raw package.json from main branch (no GitHub API rate limit)
      let rawPkgVersion = "";
      try {
        const pkgResp = await fetch(`https://raw.githubusercontent.com/${repo}/main/package.json`, {
          headers: { "User-Agent": "mac-remote-mcp-updater" },
          signal: AbortSignal.timeout(6000),
        });
        if (pkgResp.ok) {
          const remotePkg = (await pkgResp.json()) as { version?: string };
          if (remotePkg.version) {
            rawPkgVersion = remotePkg.version.replace(/^v/i, "");
          }
        }
      } catch {
        // ignore
      }

      // 3. Optional best-effort commit check via GitHub API (ignored gracefully if 403 rate-limited)
      let latestCommit = "";
      try {
        const commitResp = await fetch(`https://api.github.com/repos/${repo}/commits/main`, {
          headers,
          signal: AbortSignal.timeout(4500),
        });
        if (commitResp.ok) {
          const commitData = (await commitResp.json()) as {
            sha?: string;
            html_url?: string;
            commit?: { message?: string };
          };
          latestCommit = (commitData.sha || "").slice(0, 7);
          if (!releaseNotes && commitData.commit?.message) {
            releaseNotes = commitData.commit.message.split("\n")[0].slice(0, 140);
          }
          if (source === "main" && commitData.html_url) {
            releaseUrl = commitData.html_url;
          }
        }
      } catch {
        // ignore API rate limit
      }

      if (!latestVersion && rawPkgVersion) {
        latestVersion = rawPkgVersion;
      }
      if (!latestVersion && !latestCommit) {
        res.json({
          ok: false,
          repo,
          currentVersion,
          error: `暂时无法连接 GitHub 仓库 ${repo}，请检查网络后重试`,
        });
        return;
      }

      const effectiveLatest = latestVersion || currentVersion;
      const versionNewer = compareSemver(effectiveLatest, currentVersion) > 0;
      const commitNewer = Boolean(currentCommit && latestCommit && currentCommit !== latestCommit);
      const hasUpdate = versionNewer || commitNewer;

      res.json({
        ok: true,
        repo,
        source,
        currentVersion,
        latestVersion: effectiveLatest,
        currentCommit,
        latestCommit,
        hasUpdate,
        releaseNotes,
        releaseUrl,
      });
    } catch (err) {
      res.json({
        ok: false,
        repo,
        currentVersion,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post("/api/update/apply", (_req: Request, res: Response) => {
    const updateScript = path.join(PROJECT_ROOT, "scripts", "update.sh");
    if (!fs.existsSync(updateScript)) {
      res.status(500).json({ ok: false, error: "未找到 scripts/update.sh 更新脚本" });
      return;
    }
    const { repo } = readLocalPkgInfo();
    try {
      const child = spawn("/bin/bash", [updateScript, "--relaunch"], {
        cwd: PROJECT_ROOT,
        detached: true,
        stdio: "ignore",
        env: {
          ...process.env,
          PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
          MAC_REMOTE_MCP_REPO: repo,
        },
      });
      child.unref();
      res.json({
        ok: true,
        started: true,
        repo,
        message: "正在后台拉取最新代码并重建，完成后将自动重启应用与服务",
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get("/", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      service: "mac-remote-mcp-admin",
      name: "Mac Remote MCP",
      message: "Local JSON API for Mac Remote MCP.app. Authenticate /api/* with X-Admin-Token.",
    });
  });

  return app;
}
