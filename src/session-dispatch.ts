import fs from "node:fs";
import path from "node:path";
import { ensureDataDir, getDataDir } from "./config.js";
import { atomicWriteJsonSync, withFileLockSync } from "./file-lock.js";
import { getDriveBridgeStatus } from "./queue-drive.js";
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

export interface GlobalDispatcherRecord {
  generation: number;
  status: "pending_bind" | "active";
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

export interface GlobalDispatcherView extends GlobalDispatcherRecord {
  routeKey: string;
  warnThreshold: number;
  rotateThreshold: number;
  health: DispatcherHealth;
  healthReason: string;
  subjectTag: string;
  wakeupPrompt: string;
  quickClaimPrompt: string;
  geminiUrl: string;
  schedulesUrl: string;
}

/** Legacy compatibility view kept for existing SwiftUI decoder until Phase 3 */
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
  global: GlobalDispatcherRecord;
  updatedAt: string;
}

const DEFAULT_THRESHOLDS: DispatchThresholds = {
  warnDispatches: 30,
  rotateDispatches: 40,
  warnEstimatedTurns: 55,
  timeoutSeconds: 90,
};

function getSessionMapPath(): string {
  return path.join(getDataDir(), "queue", "session_map.json");
}

function createFreshGlobalRecord(recentSummaries: string[] = [], generation = 1): GlobalDispatcherRecord {
  const now = new Date().toISOString();
  return {
    generation,
    status: "pending_bind",
    dispatchCount: 0,
    estimatedTurns: 0,
    timeoutCount: 0,
    avgLatencyMs: 0,
    recentSummaries,
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeGlobalRecord(raw: unknown): GlobalDispatcherRecord {
  const now = new Date().toISOString();
  const obj = (raw || {}) as Partial<GlobalDispatcherRecord>;
  return {
    generation:
      typeof obj.generation === "number" && Number.isFinite(obj.generation) && obj.generation >= 1
        ? Math.floor(obj.generation)
        : 1,
    status: obj.status === "active" ? "active" : "pending_bind",
    dispatchCount:
      typeof obj.dispatchCount === "number" && Number.isFinite(obj.dispatchCount) && obj.dispatchCount >= 0
        ? Math.floor(obj.dispatchCount)
        : 0,
    estimatedTurns:
      typeof obj.estimatedTurns === "number" && Number.isFinite(obj.estimatedTurns) && obj.estimatedTurns >= 0
        ? Math.floor(obj.estimatedTurns)
        : 0,
    timeoutCount:
      typeof obj.timeoutCount === "number" && Number.isFinite(obj.timeoutCount) && obj.timeoutCount >= 0
        ? Math.floor(obj.timeoutCount)
        : 0,
    avgLatencyMs:
      typeof obj.avgLatencyMs === "number" && Number.isFinite(obj.avgLatencyMs) && obj.avgLatencyMs >= 0
        ? Math.round(obj.avgLatencyMs)
        : 0,
    recentSummaries: Array.isArray(obj.recentSummaries)
      ? obj.recentSummaries.map((s) => String(s)).filter(Boolean).slice(0, 5)
      : [],
    createdAt: typeof obj.createdAt === "string" && obj.createdAt ? obj.createdAt : now,
    updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : now,
    ...(typeof obj.lastDispatchedAt === "string" && obj.lastDispatchedAt
      ? { lastDispatchedAt: obj.lastDispatchedAt }
      : {}),
    ...(typeof obj.lastClaimedAt === "string" && obj.lastClaimedAt
      ? { lastClaimedAt: obj.lastClaimedAt }
      : {}),
  };
}

function loadSessionDispatchStoreUnlocked(): SessionDispatchStore {
  const p = getSessionMapPath();
  const empty: SessionDispatchStore = {
    dispatchMode: "safe_semi_auto",
    experimentalRiskAccepted: false,
    thresholds: { ...DEFAULT_THRESHOLDS },
    global: createFreshGlobalRecord(),
    updatedAt: "",
  };
  if (!fs.existsSync(p)) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<SessionDispatchStore> & {
      sessions?: Array<Partial<SessionDispatcherRecord>>;
    };
    const dispatchMode: DispatchMode =
      raw.dispatchMode === "experimental_auto" && raw.experimentalRiskAccepted
        ? "experimental_auto"
        : "safe_semi_auto";

    const rawRotate = raw.thresholds?.rotateDispatches;
    // Upgrade legacy default 45 -> 40 when migrating from per-session format
    const rotateDispatches =
      !raw.global && rawRotate === 45
        ? DEFAULT_THRESHOLDS.rotateDispatches
        : typeof rawRotate === "number" && rawRotate > 0
          ? rawRotate
          : DEFAULT_THRESHOLDS.rotateDispatches;

    const thresholds: DispatchThresholds = {
      warnDispatches:
        typeof raw.thresholds?.warnDispatches === "number" && raw.thresholds.warnDispatches > 0
          ? raw.thresholds.warnDispatches
          : DEFAULT_THRESHOLDS.warnDispatches,
      rotateDispatches,
      warnEstimatedTurns:
        typeof raw.thresholds?.warnEstimatedTurns === "number" && raw.thresholds.warnEstimatedTurns > 0
          ? raw.thresholds.warnEstimatedTurns
          : DEFAULT_THRESHOLDS.warnEstimatedTurns,
      timeoutSeconds:
        typeof raw.thresholds?.timeoutSeconds === "number" && raw.thresholds.timeoutSeconds > 0
          ? raw.thresholds.timeoutSeconds
          : DEFAULT_THRESHOLDS.timeoutSeconds,
    };

    let globalRec: GlobalDispatcherRecord;
    if (raw.global && typeof raw.global === "object") {
      globalRec = normalizeGlobalRecord(raw.global);
    } else if (Array.isArray(raw.sessions) && raw.sessions.length > 0) {
      const candidate =
        raw.sessions.find((s) => s && s.status !== "archived") || raw.sessions[0];
      globalRec = normalizeGlobalRecord(candidate);
    } else {
      globalRec = createFreshGlobalRecord();
    }

    return {
      dispatchMode,
      experimentalRiskAccepted: Boolean(raw.experimentalRiskAccepted),
      thresholds,
      global: globalRec,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    };
  } catch {
    return empty;
  }
}

export function loadSessionDispatchStore(): SessionDispatchStore {
  return loadSessionDispatchStoreUnlocked();
}

export function saveSessionDispatchStore(store: SessionDispatchStore): SessionDispatchStore {
  ensureDataDir();
  const p = getSessionMapPath();
  const next: SessionDispatchStore = {
    ...store,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJsonSync(p, next, 0o600);
  return next;
}

export function computeDispatcherHealth(
  record: Pick<GlobalDispatcherRecord, "dispatchCount" | "estimatedTurns" | "timeoutCount" | "generation">,
  thresholds: DispatchThresholds = DEFAULT_THRESHOLDS
): { health: DispatcherHealth; healthReason: string } {
  if (record.timeoutCount >= 2) {
    return {
      health: "rotate",
      healthReason: `连续 ${record.timeoutCount} 次唤醒超时，疑似已触及网页会话上限，建议一键换新对话`,
    };
  }
  if (record.dispatchCount >= thresholds.rotateDispatches) {
    return {
      health: "rotate",
      healthReason: `已累计 ${record.dispatchCount} 次唤醒（阈值 ${thresholds.rotateDispatches}），建议立即一键换新对话 (v${record.generation + 1})`,
    };
  }
  if (
    record.dispatchCount >= thresholds.warnDispatches ||
    record.estimatedTurns >= thresholds.warnEstimatedTurns
  ) {
    return {
      health: "warn",
      healthReason: `全局调度会话偏长（${record.dispatchCount}/${thresholds.rotateDispatches} 次唤醒），建议择机换新`,
    };
  }
  return {
    health: "healthy",
    healthReason: `运行健康（${record.dispatchCount}/${thresholds.rotateDispatches} 次唤醒）`,
  };
}

export function buildHandoffSnapshot(record: Pick<GlobalDispatcherRecord, "generation" | "recentSummaries">): string {
  if (!record.recentSummaries.length) return "";
  const lines = record.recentSummaries
    .slice(0, 3)
    .map((s, idx) => `${idx + 1}. ${s.replace(/\s+/g, " ").trim().slice(0, 90)}`);
  return [
    `【自动交接快照（global-v${record.generation}）】`,
    `最近完成摘要：`,
    ...lines,
  ].join("\n");
}

export function generateGlobalWakeupPrompt(handoffSnapshot?: string): {
  prompt: string;
  subjectFilter: string;
  geminiUrl: string;
  schedulesUrl: string;
} {
  const notifyCfg = loadQueueNotifyConfig();
  const baseTag = notifyCfg.subjectTag || "[MCP-QUEUE]";
  const drive = getDriveBridgeStatus();
  const folder = drive.folderName || "MacRemoteMCP-Queue";

  const claimRule =
    drive.mode === "drive"
      ? `   - 从 Google Drive「${folder}/inbox/」读取对应 <taskId>.md，完成后以 application/json 写入「${folder}/outbox/<taskId>-result.json」（含 summary 和 resultMarkdown）；`
      : drive.mode === "hybrid"
        ? `   - 优先调用 Local Bridge 的 queue_claim_task 领取任务并上报进度（若本机隧道暂不可达则改走 Google Drive「${folder}/inbox/」→ outbox）；`
        : `   - 调用 Local Bridge 的 queue_claim_task 领取任务（若含多个子任务可同轮并行处理）；\n   - 关键阶段调用 queue_update_progress 上报进度到本机悬浮窗；`;

  const lines = [
    `请帮我把当前对话设为全局异步调度助手，并立即完成以下配置：`,
    `1. 先调用 Local Bridge 的 queue_register_dispatcher() 向本机报到（若已有待办任务，立刻按规则处理）。`,
    `2. 创建一个 Gmail 邮件触发的自动计划：每当收到主题包含 \`${baseTag}\` 的邮件时自动执行：`,
    `   - 仅把当前主线程作为轻量调度器，严禁在主线程直接堆砌长检索结果或大段代码；`,
    claimRule,
    `   - 完成后调用 queue_complete_task 提交完整 Markdown 报告（或写入 Drive outbox），主线程仅保留 3 行以内极简摘要。`,
  ];

  if (handoffSnapshot) {
    lines.push("", handoffSnapshot);
  }

  return {
    prompt: lines.join("\n"),
    subjectFilter: baseTag,
    geminiUrl: "https://gemini.google.com/app",
    schedulesUrl: "https://gemini.google.com/scheduled",
  };
}

export function generateInstantClaimPrompt(taskId?: string): string {
  const drive = getDriveBridgeStatus();
  const folder = drive.folderName || "MacRemoteMCP-Queue";
  const tid = taskId?.trim();

  if (drive.mode === "drive") {
    return tid
      ? `请从 Google Drive「${folder}/inbox/${tid}.md」读取任务并执行，完成后在「${folder}/outbox/${tid}-result.json」输出 JSON（含 summary 和 resultMarkdown）。`
      : `请检查 Google Drive「${folder}/inbox/」中的最新任务并执行，完成后将 JSON 结果写入「${folder}/outbox/<taskId>-result.json」（含 summary 和 resultMarkdown）。`;
  }
  if (drive.mode === "hybrid") {
    return tid
      ? `请调用 Local Bridge 的 queue_claim_task(taskId="${tid}") 领取并执行任务（若本机隧道不可达则改读 Google Drive「${folder}/inbox/${tid}.md」），完成后调用 queue_complete_task 提交报告。`
      : `请调用 Local Bridge 的 queue_claim_task() 领取最新待办任务并执行（隧道不可达时改走 Google Drive「${folder}/inbox/」），完成后调用 queue_complete_task 提交报告。`;
  }
  return tid
    ? `请调用 Local Bridge 的 queue_claim_task(taskId="${tid}") 领取并执行任务，阶段性用 queue_update_progress 上报进度，完成后用 queue_complete_task 提交报告。`
    : `请调用 Local Bridge 的 queue_claim_task() 领取最新待办任务并执行，阶段性用 queue_update_progress 上报进度，完成后用 queue_complete_task 提交报告。`;
}

export function toGlobalDispatcherView(
  record: GlobalDispatcherRecord,
  thresholds: DispatchThresholds = DEFAULT_THRESHOLDS
): GlobalDispatcherView {
  const notifyCfg = loadQueueNotifyConfig();
  const baseTag = notifyCfg.subjectTag || "[MCP-QUEUE]";
  const { health, healthReason } = computeDispatcherHealth(record, thresholds);
  const wake = generateGlobalWakeupPrompt();
  return {
    ...record,
    routeKey: `global-v${record.generation}`,
    warnThreshold: thresholds.warnDispatches,
    rotateThreshold: thresholds.rotateDispatches,
    health,
    healthReason,
    subjectTag: baseTag,
    wakeupPrompt: wake.prompt,
    quickClaimPrompt: generateInstantClaimPrompt(),
    geminiUrl: wake.geminiUrl,
    schedulesUrl: wake.schedulesUrl,
  };
}

function toLegacySessionView(globalView: GlobalDispatcherView): SessionDispatcherView {
  return {
    agSessionId: "global",
    label: "全局邮件调度通道",
    routeKey: globalView.routeKey,
    generation: globalView.generation,
    status: globalView.status,
    dispatchCount: globalView.dispatchCount,
    estimatedTurns: globalView.estimatedTurns,
    timeoutCount: globalView.timeoutCount,
    avgLatencyMs: globalView.avgLatencyMs,
    recentSummaries: globalView.recentSummaries,
    createdAt: globalView.createdAt,
    updatedAt: globalView.updatedAt,
    lastDispatchedAt: globalView.lastDispatchedAt,
    lastClaimedAt: globalView.lastClaimedAt,
    health: globalView.health,
    healthReason: globalView.healthReason,
    subjectTag: globalView.subjectTag,
  };
}

export function setDispatchMode(opts: {
  mode: DispatchMode;
  riskAccepted?: boolean;
}): { ok: boolean; error?: string; store: SessionDispatchStore } {
  return withFileLockSync(getSessionMapPath(), () => {
    const store = loadSessionDispatchStoreUnlocked();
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
  });
}

export function activateGlobalDispatcher(): GlobalDispatcherView {
  return withFileLockSync(getSessionMapPath(), () => {
    const store = loadSessionDispatchStoreUnlocked();
    store.global = {
      ...store.global,
      status: "active",
      timeoutCount: 0,
      updatedAt: new Date().toISOString(),
    };
    const saved = saveSessionDispatchStore(store);
    return toGlobalDispatcherView(saved.global, saved.thresholds);
  });
}

export function recordGlobalDispatchSubmitted(): GlobalDispatcherView {
  return withFileLockSync(getSessionMapPath(), () => {
    const store = loadSessionDispatchStoreUnlocked();
    const now = new Date().toISOString();
    store.global = {
      ...store.global,
      dispatchCount: store.global.dispatchCount + 1,
      estimatedTurns: store.global.estimatedTurns + 2,
      lastDispatchedAt: now,
      updatedAt: now,
    };
    const saved = saveSessionDispatchStore(store);
    return toGlobalDispatcherView(saved.global, saved.thresholds);
  });
}

export function recordGlobalTaskCompleted(opts: {
  summary?: string;
  latencyMs?: number;
}): GlobalDispatcherView {
  return withFileLockSync(getSessionMapPath(), () => {
    const store = loadSessionDispatchStoreUnlocked();
    const cur = store.global;
    const nextSummaries = opts.summary?.trim()
      ? [opts.summary.trim(), ...cur.recentSummaries].slice(0, 5)
      : cur.recentSummaries;
    const nextAvg =
      typeof opts.latencyMs === "number" && opts.latencyMs > 0
        ? cur.avgLatencyMs > 0
          ? Math.round(cur.avgLatencyMs * 0.7 + opts.latencyMs * 0.3)
          : Math.round(opts.latencyMs)
        : cur.avgLatencyMs;

    const now = new Date().toISOString();
    store.global = {
      ...cur,
      status: "active",
      estimatedTurns: cur.estimatedTurns + 1,
      timeoutCount: 0,
      avgLatencyMs: nextAvg,
      recentSummaries: nextSummaries,
      lastClaimedAt: now,
      updatedAt: now,
    };
    const saved = saveSessionDispatchStore(store);
    return toGlobalDispatcherView(saved.global, saved.thresholds);
  });
}

export function rotateGlobalDispatcher(): {
  ok: boolean;
  previousRouteKey: string;
  global: GlobalDispatcherView;
  record: SessionDispatcherView;
  handoffSnapshot: string;
  wakeupPrompt: string;
  subjectFilter: string;
  geminiUrl: string;
  schedulesUrl: string;
} {
  return withFileLockSync(getSessionMapPath(), () => {
    const store = loadSessionDispatchStoreUnlocked();
    const prev = store.global;
    const previousRouteKey = `global-v${prev.generation}`;
    const handoffSnapshot = buildHandoffSnapshot(prev);
    const nextGen = prev.generation + 1;

    store.global = createFreshGlobalRecord(prev.recentSummaries.slice(0, 3), nextGen);
    const saved = saveSessionDispatchStore(store);
    const globalView = toGlobalDispatcherView(saved.global, saved.thresholds);
    const wake = generateGlobalWakeupPrompt(handoffSnapshot);

    return {
      ok: true,
      previousRouteKey,
      global: globalView,
      record: toLegacySessionView(globalView),
      handoffSnapshot,
      wakeupPrompt: wake.prompt,
      subjectFilter: wake.subjectFilter,
      geminiUrl: wake.geminiUrl,
      schedulesUrl: wake.schedulesUrl,
    };
  });
}

/** Legacy wrappers retained for backward compatibility across API & MCP tools */
export function generateWakeupPromptForRoute(opts: {
  routeKey?: string;
  label?: string;
  handoffSnapshot?: string;
}): { prompt: string; subjectFilter: string; geminiUrl: string; schedulesUrl: string } {
  return generateGlobalWakeupPrompt(opts.handoffSnapshot);
}

export function bindOrGetSessionDispatcher(_opts: {
  agSessionId: string;
  label?: string;
}): {
  record: SessionDispatcherView;
  global: GlobalDispatcherView;
  isNew: boolean;
  wakeupPrompt: string;
  subjectFilter: string;
  geminiUrl: string;
  schedulesUrl: string;
} {
  const store = loadSessionDispatchStoreUnlocked();
  const globalView = toGlobalDispatcherView(store.global, store.thresholds);
  return {
    record: toLegacySessionView(globalView),
    global: globalView,
    isNew: store.global.status === "pending_bind" && store.global.dispatchCount === 0,
    wakeupPrompt: globalView.wakeupPrompt,
    subjectFilter: globalView.subjectTag,
    geminiUrl: globalView.geminiUrl,
    schedulesUrl: globalView.schedulesUrl,
  };
}

export function rotateSessionDispatcher(_agSessionId: string) {
  return rotateGlobalDispatcher();
}

export function activateDispatcherByRouteKey(_routeKey?: string): SessionDispatcherView {
  return toLegacySessionView(activateGlobalDispatcher());
}

export function recordSessionDispatchSubmitted(
  _agSessionId?: string,
  _label?: string
): SessionDispatcherView {
  return toLegacySessionView(recordGlobalDispatchSubmitted());
}

export function recordSessionTaskCompleted(opts: {
  agSessionId?: string;
  routeKey?: string;
  summary?: string;
  latencyMs?: number;
}): SessionDispatcherView {
  return toLegacySessionView(
    recordGlobalTaskCompleted({ summary: opts.summary, latencyMs: opts.latencyMs })
  );
}

export function getDispatchOverview(): {
  dispatchMode: DispatchMode;
  experimentalRiskAccepted: boolean;
  thresholds: DispatchThresholds;
  global: GlobalDispatcherView;
  sessions: SessionDispatcherView[];
  warningCount: number;
  rotateCount: number;
  defaultWakeupPrompt: string;
  quickClaimPrompt: string;
} {
  const store = loadSessionDispatchStoreUnlocked();
  const globalView = toGlobalDispatcherView(store.global, store.thresholds);
  const legacySession = toLegacySessionView(globalView);
  return {
    dispatchMode: store.dispatchMode,
    experimentalRiskAccepted: store.experimentalRiskAccepted,
    thresholds: store.thresholds,
    global: globalView,
    sessions: [legacySession],
    warningCount: globalView.health === "warn" ? 1 : 0,
    rotateCount: globalView.health === "rotate" ? 1 : 0,
    defaultWakeupPrompt: globalView.wakeupPrompt,
    quickClaimPrompt: globalView.quickClaimPrompt,
  };
}
