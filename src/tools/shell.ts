import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadPolicy } from "../config.js";
import {
  classifyShellCommand,
  resolveSafePath,
  runAuthorizedTool,
  textResult,
} from "../security.js";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT_BYTES = 32 * 1024;

function truncateOutput(text: string): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= MAX_OUTPUT_BYTES) return text;
  return buf.subarray(0, MAX_OUTPUT_BYTES).toString("utf8") + "\n...[output truncated at 32KB]";
}

export function registerShellTools(server: McpServer): void {
  server.registerTool(
    "run_shell",
    {
      title: "Run Shell Command",
      description:
        "Execute a zsh terminal command on the user's local Mac (本机 Mac 终端命令执行、编译与测试). Read-only safe commands in allowed directories auto-run in Auto mode; general commands require approval in Strict/Auto modes and auto-run in Turbo mode.",
      inputSchema: {
        command: z.string().min(1).describe("Shell command to execute via /bin/zsh"),
        cwd: z.string().optional().describe("Working directory (defaults to first allowedRoot)"),
        timeoutSeconds: z.number().int().min(1).max(120).optional().default(30),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ command, cwd, timeoutSeconds }, extra) => {
      const policy = loadPolicy();
      const effectiveCwd = resolveSafePath(cwd || policy.allowedRoots[0] || os.homedir());
      const classification = classifyShellCommand(command, effectiveCwd, policy);

      return runAuthorizedTool(
        {
          tool: "run_shell",
          summary: `${command} (cwd: ${effectiveCwd})`,
          tier: classification.tier,
          blockReason: classification.tier === "blocked" ? classification.reason : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const envPath = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin"}`;
          try {
            const { stdout, stderr } = await execFileAsync(
              "/bin/zsh",
              ["-c", command],
              {
                cwd: effectiveCwd,
                timeout: timeoutSeconds * 1000,
                maxBuffer: 2 * 1024 * 1024,
                env: {
                  ...process.env,
                  PATH: envPath,
                },
              }
            );
            const parts: string[] = [`Exit code: 0`, `CWD: ${effectiveCwd}`];
            if (stdout) parts.push(`--- STDOUT ---\n${truncateOutput(stdout)}`);
            if (stderr) parts.push(`--- STDERR ---\n${truncateOutput(stderr)}`);
            if (!stdout && !stderr) parts.push("(no output)");
            return textResult(parts.join("\n"));
          } catch (err) {
            const e = err as {
              code?: number | string;
              signal?: string;
              stdout?: string;
              stderr?: string;
              message?: string;
            };
            const parts: string[] = [
              `Command failed (exit=${e.code ?? "unknown"}, signal=${e.signal ?? "none"})`,
              `CWD: ${effectiveCwd}`,
            ];
            if (e.stdout) parts.push(`--- STDOUT ---\n${truncateOutput(String(e.stdout))}`);
            if (e.stderr) parts.push(`--- STDERR ---\n${truncateOutput(String(e.stderr))}`);
            if (!e.stdout && !e.stderr && e.message) parts.push(e.message);
            return textResult(parts.join("\n"), true);
          }
        }
      );
    }
  );
}
