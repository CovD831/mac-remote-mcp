import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LiveSessionTelemetry, readLiveSessionFromSqlite } from "./antigravity-sqlite.js";

export interface AntigravitySessionSummary {
  conversationId: string;
  title: string;
  updatedAt: string;
  turnCount: number;
  toolCallCount: number;
  estimatedTokens: number;
  compactionCount: number;
  modelName: string;
}

export interface TelemetryHeatmapDay {
  date: string; // YYYY-MM-DD
  turns: number;
  tokens: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface TelemetryAnomaly {
  id: string;
  kind: "compaction" | "long_session";
  conversationId: string;
  title: string;
  detail: string;
  timestamp: string;
}

export interface AntigravityTelemetryOverview {
  available: boolean;
  dataDir: string;
  scannedSessions: number;
  window5h: {
    turns: number;
    toolCalls: number;
    estimatedTokens: number;
    estimatedCostUsd: number;
  };
  windowWeekly: {
    turns: number;
    toolCalls: number;
    estimatedTokens: number;
    estimatedCostUsd: number;
    compactions: number;
  };
  heatmap12Weeks: TelemetryHeatmapDay[];
  recentSessions: AntigravitySessionSummary[];
  anomalies: TelemetryAnomaly[];
  liveSession: LiveSessionTelemetry | null;
  updatedAt: string;
}

export interface TranscriptSearchHit {
  conversationId: string;
  title: string;
  stepIndex: number;
  role: string;
  snippet: string;
  updatedAt: string;
}

const VALID_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export function getAntigravityDataDir(): string {
  return process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), ".gemini", "antigravity");
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f)
    ) {
      cjk++;
    }
  }
  const other = text.length - cjk;
  return Math.ceil(cjk * 1.15 + other / 3.8);
}

function cleanUserPrompt(content: unknown): string {
  const raw = typeof content === "string" ? content : "";
  const matched = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  const body = (matched?.[1] ?? raw).trim();
  return body.split("\n")[0]?.slice(0, 64) || "未命名会话";
}

