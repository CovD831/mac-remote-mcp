import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadPolicy } from "../config.js";
import { storeTempMedia } from "../temp-media.js";
import { runHelper } from "./macos.js";

const execFileAsync = promisify(execFile);
import {
  isPathInAllowedRoots,
  isSensitivePath,
  resolveSafePath,
  runAuthorizedTool,
  textResult,
} from "../security.js";
import { RiskTier } from "../types.js";

const MAX_READ_BYTES = 64 * 1024;
const MAX_READ_LINES = 400;

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(escaped, "i");
}

export function registerFilesystemTools(server: McpServer): void {
  server.registerTool(
    "list_directory",
    {
      title: "List Directory",
      description: "List files and folders inside a local macOS directory (查看本机 Mac 目录与文件列表).",
      inputSchema: {
        path: z.string().default("~").describe("Directory path (supports ~)"),
        includeHidden: z.boolean().optional().default(false).describe("Include dot-files"),
        maxEntries: z.number().int().min(1).max(500).optional().default(100),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path: inputPath, includeHidden, maxEntries }, extra) => {
      const policy = loadPolicy();
      const target = resolveSafePath(inputPath);
      const blocked = policy.protectSensitivePaths && isSensitivePath(target);
      const tier: RiskTier = blocked ? "blocked" : "read";

      return runAuthorizedTool(
        {
          tool: "list_directory",
          summary: `List directory ${target}`,
          tier,
          blockReason: blocked ? `Access to protected sensitive path is blocked: ${target}` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (!fs.existsSync(target)) {
            return textResult(`Directory not found: ${target}`, true);
          }
          const stat = fs.statSync(target);
          if (!stat.isDirectory()) {
            return textResult(`Path is not a directory: ${target}`, true);
          }
          const entries = fs.readdirSync(target, { withFileTypes: true });
          const filtered = entries.filter((e) => includeHidden || !e.name.startsWith("."));
          filtered.sort((a, b) => {
            if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
            return a.name.localeCompare(b.name);
          });

          const sliced = filtered.slice(0, maxEntries);
          const lines = sliced.map((entry) => {
            const full = path.join(target, entry.name);
            let sizeStr = "";
            try {
              const s = fs.lstatSync(full);
              if (s.isSymbolicLink()) return `[LINK] ${entry.name}`;
              if (s.isDirectory()) return `[DIR]  ${entry.name}/`;
              sizeStr = `${s.size} B`;
            } catch {
              sizeStr = "?";
            }
            return `[FILE] ${entry.name} (${sizeStr})`;
          });

          const header = `Directory: ${target} (showing ${sliced.length} of ${filtered.length} entries)`;
          return textResult([header, ...lines].join("\n"));
        }
      );
    }
  );

  server.registerTool(
    "read_file",
    {
      title: "Read File",
      description:
        "Read UTF-8 text content from a local macOS file with line numbers (读取本机 Mac 代码与文本文件，capped at 400 lines / 64KB per call).",
      inputSchema: {
        path: z.string().describe("File path to read (supports ~)"),
        startLine: z.number().int().min(1).optional().default(1),
        endLine: z.number().int().min(1).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path: inputPath, startLine, endLine }, extra) => {
      const policy = loadPolicy();
      const target = resolveSafePath(inputPath);
      const blocked = policy.protectSensitivePaths && isSensitivePath(target);
      const tier: RiskTier = blocked ? "blocked" : "read";

      return runAuthorizedTool(
        {
          tool: "read_file",
          summary: `Read file ${target}`,
          tier,
          blockReason: blocked ? `Access to protected sensitive path is blocked: ${target}` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (!fs.existsSync(target)) {
            return textResult(`File not found: ${target}`, true);
          }
          const stat = fs.statSync(target);
          if (!stat.isFile()) {
            return textResult(`Path is not a regular file: ${target}`, true);
          }

          const fd = fs.openSync(target, "r");
          try {
            const sample = Buffer.alloc(Math.min(4096, stat.size));
            fs.readSync(fd, sample, 0, sample.length, 0);
            if (sample.includes(0)) {
              return textResult(
                `Binary file detected (${stat.size} bytes) at ${target}; cannot display as text.`,
                true
              );
            }
          } finally {
            fs.closeSync(fd);
          }

          const raw = fs.readFileSync(target, "utf8");
          const lines = raw.split(/\r?\n/);
          const from = Math.max(1, startLine);
          const to = Math.min(lines.length, endLine ?? from + MAX_READ_LINES - 1, from + MAX_READ_LINES - 1);
          const out: string[] = [];
          let byteCount = 0;
          let truncated = false;

          for (let i = from; i <= to; i++) {
            const formatted = `${i}: ${lines[i - 1]}`;
            const len = Buffer.byteLength(formatted, "utf8") + 1;
            if (byteCount + len > MAX_READ_BYTES && out.length > 0) {
              truncated = true;
              break;
            }
            out.push(formatted);
            byteCount += len;
          }

          const meta = `File: ${target} (lines ${from}-${from + out.length - 1} of ${lines.length}${
            truncated || to < lines.length ? ", truncated" : ""
          })`;
          return textResult([meta, ...out].join("\n"));
        }
      );
    }
  );

  server.registerTool(
    "search_files",
    {
      title: "Search Files",
      description: "Search files by filename glob/substring and optional text regex inside a directory.",
      inputSchema: {
        rootPath: z.string().default("~/Documents").describe("Root directory to search"),
        pattern: z.string().default("*").describe("Filename glob or substring (e.g. *.ts or report)"),
        contentRegex: z.string().optional().describe("Optional regex to search inside text files"),
        maxResults: z.number().int().min(1).max(200).optional().default(50),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ rootPath, pattern, contentRegex, maxResults }, extra) => {
      const policy = loadPolicy();
      const target = resolveSafePath(rootPath);
      const blocked = policy.protectSensitivePaths && isSensitivePath(target);
      const tier: RiskTier = blocked ? "blocked" : "read";

      return runAuthorizedTool(
        {
          tool: "search_files",
          summary: `Search files in ${target} matching ${pattern}`,
          tier,
          blockReason: blocked ? `Access to protected sensitive path is blocked: ${target}` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async (activePolicy) => {
          if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
            return textResult(`Directory not found: ${target}`, true);
          }

          const nameRe = pattern === "*" ? null : globToRegex(pattern);
          const bodyRe = contentRegex ? new RegExp(contentRegex, "i") : null;
          const results: string[] = [];
          const skipDirs = new Set(["node_modules", ".git", ".next", "dist", "build", ".Trash"]);

          const walk = (dir: string, depth: number) => {
            if (depth > 8 || results.length >= maxResults) return;
            if (activePolicy.protectSensitivePaths && isSensitivePath(dir)) return;

            let entries: fs.Dirent[];
            try {
              entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
              return;
            }

            for (const entry of entries) {
              if (results.length >= maxResults) break;
              if (entry.name.startsWith(".")) continue;
              const full = path.join(dir, entry.name);
              if (activePolicy.protectSensitivePaths && isSensitivePath(full)) continue;

              if (entry.isDirectory()) {
                if (!skipDirs.has(entry.name)) {
                  walk(full, depth + 1);
                }
                continue;
              }

              if (!entry.isFile()) continue;
              if (nameRe && !nameRe.test(entry.name)) continue;

              if (bodyRe) {
                try {
                  const s = fs.statSync(full);
                  if (s.size > 512 * 1024) continue;
                  const text = fs.readFileSync(full, "utf8");
                  const lines = text.split(/\r?\n/);
                  const matchIdx = lines.findIndex((l) => bodyRe.test(l));
                  if (matchIdx >= 0) {
                    results.push(`${full}:${matchIdx + 1}: ${lines[matchIdx].trim().slice(0, 140)}`);
                  }
                } catch {
                  // ignore unreadable
                }
              } else {
                results.push(full);
              }
            }
          };

          walk(target, 0);
          if (results.length === 0) {
            return textResult(`No matches found under ${target}`);
          }
          return textResult(`Found ${results.length} match(es):\n` + results.join("\n"));
        }
      );
    }
  );

  server.registerTool(
    "write_file",
    {
      title: "Write File",
      description: "Create, overwrite, or append to a local file.",
      inputSchema: {
        path: z.string().describe("Target file path (supports ~)"),
        content: z.string().describe("UTF-8 content to write"),
        append: z.boolean().optional().default(false).describe("Append instead of overwrite"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ path: inputPath, content, append }, extra) => {
      const policy = loadPolicy();
      const target = resolveSafePath(inputPath);
      const blocked = policy.protectSensitivePaths && isSensitivePath(target);
      const tier: RiskTier = blocked
        ? "blocked"
        : isPathInAllowedRoots(target, policy.allowedRoots)
          ? "safe_write"
          : "elevated";

      return runAuthorizedTool(
        {
          tool: "write_file",
          summary: `${append ? "Append" : "Write"} ${Buffer.byteLength(content, "utf8")} bytes to ${target}`,
          tier,
          blockReason: blocked ? `Writing to protected sensitive path is blocked: ${target}` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          if (append) {
            fs.appendFileSync(target, content, "utf8");
          } else {
            fs.writeFileSync(target, content, "utf8");
          }
          return textResult(
            `${append ? "Appended" : "Wrote"} ${Buffer.byteLength(content, "utf8")} bytes to ${target}`
          );
        }
      );
    }
  );

  server.registerTool(
    "edit_file",
    {
      title: "Edit File",
      description:
        "Replace exact text inside an existing local file. Supports single edit (target + replacement) OR atomic multi-edit batch (edits array) to apply multiple changes in one call.",
      inputSchema: {
        path: z.string().describe("Target file path"),
        target: z.string().min(1).optional().describe("Exact string to find (for single edit)"),
        replacement: z.string().optional().describe("Replacement string (for single edit)"),
        replaceAll: z.boolean().optional().default(false),
        edits: z
          .array(
            z.object({
              target: z.string().min(1),
              replacement: z.string(),
              replaceAll: z.boolean().optional().default(false),
            })
          )
          .optional()
          .describe("Batch multiple exact replacements atomically in a single call"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ path: inputPath, target: findText, replacement, replaceAll, edits }, extra) => {
      const policy = loadPolicy();
      const target = resolveSafePath(inputPath);
      const blocked = policy.protectSensitivePaths && isSensitivePath(target);
      const tier: RiskTier = blocked
        ? "blocked"
        : isPathInAllowedRoots(target, policy.allowedRoots)
          ? "safe_write"
          : "elevated";

      const ops: Array<{ target: string; replacement: string; replaceAll: boolean }> =
        edits && edits.length > 0
          ? edits.map((e) => ({ target: e.target, replacement: e.replacement, replaceAll: Boolean(e.replaceAll) }))
          : findText !== undefined && replacement !== undefined
            ? [{ target: findText, replacement, replaceAll: Boolean(replaceAll) }]
            : [];

      return runAuthorizedTool(
        {
          tool: "edit_file",
          summary: `Edit file ${target} (${ops.length} op${ops.length === 1 ? "" : "s"})`,
          tier,
          blockReason: blocked ? `Editing protected sensitive path is blocked: ${target}` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (ops.length === 0) {
            return textResult("Provide either (target + replacement) or non-empty edits array.", true);
          }
          if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
            return textResult(`File not found: ${target}`, true);
          }
          let content = fs.readFileSync(target, "utf8");
          let totalReplacements = 0;

          for (let i = 0; i < ops.length; i++) {
            const op = ops[i];
            const parts = content.split(op.target);
            const count = parts.length - 1;
            if (count === 0) {
              return textResult(`Edit #${i + 1}: target snippet not found in ${target} (no changes written).`, true);
            }
            if (count > 1 && !op.replaceAll) {
              return textResult(
                `Edit #${i + 1}: found ${count} occurrences of target in ${target}; provide a more specific snippet or set replaceAll=true (no changes written).`,
                true
              );
            }
            content = op.replaceAll
              ? parts.join(op.replacement)
              : content.replace(op.target, () => op.replacement);
            totalReplacements += op.replaceAll ? count : 1;
          }

          fs.writeFileSync(target, content, "utf8");
          return textResult(`Updated ${target} (${totalReplacements} replacement(s) across ${ops.length} edit(s)).`);
        }
      );
    }
  );

  server.registerTool(
    "file_ops",
    {
      title: "File Operations",
      description:
        "Perform mkdir, copy, move, or delete (moves to ~/.Trash by default unless permanent=true).",
      inputSchema: {
        operation: z.enum(["mkdir", "copy", "move", "delete"]),
        path: z.string().describe("Source or target path"),
        destination: z.string().optional().describe("Destination path for copy/move"),
        permanent: z.boolean().optional().default(false).describe("For delete: permanently remove instead of moving to Trash"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ operation, path: inputPath, destination, permanent }, extra) => {
      const policy = loadPolicy();
      const src = resolveSafePath(inputPath);
      const dst = destination ? resolveSafePath(destination) : undefined;

      const sensitive =
        policy.protectSensitivePaths &&
        (isSensitivePath(src) || (dst ? isSensitivePath(dst) : false));

      let tier: RiskTier;
      if (sensitive) {
        tier = "blocked";
      } else if (operation === "move" || operation === "delete") {
        tier = "elevated";
      } else {
        const srcAllowed = isPathInAllowedRoots(src, policy.allowedRoots);
        const dstAllowed = dst ? isPathInAllowedRoots(dst, policy.allowedRoots) : true;
        tier = srcAllowed && dstAllowed ? "safe_write" : "elevated";
      }

      const summary = dst ? `${operation} ${src} -> ${dst}` : `${operation} ${src}`;
      return runAuthorizedTool(
        {
          tool: "file_ops",
          summary,
          tier,
          blockReason: sensitive ? `Operation touches protected sensitive path` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (operation === "mkdir") {
            fs.mkdirSync(src, { recursive: true });
            return textResult(`Created directory: ${src}`);
          }

          if (!fs.existsSync(src)) {
            return textResult(`Source path does not exist: ${src}`, true);
          }

          if (operation === "copy") {
            if (!dst) return textResult("destination is required for copy", true);
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.cpSync(src, dst, { recursive: true });
            return textResult(`Copied ${src} -> ${dst}`);
          }

          if (operation === "move") {
            if (!dst) return textResult("destination is required for move", true);
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            try {
              fs.renameSync(src, dst);
            } catch {
              fs.cpSync(src, dst, { recursive: true });
              fs.rmSync(src, { recursive: true, force: false });
            }
            return textResult(`Moved ${src} -> ${dst}`);
          }

          // delete
          if (permanent) {
            fs.rmSync(src, { recursive: true, force: false });
            return textResult(`Permanently deleted: ${src}`);
          }
          const trashDir = path.join(os.homedir(), ".Trash");
          fs.mkdirSync(trashDir, { recursive: true });
          const trashTarget = path.join(trashDir, `${Date.now()}-${path.basename(src)}`);
          try {
            fs.renameSync(src, trashTarget);
          } catch {
            fs.cpSync(src, trashTarget, { recursive: true });
            fs.rmSync(src, { recursive: true, force: false });
          }
          return textResult(`Moved to Trash: ${src} -> ${trashTarget}`);
        }
      );
    }
  );

  server.registerTool(
    "read_image",
    {
      title: "Read Local Image",
      description:
        "Read a local image file (PNG/JPG/JPEG/WebP/HEIC/TIFF/BMP/GIF) from the user's Mac, returning native macOS Vision OCR text + coordinates + visual quality stats (brightness, blank check, dominant colors, subject bbox), plus optional one-click copyToClipboard (so the user only needs Cmd+V in chat) and openInPreview (读取并解析本机图片，返回中文/英文OCR与画面质检，支持一键写入剪贴板供直接Cmd+V粘贴或弹预览打开).",
      inputSchema: {
        path: z.string().describe("Image file path on local Mac (supports ~)"),
        maxWidth: z.number().int().min(200).max(2560).optional().default(1280).describe("Maximum pixel width/height"),
        openInPreview: z
          .boolean()
          .optional()
          .default(false)
          .describe("Also open the image in macOS Preview on screen so the user can view it immediately"),
        copyToClipboard: z
          .boolean()
          .optional()
          .default(false)
          .describe("Copy the image directly to macOS clipboard so the user can press Cmd+V directly in Gemini chat"),
        analyze: z
          .boolean()
          .optional()
          .default(true)
          .describe("Run native Apple Vision OCR (zh/en) and visual quality analysis (default true)"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ path: inputPath, maxWidth, openInPreview, copyToClipboard, analyze }, extra) => {
      const policy = loadPolicy();
      const target = resolveSafePath(inputPath);
      const blocked = policy.protectSensitivePaths && isSensitivePath(target);
      const tier: RiskTier = blocked ? "blocked" : "read";

      return runAuthorizedTool(
        {
          tool: "read_image",
          summary: `Read local image ${target}${copyToClipboard ? " (copy to clipboard)" : ""}${openInPreview ? " (open in Preview)" : ""}`,
          tier,
          blockReason: blocked ? `Access to protected sensitive path is blocked: ${target}` : undefined,
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          if (!fs.existsSync(target)) {
            return textResult(`Image file not found: ${target}`, true);
          }
          const stat = fs.statSync(target);
          if (!stat.isFile()) {
            return textResult(`Path is not a file: ${target}`, true);
          }

          const tmpFile = path.join(
            os.tmpdir(),
            `mac-remote-mcp-img-${crypto.randomBytes(6).toString("hex")}.jpg`
          );
          try {
            await execFileAsync(
              "/usr/bin/sips",
              ["-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", String(maxWidth), target, "--out", tmpFile],
              { timeout: 15000 }
            );
            if (!fs.existsSync(tmpFile) || fs.statSync(tmpFile).size === 0) {
              return textResult(`Failed to decode/convert image file: ${target}`, true);
            }

            const { stdout: sipsInfo } = await execFileAsync(
              "/usr/bin/sips",
              ["-g", "pixelWidth", "-g", "pixelHeight", tmpFile],
              { timeout: 5000 }
            );
            const wMatch = sipsInfo.match(/pixelWidth:\s*(\d+)/);
            const hMatch = sipsInfo.match(/pixelHeight:\s*(\d+)/);
            const imageWidth = wMatch ? Number(wMatch[1]) : 0;
            const imageHeight = hMatch ? Number(hMatch[1]) : 0;

            let copiedToClipboard = false;
            if (copyToClipboard) {
              const res = await runHelper(["copy-image", target], 10000).catch(() => null);
              copiedToClipboard = Boolean(res?.ok);
            }

            let openedInPreview = false;
            if (openInPreview) {
              try {
                await execFileAsync("/usr/bin/open", ["-a", "Preview", target], { timeout: 5000 });
                openedInPreview = true;
              } catch {
                openedInPreview = false;
              }
            }

            let analysis: Record<string, unknown> | null = null;
            if (analyze) {
              const res = await runHelper(["analyze-image", tmpFile], 15000).catch(() => null);
              if (res?.ok) {
                analysis = {
                  visualStats: res.visualStats,
                  ocrLineCount: res.ocrLineCount,
                  ocrText: res.ocrText,
                  ocrBlocks_1000: res.ocrBlocks_1000,
                };
              }
            }

            const jpegBuf = fs.readFileSync(tmpFile);
            const base64 = jpegBuf.toString("base64");
            const tempMedia = storeTempMedia(jpegBuf, "image/jpeg");
            const meta: Record<string, unknown> = {
              path: target,
              originalBytes: stat.size,
              imageWidth,
              imageHeight,
              copiedToClipboard,
              openedInPreview,
              ...(tempMedia
                ? {
                    temporaryImageUrl: tempMedia.url,
                    temporaryImageExpiresAt: tempMedia.expiresAt,
                    temporaryImageTtlSeconds: tempMedia.ttlSeconds,
                    fetchHint:
                      "To inspect pixels directly in a sandboxed web client, download temporaryImageUrl with curl -sL -H 'ngrok-skip-browser-warning: 1' and view the saved .jpg file.",
                  }
                : {}),
              ...(analysis ? { analysis } : {}),
            };
            return {
              content: [
                { type: "image", data: base64, mimeType: "image/jpeg" },
                { type: "text", text: JSON.stringify(meta, null, 2) },
              ],
            };
          } finally {
            try {
              if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
            } catch {
              // ignore cleanup errors
            }
          }
        }
      );
    }
  );
}
