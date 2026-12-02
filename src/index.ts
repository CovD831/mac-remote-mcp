import http from "node:http";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import express, { Express, Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  loadOrInitConfig,
  loadPolicy,
  loadTunnelConfig,
  removeAdminTokenIfMatch,
  setActiveAdminPort,
  writeAdminToken,
} from "./config.js";
import { createAdminApp } from "./admin.js";
import { startInjectorAutoSyncLoop } from "./antigravity-injector.js";
import { startLocalMagpieAutoSyncLoop } from "./external-models.js";
import { createMcpServer } from "./mcp-server.js";
import { AuthenticatedRequest, createOAuthRouter, OAuthStore } from "./oauth.js";
import { getTempMedia } from "./temp-media.js";
import { ServerConfig } from "./types.js";

export function createPublicApp(config: ServerConfig, store: OAuthStore): Express {
  const app = express();
  app.set("trust proxy", 1);

  app.use((req, res, next) => {
    const origin = req.get("origin");
    res.setHeader("Access-Control-Allow-Origin", origin || "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, Accept, Mcp-Session-Id, Mcp-Protocol-Version, ngrok-skip-browser-warning"
    );
    res.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: "8mb" }));
  app.use(express.urlencoded({ extended: false, limit: "64kb" }));

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ ok: true, service: "mac-remote-mcp" });
  });

  app.get("/temp-media/:file", (req: Request, res: Response) => {
    const file = String(req.params.file || "");
    const match = file.match(/^([a-f0-9]{32,64})\.(?:jpg|jpeg|png)$/i);
    if (!match) {
      res.status(404).send("Not found");
      return;
    }
    const item = getTempMedia(match[1]);
    if (!item) {
      res.status(404).send("Expired or not found");
      return;
    }
    res.setHeader("Content-Type", item.mimeType);
    res.setHeader("Cache-Control", "no-store, private, max-age=0");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.send(item.buffer);
  });

  const { router: oauthRouter, requireBearerAuth } = createOAuthRouter(store, config);
  app.use(oauthRouter);

  app.post("/mcp", requireBearerAuth, async (req: AuthenticatedRequest, res: Response) => {
    // Normalize Accept header so strict SDK checks accept clients sending only application/json or */*
    const accept = req.headers.accept || "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      req.headers.accept = "application/json, text/event-stream";
      const idx = req.rawHeaders.findIndex((h) => h.toLowerCase() === "accept");
      if (idx >= 0 && idx + 1 < req.rawHeaders.length) {
        req.rawHeaders[idx + 1] = "application/json, text/event-stream";
      } else {
        req.rawHeaders.push("Accept", "application/json, text/event-stream");
      }
    }

    const mcpServer = createMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on("close", () => {
      void transport.close();
      void mcpServer.close();
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("[mac-remote-mcp] Error handling /mcp request:", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal Server Error" },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", requireBearerAuth, (_req: Request, res: Response) => {
    res.setHeader("Allow", "POST");
    res.status(405).json({
      error: "method_not_allowed",
      message: "Stateless Streamable HTTP server: use POST /mcp",
    });
  });

  app.delete("/mcp", requireBearerAuth, (_req: Request, res: Response) => {
    res.setHeader("Allow", "POST");
    res.status(405).json({
      error: "method_not_allowed",
      message: "Stateless Streamable HTTP server: sessions are not persisted",
    });
  });

  return app;
}

function listenExpress(app: Express, port: number, host: string): Promise<http.Server> {
  return new Promise<http.Server>((resolve, reject) => {
    const srv = http.createServer(app);
    const onError = (err: Error) => {
      srv.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      srv.removeListener("error", onError);
      resolve(srv);
    };
    srv.once("error", onError);
    srv.once("listening", onListening);
    srv.listen(port, host);
  });
}

export async function startServers(overrides?: {
  mcpPort?: number;
  adminPort?: number;
  quiet?: boolean;
}): Promise<{
  config: ServerConfig;
  store: OAuthStore;
  mcpServerHttp: http.Server;
  adminServerHttp: http.Server;
  mcpPort: number;
  adminPort: number;
  adminToken: string;
  companionToken: string;
  close: () => Promise<void>;
}> {
  const config = loadOrInitConfig();
  if (typeof overrides?.mcpPort === "number") config.mcpPort = overrides.mcpPort;
  if (typeof overrides?.adminPort === "number") config.adminPort = overrides.adminPort;

  const policy = loadPolicy();
  const store = new OAuthStore(config);
  const adminToken = crypto.randomBytes(32).toString("hex");
  const companionToken = crypto.randomBytes(24).toString("hex");

  const publicApp = createPublicApp(config, store);
  const adminApp = createAdminApp(config, store, { adminToken, companionToken });

  const mcpServerHttp = await listenExpress(publicApp, config.mcpPort, "127.0.0.1");

  let adminServerHttp: http.Server;
  try {
    adminServerHttp = await listenExpress(adminApp, config.adminPort, "127.0.0.1");
  } catch (err) {
    await new Promise<void>((res) => mcpServerHttp.close(() => res()));
    throw err;
  }

  const mcpAddr = mcpServerHttp.address();
  const adminAddr = adminServerHttp.address();
  const actualMcpPort = typeof mcpAddr === "object" && mcpAddr ? mcpAddr.port : config.mcpPort;
  const actualAdminPort =
    typeof adminAddr === "object" && adminAddr ? adminAddr.port : config.adminPort;
  setActiveAdminPort(actualAdminPort);
  // Write admin.token only after both sockets are bound so a failing instance never clobbers the live token.
  writeAdminToken(adminToken);
  startInjectorAutoSyncLoop(actualAdminPort, companionToken);
  startLocalMagpieAutoSyncLoop();

  if (!overrides?.quiet) {
    const tunnel = loadTunnelConfig();
    console.log("===============================================================");
    console.log("  Mac Remote MCP Server 已启动");
    console.log("===============================================================");
    console.log(`  MCP + OAuth 端点 (供隧道映射):  http://127.0.0.1:${actualMcpPort}/mcp`);
    console.log(`  本地安全控制台 (仅本机访问):    http://127.0.0.1:${actualAdminPort}`);
    console.log(`  当前审批模式:                  ${policy.approvalMode.toUpperCase()}${policy.paused ? " (PAUSED)" : ""}`);
    console.log(`  Owner Passphrase (授权页口令): ${config.ownerPassphrase}`);
    console.log(`  Static Client ID (手动备用):   ${config.staticClientId}`);
    console.log(`  Static Client Secret:          ${config.staticClientSecret}`);
    console.log("---------------------------------------------------------------");
    if (tunnel?.domain) {
      console.log(`  公网固定 MCP URL (${tunnel.provider}):  https://${tunnel.domain}/mcp`);
    } else {
      console.log("  尚未配置公网隧道：运行 `npm run setup` 或在本地控制台一键配置 ngrok");
    }
    console.log("  Gemini 接入页: https://gemini.google.com/devmode");
    console.log("===============================================================");
  }

  const close = async () => {
    await Promise.all([
      new Promise<void>((res) => mcpServerHttp.close(() => res())),
      new Promise<void>((res) => adminServerHttp.close(() => res())),
    ]);
    removeAdminTokenIfMatch(adminToken);
  };

  return {
    config,
    store,
    mcpServerHttp,
    adminServerHttp,
    mcpPort: actualMcpPort,
    adminPort: actualAdminPort,
    adminToken,
    companionToken,
    close,
  };
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  startServers()
    .then((handle) => {
      let closing = false;
      const shutdown = () => {
        if (closing) return;
        closing = true;
        handle.close().finally(() => process.exit(0));
      };
      process.once("SIGTERM", shutdown);
      process.once("SIGINT", shutdown);
    })
    .catch((err) => {
      console.error("Failed to start mac-remote-mcp:", err);
      process.exit(1);
    });
}
