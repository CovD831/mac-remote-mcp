import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  getActiveAdminPort,
  getDataDir,
  loadOrInitConfig,
  readAdminToken,
} from "./config.js";
import {
  callExternalModelOnce,
  getExternalModelsPublicState,
  refreshLocalMagpieModels,
  resolveExternalModelTarget,
} from "./external-models.js";
import {
  ExternalWorkerResult,
  runExternalWorker,
  WorkerPermissionCeiling,
} from "./external-worker-engine.js";
import { isPathInside, resolveSafePath, textResult } from "./security.js";

type WorkerJobStatus = "running" | "completed" | "failed" | "cancelled";

interface WorkerJobRecord {
  jobId: string;
  task: string;
  cwd: string;
  providerName: string;
  modelId: string;
  permissionCeiling: WorkerPermissionCeiling;
  status: WorkerJobStatus;
  createdAt: string;
  finishedAt: string;
  durationMs: number;
  stepsUsed: number;
  text: string;
  error: string;
  toolCalls: ExternalWorkerResult["toolCalls"];
  abortController: AbortController;
}

const workerJobs = new Map<string, WorkerJobRecord>();

function pruneWorkerJobs(): void {
  if (workerJobs.size <= 100) return;
  const completedKeys: string[] = [];
  for (const [id, job] of workerJobs.entries()) {
    if (job.status !== "running") {
      completedKeys.push(id);
    }
  }
  const toDelete = workerJobs.size - 100;
  for (let i = 0; i < Math.min(toDelete, completedKeys.length); i++) {
    workerJobs.delete(completedKeys[i]);
  }
}

function serializeWorkerJob(job: WorkerJobRecord) {
  return {
    jobId: job.jobId,
    status: job.status,
    provider: job.providerName,
    modelId: job.modelId,
    permissionCeiling: job.permissionCeiling,
    cwd: job.cwd,
    task: job.task,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt || null,
    durationMs: job.durationMs,
    stepsUsed: job.stepsUsed,
    toolCalls: job.toolCalls,
    text: job.text,
    error: job.error || null,
  };
}

function resolveAdminBaseUrl(): string {
  const envPort = Number(process.env.MAC_REMOTE_MCP_ADMIN_PORT || 0);
  if (Number.isFinite(envPort) && envPort > 0) {
    return `http://127.0.0.1:${envPort}`;
  }
  try {
    const cfg = loadOrInitConfig();
    if (cfg.adminPort > 0) {
      return `http://127.0.0.1:${cfg.adminPort}`;
    }
  } catch {
    // ignore and fall back
  }
  return `http://127.0.0.1:${getActiveAdminPort()}`;
}

