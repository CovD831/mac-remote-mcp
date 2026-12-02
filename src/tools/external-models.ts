import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  callExternalModelOnce,
  loadExternalModelsStore,
  resolveActiveModelForRole,
} from "../external-models.js";
import { runAuthorizedTool, textResult } from "../security.js";

export function registerExternalModelTools(server: McpServer): void {
  server.registerTool(
    "external_worker_run",
    {
      title: "Run External Model Subagent (Magpie / Custom Provider)",
      description:
        "Delegate a single task or parallel batch of sub-tasks to the user's configured external model (Magpie gateway or custom OpenAI/Anthropic/Gemini URL + API Key) via standard MCP without intercepting Google traffic (合规调用本机 Magpie 或自定义外部模型执行单任务或并发子任务).",
      inputSchema: {
        prompt: z.string().optional().describe("Single task prompt when running one worker"),
        tasks: z
          .array(
            z.object({
              label: z.string().min(1),
              prompt: z.string().min(1),
            })
          )
          .optional()
          .describe("Optional list of independent sub-tasks to execute in parallel"),
        role: z
          .enum(["executor", "planner"])
          .optional()
          .default("executor")
          .describe("Target slot when in Orchestrator mode (defaults to executor)"),
        providerId: z.string().optional().describe("Optional explicit providerId override"),
        modelId: z.string().optional().describe("Optional explicit modelId override"),
        systemPrompt: z.string().optional().describe("Optional custom system prompt"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async ({ prompt, tasks, role, providerId, modelId, systemPrompt }, extra) => {
      return runAuthorizedTool(
        {
          tool: "external_worker_run",
          summary: tasks?.length
            ? `Run ${tasks.length} parallel external workers (${role})`
            : `Run external worker (${role})`,
          tier: "read",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const store = loadExternalModelsStore();
          let target = resolveActiveModelForRole(role);
          if (providerId && modelId) {
            const p = store.providers.find((x) => x.id === providerId && x.enabled);
            if (p) target = { provider: p, modelId };
          }
          if (!target) {
            return textResult(
              JSON.stringify(
                {
                  ok: false,
                  error:
                    "尚未选择可用的外部模型。请在 Antigravity 输入框旁的「外脑」胶囊或 Mac Remote MCP 扩展中心选择 Magpie 或自定义供应商模型。",
                },
                null,
                2
              ),
              true
            );
          }

          const batch =
            tasks && tasks.length > 0
              ? tasks
              : prompt?.trim()
                ? [{ label: "main", prompt: prompt.trim() }]
                : [];
          if (batch.length === 0) {
            return textResult(JSON.stringify({ ok: false, error: "prompt 或 tasks 不能为空" }), true);
          }

          const settled = await Promise.all(
            batch.map(async (item) => {
              try {
                const res = await callExternalModelOnce({
                  provider: target!.provider,
                  modelId: target!.modelId,
                  prompt: item.prompt,
                  systemPrompt,
                });
                return { ok: true, label: item.label, ...res };
              } catch (err) {
                return {
                  ok: false,
                  label: item.label,
                  providerName: target!.provider.name,
                  modelId: target!.modelId,
                  error: err instanceof Error ? err.message : String(err),
                };
              }
            })
          );

          return textResult(
            JSON.stringify(
              {
                ok: settled.every((s) => s.ok),
                routingMode: store.routing.mode,
                provider: target.provider.name,
                modelId: target.modelId,
                results: settled,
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