function formatYmd(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

interface ParsedTranscript {
  conversationId: string;
  title: string;
  updatedAtMs: number;
  turnCount: number;
  toolCallCount: number;
  estimatedTokens: number;
  compactionCount: number;
  modelName: string;
  turnTimestamps: Array<{ ms: number; tokens: number; isTool: boolean }>;
}

const transcriptCache = new Map<string, { mtimeMs: number; parsed: ParsedTranscript }>();

function parseTranscriptFile(conversationId: string, filePath: string, mtimeMs: number): ParsedTranscript {
  const cached = transcriptCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.parsed;
  }

  let title = "未命名会话";
  let turnCount = 0;
  let toolCallCount = 0;
  let totalTokens = 0;
  let compactionCount = 0;
  let modelName = "";
  const turnTimestamps: Array<{ ms: number; tokens: number; isTool: boolean }> = [];

  try {
    const stat = fs.statSync(filePath);
    // Cap single transcript read at 6 MB for responsiveness
    if (stat.size <= 6 * 1024 * 1024) {
      const raw = fs.readFileSync(filePath, "utf8");
      const lines = raw.split("\n");
      for (const line of lines) {
        if (!line.trim()) continue;
        let step: Record<string, unknown>;
        try {
          step = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const type = String(step.type || "");
        const content = typeof step.content === "string" ? step.content : "";
        const tsRaw = step.created_at || step.timestamp;
        const tsMs = typeof tsRaw === "string" ? Date.parse(tsRaw) : Number(tsRaw);
        const effMs = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : mtimeMs;
        const tokens = estimateTokens(content);
        totalTokens += tokens;

        if (type === "USER_INPUT") {
          if (title === "未命名会话" && content) {
            title = cleanUserPrompt(content);
          }
          const modelMatch = content.match(/changed setting `Model Selection` from .*? to ([^\n]+?)\./);
          if (modelMatch?.[1]) {
            modelName = modelMatch[1].trim();
          }
          turnCount++;
          turnTimestamps.push({ ms: effMs, tokens, isTool: false });
        } else if (type.includes("CHECKPOINT") || content.includes("Resuming from a compaction")) {
          compactionCount++;
        } else if (type.includes("TOOL") || type === "FUNCTION_CALL") {
          toolCallCount++;
          turnTimestamps.push({ ms: effMs, tokens, isTool: true });
        }
      }
    }
  } catch {
    // ignore read errors on transient writes
  }

  const parsed: ParsedTranscript = {
    conversationId,
    title,
    updatedAtMs: mtimeMs,
    turnCount,
    toolCallCount,
    estimatedTokens: totalTokens,
    compactionCount,
    modelName: modelName || "Antigravity Default",
    turnTimestamps,
  };

  transcriptCache.set(filePath, { mtimeMs, parsed });
  if (transcriptCache.size > 120) {
    const firstKey = transcriptCache.keys().next().value;
    if (firstKey) transcriptCache.delete(firstKey);
  }
  return parsed;
}

export function getAntigravityTelemetryOverview(): AntigravityTelemetryOverview {
  const dataDir = getAntigravityDataDir();
  const brainDir = path.join(dataDir, "brain");
  const nowMs = Date.now();
  const cutoff5h = nowMs - 5 * 60 * 60 * 1000;
  const cutoff7d = nowMs - 7 * 24 * 60 * 60 * 1000;

  // Build 12-week (84-day) heatmap skeleton
  const dayBuckets = new Map<string, { turns: number; tokens: number }>();
  for (let i = 83; i >= 0; i--) {
    const d = formatYmd(nowMs - i * 24 * 60 * 60 * 1000);
    dayBuckets.set(d, { turns: 0, tokens: 0 });
  }

  if (!fs.existsSync(brainDir)) {
    return {
      available: false,
      dataDir,
      scannedSessions: 0,
      window5h: { turns: 0, toolCalls: 0, estimatedTokens: 0, estimatedCostUsd: 0 },
      windowWeekly: { turns: 0, toolCalls: 0, estimatedTokens: 0, estimatedCostUsd: 0, compactions: 0 },
      heatmap12Weeks: Array.from(dayBuckets.entries()).map(([date, v]) => ({
        date,
        turns: v.turns,
        tokens: v.tokens,
        level: 0,
      })),
      recentSessions: [],
      anomalies: [],
      liveSession: readLiveSessionFromSqlite(dataDir),
      updatedAt: new Date().toISOString(),
    };
  }

  const entries: Array<{ id: string; transcriptPath: string; mtimeMs: number }> = [];
  try {
    for (const dirent of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!dirent.isDirectory() || !VALID_ID_RE.test(dirent.name)) continue;
      const tp = path.join(brainDir, dirent.name, ".system_generated", "logs", "transcript.jsonl");
      if (!fs.existsSync(tp)) continue;
      try {
        const st = fs.statSync(tp);
        entries.push({ id: dirent.name, transcriptPath: tp, mtimeMs: st.mtimeMs });
      } catch {
        // skip
      }
    }
  } catch {
    // skip
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const toScan = entries.slice(0, 60);

  let turns5h = 0;
  let tools5h = 0;
  let tokens5h = 0;
  let turns7d = 0;
  let tools7d = 0;
  let tokens7d = 0;
  let compactions7d = 0;

  const recentSessions: AntigravitySessionSummary[] = [];
  const anomalies: TelemetryAnomaly[] = [];

  for (const item of toScan) {
    const p = parseTranscriptFile(item.id, item.transcriptPath, item.mtimeMs);

    if (recentSessions.length < 15) {
      recentSessions.push({
        conversationId: p.conversationId,
        title: p.title,
        updatedAt: new Date(p.updatedAtMs).toISOString(),
        turnCount: p.turnCount,
        toolCallCount: p.toolCallCount,
        estimatedTokens: p.estimatedTokens,
        compactionCount: p.compactionCount,
        modelName: p.modelName,
      });
    }

    if (p.updatedAtMs >= cutoff7d && p.compactionCount > 0) {
      compactions7d += p.compactionCount;
      anomalies.push({
        id: `cmp_${p.conversationId}`,
        kind: "compaction",
        conversationId: p.conversationId,
        title: p.title,
        detail: `触发 ${p.compactionCount} 次上下文压缩（共 ${p.turnCount} 轮）`,
        timestamp: new Date(p.updatedAtMs).toISOString(),
      });
    } else if (p.turnCount >= 30) {
      anomalies.push({
        id: `long_${p.conversationId}`,
        kind: "long_session",
        conversationId: p.conversationId,
        title: p.title,
        detail: `长会话提醒：已累计 ${p.turnCount} 轮 / ~${Math.round(p.estimatedTokens / 1000)}K tokens`,
        timestamp: new Date(p.updatedAtMs).toISOString(),
      });
    }

    for (const ev of p.turnTimestamps) {
      const dayKey = formatYmd(ev.ms);
      const bucket = dayBuckets.get(dayKey);
      if (bucket) {
        if (!ev.isTool) bucket.turns += 1;
        bucket.tokens += ev.tokens;
      }
      if (ev.ms >= cutoff5h) {
        if (ev.isTool) tools5h += 1;
        else turns5h += 1;
        tokens5h += ev.tokens;
      }
      if (ev.ms >= cutoff7d) {
        if (ev.isTool) tools7d += 1;
        else turns7d += 1;
        tokens7d += ev.tokens;
      }
    }
  }

  const maxDayTokens = Math.max(1, ...Array.from(dayBuckets.values()).map((b) => b.tokens));
  const heatmap12Weeks: TelemetryHeatmapDay[] = Array.from(dayBuckets.entries()).map(([date, v]) => {
    const ratio = v.tokens / maxDayTokens;
    const level: 0 | 1 | 2 | 3 | 4 =
      v.tokens === 0 ? 0 : ratio < 0.25 ? 1 : ratio < 0.5 ? 2 : ratio < 0.75 ? 3 : 4;
    return { date, turns: v.turns, tokens: v.tokens, level };
  });

  // Blended reference estimate: ~$2.5 per 1M tokens
  const estCost = (tokens: number) => Math.round((tokens / 1_000_000) * 2.5 * 100) / 100;

  return {
    available: true,
    dataDir,
    scannedSessions: toScan.length,
    window5h: {
      turns: turns5h,
      toolCalls: tools5h,
      estimatedTokens: tokens5h,
      estimatedCostUsd: estCost(tokens5h),
    },
    windowWeekly: {
      turns: turns7d,
      toolCalls: tools7d,
      estimatedTokens: tokens7d,
      estimatedCostUsd: estCost(tokens7d),
      compactions: compactions7d,
    },
    heatmap12Weeks,
    recentSessions,
    anomalies: anomalies.slice(0, 12),
    liveSession: readLiveSessionFromSqlite(dataDir, recentSessions[0]?.conversationId),
    updatedAt: new Date().toISOString(),
  };
}

export function searchAntigravityTranscripts(query: string, limit = 20): TranscriptSearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const brainDir = path.join(getAntigravityDataDir(), "brain");
  if (!fs.existsSync(brainDir)) return [];

  const entries: Array<{ id: string; transcriptPath: string; mtimeMs: number }> = [];
  try {
    for (const dirent of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!dirent.isDirectory() || !VALID_ID_RE.test(dirent.name)) continue;
      const tp = path.join(brainDir, dirent.name, ".system_generated", "logs", "transcript.jsonl");
      if (!fs.existsSync(tp)) continue;
      try {
        entries.push({ id: dirent.name, transcriptPath: tp, mtimeMs: fs.statSync(tp).mtimeMs });
      } catch {
        // skip
      }
    }
  } catch {
    return [];
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const hits: TranscriptSearchHit[] = [];

  for (const item of entries.slice(0, 40)) {
    if (hits.length >= limit) break;
    try {
      const stat = fs.statSync(item.transcriptPath);
      if (stat.size > 4 * 1024 * 1024) continue;
      const lines = fs.readFileSync(item.transcriptPath, "utf8").split("\n");
      let title = "未命名会话";
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].trim()) continue;
        let step: Record<string, unknown>;
        try {
          step = JSON.parse(lines[i]) as Record<string, unknown>;
        } catch {
          continue;
        }
        const content = typeof step.content === "string" ? step.content : "";
        if (step.type === "USER_INPUT" && title === "未命名会话" && content) {
          title = cleanUserPrompt(content);
        }
        const idx = content.toLowerCase().indexOf(q);
        if (idx >= 0) {
          const start = Math.max(0, idx - 40);
          const end = Math.min(content.length, idx + q.length + 80);
          hits.push({
            conversationId: item.id,
            title,
            stepIndex: Number(step.step_index ?? i),
            role: String(step.type || "STEP"),
            snippet: content.slice(start, end).replace(/\s+/g, " ").trim(),
            updatedAt: new Date(item.mtimeMs).toISOString(),
          });
          if (hits.length >= limit) break;
        }
      }
    } catch {
      // skip
    }
  }

  return hits;
}
