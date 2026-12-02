import { execFileSync } from "node:child_process";
import { getDataDir } from "./config.js";

export const KEYCHAIN_SERVICE = "com.mac-remote-mcp.secrets";

const ACCOUNT_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

const testSecrets = new Map<string, string>();
const keychainCache = new Map<string, string | null>();

function validateAccount(account: string): string {
  const trimmed = account.trim();
  if (!ACCOUNT_RE.test(trimmed)) {
    throw new Error(`Invalid keychain account identifier: ${account}`);
  }
  return trimmed;
}

function cacheKey(account: string): string {
  return `${getDataDir()}::${account}`;
}

function useInMemoryStore(): boolean {
  return process.env.NODE_ENV === "test" || process.platform !== "darwin";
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
 * Stores a secret in macOS Login Keychain (or isolated in-memory store in tests).
 * Passing `-i` with stdin prevents the secret from appearing in process arguments.
 */
export function setSecret(account: string, value: string): void {
  const cleanAccount = validateAccount(account);
  if (!value) {
    deleteSecret(cleanAccount);
    return;
  }

  const key = cacheKey(cleanAccount);
  if (useInMemoryStore()) {
    testSecrets.set(key, value);
    return;
  }

  const encoded = encodeValue(value);
  const cmd = `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "${cleanAccount}" -w "${encoded}"\n`;
  execFileSync("/usr/bin/security", ["-i"], {
    input: cmd,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 5000,
  });
  keychainCache.set(key, value);
}

/**
 * Reads a secret from macOS Login Keychain with in-memory caching to avoid
 * spawning `/usr/bin/security` on every polling cycle.
 */
export function getSecret(account: string): string {
  const cleanAccount = validateAccount(account);
  const key = cacheKey(cleanAccount);

  if (useInMemoryStore()) {
    return testSecrets.get(key) || "";
  }

  if (keychainCache.has(key)) {
    return keychainCache.get(key) || "";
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
    keychainCache.set(key, decoded);
    return decoded;
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 44) {
      keychainCache.set(key, null);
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

  if (useInMemoryStore()) {
    testSecrets.delete(key);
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
  keychainCache.set(key, null);
}

/**
 * Clears in-memory test/cache secret state (used by unit/E2E tests).
 */
export function clearSecretCacheForTests(): void {
  testSecrets.clear();
  keychainCache.clear();
}
