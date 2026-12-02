import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ensureDataDir, getDataDir, loadPolicy } from "../config.js";
import { atomicWriteFileSync, atomicWriteJsonSync, withFileLockSync } from "../file-lock.js";
import {
  isPathInAllowedRoots,
  isSensitivePath,
  resolveSafePath,
  runAuthorizedTool,
  textResult,
} from "../security.js";
import { RiskTier } from "../types.js";

const execFileAsync = promisify(execFile);

export interface ProjectChatLink {
  id: string;
  title: string;
  url: string;
  addedAt: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  aliases: string[];
  path: string;
  updatedAt: string;
  lastSummary?: string;
  chats?: ProjectChatLink[];
}

const MAX_DOC_CHARS = 12_000;
const STATIC_RULE_CANDIDATES = ["AGENTS.md", "CLAUDE.md", ".cursorrules", "README.md"];
const REPO_HANDOFF_CANDIDATES = ["HANDOFF.md", "PROGRESS.md", ".mcp-handoff.md"];
const PROJECT_MARKERS = [".git", "package.json", "pyproject.toml", "Cargo.toml", "AGENTS.md", "CLAUDE.md", "README.md"];

function getProjectsIndexPath(): string {
  return path.join(getDataDir(), "projects.json");
}

function getHandoffsDir(): string {
  return path.join(getDataDir(), "handoffs");
}

function slugifyProjectId(nameOrPath: string): string {
  const base = path.basename(nameOrPath).toLowerCase();
  const slug = base.replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (slug) return slug.slice(0, 64);
  return crypto.createHash("sha256").update(nameOrPath).digest("hex").slice(0, 12);
}

function isParentOrChildPath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  if (ra === rb) return true;
  const pa = ra.endsWith(path.sep) ? ra : ra + path.sep;
  const pb = rb.endsWith(path.sep) ? rb : rb + path.sep;
  return rb.startsWith(pa) || ra.startsWith(pb);
}

function isSameProject(a: ProjectRecord, b: ProjectRecord): boolean {
  const pa = path.resolve(a.path);
  const pb = path.resolve(b.path);
  if (pa === pb || a.id === b.id) return true;
  const na = a.name.trim().toLowerCase();
  const nb = b.name.trim().toLowerCase();
  if (na && nb && na === nb) return true;
  return false;
}

function mergeProjectRecords(existing: ProjectRecord, incoming: ProjectRecord): ProjectRecord {
  const pExisting = path.resolve(existing.path);
  const pIncoming = path.resolve(incoming.path);
  // Prefer the shallower (parent/root) directory when one contains the other
  let canonicalPath = pIncoming;
  let extraAlias = "";
  if (isParentOrChildPath(pExisting, pIncoming) && pExisting !== pIncoming) {
    if (pExisting.length <= pIncoming.length) {
      canonicalPath = pExisting;
      extraAlias = path.basename(pIncoming);
    } else {
      canonicalPath = pIncoming;
      extraAlias = path.basename(pExisting);
    }
  } else if (pExisting === pIncoming) {
    canonicalPath = pExisting;
  }

  const newer =
    (incoming.updatedAt || "") >= (existing.updatedAt || "") ? incoming : existing;
  const older = newer === incoming ? existing : incoming;

  const mergedAliases = Array.from(
    new Set(
      [
        ...(existing.aliases || []),
        ...(incoming.aliases || []),
        ...(extraAlias ? [extraAlias] : []),
      ]
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );

  const chatMap = new Map<string, ProjectChatLink>();
  for (const c of [...(older.chats || []), ...(newer.chats || [])]) {
    if (c.url) chatMap.set(c.url, c);
  }

  return {
    id: slugifyProjectId(canonicalPath),
    name: newer.name || older.name,
    aliases: mergedAliases,
    path: canonicalPath,
    updatedAt: newer.updatedAt || older.updatedAt,
    lastSummary: newer.lastSummary || older.lastSummary,
    ...(chatMap.size > 0 ? { chats: Array.from(chatMap.values()) } : {}),
  };
}

function dedupeProjectList(records: ProjectRecord[]): { list: ProjectRecord[]; changed: boolean } {
  const result: ProjectRecord[] = [];
  let changed = false;
  for (const rec of records) {
    const idx = result.findIndex((existing) => isSameProject(existing, rec));
    if (idx >= 0) {
      result[idx] = mergeProjectRecords(result[idx], rec);
      changed = true;
    } else {
      result.push(rec);
    }
  }
  return { list: result, changed };
}

function loadProjectIndexUnlocked(): ProjectRecord[] {
  const p = getProjectsIndexPath();
  if (!fs.existsSync(p)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!Array.isArray(parsed)) return [];
    const { list, changed } = dedupeProjectList(parsed as ProjectRecord[]);
    if (changed) {
      saveProjectIndex(list);
    }
    return list;
  } catch {
    return [];
  }
}

