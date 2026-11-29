import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import crypto from "node:crypto";
import { ensureDataDir, getDataDir } from "./config.js";

export interface QueueNotifyConfig {
  enabled: boolean;
  gmailUser: string;
  gmailAppPassword: string;
  subjectTag: string;
  updatedAt: string;
}

function getNotifyConfigPath(): string {
  return path.join(getDataDir(), "notify.json");
}

export function loadQueueNotifyConfig(): QueueNotifyConfig {
  const p = getNotifyConfigPath();
  if (!fs.existsSync(p)) {
    return {
      enabled: false,
      gmailUser: "",
      gmailAppPassword: "",
      subjectTag: "[MCP-QUEUE]",
      updatedAt: "",
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<QueueNotifyConfig>;
    return {
      enabled: Boolean(raw.enabled),
      gmailUser: typeof raw.gmailUser === "string" ? raw.gmailUser.trim() : "",
      gmailAppPassword: typeof raw.gmailAppPassword === "string" ? raw.gmailAppPassword.replace(/\s+/g, "") : "",
      subjectTag: typeof raw.subjectTag === "string" && raw.subjectTag.trim() ? raw.subjectTag.trim() : "[MCP-QUEUE]",
      updatedAt: raw.updatedAt || "",
    };
  } catch {
    return {
      enabled: false,
      gmailUser: "",
      gmailAppPassword: "",
      subjectTag: "[MCP-QUEUE]",
      updatedAt: "",
    };
  }
}

export function saveQueueNotifyConfig(patch: Partial<QueueNotifyConfig>): QueueNotifyConfig {
  ensureDataDir();
  const current = loadQueueNotifyConfig();
  const next: QueueNotifyConfig = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    gmailUser: typeof patch.gmailUser === "string" ? patch.gmailUser.trim() : current.gmailUser,
    gmailAppPassword:
      typeof patch.gmailAppPassword === "string" && patch.gmailAppPassword.trim()
        ? patch.gmailAppPassword.replace(/\s+/g, "")
        : current.gmailAppPassword,
    subjectTag:
      typeof patch.subjectTag === "string" && patch.subjectTag.trim()
        ? patch.subjectTag.trim()
        : current.subjectTag || "[MCP-QUEUE]",
    updatedAt: new Date().toISOString(),
  };
  const p = getNotifyConfigPath();
  const tmp = `${p}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, p);
  return next;
}

/**
 * Pure Node.js TLS SMTP client (cross-platform: macOS / Windows / Linux, zero external deps).
 * Sends a lightweight trigger email to the user's own Gmail via smtp.gmail.com:465.
 */
export async function sendGmailTrigger(opts: {
  gmailUser: string;
  gmailAppPassword: string;
  subject: string;
  body: string;
}): Promise<void> {
  const user = opts.gmailUser.trim();
  const pass = opts.gmailAppPassword.replace(/\s+/g, "");
  if (!user || !pass) {
    throw new Error("Gmail 邮箱或应用专用密码未配置");
  }

  if (process.env.NODE_ENV === "test" && process.env.MCP_NOTIFY_MOCK) {
    if (process.env.MCP_NOTIFY_MOCK === "fail") {
      throw new Error("SMTP 错误 (535): Mock authentication failed");
    }
    return;
  }

  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      { host: "smtp.gmail.com", port: 465, servername: "smtp.gmail.com", timeout: 12000 },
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
      `To: <${user}>`,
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
      { expect: 250, send: () => sendLine(`RCPT TO:<${user}>`) },
      { expect: 250, send: () => sendLine("DATA") },
      { expect: 354, send: () => sendLine(msgData) },
      { expect: 250, send: () => sendLine("QUIT") },
    ];

    socket.on("timeout", () => finish(new Error("连接 smtp.gmail.com:465 超时")));
    socket.on("error", (err) => finish(err));

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line) continue;
        // Wait for final line of multi-line SMTP response (space after 3-digit code)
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

export async function notifyQueueTaskSubmitted(task: {
  id: string;
  title: string;
  project?: string;
  driveMode?: "tunnel" | "drive" | "hybrid";
  driveFolderName?: string;
}): Promise<{ sent: boolean; error?: string }> {
  const cfg = loadQueueNotifyConfig();
  if (!cfg.enabled || !cfg.gmailUser || !cfg.gmailAppPassword) {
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
    await sendGmailTrigger({
      gmailUser: cfg.gmailUser,
      gmailAppPassword: cfg.gmailAppPassword,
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
