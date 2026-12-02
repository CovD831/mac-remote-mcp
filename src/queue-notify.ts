import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import crypto from "node:crypto";
import { ensureDataDir, getDataDir } from "./config.js";

export interface QueueNotifyConfig {
  enabled: boolean;
  /** Sender email address (supports Gmail, QQ, 163, 126, Foxmail, Aliyun, or custom SMTP) */
  senderEmail: string;
  /** SMTP auth code / app password */
  senderPassword: string;
  /** Optional explicit recipient Gmail; when empty, auto-detected from local Google Drive or falls back to senderEmail (if Gmail) */
  recipientEmail: string;
  /** Optional custom SMTP host; when empty, auto-inferred from senderEmail domain */
  smtpHost: string;
  /** SMTP TLS port (default 465) */
  smtpPort: number;
  subjectTag: string;
  updatedAt: string;
  lastTestStatus: "ok" | "error" | "";
  lastTestAt: string;
  lastTestMessage: string;
  /** Legacy compatibility fields */
  gmailUser: string;
  gmailAppPassword: string;
}

export interface SmtpInference {
  host: string;
  port: number;
  provider: string;
}

const KNOWN_SMTP_DOMAINS: Record<string, SmtpInference> = {
  "gmail.com": { host: "smtp.gmail.com", port: 465, provider: "Gmail" },
  "googlemail.com": { host: "smtp.gmail.com", port: 465, provider: "Gmail" },
  "qq.com": { host: "smtp.qq.com", port: 465, provider: "QQ 邮箱" },
  "foxmail.com": { host: "smtp.qq.com", port: 465, provider: "Foxmail / QQ" },
  "163.com": { host: "smtp.163.com", port: 465, provider: "163 邮箱" },
  "126.com": { host: "smtp.126.com", port: 465, provider: "126 邮箱" },
  "yeah.net": { host: "smtp.yeah.net", port: 465, provider: "Yeah 邮箱" },
  "sina.com": { host: "smtp.sina.com", port: 465, provider: "新浪邮箱" },
  "sina.cn": { host: "smtp.sina.cn", port: 465, provider: "新浪邮箱" },
  "aliyun.com": { host: "smtp.aliyun.com", port: 465, provider: "阿里邮箱" },
  "feishu.cn": { host: "smtp.feishu.cn", port: 465, provider: "飞书邮箱" },
  "larksuite.com": { host: "smtp.larksuite.com", port: 465, provider: "Lark Mail" },
};

export function inferSmtpServer(email: string): SmtpInference {
  const cleaned = email.trim().toLowerCase();
  const atIdx = cleaned.lastIndexOf("@");
  if (atIdx < 0) return { host: "", port: 465, provider: "" };
  const domain = cleaned.slice(atIdx + 1);
  return KNOWN_SMTP_DOMAINS[domain] || { host: "", port: 465, provider: "自定义 SMTP" };
}

/**
 * Auto-detect the user's Google account email from local Google Drive for Desktop CloudStorage folder name
 * (e.g. ~/Library/CloudStorage/GoogleDrive-name@gmail.com).
 */
export function detectRecipientGmail(): string {
  const cloudStorage = path.join(os.homedir(), "Library", "CloudStorage");
  if (!fs.existsSync(cloudStorage)) return "";
  try {
    const entries = fs.readdirSync(cloudStorage);
    for (const entry of entries) {
      const m = entry.match(/^GoogleDrive-([^/\s]+@[^/\s]+)$/i);
      if (m && m[1]) {
        return m[1].trim();
      }
    }
  } catch {
    // ignore permission errors
  }
  return "";
}

function getNotifyConfigPath(): string {
  return path.join(getDataDir(), "notify.json");
}

