import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { ensureDataDir, getDataDir } from "./config.js";
import { atomicWriteJsonSync, withFileLockSync } from "./file-lock.js";
import { getSecret, setSecret } from "./keychain.js";

const SMTP_SECRET_ACCOUNT = "smtp-password";

export interface QueueNotifyConfig {
  enabled: boolean;
  /** Sender email address (supports Gmail, QQ, 163, 126, Foxmail, Aliyun, Outlook, iCloud, or custom SMTP) */
  senderEmail: string;
  /** SMTP auth code / app password (stored in macOS Keychain; never persisted plaintext on disk) */
  senderPassword: string;
  /** Optional explicit recipient Gmail; when empty, auto-detected from local Google Drive or falls back to senderEmail (if Gmail) */
  recipientEmail: string;
  /** Optional custom SMTP host; when empty, auto-inferred from senderEmail domain */
  smtpHost: string;
  /** SMTP TLS/STARTTLS port (default 465; 587 uses STARTTLS) */
  smtpPort: number;
  subjectTag: string;
  updatedAt: string;
  lastTestStatus: "ok" | "error" | "";
  lastTestAt: string;
  lastTestMessage: string;
  passwordInKeychain?: boolean;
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
  "outlook.com": { host: "smtp.office365.com", port: 587, provider: "Outlook / Office 365" },
  "hotmail.com": { host: "smtp.office365.com", port: 587, provider: "Outlook / Office 365" },
  "live.com": { host: "smtp.office365.com", port: 587, provider: "Outlook / Office 365" },
  "icloud.com": { host: "smtp.mail.me.com", port: 587, provider: "iCloud Mail" },
  "me.com": { host: "smtp.mail.me.com", port: 587, provider: "iCloud Mail" },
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

function createEmptyNotifyConfig(): QueueNotifyConfig {
  return {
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
    passwordInKeychain: false,
    gmailUser: "",
    gmailAppPassword: "",
  };
}

function parseNotifyDiskJson(raw: Partial<QueueNotifyConfig>): {
  config: QueueNotifyConfig;
  legacyPlaintextPassword: string;
} {
  const senderEmail =
    (typeof raw.senderEmail === "string" && raw.senderEmail.trim()) ||
    (typeof raw.gmailUser === "string" && raw.gmailUser.trim()) ||
    "";
  const legacyPlaintextPassword =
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
    config: {
      enabled: Boolean(raw.enabled),
      senderEmail,
      senderPassword: "",
      recipientEmail,
      smtpHost,
      smtpPort,
      subjectTag,
      updatedAt: raw.updatedAt || "",
      lastTestStatus:
        raw.lastTestStatus === "ok" || raw.lastTestStatus === "error" ? raw.lastTestStatus : "",
      lastTestAt: typeof raw.lastTestAt === "string" ? raw.lastTestAt : "",
      lastTestMessage: typeof raw.lastTestMessage === "string" ? raw.lastTestMessage : "",
      passwordInKeychain: Boolean(raw.passwordInKeychain),
      gmailUser: senderEmail,
      gmailAppPassword: "",
    },
    legacyPlaintextPassword,
  };
}

function readNotifyConfigDiskUnlocked(): {
  config: QueueNotifyConfig;
  legacyPlaintextPassword: string;
} {
  const p = getNotifyConfigPath();
  if (!fs.existsSync(p)) {
    return { config: createEmptyNotifyConfig(), legacyPlaintextPassword: "" };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<QueueNotifyConfig>;
    return parseNotifyDiskJson(raw);
  } catch {
    return { config: createEmptyNotifyConfig(), legacyPlaintextPassword: "" };
  }
}

export function loadQueueNotifyConfig(): QueueNotifyConfig {
  const p = getNotifyConfigPath();
  const initial = readNotifyConfigDiskUnlocked();
  if (initial.legacyPlaintextPassword) {
    withFileLockSync(p, () => {
      const latest = readNotifyConfigDiskUnlocked();
      if (latest.legacyPlaintextPassword) {
        setSecret(SMTP_SECRET_ACCOUNT, latest.legacyPlaintextPassword);
        const sanitized: QueueNotifyConfig = {
          ...latest.config,
          senderPassword: "",
          gmailAppPassword: "",
          passwordInKeychain: true,
        };
        ensureDataDir();
        atomicWriteJsonSync(p, sanitized, 0o600);
      }
    });
  }

  const current = readNotifyConfigDiskUnlocked().config;
  const keychainPass = getSecret(SMTP_SECRET_ACCOUNT);
  return {
    ...current,
    senderPassword: keychainPass,
    gmailAppPassword: keychainPass,
    passwordInKeychain: Boolean(keychainPass) || Boolean(current.passwordInKeychain),
  };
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
  const p = getNotifyConfigPath();
  return withFileLockSync(p, () => {
    const disk = readNotifyConfigDiskUnlocked();
    if (disk.legacyPlaintextPassword) {
      setSecret(SMTP_SECRET_ACCOUNT, disk.legacyPlaintextPassword);
    }
    const current = disk.config;
    const existingPass = getSecret(SMTP_SECRET_ACCOUNT);

    const nextSender =
      typeof patch.senderEmail === "string"
        ? patch.senderEmail.trim()
        : typeof patch.gmailUser === "string"
          ? patch.gmailUser.trim()
          : current.senderEmail;

    const suppliedPass =
      typeof patch.senderPassword === "string" && patch.senderPassword.trim()
        ? patch.senderPassword.replace(/\s+/g, "")
        : typeof patch.gmailAppPassword === "string" && patch.gmailAppPassword.trim()
          ? patch.gmailAppPassword.replace(/\s+/g, "")
          : "";

    let effectivePass = existingPass;
    if (suppliedPass) {
      setSecret(SMTP_SECRET_ACCOUNT, suppliedPass);
      effectivePass = suppliedPass;
    }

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

    const diskPayload: QueueNotifyConfig = {
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
      senderEmail: nextSender,
      senderPassword: "",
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
      passwordInKeychain: Boolean(effectivePass),
      gmailUser: nextSender,
      gmailAppPassword: "",
    };

    atomicWriteJsonSync(p, diskPayload, 0o600);
    return {
      ...diskPayload,
      senderPassword: effectivePass,
      gmailAppPassword: effectivePass,
    };
  });
}

