import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { atomicWriteFileSync, atomicWriteJsonSync, withFileLockSync } from "./file-lock.js";
import { ApprovalMode, AuditEntry, PolicyConfig, ServerConfig, ToolGroup, TunnelConfig } from "./types.js";

const VALID_TOOL_GROUPS = new Set<ToolGroup>(["shell", "gui", "applescript", "file_write"]);

function normalizeToolGroups(raw: unknown): ToolGroup[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(raw.map((v) => String(v).trim()).filter((v): v is ToolGroup => VALID_TOOL_GROUPS.has(v as ToolGroup)))
  );
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, "..");
export const PROJECT_DATA_DIR = path.join(PROJECT_ROOT, "data");
export const HELPER_BINARY = path.join(PROJECT_ROOT, "bin", "mac-gui-helper");

export function getDataDir(): string {
  return process.env.MAC_REMOTE_MCP_DATA_DIR
    ? path.resolve(process.env.MAC_REMOTE_MCP_DATA_DIR)
    : PROJECT_DATA_DIR;
}

export function getConfigPath(): string {
  return path.join(getDataDir(), "config.json");
}

export function getPolicyPath(): string {
  return path.join(getDataDir(), "policy.json");
}

export function getAuditPath(): string {
  return path.join(getDataDir(), "audit.jsonl");
}

export function getOAuthStorePath(): string {
  return path.join(getDataDir(), "oauth-store.json");
}

export function getTunnelPath(): string {
  return path.join(getDataDir(), "tunnel.json");
}

export function getAdminTokenPath(): string {
  return path.join(getDataDir(), "admin.token");
}

let activeAdminPort = Number(process.env.ADMIN_PORT || 3848);

export function setActiveAdminPort(port: number): void {
  if (Number.isFinite(port) && port > 0) {
    activeAdminPort = Math.floor(port);
  }
}

export function getActiveAdminPort(): number {
  return activeAdminPort;
}

export function writeAdminToken(token: string): void {
  ensureDataDir();
  atomicWriteFileSync(getAdminTokenPath(), token.trim() + "\n", 0o600);
}

export function readAdminToken(): string {
  const tokenPath = getAdminTokenPath();
  if (!fs.existsSync(tokenPath)) return "";
  try {
    return fs.readFileSync(tokenPath, "utf8").trim();
  } catch {
    return "";
  }
}

export function removeAdminTokenIfMatch(token: string): void {
  const tokenPath = getAdminTokenPath();
  if (!fs.existsSync(tokenPath)) return;
  try {
    const current = fs.readFileSync(tokenPath, "utf8").trim();
    if (current === token.trim()) {
      fs.unlinkSync(tokenPath);
    }
  } catch {
    // ignore
  }
}

export function loadTunnelConfig(): TunnelConfig | null {
  const tunnelPath = getTunnelPath();
  if (!fs.existsSync(tunnelPath)) {
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(tunnelPath, "utf8")) as Partial<TunnelConfig>;
    const domain = typeof raw.domain === "string" ? raw.domain.trim() : "";
    if (!domain) return null;
    return {
      provider: typeof raw.provider === "string" && raw.provider.trim() ? raw.provider.trim() : "ngrok",
      domain,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveTunnelConfig(domain: string, provider = "ngrok"): TunnelConfig {
  const clean = domain
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/\.$/, "")
    .replace(/\s+/g, "");
  if (clean && !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(clean)) {
    throw new Error(`无效域名格式: '${domain}'`);
  }
  if (provider === "ngrok" && !clean) {
    throw new Error("请填写有效的 ngrok 固定域名（例如 xxx.ngrok-free.app）");
  }
  const payload: TunnelConfig = {
    provider,
    domain: clean,
    updatedAt: new Date().toISOString(),
  };
  writeJsonSecure(getTunnelPath(), payload);
  return payload;
}

export function ensureDataDir(): void {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } else {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // ignore chmod errors on special filesystems
    }
  }
}

function writeJsonSecure(filePath: string, data: unknown): void {
  ensureDataDir();
  atomicWriteJsonSync(filePath, data, 0o600);
}

