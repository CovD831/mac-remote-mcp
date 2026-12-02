import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import express, { Express, NextFunction, Request, Response } from "express";
import {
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
  getDispatchOverview,
  recordSessionDispatchSubmitted,
  rotateSessionDispatcher,
  setDispatchMode,
} from "./session-dispatch.js";
import {
  getAntigravityTelemetryOverview,
  searchAntigravityTranscripts,
} from "./antigravity-telemetry.js";
import { listCompanionExtensions, toggleCompanionExtension } from "./extensions-registry.js";
import {
  getInjectorStatus,
  launchAntigravityWithDebugPort,
  startInjectorAutoSyncLoop,
  syncInjectedPlugins,
} from "./antigravity-injector.js";
import {
  deleteExternalProvider,
  ExternalProviderKind,
  getExternalModelsPublicState,
  startLocalMagpieAutoSyncLoop,
  syncExternalProviderModels,
  updateExternalRouting,
  upsertExternalProvider,
} from "./external-models.js";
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

export function createAdminApp(config: ServerConfig, store: OAuthStore): Express {
  const app = express();
  app.use(express.json({ limit: "256kb" }));

  // Loopback-only Host + Origin guard to prevent DNS rebinding and cross-site CSRF
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isLoopbackHost(req.get("host"))) {
      res.status(403).json({ error: "Forbidden: invalid Host header for local admin console" });
      return;
    }
    const origin = req.get("origin");
    if (origin && isLoopbackOrigin(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Allow-Private-Network", "true");
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (!isLoopbackOrigin(origin) || !isLoopbackOrigin(req.get("referer"))) {
        res.status(403).json({ error: "Forbidden: cross-origin admin mutation blocked" });
        return;
      }
    }
    next();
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
    const dispatcher = recordSessionDispatchSubmitted(agSessionId, project || title);
    const routeKey = dispatcher?.status === "active" ? dispatcher.routeKey : undefined;
    const task = submitQueueTask({
      title: title || prompt.slice(0, 40),
      prompt,
      project,
      agSessionId,
      routeKey,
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
        routeKey: task.routeKey,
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

  app.post("/api/dispatch/rotate", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const agSessionId = String(body.agSessionId || "").trim();
    if (!agSessionId) {
      res.status(400).json({ ok: false, error: "agSessionId is required" });
      return;
    }
    const rotated = rotateSessionDispatcher(agSessionId);
    if (!rotated.ok) {
      res.status(404).json({ ok: false, error: rotated.error });
      return;
    }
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
      : await syncInjectedPlugins(config.adminPort);
    res.json({ ...out, injector });
  });

  app.get("/api/extensions/injector/status", (_req: Request, res: Response) => {
    res.json({ ok: true, injector: getInjectorStatus() });
  });

  app.post("/api/extensions/injector/sync", async (_req: Request, res: Response) => {
    const injector = await syncInjectedPlugins(config.adminPort);
    res.json({ ok: injector.connected, injector });
  });

  app.post("/api/extensions/injector/launch-debug", async (_req: Request, res: Response) => {
    const result = await launchAntigravityWithDebugPort(config.adminPort, 9222);
    res.status(result.ok ? 200 : 500).json(result);
  });

  app.options("/api/dispatch/quick-open", (_req: Request, res: Response) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.sendStatus(204);
  });

  app.post("/api/dispatch/quick-open", async (req: Request, res: Response) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const body = (req.body || {}) as Record<string, unknown>;
    const action = String(body.action || "bind").trim();
    const agSessionId = String(body.agSessionId || "default").trim() || "default";
    const label = String(body.label || agSessionId).trim() || agSessionId;

    let prompt = "";
    let geminiUrl = "https://gemini.google.com/app";
    let routeKey = agSessionId;

    if (action === "rotate") {
      const rot = rotateSessionDispatcher(agSessionId);
      if (rot.ok && rot.wakeupPrompt) {
        prompt = rot.wakeupPrompt;
        geminiUrl = rot.geminiUrl || geminiUrl;
        routeKey = rot.record?.routeKey || routeKey;
      }
    }
    if (!prompt) {
      const bound = bindOrGetSessionDispatcher({ agSessionId, label });
      prompt = bound.wakeupPrompt;
      geminiUrl = bound.geminiUrl;
      routeKey = bound.record.routeKey;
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

    res.json({ ok: true, routeKey, geminiUrl, copied: true });
  });

  app.get("/api/external-models", (_req: Request, res: Response) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.json({ ok: true, externalModels: getExternalModelsPublicState() });
  });

  app.post("/api/external-models/provider", async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawKind = String(body.kind || "openai").trim();
    const kind: ExternalProviderKind =
      rawKind === "magpie" || rawKind === "anthropic" || rawKind === "gemini" ? rawKind : "openai";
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
      void syncInjectedPlugins(config.adminPort);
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
      void syncInjectedPlugins(config.adminPort);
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
      void syncInjectedPlugins(config.adminPort);
    }
    res.status(out.ok ? 200 : 500).json({
      ok: out.ok,
      models: out.models,
      ...(out.error ? { error: out.error } : {}),
      externalModels: out.state,
    });
  });

  app.options("/api/external-models/routing", (_req: Request, res: Response) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.sendStatus(204);
  });

  app.post("/api/external-models/routing", (req: Request, res: Response) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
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
      void syncInjectedPlugins(config.adminPort);
    }
    res.json({ ok: true, externalModels: state });
  });

  startInjectorAutoSyncLoop(config.adminPort);
  startLocalMagpieAutoSyncLoop();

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

  app.post("/api/skills/install-antigravity", async (_req: Request, res: Response) => {
    const scriptPath = path.join(PROJECT_ROOT, "scripts", "install-antigravity-skill.sh");
    if (!fs.existsSync(scriptPath)) {
      res.status(404).json({ ok: false, installed: false, error: "未找到安装脚本 install-antigravity-skill.sh" });
      return;
    }
    try {
      const { stdout } = await execFileAsync("/bin/bash", [scriptPath], {
        cwd: PROJECT_ROOT,
        timeout: 15000,
      });
      res.json({
        ok: true,
        installed: true,
        output: stdout.trim(),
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
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(ADMIN_HTML);
  });

  return app;
}

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Mac Remote MCP</title>
  <style>
    /* Strictly aligned to Apple DESIGN.md (VoltAgent/awesome-design-md):
       - Alternating Pure White (#ffffff), Parchment (#f5f5f7), Near-Black Tile (#272729)
       - Single Action Blue (#0066cc light / #2997ff dark), Focus Blue (#0071e3)
       - SF Pro Display (600, tight negative tracking) & SF Pro Text (17px / 400 body, no weight 500)
       - Zero decorative gradients, zero shadows on cards/buttons/text
       - Full-pill primary CTAs (9999px) with scale(0.95) press, 18px utility cards with 1px hairline */
    :root {
      --primary: #0066cc;
      --primary-focus: #0071e3;
      --primary-on-dark: #2997ff;
      --ink: #1d1d1f;
      --ink-80: #333333;
      --ink-48: #7a7a7a;
      --on-dark: #ffffff;
      --body-muted-dark: #cccccc;
      --canvas: #ffffff;
      --parchment: #f5f5f7;
      --pearl: #fafafc;
      --tile-dark-1: #272729;
      --tile-dark-2: #2a2a2c;
      --tile-dark-3: #1d1d1f;
      --divider-soft: #f0f0f0;
      --hairline: #e0e0e0;
      --hairline-dark: rgba(255, 255, 255, 0.14);
      --green: #1d8348;
      --red: #c92a2a;
      --font-display: "SF Pro Display", system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
      --font-text: "SF Pro Text", system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
      --font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    }

    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      font-family: var(--font-text);
      font-size: 17px;
      font-weight: 400;
      line-height: 1.47;
      letter-spacing: -0.374px;
      color: var(--ink);
      background: var(--canvas);
      -webkit-font-smoothing: antialiased;
      padding-bottom: 64px;
    }

    /* Sub-Nav Frosted (52px, Apple Parchment 80% + saturate blur) */
    .sub-nav {
      position: sticky;
      top: 0;
      z-index: 40;
      height: 52px;
      background: rgba(245, 245, 247, 0.82);
      backdrop-filter: saturate(180%) blur(20px);
      -webkit-backdrop-filter: saturate(180%) blur(20px);
      border-bottom: 1px solid rgba(0, 0, 0, 0.08);
    }
    body.is-native-app .sub-nav {
      padding-left: 72px;
    }
    .sub-nav-inner {
      max-width: 980px;
      height: 100%;
      margin: 0 auto;
      padding: 0 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .sub-nav-title {
      font-family: var(--font-display);
      font-size: 21px;
      font-weight: 600;
      line-height: 1.19;
      letter-spacing: 0.231px;
      color: var(--ink);
      text-decoration: none;
      white-space: nowrap;
    }
    .sub-nav-links {
      display: flex;
      align-items: center;
      gap: 22px;
    }
    .sub-nav-link {
      font-size: 12px;
      font-weight: 400;
      line-height: 1;
      letter-spacing: -0.12px;
      color: var(--ink-80);
      text-decoration: none;
      transition: color 0.15s;
      white-space: nowrap;
    }
    .sub-nav-link:hover { color: var(--primary); }
    @media (max-width: 780px) { .sub-nav-links { display: none; } }

    /* Apple Buttons (Pill + Utility Rect, zero shadow, scale 0.95 active) */
    .btn-primary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: 0;
      background: var(--primary);
      color: #ffffff;
      font-family: var(--font-text);
      font-size: 17px;
      font-weight: 400;
      line-height: 1.18;
      letter-spacing: -0.374px;
      padding: 11px 22px;
      border-radius: 9999px;
      cursor: pointer;
      text-decoration: none;
      white-space: nowrap;
      transition: transform 0.12s ease, opacity 0.12s ease;
    }
    .btn-primary:hover { opacity: 0.92; }
    .btn-primary:active { transform: scale(0.95); }
    .btn-primary:focus-visible { outline: 2px solid var(--primary-focus); outline-offset: 2px; }

    .btn-primary-sm {
      font-size: 14px;
      letter-spacing: -0.224px;
      padding: 7px 16px;
    }

    .btn-secondary-pill {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      background: transparent;
      color: var(--primary);
      border: 1px solid var(--primary);
      font-family: var(--font-text);
      font-size: 17px;
      font-weight: 400;
      line-height: 1.18;
      letter-spacing: -0.374px;
      padding: 10px 21px;
      border-radius: 9999px;
      cursor: pointer;
      text-decoration: none;
      white-space: nowrap;
      transition: transform 0.12s ease, background 0.15s ease;
    }
    .btn-secondary-pill:hover { background: rgba(0, 102, 204, 0.06); }
    .btn-secondary-pill:active { transform: scale(0.95); }
    .btn-secondary-pill.sm {
      font-size: 14px;
      letter-spacing: -0.224px;
      padding: 6px 15px;
    }

    .btn-pearl {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--pearl);
      color: var(--ink-80);
      border: 1px solid var(--hairline);
      font-family: var(--font-text);
      font-size: 14px;
      font-weight: 400;
      line-height: 1.29;
      letter-spacing: -0.224px;
      padding: 8px 14px;
      border-radius: 11px;
      cursor: pointer;
      white-space: nowrap;
      transition: transform 0.12s ease, border-color 0.15s ease;
    }
    .btn-pearl:hover { border-color: var(--ink-48); }
    .btn-pearl:active { transform: scale(0.95); }

    .btn-dark-util {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--ink);
      color: #ffffff;
      border: 0;
      font-family: var(--font-text);
      font-size: 14px;
      font-weight: 400;
      line-height: 1.29;
      letter-spacing: -0.224px;
      padding: 8px 15px;
      border-radius: 8px;
      cursor: pointer;
      white-space: nowrap;
      transition: transform 0.12s ease, opacity 0.15s ease;
    }
    .btn-dark-util:active { transform: scale(0.95); }

    .text-link {
      background: transparent;
      border: 0;
      padding: 0;
      color: var(--primary);
      font-family: var(--font-text);
      font-size: 14px;
      font-weight: 400;
      letter-spacing: -0.224px;
      cursor: pointer;
      text-decoration: none;
    }
    .text-link:hover { text-decoration: underline; }
    .text-link-dark {
      background: transparent;
      border: 0;
      padding: 0;
      color: var(--primary-on-dark);
      font-family: var(--font-text);
      font-size: 14px;
      font-weight: 400;
      cursor: pointer;
      text-decoration: none;
    }
    .text-link-dark:hover { text-decoration: underline; }

    /* Alternating Full-Bleed Apple Tiles (0px radius, color change = divider) */
    .tile {
      width: 100%;
      padding: 64px 24px;
    }
    .tile-light { background: var(--canvas); color: var(--ink); }
    .tile-parchment { background: var(--parchment); color: var(--ink); }
    .tile-dark { background: var(--tile-dark-1); color: var(--on-dark); }

    .container {
      max-width: 980px;
      margin: 0 auto;
    }

    /* Apple Typography */
    .hero-block {
      text-align: center;
      padding: 16px 0 8px;
    }
    .hero-eyebrow {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.224px;
      color: var(--ink-48);
      margin-bottom: 10px;
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .status-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--primary);
      display: inline-block;
    }
    .status-dot.ok { background: #1d8348; }
    .status-dot.paused { background: #c92a2a; }

    .hero-title {
      margin: 0;
      font-family: var(--font-display);
      font-size: 48px;
      font-weight: 600;
      line-height: 1.07;
      letter-spacing: -0.28px;
      color: var(--ink);
    }
    @media (max-width: 640px) { .hero-title { font-size: 34px; } }

    .hero-lead {
      margin: 14px auto 28px;
      max-width: 620px;
      font-family: var(--font-display);
      font-size: 24px;
      font-weight: 400;
      line-height: 1.25;
      color: var(--ink-48);
    }
    .hero-ctas {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 14px;
      flex-wrap: wrap;
    }

    .sec-head {
      margin-bottom: 32px;
    }
    .sec-title {
      margin: 0;
      font-family: var(--font-display);
      font-size: 34px;
      font-weight: 600;
      line-height: 1.18;
      letter-spacing: -0.374px;
    }
    .sec-sub {
      margin: 10px 0 0;
      font-size: 17px;
      font-weight: 400;
      line-height: 1.47;
      letter-spacing: -0.374px;
      color: var(--ink-48);
    }
    .tile-dark .sec-sub { color: var(--body-muted-dark); }

    .step-kicker {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.224px;
      color: var(--ink-48);
      margin: 36px 0 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .step-kicker:first-of-type { margin-top: 0; }
    .tile-dark .step-kicker { color: var(--body-muted-dark); }

    /* Apple Store Utility Cards (18px radius, 1px #e0e0e0 hairline, ZERO shadow) */
    .grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 20px; }
    .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
    @media (max-width: 780px) {
      .grid-2, .grid-3 { grid-template-columns: 1fr; }
    }

    .utility-card {
      background: var(--canvas);
      border: 1px solid var(--hairline);
      border-radius: 18px;
      padding: 24px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 16px;
    }
    .tile-dark .utility-card {
      background: var(--tile-dark-3);
      border-color: var(--hairline-dark);
      color: var(--on-dark);
    }

    /* Configurator Option Chips (select = 2px solid #0071e3) */
    .config-card {
      text-align: left;
      background: var(--canvas);
      border: 1px solid var(--hairline);
      border-radius: 18px;
      padding: 22px 24px;
      cursor: pointer;
      font-family: var(--font-text);
      color: var(--ink);
      transition: border-color 0.14s ease, transform 0.12s ease;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .config-card:hover { border-color: var(--ink-48); }
    .config-card:active { transform: scale(0.985); }
    .config-card.selected {
      border: 2px solid var(--primary-focus);
      padding: 21px 23px;
    }
    .tile-dark .config-card {
      background: var(--tile-dark-3);
      border-color: var(--hairline-dark);
      color: var(--on-dark);
    }
    .tile-dark .config-card:hover { border-color: rgba(255, 255, 255, 0.36); }
    .tile-dark .config-card.selected {
      border: 2px solid var(--primary-on-dark);
      padding: 21px 23px;
    }

    .card-title {
      font-size: 17px;
      font-weight: 600;
      line-height: 1.24;
      letter-spacing: -0.374px;
      margin: 0;
    }
    .card-caption {
      font-size: 14px;
      font-weight: 400;
      line-height: 1.43;
      letter-spacing: -0.224px;
      color: var(--ink-48);
      margin: 0;
    }
    .tile-dark .card-caption { color: var(--body-muted-dark); }

    .mono { font-family: var(--font-mono); }

    /* Inputs */
    .field { display: flex; flex-direction: column; gap: 6px; }
    .field label {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.224px;
      color: var(--ink-80);
    }
    .tile-dark .field label { color: var(--body-muted-dark); }

    .apple-input {
      width: 100%;
      height: 44px;
      padding: 0 16px;
      border-radius: 11px;
      border: 1px solid var(--hairline);
      background: var(--canvas);
      color: var(--ink);
      font-family: var(--font-text);
      font-size: 15px;
      outline: none;
      transition: border-color 0.15s;
    }
    .apple-input:focus { border: 2px solid var(--primary-focus); padding: 0 15px; }
    .tile-dark .apple-input {
      background: #141416;
      border-color: var(--hairline-dark);
      color: #ffffff;
    }
    .tile-dark .apple-input:focus { border: 2px solid var(--primary-on-dark); padding: 0 15px; }

    .search-pill {
      height: 44px;
      width: 280px;
      padding: 0 20px;
      border-radius: 9999px;
      border: 1px solid rgba(0, 0, 0, 0.1);
      background: var(--canvas);
      color: var(--ink);
      font-family: var(--font-text);
      font-size: 15px;
      outline: none;
    }
    .search-pill:focus { border: 2px solid var(--primary-focus); padding: 0 19px; }

    /* Switch */
    .switch { position: relative; display: inline-block; width: 44px; height: 26px; flex-shrink: 0; }
    .switch input { opacity: 0; width: 0; height: 0; }
    .slider {
      position: absolute;
      inset: 0;
      cursor: pointer;
      background: #d2d2d7;
      border-radius: 9999px;
      transition: background 0.2s;
    }
    .tile-dark .slider { background: rgba(255, 255, 255, 0.2); }
    .slider::before {
      content: "";
      position: absolute;
      width: 22px;
      height: 22px;
      left: 2px;
      top: 2px;
      background: #ffffff;
      border-radius: 50%;
      transition: transform 0.2s;
    }
    .switch input:checked + .slider { background: var(--primary); }
    .tile-dark .switch input:checked + .slider { background: var(--primary-on-dark); }
    .switch input:checked + .slider::before { transform: translateX(18px); }

    /* Clean List Rows inside Cards */
    .list-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 16px 0;
      border-bottom: 1px solid var(--divider-soft);
    }
    .list-row:first-child { padding-top: 0; }
    .list-row:last-child { padding-bottom: 0; border-bottom: 0; }
    .tile-dark .list-row { border-bottom-color: rgba(255, 255, 255, 0.08); }

    .provider-pane { display: none; margin-top: 20px; }
    .provider-pane.active { display: block; }

    /* Filter Pills */
    .pill-group { display: inline-flex; gap: 8px; flex-wrap: wrap; }
    .filter-chip {
      border: 1px solid var(--hairline);
      background: var(--canvas);
      color: var(--ink);
      font-family: var(--font-text);
      font-size: 14px;
      font-weight: 400;
      padding: 8px 16px;
      border-radius: 9999px;
      cursor: pointer;
      transition: border-color 0.14s, transform 0.12s;
    }
    .filter-chip:active { transform: scale(0.95); }
    .filter-chip.active {
      border: 2px solid var(--primary-focus);
      padding: 7px 15px;
      font-weight: 600;
    }

    /* Audit Table */
    .table-wrap {
      background: var(--canvas);
      border: 1px solid var(--hairline);
      border-radius: 18px;
      overflow: hidden;
    }
    .table-scroll { max-height: 440px; overflow: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th {
      position: sticky;
      top: 0;
      background: var(--parchment);
      color: var(--ink-48);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: -0.12px;
      text-align: left;
      padding: 12px 16px;
      border-bottom: 1px solid var(--hairline);
    }
    td {
      padding: 13px 16px;
      border-bottom: 1px solid var(--divider-soft);
      color: var(--ink-80);
      vertical-align: middle;
    }
    tr:last-child td { border-bottom: 0; }

    .status-text-ok { color: #1d8348; font-weight: 600; font-size: 14px; }
    .status-text-warn { color: #b45309; font-weight: 600; font-size: 14px; }
    .status-text-bad { color: #c92a2a; font-weight: 600; font-size: 14px; }

    /* Floating Sticky Bottom Bar (64px, Apple Parchment 80% frosted) */
    .sticky-bar {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: 64px;
      z-index: 40;
      background: rgba(245, 245, 247, 0.85);
      backdrop-filter: saturate(180%) blur(20px);
      -webkit-backdrop-filter: saturate(180%) blur(20px);
      border-top: 1px solid rgba(0, 0, 0, 0.08);
    }
    .sticky-bar-inner {
      max-width: 980px;
      height: 100%;
      margin: 0 auto;
      padding: 0 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .sticky-url {
      font-family: var(--font-mono);
      font-size: 13px;
      color: var(--ink-80);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* Quiet Toast */
    .toast-host {
      position: fixed;
      right: 24px;
      bottom: 80px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      z-index: 90;
      pointer-events: none;
    }
    .toast {
      background: var(--ink);
      color: #ffffff;
      padding: 10px 18px;
      border-radius: 9999px;
      font-size: 14px;
      font-weight: 400;
      letter-spacing: -0.224px;
    }
    .toast.err { background: #c92a2a; }
  </style>
</head>
<body>
  <!-- Frosted Sub-Nav (Apple 52px) -->
  <header class="sub-nav">
    <div class="sub-nav-inner">
      <a href="#top" class="sub-nav-title">Mac Remote MCP</a>
      <nav class="sub-nav-links" aria-label="主导航">
        <a class="sub-nav-link" href="#setup">配置向导</a>
        <a class="sub-nav-link" href="#security">安全与审批</a>
        <a class="sub-nav-link" href="#credentials">凭证与会话</a>
        <a class="sub-nav-link" href="#audit">审计日志</a>
      </nav>
      <button id="pauseBtn" class="btn-primary btn-primary-sm" onclick="togglePause()">紧急暂停</button>
    </div>
  </header>

  <!-- TILE 1: Pure White Hero -->
  <section id="top" class="tile tile-light">
    <div class="container hero-block">
      <div class="hero-eyebrow">
        <span id="heroDot" class="status-dot ok"></span>
        <span id="heroStatus">正在连接本机服务...</span>
      </div>
      <h1 class="hero-title">你的 Mac，随时待命。</h1>
      <p id="heroLead" class="hero-lead">一切配置在此完成，无需终端。远程 Gemini 无法修改你的任何本地安全策略。</p>
      <div class="hero-ctas">
        <button class="btn-primary" onclick="launchGeminiConnect()">接入 Gemini 网页版</button>
        <button class="btn-secondary-pill" onclick="copyMcpUrl()">复制 MCP URL</button>
      </div>
    </div>
  </section>

  <!-- TILE 2: Parchment Configurator (Permissions + 3 Tunnel Options + Autostart) -->
  <section id="setup" class="tile tile-parchment">
    <div class="container">
      <div class="sec-head">
        <h2 class="sec-title">三步完成配置。</h2>
        <p id="wizardLead" class="sec-sub">所有授权与域名绑定均在当前页面点按完成，自动侦测状态。</p>
      </div>

      <!-- Step 1: Permissions -->
      <div class="step-kicker">
        <span>01 · macOS 系统权限</span>
        <span id="step1Text">检测中...</span>
      </div>
      <div class="grid-2">
        <div class="utility-card">
          <div>
            <h3 class="card-title">辅助功能（Accessibility）</h3>
            <p class="card-caption" style="margin-top:6px;">用于读取界面控件树与执行键鼠操控。点按右侧按钮直接唤起系统授权。</p>
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
            <span id="accStatus" class="status-text-warn">未授权</span>
            <button id="accBtn" class="btn-primary btn-primary-sm" onclick="requestPermission('accessibility')">立即授权</button>
          </div>
        </div>

        <div class="utility-card">
          <div>
            <h3 class="card-title">屏幕录制（Screen Recording）</h3>
            <p class="card-caption" style="margin-top:6px;">用于让 Gemini 查看屏幕画面。开启开关后此处将自动更新为已授权。</p>
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
            <span id="scrStatus" class="status-text-warn">未授权</span>
            <button id="scrBtn" class="btn-primary btn-primary-sm" onclick="requestPermission('screenRecording')">立即授权</button>
          </div>
        </div>
      </div>

      <!-- Step 2: 3 Tunnel Options -->
      <div class="step-kicker">
        <span>02 · 选择公网域名方案（三选一）</span>
        <span id="step2Text">未配置</span>
      </div>
      <div class="grid-3">
        <button class="config-card selected" data-prov="ngrok" onclick="selectProvider('ngrok')">
          <h3 class="card-title">ngrok 固定域名</h3>
          <p class="card-caption">推荐。免费永久固定域名，走 443 端口，不与代理冲突。</p>
        </button>
        <button class="config-card" data-prov="cloudflared" onclick="selectProvider('cloudflared')">
          <h3 class="card-title">Cloudflare Tunnel</h3>
          <p class="card-caption">绑定自有域名或 Zero Trust 隧道，稳定免提醒页。</p>
        </button>
        <button class="config-card" data-prov="tailscale" onclick="selectProvider('tailscale')">
          <h3 class="card-title">Tailscale Funnel</h3>
          <p class="card-caption">自动探测本机 *.ts.net 域名，一键开启公网 Funnel。</p>
        </button>
      </div>

      <!-- Provider Config Panel -->
      <div class="utility-card" style="margin-top:20px;">
        <div id="prov-ngrok" class="provider-pane active" style="margin-top:0;">
          <div class="grid-2">
            <div class="field">
              <label for="wNgrokDomain">固定域名（必填）</label>
              <input id="wNgrokDomain" class="apple-input mono" type="text" placeholder="your-name.ngrok-free.app" />
            </div>
            <div class="field">
              <label for="wNgrokToken">Authtoken <span id="ngrokTokenHint" style="font-weight:400; color:var(--green);"></span></label>
              <input id="wNgrokToken" class="apple-input mono" type="password" placeholder="首次配置粘贴 Authtoken，已配可留空" />
            </div>
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:20px; flex-wrap:wrap;">
            <div style="display:flex; gap:18px; flex-wrap:wrap;">
              <button class="text-link" onclick="openExternal('https://dashboard.ngrok.com/get-started/your-authtoken')">获取 Authtoken ›</button>
              <button class="text-link" onclick="openExternal('https://dashboard.ngrok.com/domains')">领取免费固定域名 ›</button>
            </div>
            <div style="display:flex; gap:10px;">
              <button class="btn-secondary-pill sm" onclick="testTunnel()">测试连通性</button>
              <button class="btn-primary btn-primary-sm" onclick="saveTunnel('ngrok')">保存并启动隧道</button>
            </div>
          </div>
        </div>

        <div id="prov-cloudflared" class="provider-pane" style="margin-top:0;">
          <div class="field">
            <label for="wCfDomain">Cloudflare 绑定域名</label>
            <input id="wCfDomain" class="apple-input mono" type="text" placeholder="mcp.yourdomain.com" />
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:20px; flex-wrap:wrap;">
            <span id="cfEnvHint" class="card-caption"></span>
            <div style="display:flex; gap:10px; align-items:center;">
              <button class="text-link" onclick="openExternal('https://one.dash.cloudflare.com/')">Zero Trust 控制台 ›</button>
              <button class="btn-primary btn-primary-sm" onclick="saveTunnel('cloudflared')">保存 Cloudflare 配置</button>
            </div>
          </div>
        </div>

        <div id="prov-tailscale" class="provider-pane" style="margin-top:0;">
          <div class="field">
            <label for="wTsDomain">Tailscale 域名（留空将自动探测本机 *.ts.net）</label>
            <input id="wTsDomain" class="apple-input mono" type="text" placeholder="留空自动探测，例如 my-mac.tailnet.ts.net" />
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:20px; flex-wrap:wrap;">
            <span id="tsEnvHint" class="card-caption"></span>
            <button class="btn-primary btn-primary-sm" onclick="saveTunnel('tailscale')">自动探测并启用 Funnel</button>
          </div>
        </div>
      </div>

      <!-- Step 3: Autostart -->
      <div class="step-kicker">
        <span>03 · 开机后台自启</span>
        <span id="step3Text">可选</span>
      </div>
      <div class="utility-card">
        <div class="list-row" style="padding:0;">
          <div>
            <h3 class="card-title">开机自动运行本地 MCP 服务</h3>
            <p class="card-caption" style="margin-top:4px;">自动管理 macOS LaunchAgent，重启电脑后保持在线，无需打开终端。</p>
          </div>
          <label class="switch">
            <input type="checkbox" id="chkAutostart" onchange="toggleAutostart(this.checked)" />
            <span class="slider"></span>
          </label>
        </div>
      </div>
    </div>
  </section>

  <!-- TILE 3: Near-Black Dark Tile (#272729) — Security & Approval -->
  <section id="security" class="tile tile-dark">
    <div class="container">
      <div class="sec-head">
        <h2 class="sec-title">安全，由你掌控。</h2>
        <p class="sec-sub">审批模式与护栏仅限本机即时切换，远程 AI 没有任何工具可修改此处策略。</p>
      </div>

      <div class="step-kicker"><span>审批模式</span></div>
      <div class="grid-3">
        <button id="btnStrict" class="config-card" onclick="setMode('strict')">
          <h3 class="card-title">Strict 严格</h3>
          <p class="card-caption">仅只读探测免弹窗；写入、截图、Shell、AppleScript 与 GUI 均需确认。</p>
        </button>
        <button id="btnAuto" class="config-card" onclick="setMode('auto')">
          <h3 class="card-title">Auto 平衡（推荐）</h3>
          <p class="card-caption">只读、截图、白名单目录读写及安全命令自动放行；高危操控弹窗确认。</p>
        </button>
        <button id="btnTurbo" class="config-card" onclick="setMode('turbo')">
          <h3 class="card-title">Turbo 全速</h3>
          <p class="card-caption">全自动执行所有操控，仍硬性拦截密钥目录与灾难性破坏命令。</p>
        </button>
      </div>

      <div class="grid-2" style="margin-top:24px;">
        <div class="utility-card">
          <div>
            <h3 class="card-title" style="margin-bottom:14px;">工作目录白名单</h3>
            <div id="rootsList"></div>
          </div>
          <div style="display:flex; gap:10px;">
            <input id="newRootInput" class="apple-input mono" type="text" placeholder="添加目录，如 ~/Projects" onkeydown="if(event.key==='Enter'){event.preventDefault();addRoot();}" />
            <button class="btn-primary btn-primary-sm" onclick="addRoot()">添加</button>
          </div>
        </div>

        <div class="utility-card">
          <div>
            <h3 class="card-title" style="margin-bottom:10px;">底线护栏</h3>
            <div class="list-row">
              <div>
                <div class="card-title" style="font-size:15px;">保护敏感凭证目录</div>
                <div class="card-caption">拦截 ~/.ssh、~/.aws、Keychains 等</div>
              </div>
              <label class="switch">
                <input type="checkbox" id="chkSensitive" />
                <span class="slider"></span>
              </label>
            </div>
            <div class="list-row">
              <div>
                <div class="card-title" style="font-size:15px;">拦截灾难性破坏命令</div>
                <div class="card-caption">拦截 rm -rf /、diskutil erase 等</div>
              </div>
              <label class="switch">
                <input type="checkbox" id="chkCatastrophic" />
                <span class="slider"></span>
              </label>
            </div>
            <div class="list-row">
              <div>
                <div class="card-title" style="font-size:15px;">弹窗超时（秒）</div>
                <div class="card-caption">超时自动拒绝（10 ~ 300）</div>
              </div>
              <input id="timeoutInput" class="apple-input mono" type="number" min="10" max="300" style="width:88px; text-align:center;" />
            </div>
          </div>
          <div style="display:flex; justify-content:flex-end;">
            <button class="btn-primary btn-primary-sm" onclick="saveGuardrails()">保存安全设置</button>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- TILE 4: Pure White — Credentials & Sessions -->
  <section id="credentials" class="tile tile-light">
    <div class="container">
      <div class="sec-head">
        <h2 class="sec-title">凭证与会话。</h2>
        <p class="sec-sub">OAuth 2.1 授权口令默认隐藏。Gemini 默认使用动态注册，无需手动填写 Client ID。</p>
      </div>

      <div class="utility-card" style="background:var(--parchment); border-color:var(--hairline);">
        <div id="credList"></div>
      </div>

      <div class="utility-card" style="margin-top:20px;">
        <div class="list-row" style="padding:0;">
          <div>
            <h3 id="oauthStatsTitle" class="card-title">已注册客户端: 0 · 有效 Access Token: 0</h3>
            <p class="card-caption" style="margin-top:4px;">撤销后所有远程 Gemini 会话需重新输入 Owner Passphrase 授权。</p>
          </div>
          <button id="revokeBtn" class="btn-pearl" onclick="handleRevokeClick()">撤销全部令牌</button>
        </div>
      </div>
    </div>
  </section>

  <!-- TILE 5: Parchment — Audit Log -->
  <section id="audit" class="tile tile-parchment">
    <div class="container">
      <div class="sec-head">
        <h2 class="sec-title">审计日志。</h2>
        <p class="sec-sub">实时记录每一次远程工具调用、审批决策与耗时。</p>
      </div>

      <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:20px; flex-wrap:wrap;">
        <div class="pill-group">
          <button class="filter-chip active" onclick="setAuditFilter('all', this)">全部</button>
          <button class="filter-chip" onclick="setAuditFilter('allowed', this)">已放行</button>
          <button class="filter-chip" onclick="setAuditFilter('denied', this)">已拦截</button>
        </div>
        <input id="auditSearch" class="search-pill" type="search" placeholder="搜索工具名或摘要" oninput="renderAudit()" />
      </div>

      <div class="table-wrap">
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th style="width:154px;">时间</th>
                <th style="width:146px;">工具</th>
                <th style="width:124px;">级别 / 模式</th>
                <th style="width:126px;">决策</th>
                <th style="width:74px;">耗时</th>
                <th>摘要</th>
              </tr>
            </thead>
            <tbody id="auditBody"></tbody>
          </table>
        </div>
      </div>
    </div>
  </section>

  <!-- Floating Sticky Bottom Bar (Apple 64px) -->
  <footer class="sticky-bar">
    <div class="sticky-bar-inner">
      <div id="stickyUrl" class="sticky-url">尚未配置公网 MCP URL</div>
      <div style="display:flex; align-items:center; gap:10px; flex-shrink:0;">
        <button class="btn-pearl" onclick="copyPassphrase()">复制口令</button>
        <button class="btn-primary btn-primary-sm" onclick="launchGeminiConnect()">打开 Gemini 接入</button>
      </div>
    </div>
  </footer>

  <div id="toastHost" class="toast-host"></div>

  <script>
    const isNativeApp = Boolean(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.macBridge);
    if (isNativeApp) document.body.classList.add('is-native-app');

    let currentState = null;
    let draftRoots = [];
    let rootsDirty = false;
    let auditFilter = 'all';
    let selectedProvider = 'ngrok';
    let providerTouched = false;
    let revealMap = { ownerPassphrase: false, staticClientId: false, staticClientSecret: false };
    let revokeArmed = false;
    let revokeTimer = null;

    function nativeCall(payload) {
      if (!isNativeApp) return false;
      try { window.webkit.messageHandlers.macBridge.postMessage(payload); return true; } catch { return false; }
    }

    function showToast(msg, isErr = false) {
      const host = document.getElementById('toastHost');
      const el = document.createElement('div');
      el.className = 'toast' + (isErr ? ' err' : '');
      el.textContent = msg;
      host.appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.2s';
        setTimeout(() => el.remove(), 220);
      }, 2400);
    }

    async function copyText(text, label) {
      if (!text) return;
      try { await navigator.clipboard.writeText(text); showToast('已复制 ' + label); }
      catch { nativeCall({ action: 'copy', text }); showToast('已复制 ' + label); }
    }

    function copyMcpUrl() {
      const url = currentState?.tunnel?.mcpUrl;
      if (!url) { showToast('请先在下方配置公网域名', true); location.hash = '#setup'; return; }
      copyText(url, 'MCP Server URL');
    }

    function copyPassphrase() {
      const pass = currentState?.credentials?.ownerPassphrase;
      if (pass) copyText(pass, 'Owner Passphrase');
    }

    async function openExternal(url) {
      if (nativeCall({ action: 'openUrl', url })) return;
      await fetch('/api/open-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      }).catch(() => window.open(url, '_blank'));
    }

    async function launchGeminiConnect() {
      const url = currentState?.tunnel?.mcpUrl || '';
      const pass = currentState?.credentials?.ownerPassphrase || '';
      if (url) await copyText(url, 'MCP URL');
      if (isNativeApp) {
        nativeCall({ action: 'showHud', mcpUrl: url, passphrase: pass });
        nativeCall({ action: 'openUrl', url: 'https://gemini.google.com/devmode' });
      } else {
        await openExternal('https://gemini.google.com/devmode');
      }
    }

    function selectProvider(prov) {
      selectedProvider = prov;
      providerTouched = true;
      document.querySelectorAll('[data-prov]').forEach(el => {
        el.classList.toggle('selected', el.getAttribute('data-prov') === prov);
      });
      document.querySelectorAll('.provider-pane').forEach(p => p.classList.remove('active'));
      document.getElementById('prov-' + prov).classList.add('active');
    }

    async function requestPermission(pane) {
      if (nativeCall({ action: 'requestPermission', pane })) {
        showToast('已发起系统权限请求，授权后将自动更新');
        return;
      }
      const res = await fetch('/api/open-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pane })
      });
      if (res.ok) showToast('已打开 macOS 系统设置');
      else showToast('打开系统设置失败', true);
    }

    async function saveTunnel(provider) {
      let domain = '';
      let token = '';
      if (provider === 'ngrok') {
        domain = document.getElementById('wNgrokDomain').value.trim();
        token = document.getElementById('wNgrokToken').value.trim();
      } else if (provider === 'cloudflared') {
        domain = document.getElementById('wCfDomain').value.trim();
      } else if (provider === 'tailscale') {
        domain = document.getElementById('wTsDomain').value.trim();
      }
      try {
        const res = await fetch('/api/tunnel/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider, domain, token, autoStart: true })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '配置失败');
        document.getElementById('wNgrokToken').value = '';
        await fetchState();
        showToast(data.agentStarted ? '隧道已保存并自动启动' : '隧道配置已保存');
      } catch (err) {
        showToast(err.message, true);
      }
    }

    async function testTunnel() {
      showToast('正在检测公网端点...');
      try {
        const res = await fetch('/api/tunnel/test', { method: 'POST' });
        const data = await res.json();
        if (data.ok) showToast('公网连通正常 · ' + data.latencyMs + 'ms');
        else showToast('连通失败：' + (data.error || ('HTTP ' + data.status)), true);
      } catch (err) {
        showToast('检测失败: ' + err.message, true);
      }
    }

    async function toggleAutostart(enabled) {
      const res = await fetch('/api/autostart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled })
      });
      if (res.ok) {
        await fetchState();
        showToast(enabled ? '已开启开机自启' : '已关闭开机自启');
      } else {
        showToast('更新开机自启失败', true);
      }
    }

    async function fetchState() {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        currentState = await res.json();
        if (!rootsDirty) draftRoots = [...(currentState.policy.allowedRoots || [])];
        if (!providerTouched && currentState.tunnel?.provider) {
          selectProvider(currentState.tunnel.provider);
          providerTouched = false;
        }
        render();
      } catch {
        document.getElementById('heroStatus').textContent = '本机服务未响应';
      }
    }

    async function patchPolicy(patch, msg) {
      try {
        const res = await fetch('/api/policy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch)
        });
        if (!res.ok) throw new Error(await res.text());
        rootsDirty = false;
        await fetchState();
        if (msg) showToast(msg);
      } catch (err) {
        showToast('更新失败: ' + err.message, true);
      }
    }

    function setMode(mode) {
      const names = { strict: 'Strict 严格模式', auto: 'Auto 平衡模式', turbo: 'Turbo 全速模式' };
      patchPolicy({ approvalMode: mode }, '已切换至 ' + names[mode]);
    }

    function togglePause() {
      if (!currentState) return;
      const next = !currentState.policy.paused;
      patchPolicy({ paused: next }, next ? '已紧急暂停所有远程操作' : '已恢复远程运行');
    }

    function addRoot() {
      const inp = document.getElementById('newRootInput');
      const v = inp.value.trim();
      if (!v) return;
      if (!draftRoots.includes(v)) {
        draftRoots.push(v);
        rootsDirty = true;
        renderRoots();
      }
      inp.value = '';
    }

    function removeRoot(i) {
      draftRoots.splice(i, 1);
      rootsDirty = true;
      renderRoots();
    }

    function saveGuardrails() {
      patchPolicy({
        allowedRoots: draftRoots,
        protectSensitivePaths: document.getElementById('chkSensitive').checked,
        blockCatastrophicCommands: document.getElementById('chkCatastrophic').checked,
        dialogTimeoutSeconds: Number(document.getElementById('timeoutInput').value) || 60
      }, '安全设置已保存');
    }

    async function handleRevokeClick() {
      const btn = document.getElementById('revokeBtn');
      if (!revokeArmed) {
        revokeArmed = true;
        btn.textContent = '再次点击确认撤销';
        clearTimeout(revokeTimer);
        revokeTimer = setTimeout(() => { revokeArmed = false; btn.textContent = '撤销全部令牌'; }, 4000);
        return;
      }
      revokeArmed = false;
      clearTimeout(revokeTimer);
      btn.textContent = '撤销全部令牌';
      const res = await fetch('/api/tokens/revoke-all', { method: 'POST' });
      const data = await res.json();
      await fetchState();
      showToast('已撤销 ' + (data.revokedCount ?? 0) + ' 个令牌');
    }

    function setAuditFilter(f, btn) {
      auditFilter = f;
      btn.parentElement.querySelectorAll('.filter-chip').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderAudit();
    }

    function renderRoots() {
      const el = document.getElementById('rootsList');
      el.textContent = '';
      draftRoots.forEach((r, idx) => {
        const row = document.createElement('div');
        row.className = 'list-row';
        const txt = document.createElement('span');
        txt.className = 'mono';
        txt.style.cssText = 'font-size:13px; color:#cccccc; word-break:break-all;';
        txt.textContent = r;
        const del = document.createElement('button');
        del.className = 'text-link-dark';
        del.textContent = '移除';
        del.onclick = () => removeRoot(idx);
        row.append(txt, del);
        el.appendChild(row);
      });
    }

    function renderCredentials() {
      const c = currentState.credentials || {};
      const list = document.getElementById('credList');
      list.textContent = '';
      [
        { key: 'ownerPassphrase', label: 'Owner Passphrase（授权页口令）', val: c.ownerPassphrase || '' },
        { key: 'staticClientId', label: 'Static Client ID（手动配置备用）', val: c.staticClientId || '' },
        { key: 'staticClientSecret', label: 'Static Client Secret（手动配置备用）', val: c.staticClientSecret || '' }
      ].forEach(item => {
        const row = document.createElement('div');
        row.className = 'list-row';
        const left = document.createElement('div');
        left.style.minWidth = '0';
        const title = document.createElement('div');
        title.className = 'card-title';
        title.textContent = item.label;
        const val = document.createElement('div');
        val.className = 'card-caption mono';
        val.style.marginTop = '4px';
        val.textContent = revealMap[item.key] ? item.val : '••••••••••••••••••••••••';
        left.append(title, val);

        const acts = document.createElement('div');
        acts.style.cssText = 'display:flex; gap:16px; flex-shrink:0;';
        const b1 = document.createElement('button');
        b1.className = 'text-link';
        b1.textContent = revealMap[item.key] ? '隐藏' : '显示';
        b1.onclick = () => { revealMap[item.key] = !revealMap[item.key]; renderCredentials(); };
        const b2 = document.createElement('button');
        b2.className = 'text-link';
        b2.textContent = '复制';
        b2.onclick = () => copyText(item.val, item.key);
        acts.append(b1, b2);

        row.append(left, acts);
        list.appendChild(row);
      });
    }

    function renderAudit() {
      if (!currentState) return;
      const entries = currentState.audit || [];
      const q = (document.getElementById('auditSearch').value || '').trim().toLowerCase();
      const filtered = entries.filter(e => {
        const ok = (e.decision || '').startsWith('allowed');
        if (auditFilter === 'allowed' && !ok) return false;
        if (auditFilter === 'denied' && ok) return false;
        if (q && !((e.tool || '') + ' ' + (e.summary || '') + ' ' + (e.error || '')).toLowerCase().includes(q)) return false;
        return true;
      });
      const tbody = document.getElementById('auditBody');
      tbody.textContent = '';
      if (!filtered.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 6;
        td.style.cssText = 'text-align:center; padding:36px; color:var(--ink-48);';
        td.textContent = '暂无匹配的审计记录';
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }
      for (const e of filtered) {
        const tr = document.createElement('tr');
        const td1 = document.createElement('td'); td1.className = 'mono'; td1.style.fontSize = '12px'; td1.textContent = (e.ts || '').replace('T', ' ').slice(0, 19);
        const td2 = document.createElement('td'); td2.className = 'mono'; td2.style.fontWeight = '600'; td2.style.color = 'var(--ink)'; td2.textContent = e.tool || '';
        const td3 = document.createElement('td'); td3.className = 'mono'; td3.style.fontSize = '12px'; td3.textContent = (e.tier || '') + ' / ' + (e.mode || '');
        const td4 = document.createElement('td');
        const ok = (e.decision || '').startsWith('allowed');
        td4.className = ok ? 'status-text-ok' : 'status-text-bad';
        td4.textContent = e.decision || '';
        const td5 = document.createElement('td'); td5.className = 'mono'; td5.style.fontSize = '12px'; td5.textContent = (e.durationMs ?? 0) + 'ms';
        const td6 = document.createElement('td'); td6.textContent = e.error ? (e.summary + ' → ' + e.error) : (e.summary || '');
        tr.append(td1, td2, td3, td4, td5, td6);
        tbody.appendChild(tr);
      }
    }

    function render() {
      if (!currentState) return;
      const p = currentState.policy;
      const o = currentState.oauth || {};
      const t = currentState.tunnel;
      const env = currentState.environment || {};
      const perms = currentState.permissions || {};

      // Hero & Nav status
      const dot = document.getElementById('heroDot');
      const st = document.getElementById('heroStatus');
      const pauseBtn = document.getElementById('pauseBtn');
      if (p.paused) {
        dot.className = 'status-dot paused';
        st.textContent = '已紧急暂停 · 拒绝所有远程请求';
        pauseBtn.textContent = '恢复运行';
      } else {
        dot.className = 'status-dot ok';
        st.textContent = '运行中 · ' + p.approvalMode.toUpperCase() + ' 模式 · ' + (o.activeAccessTokens ?? 0) + ' 个活跃令牌';
        pauseBtn.textContent = '紧急暂停';
      }

      // Permissions
      const acc = Boolean(perms.accessibility);
      const scr = Boolean(perms.screenRecording);
      const accS = document.getElementById('accStatus');
      accS.textContent = acc ? '已授权' : '未授权';
      accS.className = acc ? 'status-text-ok' : 'status-text-warn';
      document.getElementById('accBtn').textContent = acc ? '查看设置' : '立即授权';

      const scrS = document.getElementById('scrStatus');
      scrS.textContent = scr ? '已授权' : '未授权';
      scrS.className = scr ? 'status-text-ok' : 'status-text-warn';
      document.getElementById('scrBtn').textContent = scr ? '查看设置' : '立即授权';

      document.getElementById('step1Text').textContent = (acc && scr) ? '已全部授权' : ((acc || scr) ? '已完成 1/2' : '待授权');
      document.getElementById('step2Text').textContent = t?.mcpUrl ? ('当前已选：' + t.provider) : '未配置';
      document.getElementById('step3Text').textContent = env.autostartEnabled ? '已开启' : '未开启';

      // Tunnel inputs
      if (t?.domain) {
        const dEl = document.getElementById('wNgrokDomain');
        if (document.activeElement !== dEl && t.provider === 'ngrok') dEl.value = t.domain;
        const cEl = document.getElementById('wCfDomain');
        if (document.activeElement !== cEl && t.provider === 'cloudflared') cEl.value = t.domain;
        const tsEl = document.getElementById('wTsDomain');
        if (document.activeElement !== tsEl && t.provider === 'tailscale') tsEl.value = t.domain;
      }
      document.getElementById('ngrokTokenHint').textContent = env.hasNgrokToken ? '（本机已配置，可留空）' : '';
      document.getElementById('cfEnvHint').textContent = env.hasCloudflared ? '本机已安装 cloudflared' : '未检测到 cloudflared（可运行 brew install cloudflared）';
      document.getElementById('tsEnvHint').textContent = env.hasTailscale ? '本机已安装 Tailscale' : '未检测到 Tailscale，请先安装并登录';

      document.getElementById('stickyUrl').textContent = t?.mcpUrl || '尚未配置公网 MCP URL — 请在上方步骤 02 选择隧道方案';
      document.getElementById('chkAutostart').checked = Boolean(env.autostartEnabled);

      // Security
      document.getElementById('btnStrict').classList.toggle('selected', p.approvalMode === 'strict');
      document.getElementById('btnAuto').classList.toggle('selected', p.approvalMode === 'auto');
      document.getElementById('btnTurbo').classList.toggle('selected', p.approvalMode === 'turbo');
      document.getElementById('chkSensitive').checked = Boolean(p.protectSensitivePaths);
      document.getElementById('chkCatastrophic').checked = Boolean(p.blockCatastrophicCommands);
      const tInput = document.getElementById('timeoutInput');
      if (document.activeElement !== tInput) tInput.value = String(p.dialogTimeoutSeconds ?? 60);

      document.getElementById('oauthStatsTitle').textContent =
        '已注册客户端: ' + (o.clientCount ?? 0) + ' · 有效 Access Token: ' + (o.activeAccessTokens ?? 0);

      renderRoots();
      renderCredentials();
      renderAudit();
    }

    fetchState();
    setInterval(fetchState, 2500);
  </script>
</body>
</html>`;