export function recordQueueNotifyTestResult(ok: boolean, message: string): QueueNotifyConfig {
  return saveQueueNotifyConfig({
    lastTestStatus: ok ? "ok" : "error",
    lastTestAt: new Date().toISOString(),
    lastTestMessage: message,
  });
}

/**
 * Applies RFC 5321 §4.5.2 dot-stuffing and CRLF line normalization to an SMTP message body.
 */
export function dotStuffSmtpBody(body: string): string {
  return body
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

/**
 * Pure Node.js TLS/STARTTLS SMTP client (cross-platform, zero external deps).
 * Supports Gmail, QQ, 163, 126, Foxmail, Aliyun, Feishu, Outlook/Office365 (587 STARTTLS),
 * iCloud (587 STARTTLS), and custom implicit-TLS (465) or STARTTLS (587) SMTP servers.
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

  if (/[\r\n]/.test(user) || /[\r\n]/.test(to)) {
    throw new Error("邮箱地址不能包含换行符");
  }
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

  const cleanSubject = opts.subject.replace(/[\r\n]+/g, " ").trim();
  const encodedSubject = `=?UTF-8?B?${Buffer.from(cleanSubject, "utf8").toString("base64")}?=`;
  const stuffedBody = dotStuffSmtpBody(opts.body);
  const msgData = [
    `From: <${user}>`,
    `To: <${to}>`,
    `Subject: ${encodedSubject}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=UTF-8`,
    ``,
    stuffedBody,
    `.`,
  ].join("\r\n");

  const useStartTls = port === 587;

  return new Promise((resolve, reject) => {
    let activeSocket: net.Socket | tls.TLSSocket;
    let buffer = "";
    let step = 0;
    let settled = false;
    let upgraded = !useStartTls;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      try {
        activeSocket.end();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve();
    };

    const sendLine = (line: string) => {
      activeSocket.write(line + "\r\n");
    };

    const postTlsCommands: Array<{ expect: number; send: () => void }> = [
      { expect: 250, send: () => sendLine("AUTH LOGIN") },
      { expect: 334, send: () => sendLine(Buffer.from(user, "utf8").toString("base64")) },
      { expect: 334, send: () => sendLine(Buffer.from(pass, "utf8").toString("base64")) },
      { expect: 235, send: () => sendLine(`MAIL FROM:<${user}>`) },
      { expect: 250, send: () => sendLine(`RCPT TO:<${to}>`) },
      { expect: 250, send: () => sendLine("DATA") },
      { expect: 354, send: () => sendLine(msgData) },
      { expect: 250, send: () => sendLine("QUIT") },
    ];

    const commands: Array<{ expect: number; send: () => void; upgradeStartTls?: boolean }> = useStartTls
      ? [
          { expect: 220, send: () => sendLine("EHLO mac-remote-mcp.local") },
          { expect: 250, send: () => sendLine("STARTTLS") },
          { expect: 220, send: () => {}, upgradeStartTls: true },
          ...postTlsCommands,
        ]
      : [
          { expect: 220, send: () => sendLine("EHLO mac-remote-mcp.local") },
          ...postTlsCommands,
        ];

    const onTimeout = () => finish(new Error(`连接 ${host}:${port} 超时`));
    const onError = (err: Error) => finish(err);

    const onData = (chunk: Buffer | string) => {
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

        if (cur.upgradeStartTls && !upgraded) {
          upgraded = true;
          const plain = activeSocket;
          plain.removeListener("data", onData);
          plain.removeListener("error", onError);
          plain.removeListener("timeout", onTimeout);
          buffer = "";

          const tlsSock = tls.connect(
            { socket: plain, servername: host, timeout: 15000 },
            () => {
              sendLine("EHLO mac-remote-mcp.local");
            }
          );
          activeSocket = tlsSock;
          tlsSock.on("timeout", onTimeout);
          tlsSock.on("error", onError);
          tlsSock.on("data", onData);
          return;
        }

        cur.send();
        if (step >= commands.length) {
          setTimeout(() => finish(), 150);
          return;
        }
      }
    };

    if (useStartTls) {
      activeSocket = net.connect({ host, port, timeout: 15000 });
    } else {
      activeSocket = tls.connect({ host, port, servername: host, timeout: 15000 });
    }

    activeSocket.on("timeout", onTimeout);
    activeSocket.on("error", onError);
    activeSocket.on("data", onData);
  });
}

// Backward-compatible alias
export const sendGmailTrigger = sendSmtpTrigger;

export async function notifyQueueTaskSubmitted(task: {
  id: string;
  title: string;
  project?: string;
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
      subject: `${cfg.subjectTag} ${task.id} - ${task.title}`,
      body: [
        `Mac Remote MCP 本地异步队列收到新任务：`,
        `Task ID: ${task.id}`,
        `Title: ${task.title}`,
        task.project ? `Project: ${task.project}` : "",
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