function defaultAllowedRoots(): string[] {
  const home = os.homedir();
  const candidates = [
    path.join(home, "Documents"),
    path.join(home, "Desktop"),
    path.join(home, "Downloads"),
    os.tmpdir(),
  ];
  return Array.from(new Set(candidates));
}

export function loadOrInitConfig(): ServerConfig {
  ensureDataDir();
  const cfgPath = getConfigPath();
  if (fs.existsSync(cfgPath)) {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Partial<ServerConfig>;
    const normalized: ServerConfig = {
      mcpPort: Number(process.env.MCP_PORT || parsed.mcpPort || 3847),
      adminPort: Number(process.env.ADMIN_PORT || parsed.adminPort || 3848),
      ownerPassphrase: parsed.ownerPassphrase || crypto.randomBytes(12).toString("hex"),
      staticClientId: parsed.staticClientId || `gemini-static-${crypto.randomBytes(6).toString("hex")}`,
      staticClientSecret: parsed.staticClientSecret || crypto.randomBytes(24).toString("base64url"),
      createdAt: parsed.createdAt || new Date().toISOString(),
    };
    return normalized;
  }

  const created: ServerConfig = {
    mcpPort: Number(process.env.MCP_PORT || 3847),
    adminPort: Number(process.env.ADMIN_PORT || 3848),
    ownerPassphrase: crypto.randomBytes(12).toString("hex"),
    staticClientId: `gemini-static-${crypto.randomBytes(6).toString("hex")}`,
    staticClientSecret: crypto.randomBytes(24).toString("base64url"),
    createdAt: new Date().toISOString(),
  };
  writeJsonSecure(cfgPath, created);
  return created;
}

