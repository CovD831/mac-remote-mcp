import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDataDir, PROJECT_ROOT } from "./config.js";
import { atomicWriteFileSync } from "./file-lock.js";
import { isPathInside } from "./security.js";

export const COMPANION_PLUGIN_NAME = "mac-remote-companion";

export interface CompanionPluginStatus {
  pluginName: string;
  pluginsDir: string;
  installDir: string;
  installed: boolean;
  upToDate: boolean;
  entryPath: string;
  entryExists: boolean;
  nodePath: string;
  lastError?: string;
}

export function getAntigravityPluginsDir(): string {
  const override = (process.env.ANTIGRAVITY_PLUGINS_DIR || "").trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), ".gemini", "config", "plugins");
}

export function getCompanionPluginInstallDir(pluginsDir?: string): string {
  return path.join(pluginsDir ? path.resolve(pluginsDir) : getAntigravityPluginsDir(), COMPANION_PLUGIN_NAME);
}

function getSourceBundleDir(): string {
  return path.join(PROJECT_ROOT, "plugin");
}

function getCompanionEntryPath(): string {
  return path.join(PROJECT_ROOT, "dist", "companion-mcp.js");
}

function resolveNodeExecutable(): string {
  const candidates = [
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    process.execPath,
  ];
  for (const c of candidates) {
    if (c && path.basename(c).startsWith("node") && fs.existsSync(c)) {
      return c;
    }
  }
  return process.execPath;
}

function buildGeneratedMcpConfig(nodePath: string, entryPath: string): string {
  const eagerTools = {
    external_models_status: { eager: true },
    external_ask: { eager: true },
    external_worker_run: { eager: true },
    external_worker_status: { eager: true },
    external_worker_cancel: { eager: true },
    web_delegate_submit: { eager: true },
    web_delegate_status: { eager: true },
    web_delegate_result: { eager: true },
    web_delegate_quick_claim: { eager: true },
  };
  const cfg = {
    mcpServers: {
      [COMPANION_PLUGIN_NAME]: {
        command: nodePath,
        args: [entryPath],
        env: {
          MAC_REMOTE_MCP_DATA_DIR: getDataDir(),
        },
        tools: eagerTools,
      },
    },
  };
  return JSON.stringify(cfg, null, 2) + "\n";
}

function buildExpectedPluginFiles(): Array<{ relPath: string; content: string }> {
  const srcDir = getSourceBundleDir();
  const pluginJsonPath = path.join(srcDir, "plugin.json");
  const agentsMdPath = path.join(srcDir, "rules", "AGENTS.md");
  const skillMdPath = path.join(srcDir, "skills", COMPANION_PLUGIN_NAME, "SKILL.md");

  const nodePath = resolveNodeExecutable();
  const entryPath = getCompanionEntryPath();

  return [
    {
      relPath: "plugin.json",
      content: fs.readFileSync(pluginJsonPath, "utf8"),
    },
    {
      relPath: "mcp_config.json",
      content: buildGeneratedMcpConfig(nodePath, entryPath),
    },
    {
      relPath: path.join("rules", "AGENTS.md"),
      content: fs.readFileSync(agentsMdPath, "utf8"),
    },
    {
      relPath: path.join("skills", COMPANION_PLUGIN_NAME, "SKILL.md"),
      content: fs.readFileSync(skillMdPath, "utf8"),
    },
  ];
}

const PLUGIN_STATUS_CACHE_TTL_MS = 5_000;
let pluginStatusCache: {
  key: string;
  cachedAt: number;
  value: CompanionPluginStatus;
} | null = null;

export function invalidateCompanionPluginStatusCache(): void {
  pluginStatusCache = null;
}

