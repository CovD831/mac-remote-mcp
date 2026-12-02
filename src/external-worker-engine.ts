import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { loadPolicy } from "./config.js";
import {
  ExternalProviderRecord,
  runCodexCliCommand,
} from "./external-models.js";
import {
  classifyShellCommand,
  isPathInside,
  isSensitivePath,
  resolveSafePath,
} from "./security.js";

export type WorkerPermissionCeiling = "read_only" | "write" | "full";

export interface RunExternalWorkerOptions {
  provider: ExternalProviderRecord;
  modelId: string;
  task: string;
  cwd: string;
  systemPrompt?: string;
  permissionCeiling?: WorkerPermissionCeiling;
  maxSteps?: number;
  maxTokens?: number;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}

export interface WorkerToolTraceEntry {
  step: number;
  tool: string;
  summary: string;
  ok: boolean;
}

export interface ExternalWorkerResult {
  text: string;
  providerName: string;
  modelId: string;
  stepsUsed: number;
  toolCalls: WorkerToolTraceEntry[];
  permissionCeiling: WorkerPermissionCeiling;
  cwd: string;
  durationMs: number;
}

interface WorkerToolSpec {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<
      string,
      {
        type: "string" | "integer" | "boolean";
        description: string;
      }
    >;
    required?: string[];
  };
}

interface WorkspaceToolOutcome {
  ok: boolean;
  output: string;
  summary: string;
}

const DEFAULT_MAX_STEPS = 12;
const MAX_ALLOWED_STEPS = 25;
const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_TIMEOUT_MS = 180_000;
const SKIP_DIRS = new Set([".git", "node_modules", ".next", "dist", "build"]);

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function resolveWorkspaceTarget(
  workspaceRoot: string,
  rawPath: string
): { ok: true; absPath: string; relPath: string } | { ok: false; error: string } {
  const input = (rawPath || ".").trim() || ".";
  const lexical = path.resolve(workspaceRoot, input);
  const resolved = resolveSafePath(input, workspaceRoot);

  if (!isPathInside(lexical, workspaceRoot) || !isPathInside(resolved, workspaceRoot)) {
    return {
      ok: false,
      error: `Sandbox violation: path '${input}' escapes workspace root`,
    };
  }
  if (isSensitivePath(lexical) || isSensitivePath(resolved)) {
    return {
      ok: false,
      error: `Sandbox violation: path '${input}' targets a protected sensitive location`,
    };
  }
  return {
    ok: true,
    absPath: resolved,
    relPath: path.relative(workspaceRoot, resolved) || ".",
  };
}

function buildToolSpecs(ceiling: WorkerPermissionCeiling): WorkerToolSpec[] {
  const specs: WorkerToolSpec[] = [
    {
      name: "read_file",
      description: "Read lines from a UTF-8 file inside the workspace directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path (or path within workspace) to read." },
          startLine: { type: "integer", description: "Optional 1-based start line." },
          endLine: { type: "integer", description: "Optional 1-based inclusive end line." },
        },
        required: ["path"],
      },
    },
    {
      name: "list_directory",
      description: "List files and subdirectories inside the workspace directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path relative to workspace root (default '.')." },
          maxDepth: { type: "integer", description: "Recursion depth (1-4, default 2)." },
        },
      },
    },
    {
      name: "search_files",
      description: "Search for text or regex matches across files inside the workspace directory.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Substring or regular expression to search for." },
          path: { type: "string", description: "Optional subdirectory or file relative path (default '.')." },
          isRegex: { type: "boolean", description: "Set true to treat query as a JavaScript RegExp." },
        },
        required: ["query"],
      },
    },
  ];

  if (ceiling === "write" || ceiling === "full") {
    specs.push(
      {
        name: "write_file",
        description: "Create or overwrite a UTF-8 file inside the workspace directory.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative file path inside workspace." },
            content: { type: "string", description: "Full UTF-8 file content to write." },
          },
          required: ["path", "content"],
        },
      },
      {
        name: "edit_file",
        description: "Replace exact text inside an existing file in the workspace.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative file path inside workspace." },
            target: { type: "string", description: "Exact existing text block to match." },
            replacement: { type: "string", description: "Replacement text." },
            replaceAll: { type: "boolean", description: "Set true to replace all matches instead of requiring a single match." },
          },
          required: ["path", "target", "replacement"],
        },
      }
    );
  }

  if (ceiling === "full") {
    specs.push({
      name: "run_command",
      description: "Run a bounded shell command inside the workspace directory (subject to security policy).",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to run." },
          cwd: { type: "string", description: "Optional subdirectory relative to workspace root." },
        },
        required: ["command"],
      },
    });
  }

  return specs;
}

