import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appendAudit, getActiveAdminPort, getDataDir, loadPolicy, PROJECT_DATA_DIR } from "./config.js";
import { AuditDecision, PolicyConfig, RiskTier, ToolContext, ToolGroup } from "./types.js";

const TOOL_GROUP_MAP: Record<string, ToolGroup> = {
  run_shell: "shell",
  take_screenshot: "gui",
  get_ui_elements: "gui",
  gui_action: "gui",
  list_windows: "gui",
  run_applescript: "applescript",
  open_application: "applescript",
  clipboard: "applescript",
  send_notification: "applescript",
  write_file: "file_write",
  edit_file: "file_write",
  file_ops: "file_write",
};

const TOOL_GROUP_LABELS: Record<ToolGroup, string> = {
  shell: "终端命令执行",
  gui: "屏幕截图与键鼠操控",
  applescript: "AppleScript 与应用控制",
  file_write: "文件写入与修改",
};

const execFileAsync = promisify(execFile);

export interface ToolResultContent {
  type: "text" | "image";
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface ToolCallResponse {
  [key: string]: unknown;
  content: Array<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >;
  isError?: boolean;
}

function tryRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function isPathInside(targetPath: string, parentDir: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normParent = path.resolve(parentDir);
  return normTarget === normParent || normTarget.startsWith(normParent + path.sep);
}

/**
 * Resolves `~`, relative paths (against home dir), and symlinks even when the leaf path does not exist yet.
 */
export function resolveSafePath(inputPath: string, baseDir?: string): string {
  const home = os.homedir();
  let expanded = inputPath.trim();
  if (expanded === "~") {
    expanded = home;
  } else if (expanded.startsWith("~/")) {
    expanded = path.join(home, expanded.slice(2));
  }

  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(baseDir || home, expanded);

  let current = resolved;
  const trailing: string[] = [];

  while (true) {
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        try {
          const real = fs.realpathSync(current);
          return trailing.length > 0 ? path.join(real, ...trailing) : real;
        } catch {
          // Broken symlink: resolve link target relative to parent
          const linkTarget = fs.readlinkSync(current);
          const absTarget = path.resolve(path.dirname(current), linkTarget);
          return trailing.length > 0 ? path.join(absTarget, ...trailing) : absTarget;
        }
      }
      const real = fs.realpathSync(current);
      return trailing.length > 0 ? path.join(real, ...trailing) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailing.unshift(path.basename(current));
      current = parent;
    }
  }
}

export function getSensitivePaths(): string[] {
  const home = tryRealpath(os.homedir());
  const rawHome = path.resolve(os.homedir());
  const homes = Array.from(new Set([home, rawHome]));
  const relSensitive = [
    ".ssh",
    ".aws",
    ".gnupg",
    path.join("Library", "Keychains"),
    ".gemini",
    path.join(".config", "gh"),
    ".kube",
    ".netrc",
    path.join(".docker", "config.json"),
    ".npmrc",
    ".pypirc",
    // macOS TCC privacy-protected personal media & iCloud directories
    "Pictures",
    "Music",
    "Movies",
    path.join("Library", "Mobile Documents"),
    path.join("Library", "Messages"),
    path.join("Library", "Mail"),
    path.join("Library", "Calendars"),
    path.join("Library", "Contacts"),
  ];

  const list: string[] = [
    tryRealpath(PROJECT_DATA_DIR),
    path.resolve(PROJECT_DATA_DIR),
    tryRealpath(getDataDir()),
    path.resolve(getDataDir()),
    "/etc/shadow",
    "/etc/sudoers",
    "/private/etc/sudoers",
  ];

  for (const h of homes) {
    for (const rel of relSensitive) {
      const candidate = path.join(h, rel);
      list.push(candidate);
      list.push(tryRealpath(candidate));
    }
  }
  return Array.from(new Set(list));
}

export function isSensitivePath(resolvedPath: string): boolean {
  const canonical = resolveSafePath(resolvedPath);
  const sensitiveList = getSensitivePaths();
  return sensitiveList.some((s) => isPathInside(canonical, s));
}

