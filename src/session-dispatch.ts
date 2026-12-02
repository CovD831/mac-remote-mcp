import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDataDir, getDataDir } from "./config.js";
import { loadQueueNotifyConfig } from "./queue-notify.js";

export type DispatchMode = "safe_semi_auto" | "experimental_auto";
export type DispatcherHealth = "healthy" | "warn" | "rotate";
export type DispatcherStatus = "pending_bind" | "active" | "archived";

export interface DispatchThresholds {
  warnDispatches: number;
  rotateDispatches: number;
  warnEstimatedTurns: number;
  timeoutSeconds: number;
}

export interface SessionDispatcherRecord {
  agSessionId: string;
  label: string;
  routeKey: string;
  generation: number;
  status: DispatcherStatus;
  dispatchCount: number;
  estimatedTurns: number;
  timeoutCount: number;
  avgLatencyMs: number;
  recentSummaries: string[];
  createdAt: string;
  updatedAt: string;
  lastDispatchedAt?: string;
  lastClaimedAt?: string;
}

export interface SessionDispatcherView extends SessionDispatcherRecord {
  health: DispatcherHealth;
  healthReason: string;
  subjectTag: string;
}

export interface SessionDispatchStore {
  dispatchMode: DispatchMode;
  experimentalRiskAccepted: boolean;
  thresholds: DispatchThresholds;
  sessions: SessionDispatcherRecord[];
  updatedAt: string;
}

const DEFAULT_THRESHOLDS: DispatchThresholds = {
  warnDispatches: 30,
  rotateDispatches: 45,
  warnEstimatedTurns: 55,
  timeoutSeconds: 90,
};

function getSessionMapPath(): string {
  return path.join(getDataDir(), "queue", "session_map.json");
}

function sanitizeSlug(raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 18);
  if (ascii.length >= 3) return ascii;
  return `s-${crypto.createHash("sha1").update(raw).digest("hex").slice(0, 6)}`;
}

export function loadSessionDispatchStore(): SessionDispatchStore {
  const p = getSessionMapPath();
  const empty: SessionDispatchStore = {
    dispatchMode: "safe_semi_auto",
    experimentalRiskAccepted: false,
    thresholds: { ...DEFAULT_THRESHOLDS },
    sessions: [],
    updatedAt: "",
  };
  if (!fs.existsSync(p)) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<SessionDispatchStore>;
    const dispatchMode: DispatchMode =
      raw.dispatchMode === "experimental_auto" && raw.experimentalRiskAccepted
        ? "experimental_auto"
        : "safe_semi_auto";
    const thresholds: DispatchThresholds = {
      warnDispatches:
        typeof raw.thresholds?.warnDispatches === "number" && raw.thresholds.warnDispatches > 0
          ? raw.thresholds.warnDispatches
          : DEFAULT_THRESHOLDS.warnDispatches,
      rotateDispatches:
        typeof raw.thresholds?.rotateDispatches === "number" && raw.thresholds.rotateDispatches > 0
          ? raw.thresholds.rotateDispatches
          : DEFAULT_THRESHOLDS.rotateDispatches,
      warnEstimatedTurns:
        typeof raw.thresholds?.warnEstimatedTurns === "number" && raw.thresholds.warnEstimatedTurns > 0
          ? raw.thresholds.warnEstimatedTurns
          : DEFAULT_THRESHOLDS.warnEstimatedTurns,
      timeoutSeconds:
        typeof raw.thresholds?.timeoutSeconds === "number" && raw.thresholds.timeoutSeconds > 0
          ? raw.thresholds.timeoutSeconds
          : DEFAULT_THRESHOLDS.timeoutSeconds,
    };
    const sessions = Array.isArray(raw.sessions) ? (raw.sessions as SessionDispatcherRecord[]) : [];
    return {
      dispatchMode,
      experimentalRiskAccepted: Boolean(raw.experimentalRiskAccepted),
      thresholds,
      sessions,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    };
  } catch {
    return empty;
  }
}