function handleReadFile(workspaceRoot: string, args: Record<string, unknown>): WorkspaceToolOutcome {
  const rawPath = String(args.path || "").trim();
  if (!rawPath) {
    return { ok: false, output: "Error: 'path' is required", summary: "read_file (missing path)" };
  }
  const target = resolveWorkspaceTarget(workspaceRoot, rawPath);
  if (!target.ok) {
    return { ok: false, output: `Error: ${target.error}`, summary: `read_file ${rawPath} (blocked)` };
  }
  if (!fs.existsSync(target.absPath)) {
    return { ok: false, output: `Error: file not found: ${target.relPath}`, summary: `read_file ${target.relPath} (not found)` };
  }
  const stat = fs.statSync(target.absPath);
  if (stat.isDirectory()) {
    return { ok: false, output: `Error: '${target.relPath}' is a directory; use list_directory`, summary: `read_file ${target.relPath} (dir)` };
  }
  const raw = fs.readFileSync(target.absPath, "utf8");
  const lines = raw.split(/\r?\n/);
  const start = typeof args.startLine === "number" && Number.isFinite(args.startLine) ? Math.max(1, Math.floor(args.startLine)) : 1;
  const requestedEnd =
    typeof args.endLine === "number" && Number.isFinite(args.endLine)
      ? Math.max(start, Math.floor(args.endLine))
      : start + 399;
  const end = Math.min(lines.length, requestedEnd, start + 399);
  const sliced = lines.slice(start - 1, end);
  let text = sliced.map((line, i) => `${start + i}: ${line}`).join("\n");
  if (Buffer.byteLength(text, "utf8") > 24_000) {
    text = text.slice(0, 24_000) + "\n...[truncated at 24KB]";
  }
  const meta = `File: ${target.relPath} (lines ${start}-${end} of ${lines.length})\n`;
  return {
    ok: true,
    output: meta + text,
    summary: `read_file ${target.relPath} (${start}-${end})`,
  };
}

function handleListDirectory(workspaceRoot: string, args: Record<string, unknown>): WorkspaceToolOutcome {
  const rawPath = typeof args.path === "string" ? args.path : ".";
  const maxDepth =
    typeof args.maxDepth === "number" && Number.isFinite(args.maxDepth)
      ? clamp(args.maxDepth, 1, 4)
      : 2;
  const target = resolveWorkspaceTarget(workspaceRoot, rawPath);
  if (!target.ok) {
    return { ok: false, output: `Error: ${target.error}`, summary: `list_directory ${rawPath} (blocked)` };
  }
  if (!fs.existsSync(target.absPath)) {
    return { ok: false, output: `Error: directory not found: ${target.relPath}`, summary: `list_directory ${target.relPath} (not found)` };
  }
  const stat = fs.statSync(target.absPath);
  if (!stat.isDirectory()) {
    return { ok: false, output: `Error: '${target.relPath}' is not a directory`, summary: `list_directory ${target.relPath} (not dir)` };
  }

  const lines: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (lines.length >= 200 || depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (lines.length >= 200) break;
      const full = path.join(dir, entry.name);
      const check = resolveWorkspaceTarget(workspaceRoot, path.relative(workspaceRoot, full));
      if (!check.ok) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) && dir === target.absPath && rawPath === ".") {
          lines.push(`[dir] ${check.relPath}/ (skipped children)`);
          continue;
        }
        lines.push(`[dir] ${check.relPath}/`);
        if (depth < maxDepth && !SKIP_DIRS.has(entry.name)) {
          walk(check.absPath, depth + 1);
        }
      } else if (entry.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(check.absPath).size;
        } catch {
          // ignore
        }
        lines.push(`[file] ${check.relPath} (${size}B)`);
      }
    }
  };
  walk(target.absPath, 1);

  return {
    ok: true,
    output: lines.length > 0 ? lines.join("\n") : "(empty directory)",
    summary: `list_directory ${target.relPath} (${lines.length} entries)`,
  };
}