function loadProjectIndex(): ProjectRecord[] {
  const p = getProjectsIndexPath();
  if (!fs.existsSync(p)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!Array.isArray(parsed)) return [];
    const { list, changed } = dedupeProjectList(parsed as ProjectRecord[]);
    if (changed) {
      withFileLockSync(p, () => {
        const latest = loadProjectIndexUnlocked();
        saveProjectIndex(latest);
      });
    }
    return list;
  } catch {
    return [];
  }
}

function saveProjectIndex(records: ProjectRecord[]): void {
  ensureDataDir();
  atomicWriteJsonSync(getProjectsIndexPath(), records, 0o600);
}

function upsertProjectRecord(record: ProjectRecord): void {
  withFileLockSync(getProjectsIndexPath(), () => {
    const list = loadProjectIndexUnlocked();
    const idx = list.findIndex((r) => isSameProject(r, record));
    if (idx >= 0) {
      list[idx] = mergeProjectRecords(list[idx], record);
    } else {
      list.unshift(record);
    }
    saveProjectIndex(list);
  });
}

function discoverProjectsInAllowedRoots(allowedRoots: string[]): Array<{ name: string; path: string; markers: string[] }> {
  const found: Array<{ name: string; path: string; markers: string[] }> = [];
  const seen = new Set<string>();

  const scanDir = (dir: string, depth: number) => {
    if (depth > 2 || seen.size >= 40) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (seen.has(full)) continue;
      const markers = PROJECT_MARKERS.filter((m) => fs.existsSync(path.join(full, m)));
      if (markers.length > 0) {
        seen.add(full);
        found.push({ name: entry.name, path: full, markers });
      } else if (depth < 2) {
        scanDir(full, depth + 1);
      }
    }
  };

  for (const root of allowedRoots) {
    const resolved = resolveSafePath(root);
    if (fs.existsSync(resolved) && !isSensitivePath(resolved)) {
      scanDir(resolved, 1);
    }
  }
  return found;
}

function readTruncatedText(filePath: string, maxChars = MAX_DOC_CHARS): string {
  const raw = fs.readFileSync(filePath, "utf8");
  if (raw.length <= maxChars) return raw;
  return raw.slice(0, maxChars) + `\n...[truncated at ${maxChars} chars]`;
}

async function getGitSnapshot(projectDir: string): Promise<Record<string, unknown> | null> {
  if (!fs.existsSync(path.join(projectDir, ".git"))) return null;
  try {
    const [branchRes, statusRes, logRes] = await Promise.allSettled([
      execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: projectDir, timeout: 3000 }),
      execFileAsync("git", ["status", "--short"], { cwd: projectDir, timeout: 3000 }),
      execFileAsync("git", ["log", "-n", "5", "--oneline"], { cwd: projectDir, timeout: 3000 }),
    ]);
    return {
      branch: branchRes.status === "fulfilled" ? branchRes.value.stdout.trim() : "",
      status:
        statusRes.status === "fulfilled"
          ? statusRes.value.stdout.trim().split("\n").filter(Boolean).slice(0, 30)
          : [],
      recentCommits:
        logRes.status === "fulfilled"
          ? logRes.value.stdout.trim().split("\n").filter(Boolean)
          : [],
    };
  } catch {
    return null;
  }
}