export function loadPolicy(): PolicyConfig {
  ensureDataDir();
  const policyPath = getPolicyPath();
  if (fs.existsSync(policyPath)) {
    const raw = JSON.parse(fs.readFileSync(policyPath, "utf8")) as Partial<PolicyConfig>;
    const mode: ApprovalMode =
      raw.approvalMode === "strict" || raw.approvalMode === "auto" || raw.approvalMode === "turbo"
        ? raw.approvalMode
        : "auto";
    return {
      approvalMode: mode,
      paused: Boolean(raw.paused),
      allowedRoots: Array.isArray(raw.allowedRoots) && raw.allowedRoots.length > 0
        ? raw.allowedRoots
        : defaultAllowedRoots(),
      protectSensitivePaths: raw.protectSensitivePaths ?? true,
      blockCatastrophicCommands: raw.blockCatastrophicCommands ?? true,
      dialogTimeoutSeconds:
        typeof raw.dialogTimeoutSeconds === "number" && raw.dialogTimeoutSeconds >= 10
          ? Math.min(300, Math.round(raw.dialogTimeoutSeconds))
          : 60,
      disabledToolGroups: normalizeToolGroups(raw.disabledToolGroups),
      tempMediaEnabled: raw.tempMediaEnabled ?? true,
      tempMediaTtlSeconds:
        typeof raw.tempMediaTtlSeconds === "number" && Number.isFinite(raw.tempMediaTtlSeconds)
          ? Math.max(30, Math.min(1800, Math.round(raw.tempMediaTtlSeconds)))
          : 180,
      tempMediaMaxItems:
        typeof raw.tempMediaMaxItems === "number" && Number.isFinite(raw.tempMediaMaxItems)
          ? Math.max(5, Math.min(100, Math.round(raw.tempMediaMaxItems)))
          : 20,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  }

  const initial: PolicyConfig = {
    approvalMode: "auto",
    paused: false,
    allowedRoots: defaultAllowedRoots(),
    protectSensitivePaths: true,
    blockCatastrophicCommands: true,
    dialogTimeoutSeconds: 60,
    disabledToolGroups: [],
    tempMediaEnabled: true,
    tempMediaTtlSeconds: 180,
    tempMediaMaxItems: 20,
    updatedAt: new Date().toISOString(),
  };
  writeJsonSecure(policyPath, initial);
  return initial;
}

export function updatePolicy(patch: Partial<Omit<PolicyConfig, "updatedAt">>): PolicyConfig {
  return withFileLockSync(getPolicyPath(), () => {
    const current = loadPolicy();
    const nextMode: ApprovalMode =
      patch.approvalMode === "strict" || patch.approvalMode === "auto" || patch.approvalMode === "turbo"
        ? patch.approvalMode
        : current.approvalMode;

    const nextRoots = Array.isArray(patch.allowedRoots)
      ? patch.allowedRoots.map((r) => r.trim()).filter(Boolean)
      : current.allowedRoots;

    const updated: PolicyConfig = {
      approvalMode: nextMode,
      paused: typeof patch.paused === "boolean" ? patch.paused : current.paused,
      allowedRoots: nextRoots.length > 0 ? nextRoots : current.allowedRoots,
      protectSensitivePaths:
        typeof patch.protectSensitivePaths === "boolean"
          ? patch.protectSensitivePaths
          : current.protectSensitivePaths,
      blockCatastrophicCommands:
        typeof patch.blockCatastrophicCommands === "boolean"
          ? patch.blockCatastrophicCommands
          : current.blockCatastrophicCommands,
      dialogTimeoutSeconds:
        typeof patch.dialogTimeoutSeconds === "number" && Number.isFinite(patch.dialogTimeoutSeconds)
          ? Math.max(10, Math.min(300, Math.round(patch.dialogTimeoutSeconds)))
          : current.dialogTimeoutSeconds,
      disabledToolGroups:
        patch.disabledToolGroups !== undefined
          ? normalizeToolGroups(patch.disabledToolGroups)
          : current.disabledToolGroups,
      tempMediaEnabled:
        typeof patch.tempMediaEnabled === "boolean"
          ? patch.tempMediaEnabled
          : current.tempMediaEnabled,
      tempMediaTtlSeconds:
        typeof patch.tempMediaTtlSeconds === "number" && Number.isFinite(patch.tempMediaTtlSeconds)
          ? Math.max(30, Math.min(1800, Math.round(patch.tempMediaTtlSeconds)))
          : current.tempMediaTtlSeconds,
      tempMediaMaxItems:
        typeof patch.tempMediaMaxItems === "number" && Number.isFinite(patch.tempMediaMaxItems)
          ? Math.max(5, Math.min(100, Math.round(patch.tempMediaMaxItems)))
          : current.tempMediaMaxItems,
      updatedAt: new Date().toISOString(),
    };
    writeJsonSecure(getPolicyPath(), updated);
    return updated;
  });
}

export function appendAudit(entry: AuditEntry): void {
  ensureDataDir();
  const line = JSON.stringify(entry) + "\n";
  fs.appendFileSync(getAuditPath(), line, { mode: 0o600 });
}

let auditCache: {
  path: string;
  mtimeMs: number;
  size: number;
  entries: AuditEntry[];
} | null = null;

export function readAudit(limit = 100): AuditEntry[] {
  const clampedLimit = Math.max(1, Math.min(500, limit));
  const auditPath = getAuditPath();
  if (!fs.existsSync(auditPath)) {
    auditCache = null;
    return [];
  }
  try {
    const stat = fs.statSync(auditPath);
    if (
      auditCache &&
      auditCache.path === auditPath &&
      auditCache.mtimeMs === stat.mtimeMs &&
      auditCache.size === stat.size
    ) {
      return auditCache.entries.slice(0, clampedLimit);
    }
    const raw = fs.readFileSync(auditPath, "utf8");
    const lines = raw.trim().split("\n").filter(Boolean);
    const sliced = lines.slice(-500);
    const entries: AuditEntry[] = [];
    for (let i = sliced.length - 1; i >= 0; i--) {
      try {
        entries.push(JSON.parse(sliced[i]) as AuditEntry);
      } catch {
        // skip malformed line
      }
    }
    auditCache = {
      path: auditPath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      entries,
    };
    return entries.slice(0, clampedLimit);
  } catch {
    return [];
  }
}