function handleSearchFiles(workspaceRoot: string, args: Record<string, unknown>): WorkspaceToolOutcome {
  const query = String(args.query || "");
  if (!query) {
    return { ok: false, output: "Error: 'query' is required", summary: "search_files (empty query)" };
  }
  const rawPath = typeof args.path === "string" && args.path.trim() ? args.path : ".";
  const target = resolveWorkspaceTarget(workspaceRoot, rawPath);
  if (!target.ok) {
    return { ok: false, output: `Error: ${target.error}`, summary: `search_files ${rawPath} (blocked)` };
  }
  if (!fs.existsSync(target.absPath)) {
    return { ok: false, output: `Error: path not found: ${target.relPath}`, summary: `search_files ${target.relPath} (not found)` };
  }

  let regex: RegExp | null = null;
  if (args.isRegex === true) {
    try {
      regex = new RegExp(query, "g");
    } catch (err) {
      return {
        ok: false,
        output: `Error: invalid regex: ${err instanceof Error ? err.message : String(err)}`,
        summary: "search_files (bad regex)",
      };
    }
  }

  const matches: string[] = [];
  const searchOneFile = (absFile: string, relFile: string) => {
    if (matches.length >= 80) return;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absFile);
    } catch {
      return;
    }
    if (!stat.isFile() || stat.size > 512_000) return;
    let buf: Buffer;
    try {
      buf = fs.readFileSync(absFile);
    } catch {
      return;
    }
    // Skip binary files containing NUL bytes
    if (buf.includes(0)) return;
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const hit = regex ? ((regex.lastIndex = 0), regex.test(line)) : line.includes(query);
      if (hit) {
        matches.push(`${relFile}:${i + 1}: ${line.slice(0, 240)}`);
        if (matches.length >= 80) break;
      }
    }
  };

  const walk = (absCur: string) => {
    if (matches.length >= 80) return;
    const st = fs.statSync(absCur);
    if (st.isFile()) {
      const check = resolveWorkspaceTarget(workspaceRoot, path.relative(workspaceRoot, absCur));
      if (check.ok) searchOneFile(check.absPath, check.relPath);
      return;
    }
    if (!st.isDirectory()) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absCur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= 80) break;
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      const next = path.join(absCur, entry.name);
      const check = resolveWorkspaceTarget(workspaceRoot, path.relative(workspaceRoot, next));
      if (!check.ok) continue;
      if (entry.isDirectory()) {
        walk(check.absPath);
      } else if (entry.isFile()) {
        searchOneFile(check.absPath, check.relPath);
      }
    }
  };

  walk(target.absPath);
  return {
    ok: true,
    output: matches.length > 0 ? matches.join("\n") : `No matches for '${query}'.`,
    summary: `search_files '${query.slice(0, 32)}' (${matches.length} hits)`,
  };
}

function handleWriteFile(workspaceRoot: string, args: Record<string, unknown>): WorkspaceToolOutcome {
  const rawPath = String(args.path || "").trim();
  if (!rawPath) {
    return { ok: false, output: "Error: 'path' is required", summary: "write_file (missing path)" };
  }
  const content = typeof args.content === "string" ? args.content : String(args.content ?? "");
  const target = resolveWorkspaceTarget(workspaceRoot, rawPath);
  if (!target.ok) {
    return { ok: false, output: `Error: ${target.error}`, summary: `write_file ${rawPath} (blocked)` };
  }
  fs.mkdirSync(path.dirname(target.absPath), { recursive: true });
  fs.writeFileSync(target.absPath, content, "utf8");
  return {
    ok: true,
    output: `Wrote ${Buffer.byteLength(content, "utf8")} bytes to ${target.relPath}`,
    summary: `write_file ${target.relPath}`,
  };
}

function handleEditFile(workspaceRoot: string, args: Record<string, unknown>): WorkspaceToolOutcome {
  const rawPath = String(args.path || "").trim();
  const targetText = typeof args.target === "string" ? args.target : "";
  const replacement = typeof args.replacement === "string" ? args.replacement : "";
  const replaceAll = args.replaceAll === true;

  if (!rawPath || !targetText) {
    return { ok: false, output: "Error: 'path' and non-empty 'target' are required", summary: "edit_file (invalid args)" };
  }
  const target = resolveWorkspaceTarget(workspaceRoot, rawPath);
  if (!target.ok) {
    return { ok: false, output: `Error: ${target.error}`, summary: `edit_file ${rawPath} (blocked)` };
  }
  if (!fs.existsSync(target.absPath)) {
    return { ok: false, output: `Error: file not found: ${target.relPath}`, summary: `edit_file ${target.relPath} (not found)` };
  }
  const existing = fs.readFileSync(target.absPath, "utf8");
  const occurrences = existing.split(targetText).length - 1;
  if (occurrences === 0) {
    return { ok: false, output: `Error: target snippet not found in ${target.relPath}`, summary: `edit_file ${target.relPath} (no match)` };
  }
  if (occurrences > 1 && !replaceAll) {
    return {
      ok: false,
      output: `Error: target matched ${occurrences} locations in ${target.relPath}; provide more context or set replaceAll=true`,
      summary: `edit_file ${target.relPath} (ambiguous)`,
    };
  }
  const updated = replaceAll
    ? existing.split(targetText).join(replacement)
    : existing.replace(targetText, replacement);
  fs.writeFileSync(target.absPath, updated, "utf8");
  return {
    ok: true,
    output: `Edited ${target.relPath} (${replaceAll ? occurrences : 1} replacement)`,
    summary: `edit_file ${target.relPath}`,
  };
}