function matchProjectQuery(
  query: string,
  records: ProjectRecord[],
  discovered: Array<{ name: string; path: string; markers: string[] }>
): { record?: ProjectRecord; resolvedPath?: string } {
  const q = query.trim();
  const qLower = q.toLowerCase();

  // 1. Exact/alias match in registered project index
  for (const r of records) {
    if (
      r.id.toLowerCase() === qLower ||
      r.name.toLowerCase() === qLower ||
      r.path === q ||
      (r.aliases || []).some((a) => a.toLowerCase() === qLower)
    ) {
      return { record: r, resolvedPath: r.path };
    }
  }

  // 2. Substring match in registered project index
  for (const r of records) {
    if (
      r.name.toLowerCase().includes(qLower) ||
      r.id.toLowerCase().includes(qLower) ||
      (r.aliases || []).some((a) => a.toLowerCase().includes(qLower))
    ) {
      return { record: r, resolvedPath: r.path };
    }
  }

  // 3. Direct filesystem path
  if (q.startsWith("/") || q.startsWith("~") || q.includes("/")) {
    const resolved = resolveSafePath(q);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      const existing = records.find((r) => r.path === resolved);
      return { record: existing, resolvedPath: resolved };
    }
  }

  // 4. Match discovered projects in allowedRoots
  const disc =
    discovered.find((d) => d.name.toLowerCase() === qLower) ||
    discovered.find((d) => d.name.toLowerCase().includes(qLower));
  if (disc) {
    return { resolvedPath: disc.path };
  }

  return {};
}

export interface AdminWorkspaceItem extends ProjectRecord {
  rulesFile: string | null;
  hasHandoff: boolean;
  handoffContent: string | null;
  continuationPrompt: string;
}

export function listWorkspacesForAdmin(): AdminWorkspaceItem[] {
  const list = loadProjectIndex();
  return list.map((r) => {
    let rulesFile: string | null = null;
    for (const f of STATIC_RULE_CANDIDATES) {
      if (fs.existsSync(path.join(r.path, f))) {
        rulesFile = f;
        break;
      }
    }
    let handoffContent: string | null = null;
    for (const f of REPO_HANDOFF_CANDIDATES) {
      const full = path.join(r.path, f);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        handoffContent = readTruncatedText(full, 6000);
        break;
      }
    }
    if (!handoffContent) {
      const mcpHandoff = path.join(getHandoffsDir(), `${r.id}.md`);
      if (fs.existsSync(mcpHandoff)) {
        handoffContent = readTruncatedText(mcpHandoff, 6000);
      }
    }
    return {
      ...r,
      chats: r.chats || [],
      rulesFile,
      hasHandoff: Boolean(handoffContent),
      handoffContent,
      continuationPrompt: `请先通过 Local Bridge 调用 get_project_context("${r.name}") 读取项目规范、最新进度交接与 Git 状态，然后接着继续推进。`,
    };
  });
}

export function addWorkspaceFromAdmin(inputPath: string, name?: string, aliases?: string[]): AdminWorkspaceItem {
  const resolved = resolveSafePath(inputPath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`目录不存在: ${resolved}`);
  }
  const id = slugifyProjectId(resolved);
  const displayName = (name || "").trim() || path.basename(resolved);
  const nowIso = new Date().toISOString();
  upsertProjectRecord({
    id,
    name: displayName,
    aliases: Array.from(new Set([displayName, path.basename(resolved), ...(aliases || [])].filter(Boolean))),
    path: resolved,
    updatedAt: nowIso,
  });
  return listWorkspacesForAdmin().find((w) => w.path === resolved) || listWorkspacesForAdmin()[0];
}

export function removeWorkspaceFromAdmin(idOrPath: string): boolean {
  return withFileLockSync(getProjectsIndexPath(), () => {
    const list = loadProjectIndexUnlocked();
    const next = list.filter((r) => r.id !== idOrPath && r.path !== idOrPath);
    if (next.length === list.length) return false;
    saveProjectIndex(next);
    return true;
  });
}