async function callLocalAdminJson<T = Record<string, unknown>>(
  method: "GET" | "POST",
  apiPath: string,
  body?: Record<string, unknown>
): Promise<{ ok: boolean; status: number; data: T }> {
  const baseUrl = resolveAdminBaseUrl();
  const token = readAdminToken();
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (token) {
    headers["X-Admin-Token"] = token;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const resp = await fetch(`${baseUrl}${apiPath}`, {
      method,
      headers,
      signal: ctrl.signal,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const raw = await resp.text();
    let parsed: unknown = {};
    try {
      parsed = raw ? JSON.parse(raw) : {};
    } catch {
      parsed = { raw };
    }
    return {
      ok: resp.ok,
      status: resp.status,
      data: parsed as T,
    };
  } finally {
    clearTimeout(timer);
  }
}

function formatMissingTargetError(explicitRequested: boolean): string {
  if (explicitRequested) {
    return (
      "Requested external model or provider was not found, is disabled, or its local gateway/CLI is unavailable. " +
      "Call external_models_status to inspect enabled providers and available model IDs."
    );
  }
  return (
    "External model routing is currently set to Native / Off (no external target selected in Antigravity composer), " +
    "or the selected target is incomplete. Select a model in the Antigravity composer dropdown or pass explicit providerId/modelId or model."
  );
}

export function createCompanionMcpServer(): McpServer {
  const server = new McpServer({
    name: "mac-remote-companion",
    version: "2.0.0",
  });

  server.registerTool(
    "external_models_status",
    {
      title: "External Models Status",
      description:
        "Inspect currently configured external model routing (Single / Orchestrator / Native Off), " +
        "detected local Magpie gateway, detected local Codex CLI, enabled providers, and resolved default target.",
      inputSchema: {
        includeProviders: z.boolean().optional(),
      },
    },
    async ({ includeProviders }) => {
      try {
        if (process.env.NODE_ENV !== "test") {
          await refreshLocalMagpieModels();
        }
        const state = getExternalModelsPublicState();
        const defaultExecutor = resolveExternalModelTarget({ role: "executor" });
        const defaultPlanner = resolveExternalModelTarget({ role: "planner" });

        return textResult(
          JSON.stringify(
            {
              routing: state.routing,
              resolvedTargets: {
                executor: defaultExecutor
                  ? {
                      providerId: defaultExecutor.provider.id,
                      providerName: defaultExecutor.provider.name,
                      kind: defaultExecutor.provider.kind,
                      modelId: defaultExecutor.modelId,
                    }
                  : null,
                planner: defaultPlanner
                  ? {
                      providerId: defaultPlanner.provider.id,
                      providerName: defaultPlanner.provider.name,
                      kind: defaultPlanner.provider.kind,
                      modelId: defaultPlanner.modelId,
                    }
                  : null,
              },
              magpieAuto: state.magpieAuto,
              codexCli: state.codexCli,
              availableModels: state.availableModels,
              ...(includeProviders !== false ? { providers: state.providers } : {}),
            },
            null,
            2
          )
        );
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    }
  );

  server.registerTool(
    "external_ask",
    {
      title: "Ask External Model",
      description:
        "Send a single-turn Q&A or second-opinion prompt to an external LLM. " +
        "Omit providerId/modelId/model to use the active Antigravity composer selection automatically.",
      inputSchema: {
        prompt: z.string().min(1),
        providerId: z.string().optional(),
        modelId: z.string().optional(),
        model: z.string().optional(),
        role: z.enum(["executor", "planner"]).optional(),
        systemPrompt: z.string().optional(),
        cwd: z.string().optional(),
      },
    },
    async ({ prompt, providerId, modelId, model, role, systemPrompt, cwd }) => {
      const explicitRequested = Boolean(providerId?.trim() || modelId?.trim() || model?.trim());
      const target = resolveExternalModelTarget({ providerId, modelId, model, role });
      if (!target) {
        return textResult(formatMissingTargetError(explicitRequested), true);
      }
      try {
        const res = await callExternalModelOnce({
          provider: target.provider,
          modelId: target.modelId,
          prompt,
          systemPrompt,
          cwd,
        });
        return textResult(
          `[external_ask] ${res.providerName} / ${res.modelId} (${res.durationMs}ms)\n\n${res.text}`
        );
      } catch (err) {
        return textResult(
          `external_ask failed (${target.provider.name} / ${target.modelId}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          true
        );
      }
    }
  );

  server.registerTool(
    "external_worker_run",
    {
      title: "Run Sandboxed External Worker",
      description:
        "Delegate a bounded multi-step workspace task (read/list/search, optional write/edit, optional guarded shell) " +
        "to an external model subagent. Follows the composer selection by default when routing != off.",
      inputSchema: {
        task: z.string().min(1),
        cwd: z.string().optional(),
        providerId: z.string().optional(),
        modelId: z.string().optional(),
        model: z.string().optional(),
        role: z.enum(["executor", "planner"]).optional(),
        systemPrompt: z.string().optional(),
        permissionCeiling: z.enum(["read_only", "write", "full"]).optional(),
        maxSteps: z.number().int().min(1).max(25).optional(),
        maxTokens: z.number().int().min(256).max(32768).optional(),
        timeoutMs: z.number().int().min(5000).max(600000).optional(),
        background: z.boolean().optional(),
      },
    },
    async ({
      task,
      cwd,
      providerId,
      modelId,
      model,
      role,
      systemPrompt,
      permissionCeiling,
      maxSteps,
      maxTokens,
      timeoutMs,
      background,
    }) => {
      const explicitRequested = Boolean(providerId?.trim() || modelId?.trim() || model?.trim());
      const target = resolveExternalModelTarget({ providerId, modelId, model, role });
      if (!target) {
        return textResult(formatMissingTargetError(explicitRequested), true);
      }

      const ceiling: WorkerPermissionCeiling = permissionCeiling ?? "read_only";
      const workspaceCwd = cwd?.trim() || process.cwd();
      const jobId = `wrk_${crypto.randomBytes(4).toString("hex")}`;
      const abortController = new AbortController();

      const job: WorkerJobRecord = {
        jobId,
        task,
        cwd: workspaceCwd,
        providerName: target.provider.name,
        modelId: target.modelId,
        permissionCeiling: ceiling,
        status: "running",
        createdAt: new Date().toISOString(),
        finishedAt: "",
        durationMs: 0,
        stepsUsed: 0,
        text: "",
        error: "",
        toolCalls: [],
        abortController,
      };
      pruneWorkerJobs();
      workerJobs.set(jobId, job);

      const execute = async () => {
        const started = Date.now();
        try {
          const result = await runExternalWorker({
            provider: target.provider,
            modelId: target.modelId,
            task,
            cwd: workspaceCwd,
            systemPrompt,
            permissionCeiling: ceiling,
            maxSteps,
            maxTokens,
            timeoutMs,
            abortSignal: abortController.signal,
          });
          job.status = abortController.signal.aborted ? "cancelled" : "completed";
          job.finishedAt = new Date().toISOString();
          job.durationMs = result.durationMs;
          job.stepsUsed = result.stepsUsed;
          job.toolCalls = result.toolCalls;
          job.text = result.text;
          return result;
        } catch (err) {
          job.status = abortController.signal.aborted ? "cancelled" : "failed";
          job.finishedAt = new Date().toISOString();
          job.durationMs = Date.now() - started;
          job.error = err instanceof Error ? err.message : String(err);
          throw err;
        }
      };

      if (background) {
        void execute().catch((err) => {
          console.error(`[companion-mcp] background worker ${jobId} error:`, err);
        });
        return textResult(JSON.stringify(serializeWorkerJob(job), null, 2));
      }

      try {
        await execute();
        return textResult(JSON.stringify(serializeWorkerJob(job), null, 2));
      } catch (err) {
        return textResult(
          JSON.stringify(
            {
              ...serializeWorkerJob(job),
              error: err instanceof Error ? err.message : String(err),
            },
            null,
            2
          ),
          true
        );
      }
    }
  );

  server.registerTool(
    "external_worker_status",
    {
      title: "External Worker Status",
      description: "Check status, tool execution trace, and output of background or completed external workers.",
      inputSchema: {
        jobId: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ jobId, limit }) => {
      if (jobId?.trim()) {
        const job = workerJobs.get(jobId.trim());
        if (!job) {
          return textResult(`Worker job not found: ${jobId}`, true);
        }
        return textResult(JSON.stringify(serializeWorkerJob(job), null, 2));
      }
      const cap = limit ?? 20;
      const list = Array.from(workerJobs.values())
        .slice(-cap)
        .reverse()
        .map((j) => ({
          jobId: j.jobId,
          status: j.status,
          provider: j.providerName,
          modelId: j.modelId,
          permissionCeiling: j.permissionCeiling,
          stepsUsed: j.stepsUsed,
          createdAt: j.createdAt,
          finishedAt: j.finishedAt || null,
          error: j.error || null,
        }));
      return textResult(JSON.stringify({ total: workerJobs.size, jobs: list }, null, 2));
    }
  );

  server.registerTool(
    "external_worker_cancel",
    {
      title: "Cancel External Worker",
      description: "Abort a running background external_worker_run job via AbortController.",
      inputSchema: {
        jobId: z.string().min(1),
      },
    },
    async ({ jobId }) => {
      const job = workerJobs.get(jobId.trim());
      if (!job) {
        return textResult(`Worker job not found: ${jobId}`, true);
      }
      if (job.status !== "running") {
        return textResult(
          JSON.stringify({ ok: false, jobId: job.jobId, status: job.status, message: "Job is not running" }, null, 2)
        );
      }
      job.abortController.abort();
      job.status = "cancelled";
      job.finishedAt = new Date().toISOString();
      return textResult(JSON.stringify({ ok: true, jobId: job.jobId, status: job.status }, null, 2));
    }
  );

  server.registerTool(
    "web_delegate_submit",
    {
      title: "Submit Task to Gemini Web Queue",
      description:
        "Submit a heavy research, literature synthesis, or long-form analysis task to the Gemini Web async queue " +
        "via the local Mac Remote MCP Admin API (with optional email wake-up / Google Drive inbox export).",
      inputSchema: {
        title: z.string().min(1),
        prompt: z.string().min(1),
        project: z.string().optional(),
        cwd: z.string().optional(),
        deliverables: z.array(z.string()).optional(),
        priority: z.enum(["low", "normal", "high"]).optional(),
        notify: z.boolean().optional(),
      },
    },
    async ({ title, prompt, project, cwd, deliverables, priority, notify }) => {
      try {
        const extraLines: string[] = [];
        if (cwd?.trim()) extraLines.push(`Workspace / Context path: ${cwd.trim()}`);
        if (priority && priority !== "normal") extraLines.push(`Priority: ${priority}`);
        if (deliverables && deliverables.length > 0) {
          extraLines.push(`Expected deliverables:\n${deliverables.map((d) => `- ${d}`).join("\n")}`);
        }
        const fullPrompt =
          extraLines.length > 0 ? `${prompt.trim()}\n\n---\n${extraLines.join("\n")}` : prompt.trim();

        const res = await callLocalAdminJson("POST", "/api/queue/submit", {
          title: title.trim(),
          prompt: fullPrompt,
          ...(project?.trim() ? { project: project.trim() } : {}),
          ...(deliverables && deliverables.length > 0
            ? { subTasks: deliverables.map((label) => ({ label })) }
            : {}),
          source: "antigravity",
          skipNotify: notify === false,
        });
        if (!res.ok) {
          return textResult(
            `Admin API /api/queue/submit failed (HTTP ${res.status}): ${JSON.stringify(res.data)}`,
            true
          );
        }
        return textResult(JSON.stringify(res.data, null, 2));
      } catch (err) {
        return textResult(
          `Failed to contact Mac Remote MCP Admin API (${resolveAdminBaseUrl()}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          true
        );
      }
    }
  );

  server.registerTool(
    "web_delegate_status",
    {
      title: "Check Gemini Web Queue Status",
      description: "Query live progress and status of Gemini Web delegated tasks from the local Mac Remote MCP Admin API.",
      inputSchema: {
        taskId: z.string().optional(),
        status: z.enum(["pending", "claimed", "running", "completed", "failed"]).optional(),
      },
    },
    async ({ taskId, status }) => {
      try {
        const res = await callLocalAdminJson<{
          ok?: boolean;
          tasks?: Array<Record<string, unknown>>;
          driveBridge?: unknown;
        }>("GET", "/api/queue");
        if (!res.ok) {
          return textResult(
            `Admin API /api/queue failed (HTTP ${res.status}): ${JSON.stringify(res.data)}`,
            true
          );
        }
        let tasks = Array.isArray(res.data.tasks) ? res.data.tasks : [];
        if (taskId?.trim()) {
          const found = tasks.find((t) => String(t.id || "") === taskId.trim());
          if (!found) {
            return textResult(`Queue task not found: ${taskId}`, true);
          }
          return textResult(JSON.stringify({ ok: true, task: found, driveBridge: res.data.driveBridge }, null, 2));
        }
        if (status) {
          tasks = tasks.filter((t) => String(t.status || "") === status);
        }
        return textResult(
          JSON.stringify(
            {
              ok: true,
              count: tasks.length,
              tasks: tasks.map((t) => ({
                id: t.id,
                title: t.title,
                project: t.project,
                status: t.status,
                progress: t.progress,
                stage: t.stage || "",
                summary: t.resultSummary || t.summary || "",
                resultPath: t.resultPath || null,
                error: t.error || null,
                createdAt: t.createdAt,
                updatedAt: t.updatedAt,
              })),
              driveBridge: res.data.driveBridge,
            },
            null,
            2
          )
        );
      } catch (err) {
        return textResult(
          `Failed to contact Mac Remote MCP Admin API (${resolveAdminBaseUrl()}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          true
        );
      }
    }
  );

  server.registerTool(
    "web_delegate_result",
    {
      title: "Get Gemini Web Task Result",
      description: "Fetch the final summary and resultMarkdown of a Gemini Web delegated task by taskId.",
      inputSchema: {
        taskId: z.string().min(1),
      },
    },
    async ({ taskId }) => {
      try {
        const res = await callLocalAdminJson<{
          ok?: boolean;
          tasks?: Array<Record<string, unknown>>;
        }>("GET", "/api/queue");
        if (!res.ok) {
          return textResult(
            `Admin API /api/queue failed (HTTP ${res.status}): ${JSON.stringify(res.data)}`,
            true
          );
        }
        const tasks = Array.isArray(res.data.tasks) ? res.data.tasks : [];
        const found = tasks.find((t) => String(t.id || "") === taskId.trim());
        if (!found) {
          return textResult(`Queue task not found: ${taskId}`, true);
        }
        let resultMarkdown = typeof found.resultMarkdown === "string" ? found.resultMarkdown : "";
        const rawResultPath = typeof found.resultPath === "string" ? found.resultPath : "";
        if (!resultMarkdown && rawResultPath) {
          const dataRoot = resolveSafePath(getDataDir());
          const resolvedResult = resolveSafePath(rawResultPath);
          if (isPathInside(resolvedResult, dataRoot) && fs.existsSync(resolvedResult)) {
            resultMarkdown = fs.readFileSync(resolvedResult, "utf8");
          }
        }
        return textResult(
          JSON.stringify(
            {
              id: found.id,
              title: found.title,
              project: found.project,
              status: found.status,
              progress: found.progress,
              stage: found.stage || "",
              summary: found.resultSummary || found.summary || "",
              resultPath: rawResultPath || null,
              resultMarkdown,
              subTasks: found.subTasks || [],
              error: found.error || null,
              completedAt: found.completedAt || null,
              updatedAt: found.updatedAt || null,
            },
            null,
            2
          )
        );
      } catch (err) {
        return textResult(
          `Failed to contact Mac Remote MCP Admin API (${resolveAdminBaseUrl()}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          true
        );
      }
    }
  );

  server.registerTool(
    "web_delegate_quick_claim",
    {
      title: "Generate Quick-Claim Prompt for Gemini Web",
      description:
        "Generate an instant one-line claim prompt for Gemini Web (optionally for a specific pending taskId) " +
        "so the user can paste it directly in Gemini Web when sitting at the computer.",
      inputSchema: {
        taskId: z.string().optional(),
        openBrowser: z.boolean().optional(),
      },
    },
    async ({ taskId, openBrowser }) => {
      try {
        const res = await callLocalAdminJson("POST", "/api/dispatch/quick-claim", {
          ...(taskId?.trim() ? { taskId: taskId.trim() } : {}),
          openBrowser: openBrowser === true,
        });
        if (!res.ok) {
          return textResult(
            `Admin API /api/dispatch/quick-claim failed (HTTP ${res.status}): ${JSON.stringify(res.data)}`,
            true
          );
        }
        return textResult(JSON.stringify(res.data, null, 2));
      } catch (err) {
        return textResult(
          `Failed to contact Mac Remote MCP Admin API (${resolveAdminBaseUrl()}): ${
            err instanceof Error ? err.message : String(err)
          }`,
          true
        );
      }
    }
  );

  return server;
}

function isMainEntry(): boolean {
  try {
    const argv1 = process.argv[1];
    if (!argv1) return false;
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(argv1));
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  const server = createCompanionMcpServer();
  const transport = new StdioServerTransport();
  server.connect(transport).catch((err) => {
    console.error("[companion-mcp] Fatal stdio server error:", err);
    process.exit(1);
  });
}