async function handleRunCommand(
  workspaceRoot: string,
  args: Record<string, unknown>,
  abortSignal?: AbortSignal
): Promise<WorkspaceToolOutcome> {
  const command = String(args.command || "").trim();
  if (!command) {
    return { ok: false, output: "Error: 'command' is required", summary: "run_command (empty)" };
  }
  const rawCwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : ".";
  const target = resolveWorkspaceTarget(workspaceRoot, rawCwd);
  if (!target.ok) {
    return { ok: false, output: `Error: ${target.error}`, summary: "run_command (cwd blocked)" };
  }
  if (!fs.existsSync(target.absPath) || !fs.statSync(target.absPath).isDirectory()) {
    return { ok: false, output: `Error: cwd does not exist or is not a directory: ${target.relPath}`, summary: "run_command (bad cwd)" };
  }

  const policy = loadPolicy();
  const risk = classifyShellCommand(command, target.absPath, policy);
  if (risk.tier === "blocked") {
    return {
      ok: false,
      output: `Command blocked by security policy: ${risk.reason}`,
      summary: `run_command blocked (${risk.reason.slice(0, 40)})`,
    };
  }
  if (
    /(?:^|[\s/'"])data\/(?:policy|config|notify|external-models)\.json/i.test(command) ||
    /\bsecurity\s+(?:find|add|delete)-(?:generic|internet)-password\b/i.test(command)
  ) {
    return {
      ok: false,
      output: "Command blocked: targets protected config or keychain secret store",
      summary: "run_command blocked (protected file/keychain)",
    };
  }

  const cleanEnv = { ...process.env };
  delete cleanEnv.ADMIN_TOKEN;
  delete cleanEnv.COMPANION_TOKEN;

  return await new Promise<WorkspaceToolOutcome>((resolve) => {
    const child = spawn("/bin/zsh", ["-c", command], {
      cwd: target.absPath,
      env: cleanEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (outcome: WorkspaceToolOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };

    const onAbort = () => {
      child.kill("SIGTERM");
      finish({ ok: false, output: "Command aborted", summary: "run_command aborted" });
    };

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish({ ok: false, output: "Command timed out after 30s", summary: "run_command timeout" });
    }, 30_000);

    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
        return;
      }
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout.on("data", (chunk) => {
      if (stdout.length < 16_000) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 16_000) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      finish({
        ok: false,
        output: `Failed to execute command: ${err.message}`,
        summary: "run_command error",
      });
    });
    child.on("close", (code) => {
      const exitCode = code ?? 1;
      finish({
        ok: exitCode === 0,
        output: JSON.stringify(
          {
            exitCode,
            stdout: stdout.slice(0, 12_000),
            stderr: stderr.slice(0, 6_000),
          },
          null,
          2
        ),
        summary: `run_command (exit=${exitCode}): ${command.slice(0, 48)}`,
      });
    });
  });
}

