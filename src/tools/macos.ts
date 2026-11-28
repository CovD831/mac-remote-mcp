import fs from "node:fs";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HELPER_BINARY, loadPolicy } from "../config.js";
import {
  isSensitivePath,
  resolveSafePath,
  runAuthorizedTool,
  textResult,
} from "../security.js";
import { RiskTier } from "../types.js";

const execFileAsync = promisify(execFile);

function runWithStdin(
  cmd: string,
  args: string[],
  stdinText: string,
  timeoutMs = 30000
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Command timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? 0 });
    });

    child.stdin.write(stdinText);
    child.stdin.end();
  });
}

export async function runHelper(args: string[], timeoutMs = 15000): Promise<Record<string, unknown>> {
  if (!fs.existsSync(HELPER_BINARY)) {
    throw new Error(`mac-gui-helper binary missing at ${HELPER_BINARY}. Run: npm run build:native`);
  }
  try {
    const { stdout } = await execFileAsync(HELPER_BINARY, args, { timeout: timeoutMs });
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    if (e.stdout) {
      try {
        const parsed = JSON.parse(e.stdout) as { error?: string };
        if (parsed.error) throw new Error(parsed.error);
      } catch (inner) {
        if (inner instanceof Error && inner.message !== e.message) throw inner;
      }
    }
    throw new Error(e.stderr || e.message || String(err));
  }
}

