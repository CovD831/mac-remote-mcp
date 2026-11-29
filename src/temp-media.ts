import crypto from "node:crypto";
import { loadPolicy, loadTunnelConfig } from "./config.js";

interface TempMediaEntry {
  token: string;
  buffer: Buffer;
  mimeType: string;
  createdAt: number;
  expiresAt: number;
}

const mediaCache = new Map<string, TempMediaEntry>();

function pruneExpired(now = Date.now()): void {
  for (const [key, entry] of mediaCache.entries()) {
    if (entry.expiresAt <= now) {
      mediaCache.delete(key);
    }
  }
}

export interface StoredTempMedia {
  token: string;
  url: string;
  expiresAt: string;
  ttlSeconds: number;
}

/**
 * Stores a compressed image in memory with a cryptographically random 192-bit token
 * and returns a short-lived HTTPS URL served directly through the user's own tunnel.
 */
export function storeTempMedia(buffer: Buffer, mimeType = "image/jpeg"): StoredTempMedia | null {
  const policy = loadPolicy();
  if (!policy.tempMediaEnabled) {
    return null;
  }
  const tunnel = loadTunnelConfig();
  if (!tunnel?.domain) {
    return null;
  }

  const now = Date.now();
  pruneExpired(now);

  const ttlSeconds = Math.max(30, Math.min(1800, Math.round(policy.tempMediaTtlSeconds || 180)));
  const maxItems = Math.max(5, Math.min(100, Math.round(policy.tempMediaMaxItems || 20)));

  // Evict oldest items if cache is at capacity
  while (mediaCache.size >= maxItems) {
    const oldestKey = mediaCache.keys().next().value;
    if (!oldestKey) break;
    mediaCache.delete(oldestKey);
  }

  const token = crypto.randomBytes(24).toString("hex");
  const expiresAtMs = now + ttlSeconds * 1000;
  mediaCache.set(token, {
    token,
    buffer,
    mimeType,
    createdAt: now,
    expiresAt: expiresAtMs,
  });

  const ext = mimeType === "image/png" ? "png" : "jpg";
  return {
    token,
    url: `https://${tunnel.domain}/temp-media/${token}.${ext}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
    ttlSeconds,
  };
}

export function getTempMedia(token: string): { buffer: Buffer; mimeType: string } | null {
  if (!/^[a-f0-9]{32,64}$/i.test(token)) {
    return null;
  }
  const entry = mediaCache.get(token);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    mediaCache.delete(token);
    return null;
  }
  return { buffer: entry.buffer, mimeType: entry.mimeType };
}

export function getTempMediaStats(): { activeCount: number } {
  pruneExpired();
  return { activeCount: mediaCache.size };
}
