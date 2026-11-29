import os from "node:os";
import crypto from "node:crypto";
import { ChildProcess, execFile, spawn } from "node:child_process";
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
const MAX_JOB_BUFFER_CHARS = 128 * 1024;

interface BackgroundShellJob {
  id: string;
  command: string;
  cwd: string;
  pid?: number;
  startedAt: string;
  endedAt?: string;
  running: boolean;
  exitCode: number | null;
  signal: string | null;
  output: string;
  proc?: ChildProcess;
}

const backgroundJobs = new Map<string, BackgroundShellJob>();

function appendJobOutput(job: BackgroundShellJob, chunk: string): void {
  job.output += chunk;
  if (job.output.length > MAX_JOB_BUFFER_CHARS) {
    job.output = "...[earlier output trimmed]\n" + job.output.slice(-MAX_JOB_BUFFER_CHARS);
  }
}

function pruneOldJobs(): void {
  if (backgroundJobs.size <= 25) return;
  for (const [id, job] of backgroundJobs.entries()) {
    if (!job.running && backgroundJobs.size > 20) {
      backgroundJobs.delete(id);
    }
  }
}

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
        "Execute a zsh terminal command on the user's local Mac (本机 Mac 终端命令执行、编译与测试). Set background=true for long-running tasks (>120s, such as Blender renders, Docker builds, or downloads) and poll them with shell_job.",
      inputSchema: {
        command: z.string().min(1).describe("Shell command to execute via /bin/zsh"),
        cwd: z.string().optional().describe("Working directory (defaults to first allowedRoot)"),
        timeoutSeconds: z.number().int().min(1).max(120).optional().default(30),
        background: z
          .boolean()
          .optional()
          .default(false)
          .describe("Run asynchronously in background without the 120s timeout; returns jobId for shell_job"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ command, cwd, timeoutSeconds, background }, extra) => {
      const policy = loadPolicy();
      const effectiveCwd = resolveSafePath(cwd || policy.allowedRoots[0] || os.homedir());
      const classification = classifyShellCommand(command, effectiveCwd, policy);

      return runAuthorizedTool(
        {
          tool: "run_shell",
          summary: `${background ? "[BG] " : ""}${command} (cwd: ${effectiveCwd})`,
          tier: classification.tier,
          blockReason: classification.tier === "blocked" ? classification.reason : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const envPath = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin"}`;
          if (background) {
            pruneOldJobs();
            const jobId = `job_${crypto.randomBytes(4).toString("hex")}`;
            const child = spawn("/bin/zsh", ["-c", command], {
              cwd: effectiveCwd,
              env: { ...process.env, PATH: envPath },
              stdio: ["ignore", "pipe", "pipe"],
            });
            const job: BackgroundShellJob = {
              id: jobId,
              command,
              cwd: effectiveCwd,
              pid: child.pid,
              startedAt: new Date().toISOString(),
              running: true,
              exitCode: null,
              signal: null,
              output: "",
              proc: child,
            };
            backgroundJobs.set(jobId, job);
            child.stdout?.on("data", (d) => appendJobOutput(job, String(d)));
            child.stderr?.on("data", (d) => appendJobOutput(job, String(d)));
            child.on("close", (code, sig) => {
              job.running = false;
              job.exitCode = code;
              job.signal = sig;
              job.endedAt = new Date().toISOString();
              job.proc = undefined;
            });
            child.on("error", (err) => {
              appendJobOutput(job, `\n[spawn error] ${err.message}\n`);
              job.running = false;
              job.endedAt = new Date().toISOString();
              job.proc = undefined;
            });
            return textResult(
              JSON.stringify(
                {
                  ok: true,
                  jobId,
                  pid: child.pid,
                  status: "running",
                  cwd: effectiveCwd,
                  command,
                  tip: "Use shell_job(action='status'|'output'|'kill', jobId=...) to inspect or stop this task.",
                },
                null,
                2
              )
            );
          }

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

  server.registerTool(
    "shell_job",
    {
      title: "Manage Background Shell Jobs",
      description:
        "List, inspect output/status, or kill long-running background shell jobs started via run_shell(background=true) (查询或终止后台长任务状态与实时日志).",
      inputSchema: {
        action: z.enum(["list", "status", "output", "kill"]).default("list"),
        jobId: z.string().optional().describe("Target jobId returned by run_shell(background=true)"),
        tailChars: z.number().int().min(200).max(32000).optional().default(8000),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ action, jobId, tailChars }, extra) => {
      return runAuthorizedTool(
        {
          tool: "shell_job",
          summary: `shell_job ${action}${jobId ? ` ${jobId}` : ""}`,
          tier: "read",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (action === "list") {
            const items = Array.from(backgroundJobs.values()).map((j) => ({
              jobId: j.id,
              running: j.running,
              exitCode: j.exitCode,
              startedAt: j.startedAt,
              endedAt: j.endedAt || null,
              cwd: j.cwd,
              command: j.command.slice(0, 120),
              outputChars: j.output.length,
            }));
            return textResult(JSON.stringify({ count: items.length, jobs: items }, null, 2));
          }

          if (!jobId) {
            return textResult("jobId is required for status/output/kill", true);
          }
          const job = backgroundJobs.get(jobId);
          if (!job) {
            return textResult(`Background job not found: ${jobId}`, true);
          }

          if (action === "kill") {
            if (job.running && job.proc) {
              job.proc.kill("SIGTERM");
              setTimeout(() => {
                if (job.running && job.proc) job.proc.kill("SIGKILL");
              }, 2000);
              return textResult(JSON.stringify({ ok: true, jobId, action: "killed" }));
            }
            return textResult(JSON.stringify({ ok: true, jobId, alreadyExited: true, exitCode: job.exitCode }));
          }

          const tail = job.output.length > tailChars ? job.output.slice(-tailChars) : job.output;
          return textResult(
            JSON.stringify(
              {
                jobId: job.id,
                running: job.running,
                exitCode: job.exitCode,
                signal: job.signal,
                startedAt: job.startedAt,
                endedAt: job.endedAt || null,
                cwd: job.cwd,
                command: job.command,
                totalOutputChars: job.output.length,
                outputTail: tail,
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