export function isPathInAllowedRoots(resolvedPath: string, allowedRoots: string[]): boolean {
  const canonical = resolveSafePath(resolvedPath);
  return allowedRoots.some((root) => {
    const canonicalRoot = resolveSafePath(root);
    return isPathInside(canonical, canonicalRoot);
  });
}

const CATASTROPHIC_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  {
    pattern:
      /(?:^|[;&|\s])rm\s+[^;&|\n]*(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force|--force\s+--recursive)[^;&|\n]*(?:\s+(?:\/\*?|~\/?\*?|\$HOME(?:\/\*)?|\*)(?=\s|$|[;&|])|--no-preserve-root)/,
    label: "Destructive recursive rm targeting root, home, or wildcard",
  },
  {
    pattern: /\b(?:mkfs(?:\.[a-z0-9]+)?|newfs(?:_[a-z]+)?|fdisk|parted)\b/,
    label: "Filesystem formatting / partition table command",
  },
  {
    pattern: /\bdiskutil\s+(?:eraseDisk|eraseVolume|zeroDisk|randomDisk|partitionDisk|apfs\s+deleteContainer)\b/i,
    label: "Destructive diskutil erase/partition command",
  },
  {
    pattern: /\bdd\b[^\n]*\bof=\/dev\/(?:disk|rdisk|sd|nvme)/,
    label: "Raw block device overwrite via dd",
  },
  {
    pattern: />\s*\/dev\/(?:disk|rdisk|sd|nvme)/,
    label: "Raw block device redirection",
  },
  {
    pattern: /(?:^|[;&|\s])(?:shutdown|reboot|halt|poweroff)\b/,
    label: "System shutdown/reboot command",
  },
  {
    pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    label: "Fork bomb detected",
  },
  {
    pattern: /\bchmod\s+(?:-R\s+)?(?:777|000)\s+\/(?:\s|$)/,
    label: "Root filesystem permission wipe",
  },
];