export function getCompanionPluginStatus(): CompanionPluginStatus {
  const pluginsDir = getAntigravityPluginsDir();
  const dataDir = getDataDir();
  const cacheKey = `${pluginsDir}::${dataDir}`;
  if (
    process.env.NODE_ENV !== "test" &&
    pluginStatusCache &&
    pluginStatusCache.key === cacheKey &&
    Date.now() - pluginStatusCache.cachedAt < PLUGIN_STATUS_CACHE_TTL_MS
  ) {
    return { ...pluginStatusCache.value };
  }

  const installDir = getCompanionPluginInstallDir(pluginsDir);
  const entryPath = getCompanionEntryPath();
  const entryExists = fs.existsSync(entryPath);
  const nodePath = resolveNodeExecutable();

  let expected: Array<{ relPath: string; content: string }> = [];
  let sourceError: string | undefined;
  try {
    expected = buildExpectedPluginFiles();
  } catch (err) {
    sourceError = err instanceof Error ? err.message : String(err);
  }

  const pluginJsonTarget = path.join(installDir, "plugin.json");
  const mcpConfigTarget = path.join(installDir, "mcp_config.json");
  const installed = fs.existsSync(pluginJsonTarget) && fs.existsSync(mcpConfigTarget);

  let upToDate = installed && expected.length > 0 && !sourceError;
  if (upToDate) {
    for (const file of expected) {
      const targetPath = path.join(installDir, file.relPath);
      if (!fs.existsSync(targetPath)) {
        upToDate = false;
        break;
      }
      try {
        const current = fs.readFileSync(targetPath, "utf8");
        if (current !== file.content) {
          upToDate = false;
          break;
        }
      } catch {
        upToDate = false;
        break;
      }
    }
  }

  const status: CompanionPluginStatus = {
    pluginName: COMPANION_PLUGIN_NAME,
    pluginsDir,
    installDir,
    installed,
    upToDate,
    entryPath,
    entryExists,
    nodePath,
    ...(sourceError ? { lastError: sourceError } : {}),
  };
  if (process.env.NODE_ENV !== "test") {
    pluginStatusCache = {
      key: cacheKey,
      cachedAt: Date.now(),
      value: status,
    };
  }
  return { ...status };
}

export function installCompanionPlugin(): { ok: boolean; error?: string; plugin: CompanionPluginStatus } {
  invalidateCompanionPluginStatusCache();
  const pluginsDir = getAntigravityPluginsDir();
  const installDir = getCompanionPluginInstallDir(pluginsDir);
  if (!isPathInside(installDir, pluginsDir) || path.basename(installDir) !== COMPANION_PLUGIN_NAME) {
    return {
      ok: false,
      error: "Invalid companion plugin target directory",
      plugin: getCompanionPluginStatus(),
    };
  }

  try {
    const files = buildExpectedPluginFiles();
    fs.mkdirSync(installDir, { recursive: true });
    for (const file of files) {
      const destPath = path.join(installDir, file.relPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      atomicWriteFileSync(destPath, file.content, 0o644);
    }
    invalidateCompanionPluginStatusCache();
    const status = getCompanionPluginStatus();
    return { ok: true, plugin: status };
  } catch (err) {
    invalidateCompanionPluginStatusCache();
    const status = getCompanionPluginStatus();
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: message,
      plugin: { ...status, lastError: message },
    };
  }
}

export function uninstallCompanionPlugin(): { ok: boolean; error?: string; plugin: CompanionPluginStatus } {
  invalidateCompanionPluginStatusCache();
  const pluginsDir = getAntigravityPluginsDir();
  const installDir = getCompanionPluginInstallDir(pluginsDir);
  if (!isPathInside(installDir, pluginsDir) || path.basename(installDir) !== COMPANION_PLUGIN_NAME) {
    return {
      ok: false,
      error: "Refusing to delete unexpected path outside plugins directory",
      plugin: getCompanionPluginStatus(),
    };
  }

  try {
    if (fs.existsSync(installDir)) {
      fs.rmSync(installDir, { recursive: true, force: true });
    }
    invalidateCompanionPluginStatusCache();
    return { ok: true, plugin: getCompanionPluginStatus() };
  } catch (err) {
    invalidateCompanionPluginStatusCache();
    const status = getCompanionPluginStatus();
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: message,
      plugin: { ...status, lastError: message },
    };
  }
}

function isMainEntry(): boolean {
  try {
    const argv1 = process.argv[1];
    if (!argv1) return false;
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(argv1));
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--status")) {
    console.log(JSON.stringify(getCompanionPluginStatus(), null, 2));
    process.exit(0);
  }
  if (args.has("--uninstall")) {
    const res = uninstallCompanionPlugin();
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }
  const res = installCompanionPlugin();
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