async function executeWorkspaceTool(
  workspaceRoot: string,
  ceiling: WorkerPermissionCeiling,
  name: string,
  args: Record<string, unknown>,
  abortSignal?: AbortSignal
): Promise<WorkspaceToolOutcome> {
  if (name === "read_file") {
    return handleReadFile(workspaceRoot, args);
  }
  if (name === "list_directory") {
    return handleListDirectory(workspaceRoot, args);
  }
  if (name === "search_files") {
    return handleSearchFiles(workspaceRoot, args);
  }
  if (name === "write_file") {
    if (ceiling === "read_only") {
      return {
        ok: false,
        output: "Permission denied: tool 'write_file' exceeds permissionCeiling ('read_only')",
        summary: "write_file denied (read_only)",
      };
    }
    return handleWriteFile(workspaceRoot, args);
  }
  if (name === "edit_file") {
    if (ceiling === "read_only") {
      return {
        ok: false,
        output: "Permission denied: tool 'edit_file' exceeds permissionCeiling ('read_only')",
        summary: "edit_file denied (read_only)",
      };
    }
    return handleEditFile(workspaceRoot, args);
  }
  if (name === "run_command") {
    if (ceiling !== "full") {
      return {
        ok: false,
        output: `Permission denied: tool 'run_command' exceeds permissionCeiling ('${ceiling}')`,
        summary: `run_command denied (${ceiling})`,
      };
    }
    return await handleRunCommand(workspaceRoot, args, abortSignal);
  }
  return {
    ok: false,
    output: `Error: unknown or disallowed tool '${name}'`,
    summary: `unknown tool '${name}'`,
  };
}

function buildSystemInstruction(
  workspaceRoot: string,
  ceiling: WorkerPermissionCeiling,
  customSystemPrompt?: string
): string {
  const base =
    customSystemPrompt?.trim() ||
    "You are an autonomous local engineering subagent running inside a sandboxed workspace.";
  return [
    base,
    `Workspace root: ${workspaceRoot}`,
    `Permission ceiling: ${ceiling}`,
    ceiling === "read_only"
      ? "You may ONLY inspect files/directories using read_file, list_directory, search_files. Never attempt edits or shell execution."
      : ceiling === "write"
        ? "You may inspect files and modify files inside the workspace using write_file and edit_file. Shell commands are disallowed."
        : "You may inspect/modify workspace files and run bounded commands with run_command.",
    "Always inspect actual files before reporting conclusions, keep paths relative to workspace root, and end with a concise factual report.",
  ].join("\n\n");
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

async function runOpenAiWorkerLoop(opts: {
  provider: ExternalProviderRecord;
  modelId: string;
  systemPrompt: string;
  task: string;
  workspaceRoot: string;
  ceiling: WorkerPermissionCeiling;
  maxSteps: number;
  maxTokens: number;
  abortSignal: AbortSignal;
}): Promise<{ text: string; stepsUsed: number; toolCalls: WorkerToolTraceEntry[] }> {
  const base = normalizeBaseUrl(opts.provider.baseUrl);
  const url = base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.provider.apiKey) {
    headers["Authorization"] = `Bearer ${opts.provider.apiKey}`;
  }

  const toolSpecs = buildToolSpecs(opts.ceiling);
  const openaiTools = toolSpecs.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  type OpenAiMessage =
    | { role: "system" | "user"; content: string }
    | {
        role: "assistant";
        content: string | null;
        tool_calls?: Array<{
          id: string;
          type: "function";
          function: { name: string; arguments: string };
        }>;
      }
    | { role: "tool"; tool_call_id: string; content: string };

  const messages: OpenAiMessage[] = [
    { role: "system", content: opts.systemPrompt },
    { role: "user", content: opts.task },
  ];

  const toolCallsTrace: WorkerToolTraceEntry[] = [];
  let stepsUsed = 0;

  for (let step = 1; step <= opts.maxSteps; step++) {
    if (opts.abortSignal.aborted) {
      throw new Error("Worker cancelled");
    }
    stepsUsed = step;
    const resp = await fetch(url, {
      method: "POST",
      signal: opts.abortSignal,
      headers,
      body: JSON.stringify({
        model: opts.modelId,
        max_tokens: opts.maxTokens,
        messages,
        tools: openaiTools,
      }),
    });
    if (!resp.ok) {
      throw new Error(`${opts.provider.name} HTTP ${resp.status}: ${(await resp.text()).slice(0, 240)}`);
    }
    const json = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    const msg = json.choices?.[0]?.message;
    const rawCalls = Array.isArray(msg?.tool_calls) ? msg!.tool_calls : [];

    if (rawCalls.length === 0) {
      return {
        text: String(msg?.content || "").trim(),
        stepsUsed,
        toolCalls: toolCallsTrace,
      };
    }

    const normalizedCalls = rawCalls.map((tc, idx) => ({
      id: tc.id || `call_${step}_${idx}`,
      type: "function" as const,
      function: {
        name: String(tc.function?.name || ""),
        arguments: String(tc.function?.arguments || "{}"),
      },
    }));

    messages.push({
      role: "assistant",
      content: msg?.content ?? null,
      tool_calls: normalizedCalls,
    });

    for (const tc of normalizedCalls) {
      const outcome = await executeWorkspaceTool(
        opts.workspaceRoot,
        opts.ceiling,
        tc.function.name,
        parseToolArgs(tc.function.arguments),
        opts.abortSignal
      );
      toolCallsTrace.push({
        step,
        tool: tc.function.name,
        summary: outcome.summary,
        ok: outcome.ok,
      });
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: outcome.output,
      });
    }
  }

  // Max steps reached while tool calls remained: ask for a final summary without tools
  messages.push({
    role: "user",
    content: "Step limit reached. Provide your concise final summary based strictly on observed tool outputs so far.",
  });
  const finalResp = await fetch(url, {
    method: "POST",
    signal: opts.abortSignal,
    headers,
    body: JSON.stringify({
      model: opts.modelId,
      max_tokens: opts.maxTokens,
      messages,
    }),
  });
  if (!finalResp.ok) {
    throw new Error(`${opts.provider.name} HTTP ${finalResp.status}: ${(await finalResp.text()).slice(0, 240)}`);
  }
  const finalJson = (await finalResp.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  return {
    text: String(finalJson.choices?.[0]?.message?.content || "").trim(),
    stepsUsed,
    toolCalls: toolCallsTrace,
  };
}

