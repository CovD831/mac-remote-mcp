import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ensureDataDir, getDataDir } from "./config.js";
import { atomicWriteJsonSync, withFileLockSync } from "./file-lock.js";

export const KEYCHAIN_SERVICE = "com.mac-remote-mcp.secrets";
export const KEYCHAIN_CACHE_TTL_MS = 15_000;

const ACCOUNT_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

interface CacheEntry {
  value: string | null;
  cachedAt: number;
}

const keychainCache = new Map<string, CacheEntry>();

function validateAccount(account: string): string {
  const clean = account.trim();
  if (!ACCOUNT_RE.test(clean)) {
    throw new Error(`Invalid keychain account identifier: ${account}`);
  }
  return clean;
}

function cacheKey(account: string): string {
  return `${getDataDir()}::${account}`;
}

function useTestFileStore(): boolean {
  return process.env.NODE_ENV === "test" || process.platform !== "darwin";
}

function getTestSecretsPath(): string {
  return path.join(getDataDir(), ".test-secrets.json");
}

function readTestSecretsUnlocked(filePath: string): Record<string, string> {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function encodeValue(value: string): string {
  return `b64:${Buffer.from(value, "utf8").toString("base64")}`;
}

function decodeValue(raw: string): string {
  const trimmed = raw.replace(/\r?\n$/, "");
  if (trimmed.startsWith("b64:")) {
    return Buffer.from(trimmed.slice(4), "base64").toString("utf8");
  }
  return trimmed;
}

/**
 * Invalidates cached keychain reads in this process.
 * When `account` is omitted, clears all cached entries.
 */
export function invalidateSecretCache(account?: string): void {
  if (typeof account === "string" && account.trim()) {
    const cleanAccount = validateAccount(account);
    keychainCache.delete(cacheKey(cleanAccount));
    return;
  }
  keychainCache.clear();
}

/**
 * Stores a secret in macOS Login Keychain (or an isolated locked file store in tests).
 * Passing `-i` with stdin prevents the secret from appearing in process arguments.
 */
export function setSecret(account: string, value: string): void {
  const cleanAccount = validateAccount(account);
  if (!value) {
    deleteSecret(cleanAccount);
    return;
  }

  const key = cacheKey(cleanAccount);
  if (useTestFileStore()) {
    ensureDataDir();
    const secretFile = getTestSecretsPath();
    withFileLockSync(secretFile, () => {
      const secrets = readTestSecretsUnlocked(secretFile);
      secrets[cleanAccount] = value;
      atomicWriteJsonSync(secretFile, secrets, 0o600);
    });
    keychainCache.set(key, { value, cachedAt: Date.now() });
    return;
  }

  const encoded = encodeValue(value);
  const cmd = `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "${cleanAccount}" -w "${encoded}"\n`;
  execFileSync("/usr/bin/security", ["-i"], {
    input: cmd,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 5000,
  });
  keychainCache.set(key, { value, cachedAt: Date.now() });
}

/**
 * Reads a secret from macOS Login Keychain with a short TTL cache to balance
 * performance and cross-process consistency.
 */
export function getSecret(account: string): string {
  const cleanAccount = validateAccount(account);
  const key = cacheKey(cleanAccount);

  if (useTestFileStore()) {
    const secretFile = getTestSecretsPath();
    if (!fs.existsSync(secretFile)) return "";
    const secrets = readTestSecretsUnlocked(secretFile);
    return secrets[cleanAccount] || "";
  }

  const cached = keychainCache.get(key);
  if (cached && Date.now() - cached.cachedAt < KEYCHAIN_CACHE_TTL_MS) {
    return cached.value || "";
  }

  try {
    const raw = execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", cleanAccount, "-w"],
      {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 5000,
      }
    );
    const decoded = decodeValue(raw);
    keychainCache.set(key, { value: decoded, cachedAt: Date.now() });
    return decoded;
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 44) {
      keychainCache.set(key, { value: null, cachedAt: Date.now() });
    }
    return "";
  }
}

/**
 * Deletes a secret from macOS Login Keychain (no-op if not present).
 */
export function deleteSecret(account: string): void {
  const cleanAccount = validateAccount(account);
  const key = cacheKey(cleanAccount);

  if (useTestFileStore()) {
    const secretFile = getTestSecretsPath();
    if (fs.existsSync(secretFile)) {
      withFileLockSync(secretFile, () => {
        const secrets = readTestSecretsUnlocked(secretFile);
        delete secrets[cleanAccount];
        atomicWriteJsonSync(secretFile, secrets, 0o600);
      });
    }
    keychainCache.set(key, { value: null, cachedAt: Date.now() });
    return;
  }

  try {
    execFileSync(
      "/usr/bin/security",
      ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", cleanAccount],
      {
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 5000,
      }
    );
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status !== 44) {
      // Ignore missing-item (44); other errors shouldn't break cleanup flows
    }
  }
  keychainCache.set(key, { value: null, cachedAt: Date.now() });
}

/**
 * Clears in-memory cache and removes isolated test secrets file.
 */
export function clearSecretCacheForTests(): void {
  keychainCache.clear();
  if (useTestFileStore()) {
    try {
      const secretFile = getTestSecretsPath();
      if (fs.existsSync(secretFile)) {
        fs.unlinkSync(secretFile);
      }
    } catch {
      // ignore cleanup errors in tests
    }
  }
}