export function registerMacOSTools(server: McpServer): void {
  server.registerTool(
    "system_info",
    {
      title: "macOS System Info",
      description:
        "Inspect local macOS version, CPU/memory, disk space, display dimensions, frontmost app, live connectivity, and Accessibility/Screen Recording permission status (查询本机 Mac 系统信息、在线状态与权限).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (extra) => {
      return runAuthorizedTool(
        {
          tool: "system_info",
          summary: "Read macOS system info and permissions",
          tier: "read",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const [swVersRes, dfRes, permsRes, screenRes, winRes] = await Promise.allSettled([
            execFileAsync("/usr/bin/sw_vers", [], { timeout: 5000 }),
            execFileAsync("/bin/df", ["-h", "/"], { timeout: 5000 }),
            runHelper(["check-permissions"]),
            runHelper(["screen-info"]),
            runHelper(["windows"]),
          ]);

          const info = {
            hostname: os.hostname(),
            username: os.userInfo().username,
            homedir: os.homedir(),
            arch: os.arch(),
            uptimeSeconds: Math.round(os.uptime()),
            totalMemoryGB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
            freeMemoryGB: Number((os.freemem() / 1024 ** 3).toFixed(2)),
            swVers:
              swVersRes.status === "fulfilled" ? swVersRes.value.stdout.trim() : "unavailable",
            rootDisk: dfRes.status === "fulfilled" ? dfRes.value.stdout.trim() : "unavailable",
            permissions: permsRes.status === "fulfilled" ? permsRes.value : { error: String(permsRes.reason) },
            screen: screenRes.status === "fulfilled" ? screenRes.value : { error: String(screenRes.reason) },
            frontmostApp:
              winRes.status === "fulfilled"
                ? {
                    name: winRes.value.frontmostApp,
                    pid: winRes.value.frontmostPid,
                    visibleWindows: winRes.value.count,
                  }
                : { error: String(winRes.reason) },
          };

          return textResult(JSON.stringify(info, null, 2));
        }
      );
    }
  );

  server.registerTool(
    "open_application",
    {
      title: "Open Application / URL / File",
      description: "Launch a macOS app (e.g. Safari, Finder, Notes), open a URL, or open a local file.",
      inputSchema: {
        target: z.string().min(1).describe("Application name, https URL, or local file path"),
        appName: z.string().optional().describe("Optional specific app to open target with"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ target, appName }, extra) => {
      const policy = loadPolicy();
      const isUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(target);
      let resolvedTarget = target;
      let blocked = false;

      if (!isUrl && (target.includes("/") || target.startsWith("~") || target.startsWith("."))) {
        resolvedTarget = resolveSafePath(target);
        blocked = policy.protectSensitivePaths && isSensitivePath(resolvedTarget);
      }

      const tier: RiskTier = blocked ? "blocked" : "safe_write";

      return runAuthorizedTool(
        {
          tool: "open_application",
          summary: appName ? `Open ${target} with ${appName}` : `Open ${target}`,
          tier,
          blockReason: blocked ? `Opening protected sensitive path is blocked: ${resolvedTarget}` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const args: string[] = [];
          if (isUrl) {
            if (appName) args.push("-a", appName);
            args.push(target);
          } else if (fs.existsSync(resolvedTarget)) {
            if (appName) args.push("-a", appName);
            args.push(resolvedTarget);
          } else {
            args.push("-a", target);
          }

          await execFileAsync("/usr/bin/open", args, { timeout: 10000 });
          return textResult(`Opened: ${args.join(" ")}`);
        }
      );
    }
  );

  server.registerTool(
    "run_applescript",
    {
      title: "Run AppleScript / JXA",
      description:
        "Execute AppleScript or JavaScript for Automation (JXA) via osascript to control macOS apps (Finder, Safari, Mail, Notes, Calendar, System Events, etc.).",
      inputSchema: {
        script: z.string().min(1).describe("AppleScript or JXA source code"),
        language: z.enum(["AppleScript", "JavaScript"]).optional().default("AppleScript"),
        timeoutSeconds: z.number().int().min(1).max(60).optional().default(20),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ script, language, timeoutSeconds }, extra) => {
      const policy = loadPolicy();
      const sensitiveRef =
        policy.protectSensitivePaths &&
        /(\.ssh|\.aws|\.gnupg|Library\/Keychains|\.gemini|mac-remote-mcp\/data|oauth-store\.json)/i.test(
          script
        );

      return runAuthorizedTool(
        {
          tool: "run_applescript",
          summary: `Run ${language}: ${script.replace(/\s+/g, " ").slice(0, 120)}`,
          tier: sensitiveRef ? "blocked" : "elevated",
          blockReason: sensitiveRef ? "Script references protected sensitive credential path" : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const args = language === "JavaScript" ? ["-l", "JavaScript", "-"] : ["-"];
          const res = await runWithStdin("/usr/bin/osascript", args, script, timeoutSeconds * 1000);
          if (res.code !== 0) {
            return textResult(
              `osascript failed (exit=${res.code}): ${res.stderr.trim() || res.stdout.trim()}`,
              true
            );
          }
          return textResult(res.stdout.trim() || "(completed with empty output)");
        }
      );
    }
  );

  server.registerTool(
    "clipboard",
    {
      title: "Clipboard Read/Write",
      description: "Read from or write text to the macOS system clipboard.",
      inputSchema: {
        action: z.enum(["read", "write"]),
        text: z.string().optional().describe("Text to copy when action='write'"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ action, text }, extra) => {
      const tier: RiskTier = action === "read" ? "read" : "safe_write";
      return runAuthorizedTool(
        {
          tool: "clipboard",
          summary: action === "read" ? "Read macOS clipboard" : `Write ${text?.length ?? 0} chars to clipboard`,
          tier,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (action === "read") {
            const { stdout } = await execFileAsync("/usr/bin/pbpaste", [], {
              timeout: 5000,
              maxBuffer: 1024 * 1024,
            });
            return textResult(stdout.slice(0, 32 * 1024));
          }
          if (typeof text !== "string") {
            return textResult("text is required when action='write'", true);
          }
          const res = await runWithStdin("/usr/bin/pbcopy", [], text, 5000);
          if (res.code !== 0) {
            return textResult(`pbcopy failed: ${res.stderr}`, true);
          }
          return textResult(`Copied ${text.length} character(s) to clipboard.`);
        }
      );
    }
  );

  server.registerTool(
    "send_notification",
    {
      title: "Send macOS Notification",
      description: "Display a native macOS Notification Center banner.",
      inputSchema: {
        title: z.string().min(1).max(100),
        message: z.string().min(1).max(400),
        subtitle: z.string().max(100).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ title, message, subtitle }, extra) => {
      return runAuthorizedTool(
        {
          tool: "send_notification",
          summary: `Notify "${title}": ${message.slice(0, 80)}`,
          tier: "safe_write",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const script = subtitle
            ? [
                "on run argv",
                "display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)",
                "end run",
              ].join("\n")
            : [
                "on run argv",
                "display notification (item 1 of argv) with title (item 2 of argv)",
                "end run",
              ].join("\n");
          const args = subtitle
            ? ["-e", script, message, title, subtitle]
            : ["-e", script, message, title];
          await execFileAsync("/usr/bin/osascript", args, { timeout: 5000 });
          return textResult(`Notification sent: ${title}`);
        }
      );
    }
  );
}