export function saveSessionDispatchStore(store: SessionDispatchStore): SessionDispatchStore {
  ensureDataDir();
  const dir = path.dirname(getSessionMapPath());
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const next: SessionDispatchStore = {
    ...store,
    sessions: store.sessions.slice(0, 80),
    updatedAt: new Date().toISOString(),
  };
  const p = getSessionMapPath();
  const tmp = `${p}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, p);
  return next;
}

export function computeDispatcherHealth(
  record: SessionDispatcherRecord,
  thresholds: DispatchThresholds = DEFAULT_THRESHOLDS
): { health: DispatcherHealth; healthReason: string } {
  if (record.timeoutCount >= 2) {
    return {
      health: "rotate",
      healthReason: `连续 ${record.timeoutCount} 次唤醒超时，疑似已触及网页 Task 上限，建议一键换代`,
    };
  }
  if (record.dispatchCount >= thresholds.rotateDispatches) {
    return {
      health: "rotate",
      healthReason: `已累计 ${record.dispatchCount} 次唤醒（阈值 ${thresholds.rotateDispatches}），建议立即换代 v${record.generation + 1}`,
    };
  }
  if (
    record.dispatchCount >= thresholds.warnDispatches ||
    record.estimatedTurns >= thresholds.warnEstimatedTurns
  ) {
    return {
      health: "warn",
      healthReason: `会话偏长（${record.dispatchCount} 次唤醒 / 约 ${record.estimatedTurns} 轮），建议择机换代`,
    };
  }
  return {
    health: "healthy",
    healthReason: `运行健康（${record.dispatchCount}/${thresholds.rotateDispatches} 次唤醒）`,
  };
}

export function toSessionDispatcherView(
  record: SessionDispatcherRecord,
  thresholds: DispatchThresholds = DEFAULT_THRESHOLDS
): SessionDispatcherView {
  const notifyCfg = loadQueueNotifyConfig();
  const baseTag = notifyCfg.subjectTag || "[MCP-QUEUE]";
  const { health, healthReason } = computeDispatcherHealth(record, thresholds);
  return {
    ...record,
    health,
    healthReason,
    subjectTag: `${baseTag}[${record.routeKey}]`,
  };
}

export function setDispatchMode(opts: {
  mode: DispatchMode;
  riskAccepted?: boolean;
}): { ok: boolean; error?: string; store: SessionDispatchStore } {
  const store = loadSessionDispatchStore();
  if (opts.mode === "experimental_auto") {
    const accepted = opts.riskAccepted === true || store.experimentalRiskAccepted;
    if (!accepted) {
      return {
        ok: false,
        error: "开启「实验性全自动」前必须先勾选确认 Google 服务条款与账号风控风险提示",
        store,
      };
    }
    store.experimentalRiskAccepted = true;
    store.dispatchMode = "experimental_auto";
  } else {
    store.dispatchMode = "safe_semi_auto";
    if (typeof opts.riskAccepted === "boolean") {
      store.experimentalRiskAccepted = opts.riskAccepted;
    }
  }
  return { ok: true, store: saveSessionDispatchStore(store) };
}

export function buildHandoffSnapshot(record: SessionDispatcherRecord): string {
  if (!record.recentSummaries.length) return "";
  const lines = record.recentSummaries
    .slice(0, 3)
    .map((s, idx) => `${idx + 1}. ${s.replace(/\s+/g, " ").trim().slice(0, 90)}`);
  return [
    `【自动交接快照（来自 ${record.routeKey}）】`,
    `项目/会话：${record.label}（agSessionId: ${record.agSessionId}）`,
    `最近完成摘要：`,
    ...lines,
  ].join("\n");
}

export function generateWakeupPromptForRoute(opts: {
  routeKey?: string;
  label?: string;
  handoffSnapshot?: string;
}): { prompt: string; subjectFilter: string; geminiUrl: string; schedulesUrl: string } {
  const notifyCfg = loadQueueNotifyConfig();
  const baseTag = notifyCfg.subjectTag || "[MCP-QUEUE]";
  const subjectFilter = opts.routeKey ? `${baseTag}[${opts.routeKey}]` : baseTag;
  const routeNote = opts.routeKey
    ? `专门承接反重力会话「${opts.label || opts.routeKey}」（路由标识：${opts.routeKey}）的独立调度 Task`
    : "全局轻量调度网关 Task";

  const lines = [
    `请帮我把当前 Task 设为「${routeNote}」，并立即完成以下两件事：`,
    opts.routeKey
      ? `1. 先通过 Local Bridge 调用 queue_register_dispatcher(routeKey="${opts.routeKey}") 向本机报到激活路由（若该路由下已有待办任务，立刻按下方规则处理）。`
      : `1. 确认 Local Bridge 连接正常。`,
    `2. 创建一个 Gmail 邮件触发的自动计划：每当收到主题包含 \`${subjectFilter}\` 的邮件时自动执行：`,
    `   - 仅把当前主线程作为轻量调度器，严禁在主线程直接做大量网页检索或长文档阅读；`,
    `   - 调用 Local Bridge 的 queue_claim_task 领取对应任务（若任务包含多个并行子任务，在同一轮并发派生子代理执行，主线程只做汇总）；`,
    `   - 关键阶段调用 queue_update_progress 上报进度到本机悬浮窗；`,
    `   - 完成后调用 queue_complete_task 将完整 Markdown 成果写入本地 outbox，并在本对话仅回复 3 行以内的极简完成摘要（保持主线程上下文极轻）。`,
  ];

  if (opts.handoffSnapshot) {
    lines.push("", opts.handoffSnapshot);
  }

  return {
    prompt: lines.join("\n"),
    subjectFilter,
    geminiUrl: "https://gemini.google.com/app",
    schedulesUrl: "https://gemini.google.com/scheduled",
  };
}

