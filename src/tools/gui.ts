import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runAuthorizedTool, textResult } from "../security.js";
import { storeTempMedia } from "../temp-media.js";
import { runHelper } from "./macos.js";

const execFileAsync = promisify(execFile);

export function registerGuiTools(server: McpServer): void {
  server.registerTool(
    "take_screenshot",
    {
      title: "Take Screenshot",
      description:
        "Capture the local macOS display or a region, returning native Apple Vision OCR text + coordinates + visual stats in JSON, plus optional copyToClipboard (for instant Cmd+V into chat) (截取本机 Mac 屏幕画面并自动识别中英文OCR文字与坐标，支持一键写入剪贴板).",
      inputSchema: {
        region: z
          .object({
            x: z.number().int().min(0),
            y: z.number().int().min(0),
            width: z.number().int().min(10),
            height: z.number().int().min(10),
          })
          .optional()
          .describe("Optional logical capture rectangle"),
        maxWidth: z.number().int().min(400).max(2560).optional().default(1280),
        copyToClipboard: z
          .boolean()
          .optional()
          .default(false)
          .describe("Copy the screenshot directly to macOS clipboard so the user can press Cmd+V in chat"),
        analyze: z
          .boolean()
          .optional()
          .default(true)
          .describe("Run native Apple Vision OCR (zh/en) and visual stats on the screenshot (default true)"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ region, maxWidth, copyToClipboard, analyze }, extra) => {
      return runAuthorizedTool(
        {
          tool: "take_screenshot",
          summary: region
            ? `Capture screen region ${region.x},${region.y},${region.width}x${region.height}`
            : "Capture full macOS display screenshot",
          tier: "screenshot",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const tmpFile = path.join(
            os.tmpdir(),
            `mac-remote-mcp-shot-${crypto.randomBytes(6).toString("hex")}.jpg`
          );
          try {
            const capArgs = ["-x", "-t", "jpg"];
            if (region) {
              capArgs.push("-R", `${region.x},${region.y},${region.width},${region.height}`);
            }
            capArgs.push(tmpFile);
            await execFileAsync("/usr/sbin/screencapture", capArgs, { timeout: 10000 });

            if (!fs.existsSync(tmpFile) || fs.statSync(tmpFile).size === 0) {
              return textResult(
                "Screenshot capture produced an empty file. Check Screen Recording permission in System Settings -> Privacy & Security -> Screen Recording.",
                true
              );
            }

            await execFileAsync(
              "/usr/bin/sips",
              ["-Z", String(maxWidth), "-s", "formatOptions", "75", tmpFile, "--out", tmpFile],
              { timeout: 10000 }
            );

            const { stdout: sipsInfo } = await execFileAsync(
              "/usr/bin/sips",
              ["-g", "pixelWidth", "-g", "pixelHeight", tmpFile],
              { timeout: 5000 }
            );
            const wMatch = sipsInfo.match(/pixelWidth:\s*(\d+)/);
            const hMatch = sipsInfo.match(/pixelHeight:\s*(\d+)/);
            const imageWidth = wMatch ? Number(wMatch[1]) : 0;
            const imageHeight = hMatch ? Number(hMatch[1]) : 0;

            const screenInfo = await runHelper(["screen-info"]).catch(() => ({
              logicalWidth: imageWidth,
              logicalHeight: imageHeight,
            }));

            let copiedToClipboard = false;
            if (copyToClipboard) {
              const res = await runHelper(["copy-image", tmpFile], 10000).catch(() => null);
              copiedToClipboard = Boolean(res?.ok);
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
              logicalWidth: screenInfo.logicalWidth,
              logicalHeight: screenInfo.logicalHeight,
              imageWidth,
              imageHeight,
              region: region || null,
              copiedToClipboard,
              ...(tempMedia
                ? {
                    temporaryImageUrl: tempMedia.url,
                    temporaryImageExpiresAt: tempMedia.expiresAt,
                    temporaryImageTtlSeconds: tempMedia.ttlSeconds,
                    fetchHint:
                      "To inspect pixels directly in a sandboxed web client, download temporaryImageUrl with curl -sL -H 'ngrok-skip-browser-warning: 1' and view the saved .jpg file.",
                  }
                : {}),
              coordinateNote:
                "Use logicalWidth x logicalHeight with coordinateSpace='logical', OR pass 0..1000 normalized coordinates with coordinateSpace='normalized_1000' in gui_action.",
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

  server.registerTool(
    "list_windows",
    {
      title: "List Visible Windows",
      description: "List visible on-screen macOS windows with app name, title, PID, and bounds.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (extra) => {
      return runAuthorizedTool(
        {
          tool: "list_windows",
          summary: "List visible macOS windows",
          tier: "read",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const data = await runHelper(["windows"]);
          return textResult(JSON.stringify(data, null, 2));
        }
      );
    }
  );

  server.registerTool(
    "get_ui_elements",
    {
      title: "Inspect Accessibility UI Tree",
      description:
        "Inspect interactive UI elements (buttons, inputs, labels, frames) of the frontmost or named macOS app using the Accessibility tree.",
      inputSchema: {
        appName: z.string().optional().describe("Target app name (defaults to frontmost app)"),
        maxDepth: z.number().int().min(1).max(8).optional().default(4),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ appName, maxDepth }, extra) => {
      return runAuthorizedTool(
        {
          tool: "get_ui_elements",
          summary: appName ? `Inspect UI tree for ${appName}` : "Inspect frontmost app UI tree",
          tier: "read",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const args = ["ui-tree", "--max-depth", String(maxDepth)];
          if (appName) args.push("--app", appName);
          const data = await runHelper(args, 15000);
          return textResult(JSON.stringify(data, null, 2));
        }
      );
    }
  );

  server.registerTool(
    "gui_action",
    {
      title: "Perform GUI Mouse/Keyboard Action",
      description:
        "Control the macOS mouse and keyboard (click, double_click, right_click, move, scroll, type, hotkey). Supports logical screen points or 0..1000 normalized screen coordinates.",
      inputSchema: {
        action: z.enum([
          "click",
          "double_click",
          "right_click",
          "move",
          "scroll",
          "type",
          "hotkey",
        ]),
        x: z.number().optional().describe("X coordinate (required for click/move/scroll)"),
        y: z.number().optional().describe("Y coordinate (required for click/move/scroll)"),
        coordinateSpace: z
          .enum(["logical", "normalized_1000"])
          .optional()
          .default("logical")
          .describe("'logical' uses macOS display points; 'normalized_1000' maps 0..1000 across the main screen."),
        text: z.string().optional().describe("Text to type when action='type'"),
        hotkey: z.string().optional().describe("Key combo like 'cmd+c', 'cmd+space', 'enter' when action='hotkey'"),
        deltaY: z.number().int().optional().describe("Vertical pixel scroll delta (negative=down, positive=up)"),
        deltaX: z.number().int().optional().default(0).describe("Horizontal pixel scroll delta"),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ action, x, y, coordinateSpace, text, hotkey, deltaY, deltaX }, extra) => {
      const summaryParts: string[] = [action];
      if (typeof x === "number" && typeof y === "number") {
        summaryParts.push(`(${x}, ${y} ${coordinateSpace})`);
      }
      if (text) summaryParts.push(`text="${text.slice(0, 40)}"`);
      if (hotkey) summaryParts.push(`hotkey="${hotkey}"`);

      return runAuthorizedTool(
        {
          tool: "gui_action",
          summary: summaryParts.join(" "),
          tier: "elevated",
          context: { clientId: extra.authInfo?.clientId },
        },
        async () => {
          const resolveXY = async (): Promise<{ rx: number; ry: number }> => {
            if (typeof x !== "number" || typeof y !== "number") {
              throw new Error(`x and y coordinates are required for action='${action}'`);
            }
            if (coordinateSpace === "normalized_1000") {
              const scr = await runHelper(["screen-info"]);
              const lw = Number(scr.logicalWidth || 1440);
              const lh = Number(scr.logicalHeight || 900);
              return {
                rx: Math.round((x / 1000) * lw),
                ry: Math.round((y / 1000) * lh),
              };
            }
            return { rx: Math.round(x), ry: Math.round(y) };
          };

          if (action === "click" || action === "double_click" || action === "right_click") {
            const { rx, ry } = await resolveXY();
            const args = ["click", String(rx), String(ry)];
            if (action === "right_click") args.push("--button", "right");
            if (action === "double_click") args.push("--clicks", "2");
            const res = await runHelper(args);
            return textResult(JSON.stringify({ ...res, coordinateSpace }));
          }

          if (action === "move") {
            const { rx, ry } = await resolveXY();
            const res = await runHelper(["move", String(rx), String(ry)]);
            return textResult(JSON.stringify({ ...res, coordinateSpace }));
          }

          if (action === "scroll") {
            const { rx, ry } = await resolveXY();
            if (typeof deltaY !== "number") {
              return textResult("deltaY is required for action='scroll'", true);
            }
            const res = await runHelper([
              "scroll",
              String(rx),
              String(ry),
              String(deltaY),
              String(deltaX ?? 0),
            ]);
            return textResult(JSON.stringify({ ...res, coordinateSpace }));
          }

          if (action === "type") {
            if (!text) return textResult("text is required for action='type'", true);
            const res = await runHelper(["type", text], 30000);
            return textResult(JSON.stringify(res));
          }

          if (action === "hotkey") {
            if (!hotkey) return textResult("hotkey is required for action='hotkey'", true);
            const res = await runHelper(["hotkey", hotkey]);
            return textResult(JSON.stringify(res));
          }

          return textResult(`Unsupported action: ${action}`, true);
        }
      );
    }
  );
}
