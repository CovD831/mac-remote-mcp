import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { ensureDataDir, getDataDir, HELPER_BINARY } from "./config.js";
import type { QueueTask } from "./tools/queue.js";

export type QueueTransportMode = "tunnel" | "drive" | "hybrid";

export interface DriveBridgeConfig {
  mode: QueueTransportMode;
  driveRoot: string;
  folderName: string;
  updatedAt: string;
}

export interface DriveBridgeStatus {
  mode: QueueTransportMode;
  driveRoot: string;
  folderName: string;
  queueDir: string;
  inboxDir: string;
  outboxDir: string;
  ready: boolean;
  detectedRoots: string[];
  lastSyncAt: string;
  lastError: string;
}

let lastSyncAt = "";
let lastError = "";
let lastPollMs = 0;

function getDriveConfigPath(): string {
  return path.join(getDataDir(), "drive-bridge.json");
}

function normalizeMode(raw: unknown): QueueTransportMode {
  if (raw === "drive" || raw === "hybrid" || raw === "tunnel") return raw;
  return "tunnel";
}

function normalizeFolderName(raw: unknown): string {
  const cleaned = typeof raw === "string" ? raw.trim().replace(/[\\/]+/g, "-") : "";
  return cleaned || "MacRemoteMCP-Queue";
}

export function detectGoogleDriveRoots(): string[] {
  const home = os.homedir();
  const candidates: string[] = [];

  // macOS Google Drive for Desktop (File Provider)
  const cloudStorage = path.join(home, "Library", "CloudStorage");
  if (fs.existsSync(cloudStorage)) {
    try {
      const entries = fs.readdirSync(cloudStorage);
      for (const entry of entries) {
        if (!entry.toLowerCase().startsWith("googledrive")) continue;
        const base = path.join(cloudStorage, entry);
        const subNames = ["My Drive", "我的云端硬盘", "我的雲端硬碟", "マイドライブ"];
        let matchedSub = false;
        for (const sub of subNames) {
          const full = path.join(base, sub);
          if (fs.existsSync(full)) {
            candidates.push(full);
            matchedSub = true;
          }
        }
        if (!matchedSub && fs.existsSync(base)) {
          candidates.push(base);
        }
      }
    } catch {
      // ignore permission errors
    }
  }

  // Legacy macOS / Linux / Windows sync paths
  const legacyPaths = [
    path.join(home, "Google Drive", "My Drive"),
    path.join(home, "Google Drive", "我的云端硬盘"),
    path.join(home, "Google Drive"),
    "G:\\My Drive",
    "G:\\我的云端硬盘",
  ];
  for (const p of legacyPaths) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
        candidates.push(p);
      }
    } catch {
      // ignore
    }
  }

  return Array.from(new Set(candidates));
}

