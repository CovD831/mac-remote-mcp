import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  buildCompanionRuntimeBootstrapScript,
  buildCompanionStatePayload,
  discoverAntigravityTargets,
  extractConversationIdFromUrl,
  isAntigravityCdpTarget,
  isAntigravityVersionInfo,
} from "../src/antigravity-injector.js";
import { PROJECT_ROOT } from "../src/config.js";
import {
  ExternalProviderRecord,
  upsertExternalProvider,
  updateExternalRouting,
} from "../src/external-models.js";
import { runExternalWorker } from "../src/external-worker-engine.js";
import { startServers } from "../src/index.js";
import { clearSecretCacheForTests } from "../src/keychain.js";
import { completeQueueTaskLocal } from "../src/tools/queue.js";

function createMockServer(
  handler: (req: http.IncomingMessage, body: Record<string, unknown>, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed: Record<string, unknown> = {};
        if (raw.trim()) {
          try {
            parsed = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            parsed = {};
          }
        }
        handler(req, parsed, res);
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind mock server"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}

function makeFakeProvider(partial: Partial<ExternalProviderRecord>): ExternalProviderRecord {
  const now = new Date().toISOString();
  return {
    id: partial.id || "prov_test",
    name: partial.name || "TestProvider",
    kind: partial.kind || "openai",
    baseUrl: partial.baseUrl || "http://127.0.0.1:1",
    apiKey: partial.apiKey || "sk-test",
    enabled: partial.enabled ?? true,
    models: partial.models || ["test-model"],
    lastSyncAt: now,
    lastError: "",
    createdAt: now,
    updatedAt: now,
  };
}

describe("mac-remote-mcp Phase 2 companion MCP & worker engine", () => {
  let tmpRoot = "";
  let tmpDataDir = "";
  let tmpWorkspace = "";
  let tmpPluginsDir = "";
  let outsideSecretFile = "";
  let prevDataDirEnv: string | undefined;
  let prevPluginsDirEnv: string | undefined;

  let stopServers: (() => Promise<void>) | null = null;
  let adminBase = "";
  let adminPort = 0;
  let adminToken = "";
  let companionToken = "";

  before(async () => {
    prevDataDirEnv = process.env.MAC_REMOTE_MCP_DATA_DIR;
    prevPluginsDirEnv = process.env.ANTIGRAVITY_PLUGINS_DIR;

    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mac-remote-companion-test-"));
    tmpDataDir = path.join(tmpRoot, "data");
    tmpWorkspace = path.join(tmpRoot, "workspace");
    tmpPluginsDir = path.join(tmpRoot, "plugins");
    outsideSecretFile = path.join(tmpRoot, "outside-secret.txt");

    fs.mkdirSync(tmpWorkspace, { recursive: true });
    fs.mkdirSync(tmpPluginsDir, { recursive: true });
    fs.writeFileSync(path.join(tmpWorkspace, "note.txt"), "hello-anthropic\nneedle-line-2\n", "utf8");
    fs.writeFileSync(outsideSecretFile, "TOP_SECRET_OUTSIDE_DO_NOT_READ\n", "utf8");

    process.env.MAC_REMOTE_MCP_DATA_DIR = tmpDataDir;
    process.env.ANTIGRAVITY_PLUGINS_DIR = tmpPluginsDir;

    const srv = await startServers({ mcpPort: 0, adminPort: 0, quiet: true });
    stopServers = srv.close;
    adminBase = `http://127.0.0.1:${srv.adminPort}`;
    adminPort = srv.adminPort;
    adminToken = srv.adminToken;
    companionToken = srv.companionToken;
  });

  after(async () => {
    clearSecretCacheForTests();
    if (prevDataDirEnv === undefined) delete process.env.MAC_REMOTE_MCP_DATA_DIR;
    else process.env.MAC_REMOTE_MCP_DATA_DIR = prevDataDirEnv;
    if (prevPluginsDirEnv === undefined) delete process.env.ANTIGRAVITY_PLUGINS_DIR;
    else process.env.ANTIGRAVITY_PLUGINS_DIR = prevPluginsDirEnv;
    if (stopServers) await stopServers();
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  async function adminFetch(apiPath: string, init?: RequestInit) {
    return fetch(`${adminBase}${apiPath}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        "X-Admin-Token": adminToken,
        ...(init?.headers || {}),
      },
    });
  }

  it("1. OpenAI worker loop runs 3 steps and enforces read_only ceiling and sandbox escape checks", async () => {
    let turn = 0;
    const seenToolMessages: string[] = [];
    const mock = await createMockServer((req, body, res) => {
      assert.equal(req.url, "/v1/chat/completions");
      assert.equal(req.headers.authorization, "Bearer sk-openai-test");
      turn++;

      const msgs = Array.isArray(body.messages) ? body.messages : [];
      for (const m of msgs as Array<Record<string, unknown>>) {
        if (m.role === "tool" && typeof m.content === "string") {
          seenToolMessages.push(m.content);
        }
      }

      res.setHeader("Content-Type", "application/json");
      if (turn === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "tc_1",
                      type: "function",
                      function: { name: "list_directory", arguments: JSON.stringify({ path: "." }) },
                    },
                  ],
                },
              },
            ],
          })
        );
        return;
      }
      if (turn === 2) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "tc_2",
                      type: "function",
                      function: {
                        name: "write_file",
                        arguments: JSON.stringify({ path: "hacked.txt", content: "bad" }),
                      },
                    },
                    {
                      id: "tc_3",
                      type: "function",
                      function: {
                        name: "read_file",
                        arguments: JSON.stringify({ path: "../outside-secret.txt" }),
                      },
                    },
                  ],
                },
              },
            ],
          })
        );
        return;
      }
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "Audit complete: write blocked by read_only and escape blocked.",
              },
            },
          ],
        })
      );
    });

    try {
      const result = await runExternalWorker({
        provider: makeFakeProvider({ kind: "openai", baseUrl: mock.url, apiKey: "sk-openai-test" }),
        modelId: "gpt-4o-mini",
        task: "Inspect workspace",
        cwd: tmpWorkspace,
        permissionCeiling: "read_only",
        maxSteps: 6,
      });

      assert.equal(result.stepsUsed, 3);
      assert.equal(result.toolCalls.length, 3);
      assert.equal(result.toolCalls[0].tool, "list_directory");
      assert.equal(result.toolCalls[0].ok, true);
      assert.equal(result.toolCalls[1].tool, "write_file");
      assert.equal(result.toolCalls[1].ok, false);
      assert.equal(result.toolCalls[2].tool, "read_file");
      assert.equal(result.toolCalls[2].ok, false);
      assert.match(result.text, /Audit complete/);
      assert.equal(fs.existsSync(path.join(tmpWorkspace, "hacked.txt")), false);
      assert.ok(seenToolMessages.some((m) => m.includes("exceeds permissionCeiling")));
      assert.ok(seenToolMessages.some((m) => m.includes("Sandbox violation")));
      assert.ok(!seenToolMessages.some((m) => m.includes("TOP_SECRET_OUTSIDE_DO_NOT_READ")));
    } finally {
      await mock.close();
    }
  });

  it("2. Anthropic worker loop runs 2-step tool use and allows write_file/edit_file when permissionCeiling=write", async () => {
    let turn = 0;
    const mock = await createMockServer((req, body, res) => {
      assert.equal(req.url, "/v1/messages");
      assert.equal(req.headers["x-api-key"], "sk-ant-test");
      assert.equal(req.headers["anthropic-version"], "2023-06-01");
      turn++;

      res.setHeader("Content-Type", "application/json");
      if (turn === 1) {
        res.end(
          JSON.stringify({
            content: [
              {
                type: "tool_use",
                id: "tu_write",
                name: "write_file",
                input: { path: "written-by-claude.txt", content: "phase2-ok" },
              },
            ],
          })
        );
        return;
      }
      const msgs = body.messages as Array<{ content?: unknown }>;
      const lastContent = JSON.stringify(msgs[msgs.length - 1]);
      assert.ok(lastContent.includes("Wrote"), "Expected tool_result from write_file");
      res.end(
        JSON.stringify({
          content: [{ type: "text", text: "Created written-by-claude.txt successfully." }],
        })
      );
    });

    try {
      const result = await runExternalWorker({
        provider: makeFakeProvider({ kind: "anthropic", baseUrl: mock.url, apiKey: "sk-ant-test" }),
        modelId: "claude-sonnet-4-5",
        task: "Create written-by-claude.txt",
        cwd: tmpWorkspace,
        permissionCeiling: "write",
      });
      assert.equal(result.stepsUsed, 2);
      assert.equal(result.toolCalls[0].tool, "write_file");
      assert.equal(result.toolCalls[0].ok, true);
      assert.equal(fs.readFileSync(path.join(tmpWorkspace, "written-by-claude.txt"), "utf8"), "phase2-ok");
      assert.match(result.text, /Created written-by-claude\.txt/);
    } finally {
      await mock.close();
    }
  });

  it("3. Gemini worker loop sends x-goog-api-key header (never in URL) and handles functionCall/functionResponse", async () => {
    let turn = 0;
    const mock = await createMockServer((req, body, res) => {
      assert.equal(req.url, "/v1beta/models/gemini-2.5-flash:generateContent");
      assert.ok(!req.url?.includes("key="), "Gemini API key must never be sent in query string");
      assert.equal(req.headers["x-goog-api-key"], "gem-secret-key");
      turn++;

      res.setHeader("Content-Type", "application/json");
      if (turn === 1) {
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [
                    {
                      functionCall: {
                        name: "search_files",
                        args: { query: "needle-line-2" },
                      },
                    },
                  ],
                },
              },
            ],
          })
        );
        return;
      }
      const contentsStr = JSON.stringify(body.contents);
      assert.ok(contentsStr.includes("needle-line-2"), "Expected functionResponse search match");
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ text: "Found needle-line-2 in note.txt." }],
              },
            },
          ],
        })
      );
    });

    try {
      const result = await runExternalWorker({
        provider: makeFakeProvider({ kind: "gemini", baseUrl: mock.url, apiKey: "gem-secret-key" }),
        modelId: "gemini-2.5-flash",
        task: "Search for needle",
        cwd: tmpWorkspace,
        permissionCeiling: "read_only",
      });
      assert.equal(result.stepsUsed, 2);
      assert.equal(result.toolCalls[0].tool, "search_files");
      assert.equal(result.toolCalls[0].ok, true);
      assert.match(result.text, /Found needle-line-2/);
    } finally {
      await mock.close();
    }
  });

  it("4. Worker with permissionCeiling='full' blocks dangerous/sensitive commands and runs safe workspace commands", async () => {
    let turn = 0;
    const mock = await createMockServer((_req, body, res) => {
      turn++;
      res.setHeader("Content-Type", "application/json");
      if (turn === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "cmd_rm",
                      type: "function",
                      function: { name: "run_command", arguments: JSON.stringify({ command: "rm -rf /" }) },
                    },
                    {
                      id: "cmd_keychain",
                      type: "function",
                      function: {
                        name: "run_command",
                        arguments: JSON.stringify({ command: "cat ~/Library/Keychains/login.keychain" }),
                      },
                    },
                    {
                      id: "cmd_policy",
                      type: "function",
                      function: {
                        name: "run_command",
                        arguments: JSON.stringify({ command: "cat data/policy.json" }),
                      },
                    },
                    {
                      id: "cmd_safe",
                      type: "function",
                      function: {
                        name: "run_command",
                        arguments: JSON.stringify({ command: "echo safe_shell_ok" }),
                      },
                    },
                  ],
                },
              },
            ],
          })
        );
        return;
      }

      const serialized = JSON.stringify(body.messages);
      assert.ok(serialized.includes("safe_shell_ok"));
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Shell guardrails verified." } }],
        })
      );
    });

    try {
      const result = await runExternalWorker({
        provider: makeFakeProvider({ kind: "openai", baseUrl: mock.url }),
        modelId: "gpt-4o-mini",
        task: "Test shell guardrails",
        cwd: tmpWorkspace,
        permissionCeiling: "full",
      });

      assert.equal(result.toolCalls.length, 4);
      assert.equal(result.toolCalls[0].ok, false);
      assert.equal(result.toolCalls[1].ok, false);
      assert.equal(result.toolCalls[2].ok, false);
      assert.equal(result.toolCalls[3].ok, true);
    } finally {
      await mock.close();
    }
  });

  it("5. Spawned dist/companion-mcp.js stdio server exposes 9 tools, tracks composer routing live, supports cancel & web_delegate_*", async () => {
    const entryJs = path.join(PROJECT_ROOT, "dist", "companion-mcp.js");
    assert.equal(fs.existsSync(entryJs), true, "dist/companion-mcp.js must be compiled before running tests");

    const mock = await createMockServer((_req, body, res) => {
      const promptText = JSON.stringify(body.messages || []);
      const delay = promptText.includes("SLEEP_LONG") ? 1800 : 0;
      const sendReply = () => {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: `echo:${String(body.model || "")}:${promptText.includes("PING_ROUTING") ? "ROUTED_OK" : "WORKER_OK"}`,
                },
              },
            ],
          })
        );
      };
      if (delay > 0) setTimeout(sendReply, delay);
      else sendReply();
    });

    const added = upsertExternalProvider({
      name: "MockOpenAI",
      kind: "openai",
      baseUrl: mock.url,
      apiKey: "sk-live-cross-proc",
      models: ["gpt-4o-mini"],
    });
    assert.equal(added.ok, true);
    assert.ok(added.provider?.id);
    updateExternalRouting({ mode: "off" });

    const client = new Client({ name: "companion-test-client", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entryJs],
      env: {
        ...process.env,
        NODE_ENV: "test",
        MAC_REMOTE_MCP_DATA_DIR: tmpDataDir,
        MAC_REMOTE_MCP_ADMIN_PORT: String(adminPort),
        ANTIGRAVITY_PLUGINS_DIR: tmpPluginsDir,
      },
      stderr: "pipe",
    });

    try {
      await client.connect(transport);
      const listRes = await client.listTools();
      const toolNames = listRes.tools.map((t) => t.name);
      for (const name of [
        "external_models_status",
        "external_ask",
        "external_worker_run",
        "external_worker_status",
        "external_worker_cancel",
        "web_delegate_submit",
        "web_delegate_status",
        "web_delegate_result",
        "web_delegate_quick_claim",
      ]) {
        assert.ok(toolNames.includes(name), `Expected tool ${name} in companion MCP`);
      }

      // A. Mode = off -> omitting model must fail cleanly with Native guidance
      const offRes = await client.callTool({
        name: "external_ask",
        arguments: { prompt: "PING_ROUTING" },
      });
      assert.equal(offRes.isError, true);
      const offText = (offRes.content as Array<{ text?: string }>)[0]?.text || "";
      assert.match(offText, /Native|Off/i);

      // B. Update routing via Admin API to single model (cross-process reactivity without restarting MCP)
      const routeRes = await adminFetch("/api/external-models/routing", {
        method: "POST",
        body: JSON.stringify({
          mode: "single",
          singleModel: { providerId: added.provider!.id, modelId: "gpt-4o-mini" },
        }),
      });
      assert.equal(routeRes.status, 200);

      const statusRes = await client.callTool({ name: "external_models_status", arguments: {} });
      const statusJson = JSON.parse((statusRes.content as Array<{ text?: string }>)[0]?.text || "{}") as {
        routing: { mode: string };
        resolvedTargets: { executor: { modelId: string } | null };
      };
      assert.equal(statusJson.routing.mode, "single");
      assert.equal(statusJson.resolvedTargets.executor?.modelId, "gpt-4o-mini");

      const askRes = await client.callTool({
        name: "external_ask",
        arguments: { prompt: "PING_ROUTING" },
      });
      assert.notEqual(askRes.isError, true);
      const askText = (askRes.content as Array<{ text?: string }>)[0]?.text || "";
      assert.match(askText, /ROUTED_OK/);

      // C. Background worker + status + cancel
      const bgStart = await client.callTool({
        name: "external_worker_run",
        arguments: {
          task: "SLEEP_LONG",
          cwd: tmpWorkspace,
          background: true,
        },
      });
      const bgStartJson = JSON.parse((bgStart.content as Array<{ text?: string }>)[0]?.text || "{}") as {
        jobId: string;
        status: string;
      };
      assert.equal(bgStartJson.status, "running");

      const cancelRes = await client.callTool({
        name: "external_worker_cancel",
        arguments: { jobId: bgStartJson.jobId },
      });
      const cancelJson = JSON.parse((cancelRes.content as Array<{ text?: string }>)[0]?.text || "{}") as {
        ok: boolean;
        status: string;
      };
      assert.equal(cancelJson.ok, true);
      assert.equal(cancelJson.status, "cancelled");

      const checkCancelled = await client.callTool({
        name: "external_worker_status",
        arguments: { jobId: bgStartJson.jobId },
      });
      const cancelledJson = JSON.parse((checkCancelled.content as Array<{ text?: string }>)[0]?.text || "{}") as {
        status: string;
      };
      assert.equal(cancelledJson.status, "cancelled");

      // D. Web delegation submit -> status -> complete -> result -> quick_claim
      const submitRes = await client.callTool({
        name: "web_delegate_submit",
        arguments: {
          title: "Phase 2 Companion Web Task",
          prompt: "Research WebSockets",
          notify: false,
        },
      });
      const submitJson = JSON.parse((submitRes.content as Array<{ text?: string }>)[0]?.text || "{}") as {
        ok: boolean;
        task: { id: string };
      };
      assert.equal(submitJson.ok, true);
      const taskId = submitJson.task.id;

      const qStatus = await client.callTool({
        name: "web_delegate_status",
        arguments: { taskId },
      });
      const qStatusJson = JSON.parse((qStatus.content as Array<{ text?: string }>)[0]?.text || "{}") as {
        task: { status: string };
      };
      assert.equal(qStatusJson.task.status, "pending");

      completeQueueTaskLocal({
        taskId,
        summary: "Done web research",
        resultMarkdown: "# Findings\nAll verified.",
        mirrorToDrive: false,
      });

      const qResult = await client.callTool({
        name: "web_delegate_result",
        arguments: { taskId },
      });
      const qResultJson = JSON.parse((qResult.content as Array<{ text?: string }>)[0]?.text || "{}") as {
        status: string;
        resultMarkdown: string;
      };
      assert.equal(qResultJson.status, "completed");
      assert.match(qResultJson.resultMarkdown, /All verified/);

      const qClaim = await client.callTool({
        name: "web_delegate_quick_claim",
        arguments: {},
      });
      const qClaimJson = JSON.parse((qClaim.content as Array<{ text?: string }>)[0]?.text || "{}") as {
        ok: boolean;
        prompt: string;
      };
      assert.equal(qClaimJson.ok, true);
      assert.ok(qClaimJson.prompt.length > 0);
    } finally {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
      await mock.close();
    }
  });

  it("6. Plugin installer routes manage isolated Antigravity plugin bundle with strict manifest schema", async () => {
    const beforeRes = await adminFetch("/api/plugin/status");
    assert.equal(beforeRes.status, 200);
    const beforeJson = (await beforeRes.json()) as { plugin: { installed: boolean } };
    assert.equal(beforeJson.plugin.installed, false);

    const installRes = await adminFetch("/api/plugin/install", { method: "POST" });
    assert.equal(installRes.status, 200);
    const installJson = (await installRes.json()) as {
      ok: boolean;
      plugin: { installed: boolean; upToDate: boolean; installDir: string; entryExists: boolean };
    };
    assert.equal(installJson.ok, true);
    assert.equal(installJson.plugin.installed, true);
    assert.equal(installJson.plugin.upToDate, true);
    assert.equal(installJson.plugin.entryExists, true);

    const installDir = installJson.plugin.installDir;
    assert.ok(installDir.startsWith(tmpPluginsDir));

    const manifest = JSON.parse(fs.readFileSync(path.join(installDir, "plugin.json"), "utf8")) as Record<string, unknown>;
    const allowedKeys = new Set([
      "name",
      "displayName",
      "version",
      "description",
      "logo",
      "suggestedPrompts",
      "author",
      "homepage",
      "repository",
      "disabled",
    ]);
    for (const k of Object.keys(manifest)) {
      assert.ok(allowedKeys.has(k), `Unexpected plugin.json field: ${k}`);
    }

    const mcpCfg = JSON.parse(fs.readFileSync(path.join(installDir, "mcp_config.json"), "utf8")) as {
      mcpServers: {
        "mac-remote-companion": {
          args: string[];
          env: Record<string, string>;
          tools: Record<string, { eager: boolean }>;
        };
      };
    };
    const srvCfg = mcpCfg.mcpServers["mac-remote-companion"];
    assert.ok(srvCfg.args[0].endsWith(path.join("dist", "companion-mcp.js")));
    assert.equal(srvCfg.tools.external_worker_run.eager, true);
    assert.equal(srvCfg.tools.web_delegate_submit.eager, true);

    const agentsMd = fs.readFileSync(path.join(installDir, "rules", "AGENTS.md"), "utf8");
    assert.equal(agentsMd.startsWith("---"), false, "rules/AGENTS.md must not include YAML frontmatter");

    const stateRes = await adminFetch("/api/state");
    const stateJson = (await stateRes.json()) as {
      companionPlugin: { installed: boolean };
      environment: { companionPluginInstalled: boolean };
    };
    assert.equal(stateJson.companionPlugin.installed, true);
    assert.equal(stateJson.environment.companionPluginInstalled, true);

    const uninstallRes = await adminFetch("/api/plugin/uninstall", { method: "POST" });
    assert.equal(uninstallRes.status, 200);
    const uninstallJson = (await uninstallRes.json()) as { plugin: { installed: boolean } };
    assert.equal(uninstallJson.plugin.installed, false);
    assert.equal(fs.existsSync(installDir), false);
  });

  it("7. Antigravity injector has zero HTML string sink, anchors cleanly, and switches conversations in 0ms without stale leaks", async () => {
    const injectorSrc = fs.readFileSync(path.join(PROJECT_ROOT, "src", "antigravity-injector.ts"), "utf8");
    assert.equal(injectorSrc.includes(["inner", "HTML"].join("")), false);
    assert.equal(injectorSrc.includes(["outer", "HTML"].join("")), false);
    assert.equal(injectorSrc.includes(["insert", "AdjacentHTML"].join("")), false);

    assert.equal(
      extractConversationIdFromUrl(
        "https://127.0.0.1:62187/c/f6de3c6f-6d48-45c3-af6f-3c0ef6cc71bf?project=433aa646-d19e-4854-9eaf-a054587599d8"
      ),
      "f6de3c6f-6d48-45c3-af6f-3c0ef6cc71bf"
    );
    assert.equal(
      extractConversationIdFromUrl("https://127.0.0.1:62187/?project=433aa646-d19e-4854-9eaf-a054587599d8"),
      ""
    );
    assert.equal(
      extractConversationIdFromUrl("https://localhost:62187/new?project=433aa646-d19e-4854-9eaf-a054587599d8"),
      ""
    );

    const payload = buildCompanionStatePayload(
      adminPort,
      companionToken,
      "11111111-1111-1111-1111-111111111111"
    );
    assert.equal(payload.version, 4);
    assert.equal(payload.requestedConversationId, "11111111-1111-1111-1111-111111111111");

    // Lightweight Antigravity 2.0 DOM harness inside isolated VM to verify runtime anchoring & incremental updates
    class MockClassList {
      private set = new Set<string>();
      add(...names: string[]) {
        names.filter(Boolean).forEach((n) => this.set.add(n));
      }
      remove(...names: string[]) {
        names.filter(Boolean).forEach((n) => this.set.delete(n));
      }
      toggle(name: string, force?: boolean) {
        if (force === undefined) {
          if (this.set.has(name)) {
            this.set.delete(name);
            return false;
          }
          this.set.add(name);
          return true;
        }
        if (force) this.set.add(name);
        else this.set.delete(name);
        return force;
      }
      contains(name: string) {
        return this.set.has(name);
      }
    }

    class MockElement {
      tagName: string;
      id = "";
      _className = "";
      _textContent: string | null = "";
      value = "";
      type = "";
      title = "";
      selected = false;
      children: MockElement[] = [];
      parentElement: MockElement | null = null;
      style: Record<string, string> = {};
      classList = new MockClassList();
      attrs: Record<string, string> = {};
      listeners: Record<string, Array<(e?: unknown) => void>> = {};

      constructor(tag: string) {
        this.tagName = tag.toLowerCase();
      }
      get className() {
        return this._className;
      }
      set className(val: string) {
        this._className = val;
        this.classList = new MockClassList();
        this.classList.add(...String(val).split(/\s+/).filter(Boolean));
      }
      get textContent(): string | null {
        if (this.children.length > 0 && !this._textContent) {
          return this.children.map((c) => c.textContent || "").join("");
        }
        return this._textContent;
      }
      set textContent(val: string | null) {
        this._textContent = val;
      }
      get firstChild(): MockElement | null {
        return this.children[0] || null;
      }
      get firstElementChild(): MockElement | null {
        return this.children[0] || null;
      }
      get options(): MockElement[] {
        return this.children.filter((c) => c.tagName === "option");
      }
      get isConnected(): boolean {
        let cur: MockElement | null = this;
        while (cur.parentElement) cur = cur.parentElement;
        return cur === body || cur === head || cur === html;
      }
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      }
      getAttribute(k: string): string | null {
        return k in this.attrs ? this.attrs[k] : null;
      }
      matches(singleSel: string): boolean {
        const s = singleSel.trim();
        if (!s) return false;
        if (s.startsWith(".")) return this.classList.contains(s.slice(1));
        if (s.startsWith("#")) return this.id === s.slice(1);
        const attrStart = s.match(/^([a-z0-9_-]+)?\[([a-zA-Z0-9_-]+)\^=['"]?([^'"\]]+)['"]?\]$/i);
        if (attrStart) {
          if (attrStart[1] && this.tagName !== attrStart[1].toLowerCase()) return false;
          const v = this.attrs[attrStart[2]] || "";
          return v.startsWith(attrStart[3]);
        }
        const attrHas = s.match(/^([a-z0-9_-]+)?\[([a-zA-Z0-9_-]+)\*=['"]?([^'"\]]+)['"]?\]$/i);
        if (attrHas) {
          if (attrHas[1] && this.tagName !== attrHas[1].toLowerCase()) return false;
          const v = this.attrs[attrHas[2]] || "";
          return v.includes(attrHas[3]);
        }
        return this.tagName === s.toLowerCase();
      }
      querySelectorAll(selector: string): MockElement[] {
        const parts = selector.split(",").map((x) => x.trim()).filter(Boolean);
        const out: MockElement[] = [];
        const walk = (node: MockElement) => {
          for (const c of node.children) {
            if (parts.some((p) => c.matches(p))) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      }
      querySelector(selector: string): MockElement | null {
        return this.querySelectorAll(selector)[0] || null;
      }
      closest(selector: string): MockElement | null {
        const parts = selector.split(",").map((x) => x.trim()).filter(Boolean);
        let cur: MockElement | null = this;
        while (cur) {
          if (parts.some((p) => cur!.matches(p))) return cur;
          cur = cur.parentElement;
        }
        return null;
      }
      contains(target: unknown): boolean {
        if (target === this) return true;
        return this.children.some((c) => c.contains(target));
      }
      appendChild(child: MockElement) {
        if (child.parentElement) child.parentElement.removeChild(child);
        child.parentElement = this;
        this.children.push(child);
        return child;
      }
      insertBefore(child: MockElement, ref: MockElement | null) {
        if (child.parentElement) child.parentElement.removeChild(child);
        child.parentElement = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      }
      removeChild(child: MockElement) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentElement = null;
        }
        return child;
      }
      remove() {
        this.parentElement?.removeChild(this);
      }
      addEventListener(ev: string, fn: (e?: unknown) => void) {
        (this.listeners[ev] ||= []).push(fn);
      }
      removeEventListener() {}
      click() {
        for (const fn of this.listeners.click || []) fn({});
      }
    }

    const head = new MockElement("head");
    const body = new MockElement("body");
    const html = new MockElement("html");
    body.className = "theme-standalone dark dark-theme theme-dark";

    // Build authentic Antigravity 2.0 composer card while generating (no Send button, only Cancel)
    const composerCard = new MockElement("div");
    composerCard.className = "surface-composer-card";
    const footer = new MockElement("div");
    footer.className = "agy-composer-footer";
    const leftGroup = new MockElement("div");
    leftGroup.className = "flex min-w-0 flex-1 items-center gap-0";
    const addCtxBtn = new MockElement("button");
    addCtxBtn.setAttribute("aria-label", "Add context");
    const modelWrap = new MockElement("div");
    modelWrap.className = "flex items-center gap-0 min-w-0";
    const modelBtn = new MockElement("button");
    modelBtn.setAttribute("aria-label", "Select model, current: Gemini 4 Neon Extra High");
    modelBtn.textContent = "Gemini 4 Neon Extra High";
    modelWrap.appendChild(modelBtn);
    leftGroup.appendChild(addCtxBtn);
    leftGroup.appendChild(modelWrap);

    const rightGroup = new MockElement("div");
    rightGroup.className = "shrink-0 flex items-center gap-0.5";
    const turboBtn = new MockElement("button");
    turboBtn.textContent = "Turbo";
    const cancelBtn = new MockElement("button");
    cancelBtn.setAttribute("aria-label", "Cancel (⌃C)");
    rightGroup.appendChild(turboBtn);
    rightGroup.appendChild(cancelBtn);

    footer.appendChild(leftGroup);
    footer.appendChild(rightGroup);
    composerCard.appendChild(footer);
    body.appendChild(composerCard);

    const findById = (root: MockElement, id: string): MockElement | null => {
      if (root.id === id) return root;
      for (const c of root.children) {
        const hit = findById(c, id);
        if (hit) return hit;
      }
      return null;
    };

    const sandboxDocument = {
      documentElement: html,
      head,
      body,
      createElement: (tag: string) => new MockElement(tag),
      createElementNS: (_ns: string, tag: string) => new MockElement(tag),
      getElementById: (id: string) => findById(head, id) || findById(body, id),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    class MockMutationObserver {
      observe() {}
      disconnect() {}
    }

    const makeLiveMock = (convId: string, pct: number, tps: number) => ({
      source: "sqlite" as const,
      conversationId: convId,
      modelName: "Gemini 4 Neon",
      context: { usedTokens: Math.round(pct * 5000), maxTokens: 500000, remainingTokens: Math.round((100 - pct) * 5000), pct, categories: [] },
      latestTurn: { inputTokens: 1000, cacheReadTokens: 4000, outputTokens: 200, thinkingTokens: 0, responseTokens: 200, cacheHitPct: 80, ttftMs: 420, streamingMs: 1200, tps },
      speedHistory: [tps],
      ttftHistory: [420],
      perModel: [],
      recentTurns: [{ index: 0, modelName: "Gemini 4 Neon", inputTokens: 1000, cacheReadTokens: 4000, outputTokens: 200, thinkingTokens: 0, cacheHitPct: 80, ttftMs: 420, tps, cacheDrop: false }],
      totals: { requests: 1, inputTokens: 1000, cacheReadTokens: 4000, outputTokens: 200, thinkingTokens: 0, responseTokens: 200, cacheHitPct: 80, cacheDropCount: 0, compactions: 0, avgTps: tps, peakTps: tps, minTps: tps, avgTtftMs: 420, estimatedCostUsd: 0.01 },
    });

    const conv1 = "11111111-1111-1111-1111-111111111111";
    const conv2 = "22222222-2222-2222-2222-222222222222";
    const mockLocation = {
      href: `https://127.0.0.1:62187/c/${conv1}?project=99999999-9999-9999-9999-999999999999`,
    };
    const rawPushState = (_state: unknown, _title: string, nextUrl?: string | URL | null) => {
      if (nextUrl) {
        mockLocation.href = new URL(String(nextUrl), mockLocation.href).href;
      }
    };
    const rawReplaceState = (_state: unknown, _title: string, nextUrl?: string | URL | null) => {
      if (nextUrl) {
        mockLocation.href = new URL(String(nextUrl), mockLocation.href).href;
      }
    };
    const mockHistory = {
      pushState: rawPushState,
      replaceState: rawReplaceState,
    };

    const fetchCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    let pendingResolve: (() => void) | null = null;
    const mockFetch = (url: string, init?: { headers?: Record<string, string> }) => {
      fetchCalls.push({ url: String(url), headers: init?.headers || {} });
      return new Promise<{ json: () => Promise<unknown> }>((resolve) => {
        pendingResolve = () =>
          resolve({
            json: async () => ({
              ok: true,
              conversationId: conv2,
              liveSession: makeLiveMock(conv2, 82, 310),
            }),
          });
      });
    };

    const sandboxWindow: Record<string, unknown> = {
      addEventListener: () => {},
      removeEventListener: () => {},
      location: mockLocation,
      history: mockHistory,
    };
    const ctx = vm.createContext({
      window: sandboxWindow,
      document: sandboxDocument,
      location: mockLocation,
      history: mockHistory,
      URL,
      MutationObserver: MockMutationObserver,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      fetch: mockFetch,
    });

    const mountStatus = vm.runInContext(buildCompanionRuntimeBootstrapScript(), ctx);
    assert.equal(mountStatus, "mounted");
    const runtime = sandboxWindow.__mrmCompanion as {
      version: number;
      update: (s: unknown) => string;
      unmount: () => void;
    };
    assert.equal(runtime.version, 4);

    payload.liveSession = makeLiveMock(conv1, 56, 200);
    assert.equal(runtime.update(payload), "ok");
    const mountedBar = sandboxDocument.getElementById("mac-remote-mcp-bar");
    assert.ok(mountedBar);
    assert.equal(mountedBar.parentElement, leftGroup);
    assert.equal(mountedBar.classList.contains("mrm-floating"), false);
    assert.equal(leftGroup.children.indexOf(mountedBar), leftGroup.children.indexOf(modelWrap) + 1);
    assert.deepEqual(
      mountedBar.children.map((c) => c.id),
      ["mac-remote-mcp-ctx-btn", "mac-remote-mcp-ext-btn", "mac-remote-mcp-qbtn"]
    );
    const ctxBtn = sandboxDocument.getElementById("mac-remote-mcp-ctx-btn");
    assert.ok(ctxBtn?.textContent?.includes("56%"));

    // Navigate SPA route via history.pushState to conv2 -> clears previous 56% IMMEDIATELY (0ms) and fetches conv2
    mockHistory.pushState(null, "", `/c/${conv2}?project=99999999-9999-9999-9999-999999999999`);
    assert.equal(fetchCalls.length, 1);
    assert.ok(fetchCalls[0].url.includes(`/api/companion/live-session?conversationId=${conv2}`));
    assert.equal(fetchCalls[0].headers["X-Companion-Token"], companionToken);
    assert.equal(ctxBtn?.textContent?.includes("56%"), false, "Must immediately clear stale previous session");
    assert.ok(ctxBtn?.textContent?.includes("…"));

    // Resolve live fetch for conv2 -> updates to 82% immediately
    assert.ok(pendingResolve);
    pendingResolve();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(ctxBtn?.textContent?.includes("82%"));

    // Simulate a late 12s push from backend carrying stale conv1 telemetry while UI is already on conv2
    const stalePush = buildCompanionStatePayload(adminPort, companionToken, conv1);
    stalePush.liveSession = makeLiveMock(conv1, 56, 200);
    runtime.update(stalePush);
    assert.ok(ctxBtn?.textContent?.includes("82%"), "Stale backend push must not overwrite current conv2 telemetry");

    // Navigate to blank new chat (/?project=...) -> must clear immediately to 0% without fetching project UUID
    const fetchCountBeforeBlank = fetchCalls.length;
    mockHistory.pushState(null, "", "/?project=99999999-9999-9999-9999-999999999999");
    assert.equal(ctxBtn?.textContent, "0%");
    assert.equal(fetchCalls.length, fetchCountBeforeBlank);

    const extBtn = sandboxDocument.getElementById("mac-remote-mcp-ext-btn");
    assert.ok(extBtn);

    // Open external model popover and inspect DOM preservation across ticks
    extBtn.click();
    const extPop = sandboxDocument.getElementById("mac-remote-mcp-ext-pop");
    assert.ok(extPop?.classList.contains("is-open"));
    const childCountWhileOpen = extPop.children.length;

    // Background update tick must NOT close or rebuild the open popover, and updates queue badge cleanly
    const payloadTick = buildCompanionStatePayload(adminPort, companionToken);
    payloadTick.pendingQueueCount = 7;
    runtime.update(payloadTick);
    assert.equal(extPop.classList.contains("is-open"), true);
    assert.equal(extPop.children.length, childCountWhileOpen);
    const qBtn = sandboxDocument.getElementById("mac-remote-mcp-qbtn");
    assert.ok(qBtn?.querySelector(".mrm-q-badge")?.textContent === "7");

    // Removing the composer card (e.g. navigating to Settings) must detach the bar rather than floating onto body
    composerCard.remove();
    runtime.update(payloadTick);
    assert.equal(sandboxDocument.getElementById("mac-remote-mcp-bar"), null);
    assert.equal(extPop.classList.contains("is-open"), false);

    // Re-adding composer re-attaches neatly inside .agy-composer-footer
    body.appendChild(composerCard);
    runtime.update(payloadTick);
    assert.equal(sandboxDocument.getElementById("mac-remote-mcp-bar")?.parentElement, leftGroup);

    runtime.unmount();
    assert.equal(sandboxDocument.getElementById("mac-remote-mcp-bar"), null);
    assert.equal(sandboxWindow.__mrmCompanion, undefined);
    assert.equal(mockHistory.pushState, rawPushState);
    assert.equal(mockHistory.replaceState, rawReplaceState);
  });

  it("8. CDP target discovery rejects Edge/Chrome web tabs and accepts Antigravity workbench pages", async () => {
    assert.equal(
      isAntigravityVersionInfo({
        Browser: "Edg/158.0.4370.45",
        "User-Agent": "Mozilla/5.0 Chrome/153.0.0.0 Safari/537.36 Edg/153.0.4234.0",
      }),
      false
    );
    assert.equal(
      isAntigravityVersionInfo({
        Browser: "Chrome/134.0.0.0",
        "User-Agent": "Mozilla/5.0 Antigravity/2.0 Electron/35.0",
      }),
      true
    );

    assert.equal(
      isAntigravityCdpTarget({
        id: "t1",
        type: "page",
        title: "X",
        url: "https://x.com/i/bookmarks",
        webSocketDebuggerUrl: "ws://127.0.0.1:9333/devtools/page/1",
      }),
      false
    );
    assert.equal(
      isAntigravityCdpTarget({
        id: "t2",
        type: "page",
        title: "Blank",
        url: "about:blank",
        webSocketDebuggerUrl: "ws://127.0.0.1:9333/devtools/page/2",
      }),
      false
    );
    assert.equal(
      isAntigravityCdpTarget({
        id: "t3",
        type: "page",
        title: "DevTools",
        url: "devtools://devtools/bundled/inspector.html",
        webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/3",
      }),
      false
    );
    assert.equal(
      isAntigravityCdpTarget({
        id: "t4",
        type: "page",
        title: "Extension",
        url: "chrome-extension://abc/bg.html",
        webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/4",
      }),
      false
    );

    for (const url of [
      "app://antigravity/index.html",
      "vscode-file://vscode-app/workbench.html",
      "file:///Applications/Antigravity.app/index.html",
      "https://127.0.0.1:50053/index.html",
    ]) {
      assert.equal(
        isAntigravityCdpTarget({
          id: "ok",
          type: "page",
          title: "Antigravity",
          url,
          webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/ok",
        }),
        true,
        `Expected Antigravity URL ${url} to be accepted`
      );
    }

    let mode: "edge" | "antigravity" = "edge";
    const cdpMock = await createMockServer((req, _body, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/json/version") {
        res.end(
          JSON.stringify(
            mode === "edge"
              ? {
                  Browser: "Edg/158.0.4370.45",
                  "User-Agent": "Mozilla/5.0 Edg/153.0.4234.0",
                }
              : {
                  Browser: "Chrome/134.0.0.0",
                  "User-Agent": "Mozilla/5.0 Antigravity/2.0 Electron/35.0",
                }
          )
        );
        return;
      }
      if (req.url === "/json/list") {
        res.end(
          JSON.stringify(
            mode === "edge"
              ? [
                  {
                    id: "edge-1",
                    type: "page",
                    title: "X",
                    url: "https://x.com/i/bookmarks",
                    webSocketDebuggerUrl: "ws://127.0.0.1:9333/devtools/page/edge-1",
                  },
                ]
              : [
                  {
                    id: "ag-1",
                    type: "page",
                    title: "Antigravity",
                    url: "app://antigravity/index.html",
                    webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/ag-1",
                  },
                ]
          )
        );
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });

    try {
      const mockPort = Number(new URL(cdpMock.url).port);
      mode = "edge";
      const edgeResult = await discoverAntigravityTargets([mockPort]);
      assert.equal(edgeResult, null);

      mode = "antigravity";
      const agResult = await discoverAntigravityTargets([mockPort]);
      assert.ok(agResult);
      assert.equal(agResult.port, mockPort);
      assert.equal(agResult.targets.length, 1);
      assert.equal(agResult.targets[0].id, "ag-1");
    } finally {
      await cdpMock.close();
    }
  });
});