export function addWorkspaceChatFromAdmin(projectId: string, title: string, url: string): ProjectChatLink {
  const cleanUrl = url.trim();
  const parsed = new URL(cleanUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("仅支持 http/https 对话链接");
  }
  return withFileLockSync(getProjectsIndexPath(), () => {
    const list = loadProjectIndexUnlocked();
    const idx = list.findIndex((r) => r.id === projectId);
    if (idx < 0) throw new Error("未找到对应工作区");
    const prevChats = list[idx].chats || [];
    const existing = prevChats.find((c) => c.url === cleanUrl);
    if (existing) {
      return existing;
    }
    const item: ProjectChatLink = {
      id: crypto.randomBytes(4).toString("hex"),
      title: title.trim() || "Gemini 对话",
      url: cleanUrl,
      addedAt: new Date().toISOString(),
    };
    list[idx] = {
      ...list[idx],
      chats: [item, ...prevChats],
      updatedAt: new Date().toISOString(),
    };
    saveProjectIndex(list);
    return item;
  });
}

export function removeWorkspaceChatFromAdmin(projectId: string, chatId: string): boolean {
  return withFileLockSync(getProjectsIndexPath(), () => {
    const list = loadProjectIndexUnlocked();
    const idx = list.findIndex((r) => r.id === projectId);
    if (idx < 0) return false;
    const prev = list[idx].chats || [];
    const next = prev.filter((c) => c.id !== chatId);
    if (next.length === prev.length) return false;
    list[idx] = { ...list[idx], chats: next };
    saveProjectIndex(list);
    return true;
  });
}

