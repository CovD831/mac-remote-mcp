import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Atomically writes content to disk using a unique temp file in the same directory
 * followed by `renameSync`, preventing partial/corrupted reads across processes.
 */
export function atomicWriteFileSync(
  filePath: string,
  content: string | Buffer,
  mode = 0o600
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, { mode });
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // ignore chmod errors on special filesystems
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

/**
 * Atomically serializes and writes formatted JSON to disk with restrictive permissions.
 */
export function atomicWriteJsonSync(
  filePath: string,
  data: unknown,
  mode = 0o600
): void {
  atomicWriteFileSync(filePath, JSON.stringify(data, null, 2) + "\n", mode);
}

function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Serializes synchronous read-modify-write sequences using an exclusive `.lock` file
 * with automatic stale-lock recovery.
 */
export function withFileLockSync<T>(
  targetPath: string,
  fn: () => T,
  opts?: { timeoutMs?: number; staleMs?: number }
): T {
  const timeoutMs = opts?.timeoutMs ?? 3_000;
  const staleMs = opts?.staleMs ?? 15_000;
  const lockPath = `${targetPath}.lock`;
  const dir = path.dirname(lockPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const deadline = Date.now() + timeoutMs;
  let acquired = false;

  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try {
        const meta = `${process.pid}\n${Date.now()}\n`;
        fs.writeSync(fd, meta, null, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "EEXIST") {
        throw err;
      }
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          try {
            fs.unlinkSync(lockPath);
          } catch {
            // another worker already cleaned or replaced it
          }
          continue;
        }
      } catch (statErr) {
        if ((statErr as NodeJS.ErrnoException)?.code === "ENOENT") {
          continue;
        }
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for file lock: ${lockPath}`);
      }
      sleepSyncMs(15);
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore if already removed
    }
  }
}