async function runAnthropicWorkerLoop(opts: {
  provider: ExternalProviderRecord;
  modelId: string;
  systemPrompt: string;
  task: string;
  workspaceRoot: string;
  ceiling: WorkerPermissionCeiling;
  maxSteps: number;
  maxTokens: number;
  abortSignal: AbortSignal;
}): Promise<{ text: string; stepsUsed: number; toolCalls: WorkerToolTraceEntry[] }> {
  const base = normalizeBaseUrl(opts.provider.baseUrl);
  const url = base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-api-key": opts.provider.apiKey,
    "anthropic-version": "2023-06-01",
  };

  const toolSpecs = buildToolSpecs(opts.ceiling);
  const anthropicTools = toolSpecs.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));

  type AnthropicBlock =
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
    | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

  const messages: Array<{ role: "user" | "assistant"; content: string | AnthropicBlock[] }> = [
    { role: "user", content: opts.task },
  ];

  const toolCallsTrace: WorkerToolTraceEntry[] = [];
  let stepsUsed = 0;

  for (let step = 1; step <= opts.maxSteps; step++) {
    if (opts.abortSignal.aborted) {
      throw new Error("Worker cancelled");
    }
    stepsUsed = step;
    const resp = await fetch(url, {
      method: "POST",
      signal: opts.abortSignal,
      headers,
      body: JSON.stringify({
        model: opts.modelId,
        max_tokens: opts.maxTokens,
        system: opts.systemPrompt,
        tools: anthropicTools,
        messages,
      }),
    });
    if (!resp.ok) {
      throw new Error(`Anthropic HTTP ${resp.status}: ${(await resp.text()).slice(0, 240)}`);
    }
    const json = (await resp.json()) as { content?: AnthropicBlock[] };
    const blocks = Array.isArray(json.content) ? json.content : [];
    const toolUses = blocks.filter(
      (b): b is Extract<AnthropicBlock, { type: "tool_use" }> => b.type === "tool_use"
    );

    if (toolUses.length === 0) {
      const text = blocks
        .filter((b): b is Extract<AnthropicBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      return { text, stepsUsed, toolCalls: toolCallsTrace };
    }

    messages.push({ role: "assistant", content: blocks });

    const results: AnthropicBlock[] = [];
    for (const tu of toolUses) {
      const outcome = await executeWorkspaceTool(
        opts.workspaceRoot,
        opts.ceiling,
        tu.name,
        parseToolArgs(tu.input),
        opts.abortSignal
      );
      toolCallsTrace.push({
        step,
        tool: tu.name,
        summary: outcome.summary,
        ok: outcome.ok,
      });
      results.push({
        type: "tool_result",
        tool_use_id: tu.id,
        content: outcome.output,
        is_error: !outcome.ok,
      });
    }
    messages.push({ role: "user", content: results });
  }

  messages.push({
    role: "user",
    content: "Step limit reached. Provide your concise final summary based strictly on observed tool outputs so far.",
  });
  const finalResp = await fetch(url, {
    method: "POST",
    signal: opts.abortSignal,
    headers,
    body: JSON.stringify({
      model: opts.modelId,
      max_tokens: opts.maxTokens,
      system: opts.systemPrompt,
      messages,
    }),
  });
  if (!finalResp.ok) {
    throw new Error(`Anthropic HTTP ${finalResp.status}: ${(await finalResp.text()).slice(0, 240)}`);
  }
  const finalJson = (await finalResp.json()) as { content?: AnthropicBlock[] };
  const text = (finalJson.content || [])
    .filter((b): b is Extract<AnthropicBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  return { text, stepsUsed, toolCalls: toolCallsTrace };
}

async function runGeminiWorkerLoop(opts: {
  provider: ExternalProviderRecord;
  modelId: string;
  systemPrompt: string;
  task: string;
  workspaceRoot: string;
  ceiling: WorkerPermissionCeiling;
  maxSteps: number;
  maxTokens: number;
  abortSignal: AbortSignal;
}): Promise<{ text: string; stepsUsed: number; toolCalls: WorkerToolTraceEntry[] }> {
  const base = normalizeBaseUrl(opts.provider.baseUrl);
  const root = base.endsWith("/v1beta") || base.endsWith("/v1") ? base : `${base}/v1beta`;
  const url = `${root}/models/${encodeURIComponent(opts.modelId)}:generateContent`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.provider.apiKey) {
    headers["x-goog-api-key"] = opts.provider.apiKey;
  }

  const toGeminiType = (t: string): string => t.toUpperCase();
  const toolSpecs = buildToolSpecs(opts.ceiling);
  const functionDeclarations = toolSpecs.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: {
      type: "OBJECT",
      properties: Object.fromEntries(
        Object.entries(t.parameters.properties).map(([k, v]) => [
          k,
          { type: toGeminiType(v.type), description: v.description },
        ])
      ),
      ...(t.parameters.required ? { required: t.parameters.required } : {}),
    },
  }));

  type GeminiPart =
    | { text: string }
    | { functionCall: { name: string; args?: Record<string, unknown> } }
    | { functionResponse: { name: string; response: Record<string, unknown> } };

  const contents: Array<{ role: "user" | "model"; parts: GeminiPart[] }> = [
    { role: "user", parts: [{ text: opts.task }] },
  ];

  const toolCallsTrace: WorkerToolTraceEntry[] = [];
  let stepsUsed = 0;

  for (let step = 1; step <= opts.maxSteps; step++) {
    if (opts.abortSignal.aborted) {
      throw new Error("Worker cancelled");
    }
    stepsUsed = step;
    const resp = await fetch(url, {
      method: "POST",
      signal: opts.abortSignal,
      headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: opts.systemPrompt }] },
        contents,
        tools: [{ functionDeclarations }],
        generationConfig: { maxOutputTokens: opts.maxTokens },
      }),
    });
    if (!resp.ok) {
      throw new Error(`Gemini HTTP ${resp.status}: ${(await resp.text()).slice(0, 240)}`);
    }
    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { role?: string; parts?: GeminiPart[] } }>;
    };
    const parts = json.candidates?.[0]?.content?.parts || [];
    const fnCalls = parts.filter(
      (p): p is Extract<GeminiPart, { functionCall: unknown }> => "functionCall" in p
    );

    if (fnCalls.length === 0) {
      const text = parts
        .filter((p): p is Extract<GeminiPart, { text: string }> => "text" in p)
        .map((p) => p.text)
        .join("\n")
        .trim();
      return { text, stepsUsed, toolCalls: toolCallsTrace };
    }

    contents.push({ role: "model", parts });

    const fnResponses: GeminiPart[] = [];
    for (const fc of fnCalls) {
      const name = String(fc.functionCall?.name || "");
      const outcome = await executeWorkspaceTool(
        opts.workspaceRoot,
        opts.ceiling,
        name,
        parseToolArgs(fc.functionCall?.args),
        opts.abortSignal
      );
      toolCallsTrace.push({
        step,
        tool: name,
        summary: outcome.summary,
        ok: outcome.ok,
      });
      fnResponses.push({
        functionResponse: {
          name,
          response: outcome.ok ? { output: outcome.output } : { error: outcome.output },
        },
      });
    }
    contents.push({ role: "user", parts: fnResponses });
  }

  contents.push({
    role: "user",
    parts: [{ text: "Step limit reached. Provide your concise final summary based strictly on observed tool outputs so far." }],
  });
  const finalResp = await fetch(url, {
    method: "POST",
    signal: opts.abortSignal,
    headers,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: opts.systemPrompt }] },
      contents,
      generationConfig: { maxOutputTokens: opts.maxTokens },
    }),
  });
  if (!finalResp.ok) {
    throw new Error(`Gemini HTTP ${finalResp.status}: ${(await finalResp.text()).slice(0, 240)}`);
  }
  const finalJson = (await finalResp.json()) as {
    candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
  };
  const text = (finalJson.candidates?.[0]?.content?.parts || [])
    .filter((p): p is Extract<GeminiPart, { text: string }> => "text" in p)
    .map((p) => p.text)
    .join("\n")
    .trim();
  return { text, stepsUsed, toolCalls: toolCallsTrace };
}

