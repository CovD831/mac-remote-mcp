import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadPolicy } from "./config.js";
import { textResult } from "./security.js";
import { registerFilesystemTools } from "./tools/filesystem.js";
import { registerGuiTools } from "./tools/gui.js";
import { registerMacOSTools } from "./tools/macos.js";
import { registerProjectTools } from "./tools/projects.js";
import { registerQueueTools } from "./tools/queue.js";
import { registerExternalModelTools } from "./tools/external-models.js";
import { registerShellTools } from "./tools/shell.js";

/**
 * Builds a fresh stateless McpServer instance per HTTP request so concurrent
 * Streamable HTTP calls never collide on transport/request state.
 * Note: No remote tool is registered to mutate approvalMode, paused, or guardrails.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: "mac-remote-mcp",
      version: "1.0.0",
    },
    {
      instructions:
        "Connected live bridge to the user's local macOS computer (本机 Mac 远程控制与本地文件桥接). " +
        "Whenever the user asks to inspect, edit, build, or run local files, code, projects, shell/terminal commands, screenshots, macOS apps, windows, clipboard, or GUI actions on their Mac, " +
        "use these tools directly instead of assuming local access is unavailable. " +
        "Cross-session continuity: When starting a session or when the user mentions a project name, call get_project_context first to load existing AGENTS.md/CLAUDE.md, latest handoff progress, and live git status; before ending a long session or after a major milestone, call save_project_handoff so the next session resumes seamlessly. " +
        "Visual inspection: read_image and take_screenshot return native Apple Vision OCR + visual stats AND a short-lived HTTPS temporaryImageUrl served by this server. " +
        "If the MCP bridge omits raw image blocks, simply download temporaryImageUrl in your sandbox with curl -sL -H 'ngrok-skip-browser-warning: 1' and inspect the downloaded .jpg with view_file to see the actual pixels directly (zero manual paste needed). " +
        "Call get_policy_status or system_info anytime to verify live connectivity and active permissions.",
    }
  );

  server.registerTool(
    "get_policy_status",
    {
      title: "Get Local Approval Policy Status",
      description:
        "Inspect the current local Mac approval mode (strict/auto/turbo), paused state, disabled tool groups, allowed directory roots, and verify live connection (检查本机连接与安全策略状态). Note: Policy changes can ONLY be made locally by the Mac owner via the local dashboard or CLI.",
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
            disabledToolGroups: policy.disabledToolGroups,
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
  registerProjectTools(server);
  registerQueueTools(server);
  registerExternalModelTools(server);

  return server;
}