export function bindOrGetSessionDispatcher(opts: {
  agSessionId: string;
  label?: string;
}): {
  record: SessionDispatcherView;
  isNew: boolean;
  wakeupPrompt: string;
  subjectFilter: string;
  geminiUrl: string;
  schedulesUrl: string;
} {
  const store = loadSessionDispatchStore();
  const cleanId = opts.agSessionId.trim();
  const cleanLabel = (opts.label || cleanId).trim();
  const existingIdx = store.sessions.findIndex(
    (s) => s.agSessionId === cleanId && s.status !== "archived"
  );

  let record: SessionDispatcherRecord;
  let isNew = false;

  if (existingIdx >= 0) {
    record = store.sessions[existingIdx];
    if (cleanLabel && cleanLabel !== record.label) {
      record.label = cleanLabel;
      record.updatedAt = new Date().toISOString();
      saveSessionDispatchStore(store);
    }
  } else {
    isNew = true;
    const slug = sanitizeSlug(cleanLabel || cleanId);
    const now = new Date().toISOString();
    record = {
      agSessionId: cleanId,
      label: cleanLabel,
      routeKey: `${slug}-v1`,
      generation: 1,
      status: "pending_bind",
      dispatchCount: 0,
      estimatedTurns: 0,
      timeoutCount: 0,
      avgLatencyMs: 0,
      recentSummaries: [],
      createdAt: now,
      updatedAt: now,
    };
    store.sessions.unshift(record);
    saveSessionDispatchStore(store);
  }

  const wake = generateWakeupPromptForRoute({
    routeKey: record.routeKey,
    label: record.label,
  });

  return {
    record: toSessionDispatcherView(record, store.thresholds),
    isNew,
    wakeupPrompt: wake.prompt,
    subjectFilter: wake.subjectFilter,
    geminiUrl: wake.geminiUrl,
    schedulesUrl: wake.schedulesUrl,
  };
}

export function rotateSessionDispatcher(agSessionId: string): {
  ok: boolean;
  error?: string;
  previousRouteKey?: string;
  record?: SessionDispatcherView;
  handoffSnapshot?: string;
  wakeupPrompt?: string;
  subjectFilter?: string;
  geminiUrl?: string;
  schedulesUrl?: string;
} {
  const store = loadSessionDispatchStore();
  const idx = store.sessions.findIndex(
    (s) => s.agSessionId === agSessionId && s.status !== "archived"
  );
  if (idx < 0) {
    return { ok: false, error: `未找到会话调度器: ${agSessionId}` };
  }

  const prev = store.sessions[idx];
  const handoffSnapshot = buildHandoffSnapshot(prev);
  const nextGen = prev.generation + 1;
  const baseSlug = prev.routeKey.replace(/-v\d+$/, "");
  const nextRouteKey = `${baseSlug}-v${nextGen}`;
  const now = new Date().toISOString();

  // Archive old generation
  store.sessions[idx] = {
    ...prev,
    status: "archived",
    updatedAt: now,
  };

  // Create fresh generation
  const nextRec: SessionDispatcherRecord = {
    agSessionId: prev.agSessionId,
    label: prev.label,
    routeKey: nextRouteKey,
    generation: nextGen,
    status: "pending_bind",
    dispatchCount: 0,
    estimatedTurns: 0,
    timeoutCount: 0,
    avgLatencyMs: 0,
    recentSummaries: prev.recentSummaries.slice(0, 3),
    createdAt: now,
    updatedAt: now,
  };
  store.sessions.unshift(nextRec);
  saveSessionDispatchStore(store);

  const wake = generateWakeupPromptForRoute({
    routeKey: nextRec.routeKey,
    label: nextRec.label,
    handoffSnapshot,
  });

  return {
    ok: true,
    previousRouteKey: prev.routeKey,
    record: toSessionDispatcherView(nextRec, store.thresholds),
    handoffSnapshot,
    wakeupPrompt: wake.prompt,
    subjectFilter: wake.subjectFilter,
    geminiUrl: wake.geminiUrl,
    schedulesUrl: wake.schedulesUrl,
  };
}

