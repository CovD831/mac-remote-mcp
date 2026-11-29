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
        "Note on visual inspection: read_image and take_screenshot return native Apple Vision OCR text + normalized coordinates + visual quality stats (brightness, blank check, dominant colors, subject bbox) directly in JSON; " +
        "when pixel-level visual inspection in chat is needed, pass copyToClipboard=true (and optionally openInPreview=true) so the user can simply press Cmd+V in chat. " +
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

  return server;
}
