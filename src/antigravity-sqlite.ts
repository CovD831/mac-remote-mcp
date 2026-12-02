/**
 * Read-only SQLite + Protobuf telemetry reader for local Antigravity 2.x conversations.
 * Protobuf field mapping & schema decoding adapted from WhiteBr1ck/agy-powertools (MIT License).
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

type PbValue = number | Uint8Array;
type PbMap = Map<number, PbValue[]>;

function readPbFields(bytes: Uint8Array | Buffer | null | undefined): PbMap {
  const data = bytes ? Buffer.from(bytes) : Buffer.alloc(0);
  const result: PbMap = new Map();
  let offset = 0;
  const varint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n && offset < data.length; shift += 7n) {
      const byte = data[offset++];
      value |= BigInt(byte & 127) << shift;
      if (!(byte & 128)) return value;
    }
    throw new Error("Invalid protobuf varint");
  };
  while (offset < data.length) {
    const key = Number(varint());
    const num = key >>> 3;
    const wire = key & 7;
    if (!num) throw new Error("Invalid protobuf field");
    let value: PbValue;
    if (wire === 0) {
      value = Number(BigInt.asIntN(64, varint()));
    } else if (wire === 1 || wire === 2 || wire === 5) {
      const len = wire === 2 ? Number(varint()) : wire === 1 ? 8 : 4;
      if (len < 0 || offset + len > data.length) throw new Error("Truncated protobuf");
      value = data.subarray(offset, offset + len);
      offset += len;
    } else {
      throw new Error("Unsupported protobuf wire type");
    }
    const arr = result.get(num);
    if (arr) arr.push(value);
    else result.set(num, [value]);
  }
  return result;
}

function pbFirstNum(map: PbMap, num: number, fallback = 0): number {
  const v = map.get(num)?.[0];
  return typeof v === "number" ? v : fallback;
}

function pbFirstBuf(map: PbMap, num: number): Uint8Array | null {
  const v = map.get(num)?.[0];
  return v instanceof Uint8Array ? v : null;
}

function pbNested(map: PbMap, num: number): PbMap {
  const buf = pbFirstBuf(map, num);
  if (!buf) return new Map();
  try {
    return readPbFields(buf);
  } catch {
    return new Map();
  }
}

function pbString(map: PbMap, num: number): string {
  const buf = pbFirstBuf(map, num);
  return buf ? Buffer.from(buf).toString("utf8") : "";
}

function pbMilliseconds(bytes: Uint8Array | null): number | null {
  if (!bytes) return null;
  try {
    const map = readPbFields(bytes);
    return pbFirstNum(map, 1, 0) * 1000 + pbFirstNum(map, 2, 0) / 1e6;
  } catch {
    return null;
  }
}

const KNOWN_MODEL_ENUMS = new Map<number, string>([
  [342, "GPT-OSS 120B (Medium)"],
  [1016, "Gemini 3.1 Pro (High)"],
  [1026, "Claude Opus 4.6 (Thinking)"],
  [1035, "Claude Sonnet 4.6 (Thinking)"],
  [1071, "Gemini 3.6 Flash (High)"],
  [1132, "Gemini 3.5 Flash (High)"],
  [1298, "Gemini 3.7 Flash"],
  [1318, "Gemini 3.8 Flash"],
  [1319, "Gemini 3.8 Flash (Medium)"],
  [1320, "Gemini 3.8 Flash"],
  [1401, "Claude Opus 5.5 (Medium)"],
  [1402, "Claude Opus 5.5 (High)"],
  [1417, "Gemini 4 Argon (High)"],
  [1418, "Gemini 4 Argon (Medium)"],
  [1419, "Gemini 4 Argon (Low)"],
  [1427, "Gemini 4 Carbon (High)"],
  [1437, "Gemini 4 Carbon (Medium)"],
  [1525, "Gemini 4 Hydrogen (High)"],
  [1526, "Gemini 4 Hydrogen (Medium)"],
  [1528, "Gemini 4 Hydrogen (XHigh)"],
  [1530, "Gemini 4 Hydrogen (High)"],
  [1532, "Gemini 4 Neon (High)"],
  [1533, "Gemini 4 Neon (Medium)"],
  [1535, "Gemini 4 Neon (XHigh)"],
  [1537, "Orchestrator (Neon)"],
  [1668, "Orchestrator (Argon)"],
  [1669, "Gemini 4 Hydrogen (Orchestrator)"],
]);

export interface ContextCategoryItem {
  label: string;
  tokens: number;
}

export interface DecodedGeneration {
  index: number;
  modelName: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  responseTokens: number;
  ttftMs: number | null;
  streamingMs: number | null;
  context: {
    usedTokens: number;
    maxTokens: number;
    categories: ContextCategoryItem[];
  } | null;
}

export interface ModelUsageBreakdown {
  modelName: string;
  requests: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheHitPct: number;
  avgTps: number;
}

export interface RecentTurnSummary {
  index: number;
  modelName: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheHitPct: number;
  ttftMs: number;
  tps: number;
  cacheDrop: boolean;
}

export interface LiveSessionTelemetry {
  source: "sqlite" | "fallback";
  conversationId: string;
  modelName: string;
  context: {
    usedTokens: number;
    maxTokens: number;
    remainingTokens: number;
    pct: number;
    categories: ContextCategoryItem[];
  };
  latestTurn: {
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    responseTokens: number;
    cacheHitPct: number;
    ttftMs: number;
    streamingMs: number;
    tps: number;
  };
  speedHistory: number[];
  ttftHistory: number[];
  perModel: ModelUsageBreakdown[];
  recentTurns: RecentTurnSummary[];
  totals: {
    requests: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    responseTokens: number;
    cacheHitPct: number;
    cacheDropCount: number;
    compactions: number;
    avgTps: number;
    peakTps: number;
    minTps: number;
    avgTtftMs: number;
    estimatedCostUsd: number;
  };
}

let DatabaseSyncCtor: (new (p: string, opts?: Record<string, unknown>) => {
  exec(sql: string): void;
  prepare(sql: string): { all(...args: unknown[]): Array<Record<string, unknown>> };
  close(): void;
}) | null = null;

try {
  const req = createRequire(import.meta.url);
  const mod = req("node:sqlite") as { DatabaseSync?: typeof DatabaseSyncCtor };
  if (mod?.DatabaseSync) DatabaseSyncCtor = mod.DatabaseSync;
} catch {
  DatabaseSyncCtor = null;
}

const dbCache = new Map<string, { stamp: string; value: LiveSessionTelemetry }>();

function decodeGenerationRow(index: number, bytes: Uint8Array): DecodedGeneration {
  const generation = readPbFields(bytes);
  const chat = pbNested(generation, 1);
  const usage = pbNested(chat, 4);
  const start = pbNested(chat, 9);
  const context = pbNested(start, 10);
  const breakdown = pbNested(context, 3);
  const modelEnum = pbFirstNum(chat, 3, 0) || null;
  const rawName = pbString(chat, 21) || pbString(chat, 19);
  const modelName = rawName || (modelEnum ? KNOWN_MODEL_ENUMS.get(modelEnum) || `Model #${modelEnum}` : "");

  const maxTokens = pbFirstNum(context, 4, 0);
  const usedTokens = pbFirstNum(context, 1, 0);
  const categories: ContextCategoryItem[] = [];
  if (maxTokens > 0) {
    for (const groupVal of breakdown.get(1) || []) {
      if (!(groupVal instanceof Uint8Array)) continue;
      try {
        const g = readPbFields(groupVal);
        const label = pbString(g, 1) || "Other";
        const tokens = pbFirstNum(g, 4, 0);
        if (tokens > 0) categories.push({ label, tokens });
      } catch {
        // skip
      }
    }
  }

  return {
    index,
    modelName,
    inputTokens: pbFirstNum(usage, 2, 0),
    cacheReadTokens: pbFirstNum(usage, 5, 0),
    outputTokens: pbFirstNum(usage, 3, 0),
    thinkingTokens: pbFirstNum(usage, 9, 0),
    responseTokens: pbFirstNum(usage, 10, 0),
    ttftMs: pbMilliseconds(pbFirstBuf(chat, 11)),
    streamingMs: pbMilliseconds(pbFirstBuf(chat, 12)),
    context: maxTokens > 0 ? { usedTokens, maxTokens, categories } : null,
  };
}

export function readLiveSessionFromSqlite(
  appDataDir: string,
  requestedConversationId?: string,
  options?: { allowFallbackLatest?: boolean }
): LiveSessionTelemetry | null {
  if (!DatabaseSyncCtor) return null;
  const convDir = path.join(appDataDir, "conversations");
  if (!fs.existsSync(convDir)) return null;

  const allowFallbackLatest = options?.allowFallbackLatest !== false;
  let conversationId = requestedConversationId?.trim() || "";
  if (conversationId && !/^[a-zA-Z0-9_-]{6,120}$/.test(conversationId)) {
    return null;
  }
  if (!conversationId) {
    if (!allowFallbackLatest) return null;
    try {
      const files = fs
        .readdirSync(convDir)
        .filter((f) => f.endsWith(".db"))
        .map((f) => {
          const full = path.join(convDir, f);
          let mtimeMs = 0;
          try {
            mtimeMs = Math.max(
              fs.statSync(full).mtimeMs,
              fs.existsSync(`${full}-wal`) ? fs.statSync(`${full}-wal`).mtimeMs : 0
            );
          } catch {
            // ignore
          }
          return { id: f.slice(0, -3), mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      conversationId = files[0]?.id || "";
    } catch {
      return null;
    }
  }
  if (!conversationId) return null;

  const dbPath = path.join(convDir, `${conversationId}.db`);
  if (!fs.existsSync(dbPath)) return null;

  const stamp = [dbPath, `${dbPath}-wal`]
    .map((p) => {
      try {
        const s = fs.statSync(p);
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return "";
      }
    })
    .join("|");

  const cached = dbCache.get(dbPath);
  if (cached && cached.stamp === stamp) {
    return cached.value;
  }

  let db: InstanceType<NonNullable<typeof DatabaseSyncCtor>> | null = null;
  try {
    db = new DatabaseSyncCtor(dbPath, { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=800;");

    const generations: DecodedGeneration[] = [];
    for (const row of db.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx").all()) {
      if (row.data instanceof Uint8Array) {
        try {
          generations.push(decodeGenerationRow(Number(row.idx || 0), row.data));
        } catch {
          // skip incomplete record
        }
      }
    }

    let compactions = 0;
    try {
      const cols = db
        .prepare("PRAGMA table_info(steps)")
        .all()
        .map((c) => String(c.name || ""));
      if (cols.includes("step_type")) {
        const rows = db.prepare("SELECT idx FROM steps WHERE step_type = 23").all();
        compactions = rows.length;
      }
    } catch {
      // ignore
    }

    if (generations.length === 0) return null;

    let totalIn = 0;
    let totalCache = 0;
    let totalOut = 0;
    let totalThinking = 0;
    let totalResponse = 0;
    const speedHistory: number[] = [];
    const ttftHistory: number[] = [];
    let latestContext: DecodedGeneration["context"] = null;
    let latestModel = "";
    let cacheDropCount = 0;
    let prevCachePct: number | null = null;

    const modelAgg = new Map<
      string,
      {
        requests: number;
        inputTokens: number;
        cacheReadTokens: number;
        outputTokens: number;
        thinkingTokens: number;
        speeds: number[];
      }
    >();
    const recentTurnsAll: RecentTurnSummary[] = [];

    for (const g of generations) {
      totalIn += g.inputTokens;
      totalCache += g.cacheReadTokens;
      totalOut += g.outputTokens;
      totalThinking += g.thinkingTokens;
      totalResponse += g.responseTokens;
      const mName = g.modelName || latestModel || "Antigravity";
      if (g.modelName) latestModel = g.modelName;
      if (g.context) latestContext = g.context;

      const tps =
        g.outputTokens > 0 && g.streamingMs && g.streamingMs > 50
          ? Math.round((g.outputTokens / (g.streamingMs / 1000)) * 10) / 10
          : 0;
      if (tps > 0 && tps < 2000) speedHistory.push(tps);
      const ttftMs = g.ttftMs && g.ttftMs > 0 ? Math.round(g.ttftMs) : 0;
      if (ttftMs > 0 && ttftMs < 120_000) ttftHistory.push(ttftMs);

      const promptTok = g.inputTokens + g.cacheReadTokens;
      const turnCachePct = promptTok > 0 ? Math.round((g.cacheReadTokens / promptTok) * 100) : 0;
      const cacheDrop = prevCachePct !== null && prevCachePct >= 60 && prevCachePct - turnCachePct >= 30;
      if (cacheDrop) cacheDropCount++;
      if (promptTok > 1000) prevCachePct = turnCachePct;

      const entry = modelAgg.get(mName) || {
        requests: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        speeds: [],
      };
      entry.requests += 1;
      entry.inputTokens += g.inputTokens;
      entry.cacheReadTokens += g.cacheReadTokens;
      entry.outputTokens += g.outputTokens;
      entry.thinkingTokens += g.thinkingTokens;
      if (tps > 0 && tps < 2000) entry.speeds.push(tps);
      modelAgg.set(mName, entry);

      recentTurnsAll.push({
        index: g.index,
        modelName: mName,
        inputTokens: g.inputTokens,
        cacheReadTokens: g.cacheReadTokens,
        outputTokens: g.outputTokens,
        thinkingTokens: g.thinkingTokens,
        cacheHitPct: turnCachePct,
        ttftMs,
        tps,
        cacheDrop,
      });
    }

    const last = generations[generations.length - 1];
    const lastTotalPrompt = last.inputTokens + last.cacheReadTokens;
    const lastCachePct = lastTotalPrompt > 0 ? Math.round((last.cacheReadTokens / lastTotalPrompt) * 100) : 0;
    const lastTps =
      last.outputTokens > 0 && last.streamingMs && last.streamingMs > 50
        ? Math.round((last.outputTokens / (last.streamingMs / 1000)) * 10) / 10
        : speedHistory[speedHistory.length - 1] || 0;

    const totalPrompt = totalIn + totalCache;
    const totalCachePct = totalPrompt > 0 ? Math.round((totalCache / totalPrompt) * 100) : 0;
    const avgTps =
      speedHistory.length > 0
        ? Math.round((speedHistory.reduce((a, b) => a + b, 0) / speedHistory.length) * 10) / 10
        : 0;
    const peakTps = speedHistory.length > 0 ? Math.max(...speedHistory) : 0;
    const minTps = speedHistory.length > 0 ? Math.min(...speedHistory) : 0;
    const avgTtftMs =
      ttftHistory.length > 0
        ? Math.round(ttftHistory.reduce((a, b) => a + b, 0) / ttftHistory.length)
        : 0;

    // Conservative blended API-equivalent estimate ($/1M: input $2.5, cacheRead $0.25, output $12)
    const estimatedCostUsd =
      Math.round(
        ((totalIn / 1_000_000) * 2.5 +
          (totalCache / 1_000_000) * 0.25 +
          (totalOut / 1_000_000) * 12.0) *
          1000
      ) / 1000;

    const perModel: ModelUsageBreakdown[] = Array.from(modelAgg.entries())
      .map(([modelName, s]) => {
        const mp = s.inputTokens + s.cacheReadTokens;
        return {
          modelName,
          requests: s.requests,
          inputTokens: s.inputTokens,
          cacheReadTokens: s.cacheReadTokens,
          outputTokens: s.outputTokens,
          thinkingTokens: s.thinkingTokens,
          cacheHitPct: mp > 0 ? Math.round((s.cacheReadTokens / mp) * 100) : 0,
          avgTps:
            s.speeds.length > 0
              ? Math.round((s.speeds.reduce((a, b) => a + b, 0) / s.speeds.length) * 10) / 10
              : 0,
        };
      })
      .sort((a, b) => b.requests - a.requests);

    const usedTokens = latestContext?.usedTokens ?? lastTotalPrompt;
    const maxTokens = latestContext?.maxTokens ?? 256_000;
    const remainingTokens = Math.max(0, maxTokens - usedTokens);
    const pct = maxTokens > 0 ? Math.min(100, Math.round((usedTokens / maxTokens) * 1000) / 10) : 0;
    const sortedCategories = [...(latestContext?.categories || [])].sort((a, b) => b.tokens - a.tokens);

    const result: LiveSessionTelemetry = {
      source: "sqlite",
      conversationId,
      modelName: latestModel || "Antigravity",
      context: {
        usedTokens,
        maxTokens,
        remainingTokens,
        pct,
        categories: sortedCategories,
      },
      latestTurn: {
        inputTokens: last.inputTokens,
        cacheReadTokens: last.cacheReadTokens,
        outputTokens: last.outputTokens,
        thinkingTokens: last.thinkingTokens,
        responseTokens: last.responseTokens,
        cacheHitPct: lastCachePct,
        ttftMs: Math.round(last.ttftMs || 0),
        streamingMs: Math.round(last.streamingMs || 0),
        tps: lastTps,
      },
      speedHistory: speedHistory.slice(-14),
      ttftHistory: ttftHistory.slice(-14),
      perModel: perModel.slice(0, 6),
      recentTurns: recentTurnsAll.slice(-8).reverse(),
      totals: {
        requests: generations.length,
        inputTokens: totalIn,
        cacheReadTokens: totalCache,
        outputTokens: totalOut,
        thinkingTokens: totalThinking,
        responseTokens: totalResponse,
        cacheHitPct: totalCachePct,
        cacheDropCount,
        compactions,
        avgTps,
        peakTps,
        minTps,
        avgTtftMs,
        estimatedCostUsd,
      },
    };

    dbCache.set(dbPath, { stamp, value: result });
    if (dbCache.size > 32) {
      const firstKey = dbCache.keys().next().value;
      if (firstKey) dbCache.delete(firstKey);
    }
    return result;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}