const SENSITIVE_CMD_PATTERNS: RegExp[] = [
  /(?:^|[\s/'"`~])\.ssh(?:\/|\b)/i,
  /(?:^|[\s/'"`~])\.aws(?:\/|\b)/i,
  /(?:^|[\s/'"`~])\.gnupg(?:\/|\b)/i,
  /Library\/Keychains/i,
  /(?:^|[\s/'"`~])\.gemini(?:\/|\b)/i,
  /\.config\/gh(?:\/|\b)/i,
  /(?:^|[\s/'"`~])\.kube(?:\/|\b)/i,
  /(?:^|[\s/'"`~])\.netrc\b/i,
  /(?:^|[\s/'"`~])\.npmrc\b/i,
  /(?:^|[\s/'"`~])\.pypirc\b/i,
  /\/etc\/(?:shadow|sudoers)\b/i,
  /mac-remote-mcp\/data(?:\/|\b)/i,
  /\boauth-store\.json\b/i,
  /\badmin\.token\b/i,
  /\bcom\.mac-remote-mcp\.secrets\b/i,
  /\bsecurity\s+(?:find|dump|export)-(?:generic|internet)-password\b/i,
];

function splitShellArgs(command: string): string[] | null {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (quote !== null) return null;
  if (current.length > 0) args.push(current);
  return args;
}

const SAFE_READ_EXECUTABLES = new Set([
  "pwd",
  "ls",
  "whoami",
  "id",
  "uname",
  "sw_vers",
  "date",
  "uptime",
  "df",
  "du",
  "ps",
  "which",
  "echo",
  "cat",
  "head",
  "tail",
  "wc",
  "file",
  "stat",
  "hostname",
  "arch",
]);

const SAFE_GIT_SUBCOMMANDS = new Set(["status", "log", "diff", "branch", "show", "rev-parse"]);

export function classifyShellCommand(
  command: string,
  cwd: string,
  policy: PolicyConfig
): { tier: RiskTier; reason: string } {
  const trimmed = command.trim();
  if (!trimmed) {
    return { tier: "blocked", reason: "Empty command is not allowed" };
  }

  if (policy.blockCatastrophicCommands) {
    for (const { pattern, label } of CATASTROPHIC_PATTERNS) {
      if (pattern.test(trimmed)) {
        return { tier: "blocked", reason: `Blocked catastrophic command: ${label}` };
      }
    }
  }

  if (policy.protectSensitivePaths) {
    const activeDataDir = path.resolve(getDataDir());
    if (trimmed.includes(activeDataDir) || trimmed.includes(PROJECT_DATA_DIR)) {
      return {
        tier: "blocked",
        reason: "Command references protected server credential/config directory",
      };
    }
    for (const pat of SENSITIVE_CMD_PATTERNS) {
      if (pat.test(trimmed)) {
        return {
          tier: "blocked",
          reason: "Command references protected sensitive credential/keychain path",
        };
      }
    }
    const adminPorts = Array.from(new Set([3848, getActiveAdminPort()].filter((p) => p > 0)));
    const adminPortRe = new RegExp(
      `(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):(?:${adminPorts.join("|")})(?:\\b|/)`,
      "i"
    );
    if (adminPortRe.test(trimmed)) {
      return {
        tier: "blocked",
        reason: "Command targets protected local admin control plane",
      };
    }
    // Block broad recursive scans of home root (~, $HOME, /Users/<user>) that trigger macOS iCloud/Music/Pictures TCC prompts
    const homeDir = path.resolve(os.homedir());
    const escapedHome = homeDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const homeSweepRe = new RegExp(
      `(?:^|[;&|\\s])(?:find|fd|rg|grep\\s+-[^\\s]*[rR]|ls\\s+-[^\\s]*R|du)\\b[^;&|\\n]*(?:\\s(?:~|\\$HOME|"\\$HOME"|${escapedHome})(?:\\s|/\\s|$))`,
      "i"
    );
    if (homeSweepRe.test(trimmed)) {
      return {
        tier: "blocked",
        reason:
          "Blocked recursive scan of home root (~): search inside specific allowedRoots (e.g. ~/Desktop or ~/Documents) to avoid triggering macOS iCloud/Music/Pictures privacy prompts",
      };
    }
    if (/(?:~|\$HOME|\/Users\/[^/\s]+)\/(?:Pictures|Music|Movies|Library\/(?:Mobile Documents|Messages|Mail|Calendars|Contacts))\b/i.test(trimmed)) {
      return {
        tier: "blocked",
        reason: "Command references macOS privacy-protected personal media or iCloud directory",
      };
    }
  }

  const resolvedCwd = resolveSafePath(cwd);
  if (policy.protectSensitivePaths && isSensitivePath(resolvedCwd)) {
    return { tier: "blocked", reason: "Working directory is inside a protected sensitive path" };
  }

  // Only consider simple single commands (no chaining, piping, redirection, subshells, newlines)
  if (/[;&|`$><\n\r\\{}()]/.test(trimmed)) {
    return { tier: "elevated", reason: "Compound or shell-metacharacter command" };
  }

  const tokens = splitShellArgs(trimmed);
  if (!tokens || tokens.length === 0) {
    return { tier: "elevated", reason: "Unparseable shell command" };
  }

  const exe = path.basename(tokens[0]);
  const rest = tokens.slice(1);
  let isSafeCmd = false;

  if (SAFE_READ_EXECUTABLES.has(exe)) {
    isSafeCmd = true;
  } else if (
    (exe === "node" || exe === "npm" || exe === "python3" || exe === "git" || exe === "swiftc") &&
    rest.length === 1 &&
    (rest[0] === "-v" || rest[0] === "--version")
  ) {
    isSafeCmd = true;
  } else if (exe === "git" && rest.length >= 1 && SAFE_GIT_SUBCOMMANDS.has(rest[0])) {
    const hasDangerousFlag = rest.some(
      (a) =>
        a === "-c" ||
        a.startsWith("--exec") ||
        a.startsWith("--upload-pack") ||
        a.startsWith("--receive-pack") ||
        a.startsWith("--git-dir")
    );
    isSafeCmd = !hasDangerousFlag;
  } else if (exe === "brew" && rest.length >= 1 && (rest[0] === "list" || rest[0] === "info")) {
    isSafeCmd = true;
  }

  if (!isSafeCmd || !isPathInAllowedRoots(resolvedCwd, policy.allowedRoots)) {
    return { tier: "elevated", reason: "General shell command or outside allowedRoots" };
  }

  // Verify any path-like arguments stay within allowedRoots and away from sensitive paths
  for (const arg of rest) {
    if (arg.startsWith("-")) continue;
    if (arg.includes("/") || arg.startsWith("~") || arg === "..") {
      const resolvedArg = resolveSafePath(arg, resolvedCwd);
      if (policy.protectSensitivePaths && isSensitivePath(resolvedArg)) {
        return { tier: "blocked", reason: "Argument targets protected sensitive path" };
      }
      if (!isPathInAllowedRoots(resolvedArg, policy.allowedRoots)) {
        return { tier: "elevated", reason: "Command argument targets path outside allowedRoots" };
      }
    }
  }

  return { tier: "safe_write", reason: "Read-only safe command inside allowedRoots" };
}

export async function promptMacOSApproval(
  tool: string,
  summary: string,
  tier: RiskTier,
  timeoutSeconds: number
): Promise<{ approved: boolean; reason?: string }> {
  if (process.env.NODE_ENV === "test" && process.env.MCP_DIALOG_MOCK) {
    if (process.env.MCP_DIALOG_MOCK === "allow") {
      return { approved: true };
    }
    return { approved: false, reason: "Denied by test dialog mock" };
  }

  const truncatedSummary = summary.length > 500 ? summary.slice(0, 497) + "..." : summary;
  const message =
    `Gemini Remote MCP requests permission to execute:\n\n` +
    `Tool: ${tool} (${tier})\n` +
    `Action: ${truncatedSummary}\n\n` +
    `Click "Allow" to execute on this Mac, or "Deny" to block.`;

  const script = [
    "on run argv",
    "set msgText to item 1 of argv",
    "set timeoutVal to (item 2 of argv) as integer",
    'tell application "System Events"',
    "activate",
    'set res to display dialog msgText with title "Gemini Remote MCP Approval" buttons {"Deny", "Allow"} default button "Deny" cancel button "Deny" giving up after timeoutVal',
    "end tell",
    "if gave up of res then",
    'return "TIMEOUT"',
    "end if",
    "return button returned of res",
    "end run",
  ].join("\n");

  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/osascript",
      ["-e", script, message, String(timeoutSeconds)],
      { timeout: (timeoutSeconds + 5) * 1000 }
    );
    const answer = stdout.trim();
    if (answer === "Allow") {
      return { approved: true };
    }
    if (answer === "TIMEOUT") {
      return { approved: false, reason: "Approval dialog timed out" };
    }
    return { approved: false, reason: `User selected ${answer || "Deny"}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { approved: false, reason: `Approval denied or canceled (${msg})` };
  }
}

export async function authorizeToolCall(opts: {
  tool: string;
  summary: string;
  tier: RiskTier;
}): Promise<{
  allowed: boolean;
  decision: AuditDecision;
  reason?: string;
  policy: PolicyConfig;
}> {
  const policy = loadPolicy();

  if (policy.paused) {
    return {
      allowed: false,
      decision: "denied_paused",
      reason: "Server is PAUSED locally by the Mac owner. Resume in http://127.0.0.1:3848 or run `npm run mode -- resume`.",
      policy,
    };
  }

  const toolGroup = TOOL_GROUP_MAP[opts.tool];
  if (toolGroup && policy.disabledToolGroups?.includes(toolGroup)) {
    return {
      allowed: false,
      decision: "denied_blocked",
      reason: `工具分组「${TOOL_GROUP_LABELS[toolGroup]}」已在本地安全策略中禁用。`,
      policy,
    };
  }

  if (opts.tier === "blocked") {
    return {
      allowed: false,
      decision: "denied_blocked",
      reason: opts.summary || "Action blocked by hardcoded safety guardrails.",
      policy,
    };
  }

  const mode = policy.approvalMode;

  if (mode === "turbo") {
    return { allowed: true, decision: "allowed_auto", policy };
  }

  if (mode === "auto") {
    if (opts.tier === "read" || opts.tier === "screenshot" || opts.tier === "safe_write") {
      return { allowed: true, decision: "allowed_auto", policy };
    }
    const prompt = await promptMacOSApproval(
      opts.tool,
      opts.summary,
      opts.tier,
      policy.dialogTimeoutSeconds
    );
    return prompt.approved
      ? { allowed: true, decision: "allowed_user", policy }
      : { allowed: false, decision: "denied_user", reason: prompt.reason, policy };
  }

  // strict mode
  if (opts.tier === "read") {
    return { allowed: true, decision: "allowed_auto", policy };
  }

  const prompt = await promptMacOSApproval(
    opts.tool,
    opts.summary,
    opts.tier,
    policy.dialogTimeoutSeconds
  );
  return prompt.approved
    ? { allowed: true, decision: "allowed_user", policy }
    : { allowed: false, decision: "denied_user", reason: prompt.reason, policy };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    }
  }
  const nonCjk = text.length - cjk;
  return Math.max(1, Math.ceil(cjk * 0.72 + nonCjk * 0.26));
}

export function textResult(text: string, isError = false): ToolCallResponse {
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

export async function runAuthorizedTool(
  opts: {
    tool: string;
    summary: string;
    tier: RiskTier;
    blockReason?: string;
    context?: ToolContext;
  },
  executor: (policy: PolicyConfig) => Promise<ToolCallResponse>
): Promise<ToolCallResponse> {
  const started = Date.now();
  const auth = await authorizeToolCall({
    tool: opts.tool,
    summary: opts.tier === "blocked" && opts.blockReason ? opts.blockReason : opts.summary,
    tier: opts.tier,
  });

  if (!auth.allowed) {
    const errMsg = auth.reason || "Permission denied";
    appendAudit({
      id: crypto.randomUUID(),
      ts: new Date().toISOString(),
      tool: opts.tool,
      summary: opts.summary.slice(0, 300),
      tier: opts.tier,
      mode: auth.policy.approvalMode,
      decision: auth.decision,
      clientId: opts.context?.clientId,
      durationMs: Date.now() - started,
      ok: false,
      error: errMsg.slice(0, 300),
    });
    return textResult(`Denied (${auth.decision}): ${errMsg}`, true);
  }

  try {
    const result = await executor(auth.policy);
    const responseText = result.content
      .filter((c): c is { type: "text"; text: string } => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    const estTokens = estimateTokens(opts.summary + "\n" + responseText);
    appendAudit({
      id: crypto.randomUUID(),
      ts: new Date().toISOString(),
      tool: opts.tool,
      summary: opts.summary.slice(0, 300),
      tier: opts.tier,
      mode: auth.policy.approvalMode,
      decision: auth.decision,
      clientId: opts.context?.clientId,
      durationMs: Date.now() - started,
      estimatedTokens: estTokens,
      ok: !result.isError,
      ...(result.isError
        ? {
            error: responseText.slice(0, 300),
          }
        : {}),
    });
    return result;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    appendAudit({
      id: crypto.randomUUID(),
      ts: new Date().toISOString(),
      tool: opts.tool,
      summary: opts.summary.slice(0, 300),
      tier: opts.tier,
      mode: auth.policy.approvalMode,
      decision: auth.decision,
      clientId: opts.context?.clientId,
      durationMs: Date.now() - started,
      ok: false,
      error: errMsg.slice(0, 300),
    });
    return textResult(`Error executing ${opts.tool}: ${errMsg}`, true);
  }
}
