import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadPolicy } from "./config.js";
import { textResult } from "./security.js";
import { registerFilesystemTools } from "./tools/filesystem.js";
import { registerGuiTools } from "./tools/gui.js";
import { registerMacOSTools } from "./tools/macos.js";
import { registerShellTools } from "./tools/shell.js";

/**
 * Builds a fresh stateless McpServer instance per HTTP request so concurrent
 * Streamable HTTP calls never collide on transport/request state.
 * Note: No remote tool is registered to mutate approvalMode, paused, or guardrails.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "mac-remote-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "get_policy_status",
    {
      title: "Get Local Approval Policy Status",
      description:
        "Inspect the current local approval mode (strict/auto/turbo), paused state, and allowed directory roots. Note: Policy changes can ONLY be made locally by the Mac owner via the local dashboard or CLI.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const policy = loadPolicy();
      return textResult(
        JSON.stringify(
          {
            approvalMode: policy.approvalMode,
            paused: policy.paused,
            allowedRoots: policy.allowedRoots,
            protectSensitivePaths: policy.protectSensitivePaths,
            blockCatastrophicCommands: policy.blockCatastrophicCommands,
            updatedAt: policy.updatedAt,
            note: "Approval mode can only be changed locally on the Mac (http://127.0.0.1:3848 or `npm run mode`).",
          },
          null,
          2
        )
      );
    }
  );

  registerFilesystemTools(server);
  registerShellTools(server);
  registerMacOSTools(server);
  registerGuiTools(server);

  return server;
}
