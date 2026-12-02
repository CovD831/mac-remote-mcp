import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ensureDataDir, getDataDir } from "../config.js";
import { atomicWriteFileSync, atomicWriteJsonSync, withFileLockSync } from "../file-lock.js";
import { archiveDriveInboxTask } from "../queue-drive.js";
import { activateDispatcherByRouteKey, recordGlobalTaskCompleted } from "../session-dispatch.js";
import { runAuthorizedTool, textResult } from "../security.js";

export interface QueueSubTask {
  label: string;
  status: "pending" | "running" | "done" | "failed";
}

export interface QueueTask {
  id: string;
  title: string;
  prompt: string;
  project?: string;
  agSessionId?: string;
  routeKey?: string;
  source: string;
  status: "pending" | "running" | "completed" | "failed";
  progress: number;
  stage: string;
  subTasks: QueueSubTask[];
  resultPath?: string;
  resultSummary?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

function getQueueDir(): string {
  return path.join(getDataDir(), "queue");
}

function getQueueTasksPath(): string {
  return path.join(getQueueDir(), "tasks.json");
}

function getQueueOutboxDir(): string {
  return path.join(getQueueDir(), "outbox");
}

function loadQueueTasksRaw(): QueueTask[] {
  const p = getQueueTasksPath();
  if (!fs.existsSync(p)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(parsed) ? (parsed as QueueTask[]) : [];
  } catch {
    return [];
  }
}

function saveQueueTasksRaw(tasks: QueueTask[]): void {
  ensureDataDir();
  const dir = getQueueDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWriteJsonSync(getQueueTasksPath(), tasks.slice(0, 60), 0o600);
}

export function listQueueTasks(limit = 30): QueueTask[] {
  return loadQueueTasksRaw().slice(0, Math.max(1, Math.min(60, limit)));
}

export function submitQueueTask(opts: {
  title: string;
  prompt: string;
  project?: string;
  agSessionId?: string;
  routeKey?: string;
  source?: string;
  subTasks?: QueueSubTask[];
}): QueueTask {
  return withFileLockSync(getQueueTasksPath(), () => {
    const now = new Date().toISOString();
    const task: QueueTask = {
      id: `task_${crypto.randomBytes(4).toString("hex")}`,
      title: opts.title.trim() || "未命名委托任务",
      prompt: opts.prompt.trim(),
      ...(opts.project?.trim() ? { project: opts.project.trim() } : {}),
      ...(opts.agSessionId?.trim() ? { agSessionId: opts.agSessionId.trim() } : {}),
      ...(opts.routeKey?.trim() ? { routeKey: opts.routeKey.trim() } : {}),
      source: (opts.source || "local").trim(),
      status: "pending",
      progress: 0,
      stage: "等待网页版 AI 领取...",
      subTasks: opts.subTasks || [],
      createdAt: now,
      updatedAt: now,
    };
    const all = loadQueueTasksRaw();
    all.unshift(task);
    saveQueueTasksRaw(all);
    return task;
  });
}

export function dismissQueueTask(id: string): boolean {
  return withFileLockSync(getQueueTasksPath(), () => {
    const all = loadQueueTasksRaw();
    const next = all.filter((t) => t.id !== id);
    if (next.length === all.length) return false;
    saveQueueTasksRaw(next);
    return true;
  });
}

export function completeQueueTaskLocal(opts: {
  taskId: string;
  summary: string;
  resultMarkdown: string;
  failed?: boolean;
  error?: string;
  mirrorToDrive?: boolean;
}): { ok: boolean; task?: QueueTask; resultPath?: string; error?: string } {
  const result = withFileLockSync(getQueueTasksPath(), () => {
    const all = loadQueueTasksRaw();
    const idx = all.findIndex((t) => t.id === opts.taskId);
    if (idx < 0) {
      return { ok: false as const, error: `Queue task not found: ${opts.taskId}` };
    }
    const outDir = getQueueOutboxDir();
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const outPath = path.join(outDir, `${opts.taskId}-result.md`);
    atomicWriteFileSync(outPath, opts.resultMarkdown, 0o600);

    const now = new Date().toISOString();
    const failed = Boolean(opts.failed);
    all[idx] = {
      ...all[idx],
      status: failed ? "failed" : "completed",
      progress: failed ? all[idx].progress : 100,
      stage: failed ? opts.error || "任务执行失败" : "已完成",
      subTasks: all[idx].subTasks.map((s) => (failed ? s : { ...s, status: "done" as const })),
      resultPath: outPath,
      resultSummary: opts.summary.trim(),
      ...(opts.error ? { error: opts.error } : {}),
      updatedAt: now,
      completedAt: now,
    };
    saveQueueTasksRaw(all);
    return { ok: true as const, task: all[idx], resultPath: outPath, failed };
  });

  if (!result.ok || !result.task) {
    return { ok: false, error: result.error };
  }

  const startedMs = Date.parse(result.task.createdAt);
  const latencyMs = Number.isFinite(startedMs) ? Math.max(0, Date.now() - startedMs) : undefined;
  recordGlobalTaskCompleted({
    summary: result.failed ? undefined : opts.summary,
    latencyMs,
  });

  if (opts.mirrorToDrive !== false) {
    archiveDriveInboxTask(opts.taskId, result.failed ? undefined : opts.resultMarkdown);
  }
  return { ok: true, task: result.task, resultPath: result.resultPath };
}

export function registerQueueTools(server: McpServer): void {
  server.registerTool(
    "queue_claim_task",
    {
      title: "Claim Pending Async Task",
      description:
        "Inspect pending tasks in the local async delegation queue (submitted by Antigravity or local scripts) and claim the next pending task to execute (领取本地异步任务队列中的待办任务).",
      inputSchema: {
        taskId: z.string().optional().describe("Optional specific taskId to claim; defaults to oldest pending task"),
        listOnly: z.boolean().optional().default(false).describe("If true, list queue tasks without claiming"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ taskId, listOnly }, extra) => {
      return runAuthorizedTool(
        {
          tool: "queue_claim_task",
          summary: listOnly ? "List local async task queue" : `Claim async task${taskId ? ` ${taskId}` : ""}`,
          tier: "read",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (listOnly) {
            const all = loadQueueTasksRaw();
            return textResult(
              JSON.stringify(
                {
                  pendingCount: all.filter((t) => t.status === "pending").length,
                  runningCount: all.filter((t) => t.status === "running").length,
                  tasks: all.slice(0, 20),
                },
                null,
                2
              )
            );
          }

          const claimed = withFileLockSync(getQueueTasksPath(), () => {
            const all = loadQueueTasksRaw();
            let idx = -1;
            if (taskId) {
              idx = all.findIndex((t) => t.id === taskId);
            } else {
              for (let i = all.length - 1; i >= 0; i--) {
                if (all[i].status === "pending") {
                  idx = i;
                  break;
                }
              }
            }

            if (idx < 0) {
              return { status: "missing" as const };
            }

            if (taskId && all[idx].status !== "pending") {
              return { status: "already_claimed" as const, task: all[idx] };
            }

            const now = new Date().toISOString();
            all[idx] = {
              ...all[idx],
              status: "running",
              progress: Math.max(5, all[idx].progress),
              stage: "已被网页版 AI 领取，正在开始处理...",
              updatedAt: now,
            };
            saveQueueTasksRaw(all);
            return { status: "claimed" as const, task: all[idx] };
          });

          if (claimed.status === "missing") {
            return textResult(
              JSON.stringify({ ok: true, hasTask: false, message: "当前没有待领取的委托任务" }, null, 2)
            );
          }

          if (claimed.status === "already_claimed") {
            return textResult(
              JSON.stringify(
                {
                  ok: true,
                  hasTask: false,
                  message: "该任务已被领取或已完成",
                  task: claimed.task,
                },
                null,
                2
              )
            );
          }

          return textResult(
            JSON.stringify(
              {
                ok: true,
                hasTask: true,
                task: claimed.task,
                tip: "Call queue_update_progress(taskId, progress, stage, subTasks) at each milestone so the user sees live progress on their Mac HUD, and finish with queue_complete_task.",
              },
              null,
              2
            )
          );
        }
      );
    }
  );

  server.registerTool(
    "queue_update_progress",
    {
      title: "Update Async Task Progress",
      description:
        "Report live stepwise progress (0-100%), current stage text, and optional sub-task checklist for a running async task so the user's Mac floating HUD and local Antigravity display real-time progress (实时上报任务进度百分比与子阶段状态到本机悬浮窗).",
      inputSchema: {
        taskId: z.string().min(1),
        progress: z.number().int().min(0).max(100),
        stage: z.string().min(1).describe("Short human-readable current stage (e.g. '正在联网调研对比...')"),
        subTasks: z
          .array(
            z.object({
              label: z.string().min(1),
              status: z.enum(["pending", "running", "done", "failed"]),
            })
          )
          .optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ taskId, progress, stage, subTasks }, extra) => {
      return runAuthorizedTool(
        {
          tool: "queue_update_progress",
          summary: `Update task ${taskId}: ${progress}% - ${stage}`,
          tier: "safe_write",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const updated = withFileLockSync(getQueueTasksPath(), () => {
            const all = loadQueueTasksRaw();
            const idx = all.findIndex((t) => t.id === taskId);
            if (idx < 0) return null;
            all[idx] = {
              ...all[idx],
              status: "running",
              progress: Math.max(0, Math.min(99, progress)),
              stage: stage.trim(),
              ...(subTasks ? { subTasks } : {}),
              updatedAt: new Date().toISOString(),
            };
            saveQueueTasksRaw(all);
            return all[idx];
          });
          if (!updated) {
            return textResult(`Queue task not found: ${taskId}`, true);
          }
          return textResult(
            JSON.stringify({ ok: true, taskId, progress: updated.progress, stage: updated.stage })
          );
        }
      );
    }
  );

  server.registerTool(
    "queue_complete_task",
    {
      title: "Complete Async Task & Save Result",
      description:
        "Finalize an async delegated task, write the complete Markdown deliverable to local data/queue/outbox/<taskId>-result.md, and update the Mac floating HUD to 100% completed (提交异步任务最终成果并标记完成).",
      inputSchema: {
        taskId: z.string().min(1),
        summary: z.string().min(1).describe("Concise 1-2 sentence summary of the deliverable"),
        resultMarkdown: z.string().min(1).describe("Full Markdown deliverable saved to local outbox"),
        failed: z.boolean().optional().default(false),
        error: z.string().optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ taskId, summary, resultMarkdown, failed, error }, extra) => {
      return runAuthorizedTool(
        {
          tool: "queue_complete_task",
          summary: `${failed ? "Fail" : "Complete"} async task ${taskId}`,
          tier: "safe_write",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const done = completeQueueTaskLocal({
            taskId,
            summary,
            resultMarkdown,
            failed,
            error,
            mirrorToDrive: true,
          });
          if (!done.ok || !done.task) {
            return textResult(done.error || `Queue task not found: ${taskId}`, true);
          }
          return textResult(
            JSON.stringify(
              {
                ok: true,
                taskId,
                status: done.task.status,
                resultPath: done.resultPath,
              },
              null,
              2
            )
          );
        }
      );
    }
  );

  server.registerTool(
    "queue_register_dispatcher",
    {
      title: "Register Global Web Task Dispatcher",
      description:
        "Activate the global Gemini Web Task dispatcher in local Mac Remote MCP and immediately return any pending tasks queued for execution (激活全局网页版异步调度通道并检查待办任务).",
      inputSchema: {
        routeKey: z.string().optional().describe("Optional dispatcher routeKey (defaults to global dispatcher)"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ routeKey }, extra) => {
      return runAuthorizedTool(
        {
          tool: "queue_register_dispatcher",
          summary: `Activate global dispatcher${routeKey ? ` (${routeKey})` : ""}`,
          tier: "safe_write",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const activated = activateDispatcherByRouteKey((routeKey || "global").trim());
          const all = loadQueueTasksRaw();
          const pendingTasks = all.filter((t) => t.status === "pending");
          return textResult(
            JSON.stringify(
              {
                ok: true,
                activated: Boolean(activated),
                dispatcher: activated,
                pendingCount: pendingTasks.length,
                pendingTasks: pendingTasks.slice(0, 10),
              },
              null,
              2
            )
          );
        }
      );
    }
  );
}