export function loadQueueNotifyConfig(): QueueNotifyConfig {
  const p = getNotifyConfigPath();
  const empty: QueueNotifyConfig = {
    enabled: false,
    senderEmail: "",
    senderPassword: "",
    recipientEmail: "",
    smtpHost: "",
    smtpPort: 465,
    subjectTag: "[MCP-QUEUE]",
    updatedAt: "",
    lastTestStatus: "",
    lastTestAt: "",
    lastTestMessage: "",
    gmailUser: "",
    gmailAppPassword: "",
  };
  if (!fs.existsSync(p)) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<QueueNotifyConfig>;
    const senderEmail =
      (typeof raw.senderEmail === "string" && raw.senderEmail.trim()) ||
      (typeof raw.gmailUser === "string" && raw.gmailUser.trim()) ||
      "";
    const senderPassword =
      (typeof raw.senderPassword === "string" && raw.senderPassword.replace(/\s+/g, "")) ||
      (typeof raw.gmailAppPassword === "string" && raw.gmailAppPassword.replace(/\s+/g, "")) ||
      "";
    const recipientEmail = typeof raw.recipientEmail === "string" ? raw.recipientEmail.trim() : "";
    const smtpHost = typeof raw.smtpHost === "string" ? raw.smtpHost.trim() : "";
    const smtpPort =
      typeof raw.smtpPort === "number" && Number.isFinite(raw.smtpPort) && raw.smtpPort > 0
        ? Math.floor(raw.smtpPort)
        : 465;
    const subjectTag =
      typeof raw.subjectTag === "string" && raw.subjectTag.trim()
        ? raw.subjectTag.trim()
        : "[MCP-QUEUE]";
    return {
      enabled: Boolean(raw.enabled),
      senderEmail,
      senderPassword,
      recipientEmail,
      smtpHost,
      smtpPort,
      subjectTag,
      updatedAt: raw.updatedAt || "",
      lastTestStatus:
        raw.lastTestStatus === "ok" || raw.lastTestStatus === "error" ? raw.lastTestStatus : "",
      lastTestAt: typeof raw.lastTestAt === "string" ? raw.lastTestAt : "",
      lastTestMessage: typeof raw.lastTestMessage === "string" ? raw.lastTestMessage : "",
      gmailUser: senderEmail,
      gmailAppPassword: senderPassword,
    };
  } catch {
    return empty;
  }
}

export function getEffectiveNotifyParams(cfg: QueueNotifyConfig): {
  senderEmail: string;
  senderPassword: string;
  recipientEmail: string;
  detectedRecipientEmail: string;
  smtpHost: string;
  smtpPort: number;
  inferredHost: string;
  inferredProvider: string;
} {
  const detectedRecipientEmail = detectRecipientGmail();
  const senderEmail = cfg.senderEmail || cfg.gmailUser || "";
  const senderPassword = cfg.senderPassword || cfg.gmailAppPassword || "";
  const inferred = inferSmtpServer(senderEmail);
  const smtpHost = cfg.smtpHost || inferred.host;
  const smtpPort = cfg.smtpPort || inferred.port || 465;
  const recipientEmail =
    cfg.recipientEmail ||
    detectedRecipientEmail ||
    (senderEmail.toLowerCase().endsWith("@gmail.com") ? senderEmail : "");
  return {
    senderEmail,
    senderPassword,
    recipientEmail,
    detectedRecipientEmail,
    smtpHost,
    smtpPort,
    inferredHost: inferred.host,
    inferredProvider: inferred.provider,
  };
}