export function registerProjectTools(server: McpServer): void {
  server.registerTool(
    "get_project_context",
    {
      title: "Get Project Context & Handoff",
      description:
        "List local projects or load a project's full continuation context in one call: auto-detects existing AGENTS.md / CLAUDE.md / README.md (read-only), loads latest cross-session handoff progress (reusing repo HANDOFF.md/PROGRESS.md or MCP-managed handoff), and captures live git status & recent commits (获取本地项目列表，或一键载入项目的规范文档、跨会话进度交接与最新Git状态).",
      inputSchema: {
        project: z
          .string()
          .optional()
          .describe("Project name, alias (e.g. '南信建模', 'mac-remote-mcp'), or local path. Omit to list all projects."),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ project }, extra) => {
      const policy = loadPolicy();
      const query = (project || "").trim();
      const records = loadProjectIndex();
      const discovered = discoverProjectsInAllowedRoots(policy.allowedRoots);
      const matched = query ? matchProjectQuery(query, records, discovered) : {};

      let precheckTier: RiskTier = "read";
      let precheckBlockReason: string | undefined;
      if (matched.resolvedPath) {
        if (policy.protectSensitivePaths && isSensitivePath(matched.resolvedPath)) {
          precheckTier = "blocked";
          precheckBlockReason = `Access to protected sensitive path is blocked: ${matched.resolvedPath}`;
        } else if (!matched.record && !isPathInAllowedRoots(matched.resolvedPath, policy.allowedRoots)) {
          precheckTier = "blocked";
          precheckBlockReason = `Access outside allowedRoots is blocked: ${matched.resolvedPath}. Add this directory to allowedRoots in Mac Remote MCP local settings.`;
        }
      }

      return runAuthorizedTool(
        {
          tool: "get_project_context",
          summary: query ? `Load project context for '${query}'` : "List local projects & handoffs",
          tier: precheckTier,
          blockReason: precheckBlockReason,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (!query) {
            const registeredPaths = new Set(records.map((r) => r.path));
            const unregistered = discovered.filter((d) => !registeredPaths.has(d.path));
            return textResult(
              JSON.stringify(
                {
                  registeredProjects: records,
                  discoveredProjects: unregistered,
                  tip: "Pass `project` (name, alias, or path) to load AGENTS.md/CLAUDE.md, latest handoff progress, and live git snapshot.",
                },
                null,
                2
              )
            );
          }

          if (!matched.resolvedPath) {
            return textResult(
              JSON.stringify(
                {
                  found: false,
                  query,
                  registeredProjects: records.map((r) => ({ id: r.id, name: r.name, aliases: r.aliases, path: r.path })),
                  discoveredProjects: discovered.map((d) => ({ name: d.name, path: d.path })),
                },
                null,
                2
              ),
              true
            );
          }

          const projectDir = matched.resolvedPath;
          if (!fs.existsSync(projectDir)) {
            return textResult(`Project directory not found: ${projectDir}`, true);
          }

          const projId = matched.record?.id || slugifyProjectId(projectDir);
          const projName = matched.record?.name || path.basename(projectDir);

          // 1. Static repo guidelines (compatibility-first, read-only)
          const guidelines: Array<{ file: string; path: string; content: string }> = [];
          for (const fname of STATIC_RULE_CANDIDATES) {
            const full = path.join(projectDir, fname);
            if (fs.existsSync(full) && fs.statSync(full).isFile()) {
              guidelines.push({
                file: fname,
                path: full,
                content: readTruncatedText(full, fname === "README.md" ? 6000 : MAX_DOC_CHARS),
              });
              // If AGENTS.md or CLAUDE.md exists, don't also dump a huge README unless needed
              if (fname === "AGENTS.md" || fname === "CLAUDE.md") break;
            }
          }

          // 2. Dynamic handoff progress (reuse repo HANDOFF.md/PROGRESS.md if present, else MCP-managed)
          let handoffSource: "repo" | "mcp_managed" | "none" = "none";
          let handoffPath = "";
          let handoffContent = "";

          for (const fname of REPO_HANDOFF_CANDIDATES) {
            const full = path.join(projectDir, fname);
            if (fs.existsSync(full) && fs.statSync(full).isFile()) {
              handoffSource = "repo";
              handoffPath = full;
              handoffContent = readTruncatedText(full);
              break;
            }
          }

          if (handoffSource === "none") {
            const mcpHandoff = path.join(getHandoffsDir(), `${projId}.md`);
            if (fs.existsSync(mcpHandoff)) {
              handoffSource = "mcp_managed";
              handoffPath = mcpHandoff;
              handoffContent = readTruncatedText(mcpHandoff);
            }
          }

          // 3. Live git snapshot
          const git = await getGitSnapshot(projectDir);

          return textResult(
            JSON.stringify(
              {
                found: true,
                project: {
                  id: projId,
                  name: projName,
                  aliases: matched.record?.aliases || [],
                  path: projectDir,
                },
                staticGuidelines: guidelines,
                handoff: {
                  source: handoffSource,
                  path: handoffPath || null,
                  content: handoffContent || null,
                },
                git,
              },
              null,
              2
            )
          );
        }
      );
    }
  );

  server.registerTool(
    "save_project_handoff",
    {
      title: "Save Project Handoff Progress",
      description:
        "Persist concise cross-session project progress (current status, key files, decisions/pitfalls, next steps) and register project aliases so a new chat session can resume immediately. Never modifies AGENTS.md/CLAUDE.md; reuses existing repo HANDOFF.md/PROGRESS.md if present, otherwise stores cleanly inside MCP data/handoffs without dirtying git status (保存项目阶段进度与下一步交接，供新会话无缝接续).",
      inputSchema: {
        project: z.string().min(1).describe("Project name, alias, or path"),
        path: z.string().optional().describe("Explicit local project directory path (supports ~)"),
        aliases: z.array(z.string()).optional().describe("Optional short aliases (e.g. ['南信建模', 'nuist'])"),
        currentStatus: z.string().min(1).describe("Concise summary of what is completed and current state"),
        keyFiles: z.array(z.string()).optional().describe("Important file paths or latest outputs"),
        decisionsAndPitfalls: z.array(z.string()).optional().describe("Verified constraints, pitfalls, or key decisions"),
        nextSteps: z.array(z.string()).optional().describe("Concrete next actions for the next session"),
        notes: z.string().optional().describe("Optional extra notes"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ project, path: explicitPath, aliases, currentStatus, keyFiles, decisionsAndPitfalls, nextSteps, notes }, extra) => {
      const policy = loadPolicy();
      const records = loadProjectIndex();
      const discovered = discoverProjectsInAllowedRoots(policy.allowedRoots);

      let projectDir = "";
      let existingRecord: ProjectRecord | undefined;
      if (explicitPath) {
        projectDir = resolveSafePath(explicitPath);
        existingRecord = records.find((r) => r.path === projectDir);
      } else {
        const matched = matchProjectQuery(project, records, discovered);
        existingRecord = matched.record;
        projectDir = matched.resolvedPath || "";
      }

      if (!projectDir) {
        return textResult(
          `Could not resolve local directory for project '${project}'. Pass \`path\` explicitly once to register it.`,
          true
        );
      }

      const sensitive = policy.protectSensitivePaths && isSensitivePath(projectDir);
      const tier: RiskTier = sensitive ? "blocked" : "safe_write";

      return runAuthorizedTool(
        {
          tool: "save_project_handoff",
          summary: `Save handoff progress for '${project}' (${projectDir})`,
          tier,
          blockReason: sensitive ? `Access to protected sensitive path is blocked: ${projectDir}` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (!fs.existsSync(projectDir)) {
            return textResult(`Project directory not found: ${projectDir}`, true);
          }

          const projId = existingRecord?.id || slugifyProjectId(projectDir);
          const projName = existingRecord?.name || (project.includes("/") ? path.basename(projectDir) : project);
          const nowIso = new Date().toISOString();

          const lines: string[] = [
            `# Project Handoff — ${projName}`,
            ``,
            `- **Path**: \`${projectDir}\``,
            `- **Updated**: ${nowIso}`,
            ``,
            `## Current Status`,
            currentStatus.trim(),
          ];

          if (keyFiles && keyFiles.length > 0) {
            lines.push(``, `## Key Files & Outputs`, ...keyFiles.map((f) => `- \`${f}\``));
          }
          if (decisionsAndPitfalls && decisionsAndPitfalls.length > 0) {
            lines.push(``, `## Decisions & Pitfalls`, ...decisionsAndPitfalls.map((d) => `- ${d}`));
          }
          if (nextSteps && nextSteps.length > 0) {
            lines.push(``, `## Next Steps`, ...nextSteps.map((s) => `- [ ] ${s}`));
          }
          if (notes && notes.trim()) {
            lines.push(``, `## Notes`, notes.trim());
          }
          lines.push(``);
          const markdown = lines.join("\n");

          // Reuse existing repo HANDOFF.md / PROGRESS.md if present; otherwise write to MCP-managed data/handoffs/
          let targetFile = "";
          let targetSource: "repo" | "mcp_managed" = "mcp_managed";
          for (const fname of REPO_HANDOFF_CANDIDATES) {
            const candidate = path.join(projectDir, fname);
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              targetFile = candidate;
              targetSource = "repo";
              break;
            }
          }

          if (!targetFile) {
            ensureDataDir();
            const dir = getHandoffsDir();
            fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
            targetFile = path.join(dir, `${projId}.md`);
          }

          atomicWriteFileSync(targetFile, markdown, 0o600);

          const aliasSet = Array.from(
            new Set([
              ...(aliases || []),
              ...(project.includes("/") ? [] : [project]),
              path.basename(projectDir),
            ])
          );
          upsertProjectRecord({
            id: projId,
            name: projName,
            aliases: aliasSet,
            path: projectDir,
            updatedAt: nowIso,
            lastSummary: currentStatus.trim().slice(0, 160),
          });

          return textResult(
            JSON.stringify(
              {
                ok: true,
                projectId: projId,
                projectName: projName,
                path: projectDir,
                handoffSource: targetSource,
                handoffFile: targetFile,
                updatedAt: nowIso,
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