export async function runExternalWorker(opts: RunExternalWorkerOptions): Promise<ExternalWorkerResult> {
  const started = Date.now();
  const ceiling: WorkerPermissionCeiling =
    opts.permissionCeiling === "write" || opts.permissionCeiling === "full"
      ? opts.permissionCeiling
      : "read_only";
  const maxSteps = clamp(opts.maxSteps ?? DEFAULT_MAX_STEPS, 1, MAX_ALLOWED_STEPS);
  const maxTokens = clamp(opts.maxTokens ?? DEFAULT_MAX_TOKENS, 256, 32_768);
  const timeoutMs = clamp(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, 5_000, 600_000);

  const workspaceRoot = resolveSafePath(opts.cwd || process.cwd());
  if (isSensitivePath(workspaceRoot)) {
    throw new Error(`Sandbox violation: cwd '${opts.cwd}' is inside a protected sensitive path`);
  }
  if (!fs.existsSync(workspaceRoot) || !fs.statSync(workspaceRoot).isDirectory()) {
    throw new Error(`Invalid workspace cwd: '${opts.cwd}' does not exist or is not a directory`);
  }

  const systemPrompt = buildSystemInstruction(workspaceRoot, ceiling, opts.systemPrompt);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onCallerAbort = () => controller.abort();
  if (opts.abortSignal) {
    if (opts.abortSignal.aborted) {
      controller.abort();
    } else {
      opts.abortSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  try {
    if (opts.provider.kind === "codex_cli") {
      const prompt = `${systemPrompt}\n\nTask:\n${opts.task}`;
      const res = await runCodexCliCommand({
        provider: opts.provider,
        modelId: opts.modelId,
        prompt,
        cwd: workspaceRoot,
        sandboxMode: ceiling === "read_only" ? "read-only" : "workspace-write",
        abortSignal: controller.signal,
      });
      return {
        text: res.text,
        providerName: opts.provider.name,
        modelId: opts.modelId,
        stepsUsed: 1,
        toolCalls: [{ step: 1, tool: "codex_cli", summary: `codex exec (exit=${res.exitCode})`, ok: res.exitCode === 0 }],
        permissionCeiling: ceiling,
        cwd: workspaceRoot,
        durationMs: Date.now() - started,
      };
    }

    let loopResult: { text: string; stepsUsed: number; toolCalls: WorkerToolTraceEntry[] };
    if (opts.provider.kind === "anthropic") {
      loopResult = await runAnthropicWorkerLoop({
        provider: opts.provider,
        modelId: opts.modelId,
        systemPrompt,
        task: opts.task,
        workspaceRoot,
        ceiling,
        maxSteps,
        maxTokens,
        abortSignal: controller.signal,
      });
    } else if (opts.provider.kind === "gemini") {
      loopResult = await runGeminiWorkerLoop({
        provider: opts.provider,
        modelId: opts.modelId,
        systemPrompt,
        task: opts.task,
        workspaceRoot,
        ceiling,
        maxSteps,
        maxTokens,
        abortSignal: controller.signal,
      });
    } else {
      loopResult = await runOpenAiWorkerLoop({
        provider: opts.provider,
        modelId: opts.modelId,
        systemPrompt,
        task: opts.task,
        workspaceRoot,
        ceiling,
        maxSteps,
        maxTokens,
        abortSignal: controller.signal,
      });
    }

    return {
      text: loopResult.text,
      providerName: opts.provider.name,
      modelId: opts.modelId,
      stepsUsed: loopResult.stepsUsed,
      toolCalls: loopResult.toolCalls,
      permissionCeiling: ceiling,
      cwd: workspaceRoot,
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    opts.abortSignal?.removeEventListener("abort", onCallerAbort);
  }
}