export function loadDriveBridgeConfig(): DriveBridgeConfig {
  const p = getDriveConfigPath();
  if (!fs.existsSync(p)) {
    return {
      mode: "tunnel",
      driveRoot: "",
      folderName: "MacRemoteMCP-Queue",
      updatedAt: "",
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<DriveBridgeConfig>;
    const driveRoot = typeof raw.driveRoot === "string" ? raw.driveRoot.trim() : "";
    return {
      mode: normalizeMode(raw.mode),
      driveRoot,
      folderName: normalizeFolderName(raw.folderName),
      updatedAt: raw.updatedAt || "",
    };
  } catch {
    return {
      mode: "tunnel",
      driveRoot: "",
      folderName: "MacRemoteMCP-Queue",
      updatedAt: "",
    };
  }
}

function ensureDriveQueueDirs(driveRoot: string, folderName: string): {
  queueDir: string;
  inboxDir: string;
  outboxDir: string;
  archiveDir: string;
} {
  const queueDir = path.join(driveRoot, folderName);
  const inboxDir = path.join(queueDir, "inbox");
  const outboxDir = path.join(queueDir, "outbox");
  const archiveDir = path.join(queueDir, "archive");
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(outboxDir, { recursive: true });
  fs.mkdirSync(archiveDir, { recursive: true });
  const readmePath = path.join(queueDir, "README.txt");
  if (!fs.existsSync(readmePath)) {
    fs.writeFileSync(
      readmePath,
      [
        "Mac Remote MCP — Google Drive Async Queue",
        "inbox/   : Tasks submitted from local IDE (Antigravity / scripts)",
        "outbox/  : Deliverables written back by Gemini Web (<taskId>-result.md)",
        "archive/ : Completed inbox task specs",
      ].join("\n") + "\n",
      "utf8"
    );
  }
  return { queueDir, inboxDir, outboxDir, archiveDir };
}

export function saveDriveBridgeConfig(patch: Partial<DriveBridgeConfig>): DriveBridgeConfig {
  ensureDataDir();
  const current = loadDriveBridgeConfig();
  let nextMode = patch.mode !== undefined ? normalizeMode(patch.mode) : current.mode;
  const nextRoot =
    typeof patch.driveRoot === "string" ? patch.driveRoot.trim() : current.driveRoot;
  const nextFolder =
    patch.folderName !== undefined ? normalizeFolderName(patch.folderName) : current.folderName;

  if (!nextRoot && nextMode !== "tunnel") {
    nextMode = "tunnel";
  }

  const next: DriveBridgeConfig = {
    mode: nextMode,
    driveRoot: nextRoot,
    folderName: nextFolder,
    updatedAt: new Date().toISOString(),
  };

  if (next.driveRoot) {
    try {
      if (fs.existsSync(next.driveRoot)) {
        ensureDriveQueueDirs(next.driveRoot, next.folderName);
        lastError = "";
      } else {
        lastError = `同步目录不存在：${next.driveRoot}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  } else {
    lastError = "";
  }

  const p = getDriveConfigPath();
  const tmp = `${p}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, p);
  return next;
}

export function getDriveBridgeStatus(): DriveBridgeStatus {
  const cfg = loadDriveBridgeConfig();
  const detectedRoots = detectGoogleDriveRoots();
  const rootExists = Boolean(cfg.driveRoot) && fs.existsSync(cfg.driveRoot);
  const queueDir = cfg.driveRoot ? path.join(cfg.driveRoot, cfg.folderName) : "";
  const inboxDir = queueDir ? path.join(queueDir, "inbox") : "";
  const outboxDir = queueDir ? path.join(queueDir, "outbox") : "";
  const ready = rootExists;
  return {
    mode: cfg.mode,
    driveRoot: cfg.driveRoot,
    folderName: cfg.folderName,
    queueDir,
    inboxDir,
    outboxDir,
    ready,
    detectedRoots,
    lastSyncAt,
    lastError,
  };
}

export function exportTaskToDriveInbox(task: QueueTask): {
  exported: boolean;
  filePath?: string;
  error?: string;
} {
  const cfg = loadDriveBridgeConfig();
  if (cfg.mode === "tunnel") {
    return { exported: false };
  }
  if (!cfg.driveRoot || !fs.existsSync(cfg.driveRoot)) {
    const msg = "Google Drive 同步目录未配置或不可访问";
    lastError = msg;
    return { exported: false, error: msg };
  }
  try {
    const { inboxDir } = ensureDriveQueueDirs(cfg.driveRoot, cfg.folderName);
    const filePath = path.join(inboxDir, `${task.id}.md`);
    const content = [
      "---",
      `taskId: ${task.id}`,
      `title: ${task.title.replace(/\r?\n/g, " ")}`,
      ...(task.project ? [`project: ${task.project}`] : []),
      `source: ${task.source}`,
      `createdAt: ${task.createdAt}`,
      `outboxTarget: ${cfg.folderName}/outbox/${task.id}-result.json`,
      "---",
      "",
      `# ${task.title}`,
      "",
      task.prompt,
      "",
      "---",
      `> 完成后请以 \`application/json\` 格式在 Google Drive 的 \`${cfg.folderName}/outbox/\` 下创建 \`${task.id}-result.json\`（包含 \`{"summary": "一句话摘要", "resultMarkdown": "完整 Markdown 报告"}\`），避免被自动转为 .gdoc 快捷方式。`,
    ].join("\n");
    fs.writeFileSync(filePath, content, "utf8");
    lastSyncAt = new Date().toISOString();
    lastError = "";
    return { exported: true, filePath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    lastError = msg;
    return { exported: false, error: msg };
  }
}

export function archiveDriveInboxTask(taskId: string, mirrorResultMarkdown?: string): void {
  const cfg = loadDriveBridgeConfig();
  if (cfg.mode === "tunnel" || !cfg.driveRoot || !fs.existsSync(cfg.driveRoot)) return;
  try {
    const { inboxDir, outboxDir, archiveDir } = ensureDriveQueueDirs(cfg.driveRoot, cfg.folderName);
    const inboxFile = path.join(inboxDir, `${taskId}.md`);
    if (fs.existsSync(inboxFile)) {
      fs.renameSync(inboxFile, path.join(archiveDir, `${taskId}.md`));
    }
    if (mirrorResultMarkdown) {
      const outFile = path.join(outboxDir, `${taskId}-result.md`);
      if (!fs.existsSync(outFile)) {
        fs.writeFileSync(outFile, mirrorResultMarkdown, "utf8");
      }
    }
  } catch {
    // non-fatal
  }
}

function readDriveFileUtf8(fullPath: string): string {
  try {
    return fs.readFileSync(fullPath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = (err as NodeJS.ErrnoException)?.code || "";
    const isFileProviderStub =
      process.platform === "darwin" &&
      (code === "EDEADLK" || code === "EAGAIN" || msg.includes("-11") || msg.toLowerCase().includes("deadlock"));
    if (isFileProviderStub && fs.existsSync(HELPER_BINARY)) {
      const stdout = execFileSync(HELPER_BINARY, ["read-cloud-file", fullPath], {
        encoding: "utf8",
        timeout: 15000,
      });
      const parsed = JSON.parse(stdout) as { ok?: boolean; content?: string };
      if (parsed.ok && typeof parsed.content === "string") {
        return parsed.content;
      }
    }
    throw err;
  }
}

export function syncDriveOutboxIfNeeded(
  tasks: QueueTask[],
  onComplete: (taskId: string, summary: string, resultMarkdown: string) => void,
  force = false
): number {
  const cfg = loadDriveBridgeConfig();
  if (cfg.mode === "tunnel" || !cfg.driveRoot) return 0;

  const active = tasks.filter((t) => t.status === "pending" || t.status === "running");
  if (active.length === 0) return 0;

  const now = Date.now();
  if (!force && now - lastPollMs < 3000) return 0;
  lastPollMs = now;

  const outboxDir = path.join(cfg.driveRoot, cfg.folderName, "outbox");
  if (!fs.existsSync(outboxDir)) return 0;

  let syncedCount = 0;
  try {
    const files = fs.readdirSync(outboxDir);
    for (const task of active) {
      const lowerId = task.id.toLowerCase();
      // Prefer raw JSON/MD/TXT over .gdoc shortcut pointers
      const priorityNames = [
        `${lowerId}-result.json`,
        `${lowerId}.json`,
        `${lowerId}-result.md`,
        `${lowerId}-result.txt`,
        `${lowerId}.md`,
        `${lowerId}.txt`,
        `${lowerId}-result.md.gdoc`,
        `${lowerId}-result.gdoc`,
        `${lowerId}.gdoc`,
      ];
      let matched: string | undefined;
      for (const candidate of priorityNames) {
        matched = files.find((f) => f.toLowerCase() === candidate);
        if (matched) break;
      }
      if (!matched) continue;
      const fullPath = path.join(outboxDir, matched);
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size === 0) continue;
      const rawContent = readDriveFileUtf8(fullPath).trim();
      if (!rawContent) continue;

      let summary = "";
      let content = rawContent;
      const lowerMatched = matched.toLowerCase();

      if (lowerMatched.endsWith(".gdoc")) {
        try {
          const parsed = JSON.parse(rawContent) as { doc_id?: string; url?: string };
          const docUrl = parsed.url || (parsed.doc_id ? `https://docs.google.com/document/d/${parsed.doc_id}/edit` : "");
          summary = "成果已生成为 Google Doc（点击链接查看）";
          content = [
            `# ${task.title}`,
            "",
            docUrl ? `成果已保存为 Google Doc：[打开在线文档](${docUrl})` : "成果已保存为 Google Doc。",
          ].join("\n");
        } catch {
          summary = "成果已通过 Google Drive 同步";
        }
      } else if (lowerMatched.endsWith(".json")) {
        try {
          const parsed = JSON.parse(rawContent) as { summary?: string; resultMarkdown?: string; content?: string };
          const md = typeof parsed.resultMarkdown === "string"
            ? parsed.resultMarkdown
            : (typeof parsed.content === "string" ? parsed.content : rawContent);
          content = md.trim() || rawContent;
          if (typeof parsed.summary === "string" && parsed.summary.trim()) {
            summary = parsed.summary.trim().slice(0, 120);
          }
        } catch {
          // treat as plain text if invalid JSON
        }
      }

      if (!summary) {
        const firstLine =
          content
            .split(/\r?\n/)
            .map((l) => l.replace(/^#+\s*/, "").trim())
            .find((l) => l.length > 0 && !l.startsWith("---")) || "已通过 Google Drive 同步回传成果";
        summary = firstLine.slice(0, 120);
      }

      onComplete(task.id, summary, content);
      archiveDriveInboxTask(task.id);
      syncedCount++;
    }
    if (syncedCount > 0) {
      lastSyncAt = new Date().toISOString();
      lastError = "";
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  }
  return syncedCount;
}