export function saveQueueNotifyConfig(patch: Partial<QueueNotifyConfig>): QueueNotifyConfig {
  ensureDataDir();
  const current = loadQueueNotifyConfig();
  const nextSender =
    typeof patch.senderEmail === "string"
      ? patch.senderEmail.trim()
      : typeof patch.gmailUser === "string"
        ? patch.gmailUser.trim()
        : current.senderEmail;
  const rawPass =
    typeof patch.senderPassword === "string" && patch.senderPassword.trim()
      ? patch.senderPassword.replace(/\s+/g, "")
      : typeof patch.gmailAppPassword === "string" && patch.gmailAppPassword.trim()
        ? patch.gmailAppPassword.replace(/\s+/g, "")
        : current.senderPassword;
  const nextRecipient =
    typeof patch.recipientEmail === "string"
      ? patch.recipientEmail.trim()
      : current.recipientEmail;
  const nextHost =
    typeof patch.smtpHost === "string" ? patch.smtpHost.trim() : current.smtpHost;
  const nextPort =
    typeof patch.smtpPort === "number" && Number.isFinite(patch.smtpPort) && patch.smtpPort > 0
      ? Math.floor(patch.smtpPort)
      : current.smtpPort || 465;

  const next: QueueNotifyConfig = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    senderEmail: nextSender,
    senderPassword: rawPass,
    recipientEmail: nextRecipient,
    smtpHost: nextHost,
    smtpPort: nextPort,
    subjectTag:
      typeof patch.subjectTag === "string" && patch.subjectTag.trim()
        ? patch.subjectTag.trim()
        : current.subjectTag || "[MCP-QUEUE]",
    updatedAt: new Date().toISOString(),
    lastTestStatus:
      patch.lastTestStatus !== undefined ? patch.lastTestStatus : current.lastTestStatus,
    lastTestAt: patch.lastTestAt !== undefined ? patch.lastTestAt : current.lastTestAt,
    lastTestMessage:
      patch.lastTestMessage !== undefined ? patch.lastTestMessage : current.lastTestMessage,
    // Keep legacy fields mirrored for backward compatibility
    gmailUser: nextSender,
    gmailAppPassword: rawPass,
  };
  const p = getNotifyConfigPath();
  const tmp = `${p}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, p);
  return next;
}

export function recordQueueNotifyTestResult(ok: boolean, message: string): QueueNotifyConfig {
  return saveQueueNotifyConfig({
    lastTestStatus: ok ? "ok" : "error",
    lastTestAt: new Date().toISOString(),
    lastTestMessage: message,
  });
}

/**
 * Pure Node.js TLS SMTP client (cross-platform: macOS / Windows / Linux, zero external deps).
 * Supports Gmail, QQ Mail, 163, 126, Foxmail, Aliyun, Feishu, and custom implicit-TLS SMTP servers (port 465).
 */
export async function sendSmtpTrigger(opts: {
  senderEmail?: string;
  senderPassword?: string;
  recipientEmail?: string;
  smtpHost?: string;
  smtpPort?: number;
  /** Legacy aliases */
  gmailUser?: string;
  gmailAppPassword?: string;
  subject: string;
  body: string;
}): Promise<void> {
  const user = (opts.senderEmail || opts.gmailUser || "").trim();
  const pass = (opts.senderPassword || opts.gmailAppPassword || "").replace(/\s+/g, "");
  const to = (opts.recipientEmail || detectRecipientGmail() || user).trim();
  const inferred = inferSmtpServer(user);
  const host = (opts.smtpHost || inferred.host || "").trim();
  const port = opts.smtpPort || inferred.port || 465;

  if (!user || !pass) {
    throw new Error("发件邮箱或 SMTP 授权码未配置");
  }
  if (!to || !to.includes("@")) {
    throw new Error("未能自动识别接收唤醒的 Gemini 邮箱，请点击「修改」手动填写");
  }
  if (!host) {
    throw new Error("无法自动识别该邮箱的 SMTP 服务器，请展开「自定义 SMTP」填写服务器地址");
  }

  if (process.env.NODE_ENV === "test" && process.env.MCP_NOTIFY_MOCK) {
    if (process.env.MCP_NOTIFY_MOCK === "fail") {
      throw new Error("SMTP 错误 (535): Mock authentication failed");
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      { host, port, servername: host, timeout: 15000 },
      () => {}
    );

    let buffer = "";
    let step = 0;
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      try {
        socket.end();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve();
    };

    const sendLine = (line: string) => {
      socket.write(line + "\r\n");
    };

    const encodedSubject = `=?UTF-8?B?${Buffer.from(opts.subject, "utf8").toString("base64")}?=`;
    const msgData = [
      `From: <${user}>`,
      `To: <${to}>`,
      `Subject: ${encodedSubject}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/plain; charset=UTF-8`,
      ``,
      opts.body.replace(/\r?\n/g, "\r\n"),
      `.`,
    ].join("\r\n");

    const commands: Array<{ expect: number; send: () => void }> = [
      { expect: 220, send: () => sendLine("EHLO mac-remote-mcp.local") },
      { expect: 250, send: () => sendLine("AUTH LOGIN") },
      { expect: 334, send: () => sendLine(Buffer.from(user, "utf8").toString("base64")) },
      { expect: 334, send: () => sendLine(Buffer.from(pass, "utf8").toString("base64")) },
      { expect: 235, send: () => sendLine(`MAIL FROM:<${user}>`) },
      { expect: 250, send: () => sendLine(`RCPT TO:<${to}>`) },
      { expect: 250, send: () => sendLine("DATA") },
      { expect: 354, send: () => sendLine(msgData) },
      { expect: 250, send: () => sendLine("QUIT") },
    ];

    socket.on("timeout", () => finish(new Error(`连接 ${host}:${port} 超时`)));
    socket.on("error", (err) => finish(err));

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line) continue;
        if (/^\d{3}-/.test(line)) continue;
        const m = line.match(/^(\d{3})\s/);
        if (!m) continue;
        const code = Number(m[1]);
        const cur = commands[step];
        if (!cur) {
          finish();
          return;
        }
        if (code !== cur.expect) {
          finish(new Error(`SMTP 错误 (${code}): ${line}`));
          return;
        }
        step++;
        cur.send();
        if (step >= commands.length) {
          setTimeout(() => finish(), 150);
          return;
        }
      }
    });
  });
}

// Backward-compatible alias
export const sendGmailTrigger = sendSmtpTrigger;

export async function notifyQueueTaskSubmitted(task: {
  id: string;
  title: string;
  project?: string;
  routeKey?: string;
  driveMode?: "tunnel" | "drive" | "hybrid";
  driveFolderName?: string;
}): Promise<{ sent: boolean; error?: string }> {
  const cfg = loadQueueNotifyConfig();
  const eff = getEffectiveNotifyParams(cfg);
  if (!cfg.enabled || !eff.senderEmail || !eff.senderPassword || !eff.recipientEmail || !eff.smtpHost) {
    return { sent: false };
  }
  const folder = task.driveFolderName || "MacRemoteMCP-Queue";
  const mode = task.driveMode || "tunnel";
  const instructionLine =
    mode === "drive"
      ? `请从 Google Drive 读取「${folder}/inbox/${task.id}.md」，执行后以 application/json 格式在 Google Drive 的「${folder}/outbox/」创建「${task.id}-result.json」（含 summary 和 resultMarkdown 字段）。`
      : mode === "hybrid"
        ? `请优先通过 Local Bridge 调用 queue_claim_task(taskId="${task.id}") 领取并实时上报进度；若本机隧道暂不可达，可直接读取 Google Drive「${folder}/inbox/${task.id}.md」并以 application/json 格式写入「${folder}/outbox/${task.id}-result.json」（含 summary 和 resultMarkdown）。`
        : `请通过 Local Bridge 调用 queue_claim_task(taskId="${task.id}") 领取并执行该任务。`;
  try {
    await sendSmtpTrigger({
      senderEmail: eff.senderEmail,
      senderPassword: eff.senderPassword,
      recipientEmail: eff.recipientEmail,
      smtpHost: eff.smtpHost,
      smtpPort: eff.smtpPort,
      subject: `${cfg.subjectTag}${task.routeKey ? `[${task.routeKey}]` : ""} ${task.id} - ${task.title}`,
      body: [
        `Mac Remote MCP 本地异步队列收到新任务：`,
        `Task ID: ${task.id}`,
        `Title: ${task.title}`,
        task.project ? `Project: ${task.project}` : "",
        task.routeKey ? `Route: ${task.routeKey}` : "",
        `Transport: ${mode}`,
        ``,
        instructionLine,
      ]
        .filter(Boolean)
        .join("\n"),
    });
    return { sent: true };
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : String(err) };
  }
}