export function activateDispatcherByRouteKey(routeKey: string): SessionDispatcherView | null {
  const store = loadSessionDispatchStore();
  const idx = store.sessions.findIndex((s) => s.routeKey === routeKey);
  if (idx < 0) return null;
  store.sessions[idx] = {
    ...store.sessions[idx],
    status: "active",
    timeoutCount: 0,
    updatedAt: new Date().toISOString(),
  };
  saveSessionDispatchStore(store);
  return toSessionDispatcherView(store.sessions[idx], store.thresholds);
}

export function recordSessionDispatchSubmitted(agSessionId?: string, label?: string): SessionDispatcherView | null {
  if (!agSessionId?.trim()) return null;
  const store = loadSessionDispatchStore();
  let idx = store.sessions.findIndex(
    (s) => s.agSessionId === agSessionId.trim() && s.status !== "archived"
  );
  const now = new Date().toISOString();
  if (idx < 0) {
    const slug = sanitizeSlug(label || agSessionId);
    store.sessions.unshift({
      agSessionId: agSessionId.trim(),
      label: (label || agSessionId).trim(),
      routeKey: `${slug}-v1`,
      generation: 1,
      status: "pending_bind",
      dispatchCount: 1,
      estimatedTurns: 2,
      timeoutCount: 0,
      avgLatencyMs: 0,
      recentSummaries: [],
      createdAt: now,
      updatedAt: now,
      lastDispatchedAt: now,
    });
    idx = 0;
  } else {
    const cur = store.sessions[idx];
    store.sessions[idx] = {
      ...cur,
      dispatchCount: cur.dispatchCount + 1,
      estimatedTurns: cur.estimatedTurns + 2,
      lastDispatchedAt: now,
      updatedAt: now,
    };
  }
  saveSessionDispatchStore(store);
  return toSessionDispatcherView(store.sessions[idx], store.thresholds);
}

export function recordSessionTaskCompleted(opts: {
  agSessionId?: string;
  routeKey?: string;
  summary?: string;
  latencyMs?: number;
}): SessionDispatcherView | null {
  if (!opts.agSessionId && !opts.routeKey) return null;
  const store = loadSessionDispatchStore();
  const idx = store.sessions.findIndex(
    (s) =>
      s.status !== "archived" &&
      ((opts.routeKey && s.routeKey === opts.routeKey) ||
        (opts.agSessionId && s.agSessionId === opts.agSessionId))
  );
  if (idx < 0) return null;
  const cur = store.sessions[idx];
  const nextSummaries = opts.summary?.trim()
    ? [opts.summary.trim(), ...cur.recentSummaries].slice(0, 5)
    : cur.recentSummaries;
  const nextAvg =
    typeof opts.latencyMs === "number" && opts.latencyMs > 0
      ? cur.avgLatencyMs > 0
        ? Math.round(cur.avgLatencyMs * 0.7 + opts.latencyMs * 0.3)
        : Math.round(opts.latencyMs)
      : cur.avgLatencyMs;

  store.sessions[idx] = {
    ...cur,
    status: "active",
    estimatedTurns: cur.estimatedTurns + 1,
    timeoutCount: 0,
    avgLatencyMs: nextAvg,
    recentSummaries: nextSummaries,
    lastClaimedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  saveSessionDispatchStore(store);
  return toSessionDispatcherView(store.sessions[idx], store.thresholds);
}

export function getDispatchOverview(): {
  dispatchMode: DispatchMode;
  experimentalRiskAccepted: boolean;
  thresholds: DispatchThresholds;
  sessions: SessionDispatcherView[];
  warningCount: number;
  rotateCount: number;
  defaultWakeupPrompt: string;
} {
  const store = loadSessionDispatchStore();
  const views = store.sessions
    .filter((s) => s.status !== "archived")
    .map((s) => toSessionDispatcherView(s, store.thresholds));
  return {
    dispatchMode: store.dispatchMode,
    experimentalRiskAccepted: store.experimentalRiskAccepted,
    thresholds: store.thresholds,
    sessions: views,
    warningCount: views.filter((v) => v.health === "warn").length,
    rotateCount: views.filter((v) => v.health === "rotate").length,
    defaultWakeupPrompt: generateWakeupPromptForRoute({}).prompt,
  };
}
