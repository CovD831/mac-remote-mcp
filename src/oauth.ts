import fs from "node:fs";
import crypto from "node:crypto";
import express, { NextFunction, Request, Response, Router } from "express";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { ensureDataDir, getOAuthStorePath, loadOrInitConfig } from "./config.js";
import { atomicWriteJsonSync, withFileLockSync } from "./file-lock.js";
import {
  OAuthClientRecord,
  OAuthRefreshRecord,
  OAuthStoreData,
  OAuthTokenRecord,
  ServerConfig,
} from "./types.js";

const ACCESS_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24 hours
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_STATE_LENGTH = 16384; // Gemini Web sends ~2,400+ char OAuth state strings
const MAX_REDIRECT_URIS = 32; // Gemini Web sends 6+ redirect_uris during DCR
const SCOPE_MAC_CONTROL = "mac:control";

interface AuthCodeRecord {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource?: string;
  expiresAtMs: number;
}

interface CsrfEntry {
  expiresAtMs: number;
}

interface RateBucket {
  count: number;
  resetAtMs: number;
}

export type AuthenticatedRequest = Request & { auth?: AuthInfo };

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function sha256Buf(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function timingSafeStringEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const DEFAULT_ALLOWED_OAUTH_REDIRECT_HOSTS = new Set([
  "oauth-redirect.googleusercontent.com",
  "oauth-redirect-sandbox.googleusercontent.com",
  "gemini.google.com",
  "aistudio.google.com",
  "claude.ai",
  "chatgpt.com",
  "chat.openai.com",
  "localhost",
  "127.0.0.1",
]);

function getAllowedRedirectHosts(): Set<string> {
  const extra = (process.env.OAUTH_ALLOWED_REDIRECT_HOSTS || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (extra.length === 0) return DEFAULT_ALLOWED_OAUTH_REDIRECT_HOSTS;
  return new Set([...DEFAULT_ALLOWED_OAUTH_REDIRECT_HOSTS, ...extra]);
}

function isValidRedirectUri(raw: string): boolean {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (u.protocol === "http:") {
      return host === "localhost" || host === "127.0.0.1";
    }
    if (u.protocol === "https:") {
      return getAllowedRedirectHosts().has(host);
    }
    return false;
  } catch {
    return false;
  }
}

export function getPublicOrigin(req: Request): string {
  if (process.env.PUBLIC_URL) {
    return process.env.PUBLIC_URL.replace(/\/+$/, "");
  }
  const forwardedProto = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const forwardedHost = req.get("x-forwarded-host")?.split(",")[0]?.trim();
  const proto = forwardedProto || req.protocol || "http";
  const host = forwardedHost || req.get("host") || "127.0.0.1:3847";
  return `${proto}://${host}`.replace(/\/+$/, "");
}

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function checkRateLimit(
  buckets: Map<string, RateBucket>,
  key: string,
  limit: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || entry.resetAtMs <= now) {
    buckets.set(key, { count: 1, resetAtMs: now + windowMs });
    return true;
  }
  if (entry.count >= limit) {
    return false;
  }
  entry.count += 1;
  return true;
}

export class OAuthStore {
  private data: OAuthStoreData;
  private authCodes = new Map<string, AuthCodeRecord>();
  private csrfTokens = new Map<string, CsrfEntry>();
  private config: ServerConfig;

  constructor(config?: ServerConfig) {
    this.config = config || loadOrInitConfig();
    this.data = this.load();
    this.syncStaticClient();
  }

  private load(): OAuthStoreData {
    ensureDataDir();
    const storePath = getOAuthStorePath();
    if (fs.existsSync(storePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(storePath, "utf8")) as Partial<OAuthStoreData>;
        return {
          clients: Array.isArray(parsed.clients) ? parsed.clients : [],
          accessTokens: Array.isArray(parsed.accessTokens) ? parsed.accessTokens : [],
          refreshTokens: Array.isArray(parsed.refreshTokens) ? parsed.refreshTokens : [],
        };
      } catch {
        // fallback empty if corrupted
      }
    }
    const empty: OAuthStoreData = { clients: [], accessTokens: [], refreshTokens: [] };
    this.save(empty);
    return empty;
  }

  private save(data: OAuthStoreData = this.data): void {
    ensureDataDir();
    const storePath = getOAuthStorePath();
    withFileLockSync(storePath, () => {
      atomicWriteJsonSync(storePath, data, 0o600);
    });
  }

  private syncStaticClient(): void {
    const secretHash = sha256Hex(this.config.staticClientSecret);
    const defaultRedirects = [
      "https://oauth-redirect.googleusercontent.com/r",
      "https://oauth-redirect-sandbox.googleusercontent.com/r",
      "https://gemini.google.com/oauth/callback",
      "http://localhost/callback",
      "http://127.0.0.1/callback",
    ];
    const existingIdx = this.data.clients.findIndex(
      (c) => c.clientId === this.config.staticClientId
    );
    const record: OAuthClientRecord = {
      clientId: this.config.staticClientId,
      clientSecretHash: secretHash,
      clientName: "Gemini Static Client",
      redirectUris: defaultRedirects,
      tokenEndpointAuthMethod: "client_secret_post",
      createdAt: this.config.createdAt,
      isStatic: true,
    };
    if (existingIdx >= 0) {
      this.data.clients[existingIdx] = record;
    } else {
      this.data.clients.push(record);
    }
    this.save();
  }

  private pruneExpired(): void {
    const nowSec = Math.floor(Date.now() / 1000);
    const nowMs = Date.now();
    let changed = false;

    const nextAccess = this.data.accessTokens.filter((t) => t.expiresAt > nowSec);
    if (nextAccess.length !== this.data.accessTokens.length) {
      this.data.accessTokens = nextAccess;
      changed = true;
    }
    const nextRefresh = this.data.refreshTokens.filter((t) => t.expiresAt > nowSec);
    if (nextRefresh.length !== this.data.refreshTokens.length) {
      this.data.refreshTokens = nextRefresh;
      changed = true;
    }
    if (changed) this.save();

    for (const [k, v] of this.authCodes.entries()) {
      if (v.expiresAtMs <= nowMs) this.authCodes.delete(k);
    }
    for (const [k, v] of this.csrfTokens.entries()) {
      if (v.expiresAtMs <= nowMs) this.csrfTokens.delete(k);
    }
  }

  reload(): void {
    this.data = this.load();
    this.syncStaticClient();
  }

  getClient(clientId: string): OAuthClientRecord | undefined {
    return this.data.clients.find((c) => c.clientId === clientId);
  }

  matchesStaticRedirectFallback(client: OAuthClientRecord, redirectUri: string): boolean {
    if (client.redirectUris.includes(redirectUri)) return true;
    if (!client.isStatic) return false;
    // Allow only Google's official OAuth redirect endpoints for pre-registered static client
    try {
      const u = new URL(redirectUri);
      if (u.protocol !== "https:") return false;
      const host = u.hostname.toLowerCase();
      if (
        host === "oauth-redirect.googleusercontent.com" ||
        host === "oauth-redirect-sandbox.googleusercontent.com"
      ) {
        return true;
      }
      if (host === "gemini.google.com") {
        return u.pathname.startsWith("/oauth/") || u.pathname.startsWith("/u/");
      }
      return false;
    } catch {
      return false;
    }
  }

  registerClient(params: {
    clientName: string;
    redirectUris: string[];
    tokenEndpointAuthMethod: "none" | "client_secret_post" | "client_secret_basic";
  }): { client: OAuthClientRecord; plainSecret?: string } {
    const clientId = `mcp-${crypto.randomBytes(12).toString("hex")}`;
    const needsSecret = params.tokenEndpointAuthMethod !== "none";
    const plainSecret = needsSecret ? crypto.randomBytes(24).toString("base64url") : undefined;
    const record: OAuthClientRecord = {
      clientId,
      ...(plainSecret ? { clientSecretHash: sha256Hex(plainSecret) } : {}),
      clientName: params.clientName,
      redirectUris: params.redirectUris,
      tokenEndpointAuthMethod: params.tokenEndpointAuthMethod,
      createdAt: new Date().toISOString(),
    };
    this.data.clients.push(record);
    this.save();
    return { client: record, plainSecret };
  }

  issueCsrfToken(): string {
    this.pruneExpired();
    const token = crypto.randomBytes(24).toString("base64url");
    this.csrfTokens.set(token, { expiresAtMs: Date.now() + 15 * 60 * 1000 });
    return token;
  }

  consumeCsrfToken(token: string): boolean {
    const entry = this.csrfTokens.get(token);
    if (!entry) return false;
    this.csrfTokens.delete(token);
    return entry.expiresAtMs > Date.now();
  }

  createAuthCode(params: Omit<AuthCodeRecord, "code" | "expiresAtMs">): string {
    this.pruneExpired();
    const code = crypto.randomBytes(32).toString("base64url");
    this.authCodes.set(code, {
      ...params,
      code,
      expiresAtMs: Date.now() + AUTH_CODE_TTL_MS,
    });
    return code;
  }

  consumeAuthCode(code: string): AuthCodeRecord | undefined {
    const rec = this.authCodes.get(code);
    if (!rec) return undefined;
    this.authCodes.delete(code);
    if (rec.expiresAtMs <= Date.now()) return undefined;
    return rec;
  }

  mintTokenPair(params: { clientId: string; scopes: string[]; resource?: string }): {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
  } {
    this.pruneExpired();
    const nowSec = Math.floor(Date.now() / 1000);
    const accessToken = `macat_${crypto.randomBytes(32).toString("base64url")}`;
    const refreshToken = `macrt_${crypto.randomBytes(32).toString("base64url")}`;

    const accessRec: OAuthTokenRecord = {
      tokenHash: sha256Hex(accessToken),
      clientId: params.clientId,
      scopes: params.scopes,
      resource: params.resource,
      expiresAt: nowSec + ACCESS_TOKEN_TTL_SECONDS,
      createdAt: new Date().toISOString(),
    };
    const refreshRec: OAuthRefreshRecord = {
      tokenHash: sha256Hex(refreshToken),
      clientId: params.clientId,
      scopes: params.scopes,
      resource: params.resource,
      expiresAt: nowSec + REFRESH_TOKEN_TTL_SECONDS,
      createdAt: new Date().toISOString(),
    };

    this.data.accessTokens.push(accessRec);
    this.data.refreshTokens.push(refreshRec);
    this.save();

    return {
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  verifyAccessToken(token: string): OAuthTokenRecord | undefined {
    this.pruneExpired();
    const hash = sha256Hex(token);
    const nowSec = Math.floor(Date.now() / 1000);
    return this.data.accessTokens.find((t) => t.tokenHash === hash && t.expiresAt > nowSec);
  }

  consumeRefreshToken(token: string, clientId: string): OAuthRefreshRecord | undefined {
    this.pruneExpired();
    const hash = sha256Hex(token);
    const idx = this.data.refreshTokens.findIndex((t) => t.tokenHash === hash);
    if (idx < 0) return undefined;
    const rec = this.data.refreshTokens[idx];
    if (rec.clientId !== clientId) return undefined;
    this.data.refreshTokens.splice(idx, 1);
    this.save();
    const nowSec = Math.floor(Date.now() / 1000);
    if (rec.expiresAt <= nowSec) return undefined;
    return rec;
  }

  revokeToken(token: string): boolean {
    const hash = sha256Hex(token);
    const beforeA = this.data.accessTokens.length;
    const beforeR = this.data.refreshTokens.length;
    this.data.accessTokens = this.data.accessTokens.filter((t) => t.tokenHash !== hash);
    this.data.refreshTokens = this.data.refreshTokens.filter((t) => t.tokenHash !== hash);
    const changed =
      this.data.accessTokens.length !== beforeA || this.data.refreshTokens.length !== beforeR;
    if (changed) this.save();
    return changed;
  }

  revokeAllTokens(): number {
    const total = this.data.accessTokens.length + this.data.refreshTokens.length;
    this.data.accessTokens = [];
    this.data.refreshTokens = [];
    this.authCodes.clear();
    this.save();
    return total;
  }

  getStats(): {
    clientCount: number;
    activeAccessTokens: number;
    activeRefreshTokens: number;
  } {
    this.pruneExpired();
    return {
      clientCount: this.data.clients.length,
      activeAccessTokens: this.data.accessTokens.length,
      activeRefreshTokens: this.data.refreshTokens.length,
    };
  }
}

function renderAuthorizeHtml(params: {
  clientName: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
  csrf: string;
  errorMessage?: string;
}): string {
  const errBanner = params.errorMessage
    ? `<div class="err" role="alert">${escapeHtml(params.errorMessage)}</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Mac Remote MCP — OAuth 授权确认</title>
  <style>
    :root {
      --primary: #0066cc;
      --primary-focus: #0071e3;
      --ink: #1d1d1f;
      --ink-80: #333333;
      --ink-48: #7a7a7a;
      --canvas: #ffffff;
      --parchment: #f5f5f7;
      --pearl: #fafafc;
      --divider-soft: #f0f0f0;
      --hairline: #e0e0e0;
      --font-display: "SF Pro Display", system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
      --font-text: "SF Pro Text", system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
      --font-mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: var(--font-text);
      font-size: 17px;
      font-weight: 400;
      line-height: 1.47;
      letter-spacing: -0.374px;
      background: var(--parchment);
      color: var(--ink);
      display: grid;
      place-items: center;
      padding: 32px 20px;
      -webkit-font-smoothing: antialiased;
    }
    .card {
      width: 100%;
      max-width: 480px;
      background: var(--canvas);
      border: 1px solid var(--hairline);
      border-radius: 18px;
      padding: 32px;
    }
    .eyebrow {
      font-size: 12px;
      font-weight: 400;
      letter-spacing: -0.12px;
      color: var(--ink-48);
      margin-bottom: 8px;
    }
    h1 {
      margin: 0 0 8px;
      font-family: var(--font-display);
      font-size: 32px;
      font-weight: 600;
      line-height: 1.15;
      letter-spacing: -0.374px;
    }
    .lead {
      margin: 0 0 24px;
      font-size: 15px;
      line-height: 1.47;
      color: var(--ink-48);
    }
    .err {
      background: #fff5f5;
      border: 1px solid #f5c2c7;
      color: #b42318;
      padding: 10px 14px;
      border-radius: 11px;
      margin-bottom: 18px;
      font-size: 14px;
    }
    .meta {
      background: var(--parchment);
      border-radius: 11px;
      margin-bottom: 24px;
      overflow: hidden;
    }
    .meta-row {
      padding: 12px 16px;
      border-bottom: 1px solid var(--hairline);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .meta-row:last-child { border-bottom: 0; }
    .meta-key { font-size: 12px; color: var(--ink-48); font-weight: 600; letter-spacing: -0.12px; }
    .meta-val { font-size: 14px; color: var(--ink); word-break: break-all; }
    .mono { font-family: var(--font-mono); font-size: 13px; }
    label { display: block; font-size: 14px; margin-bottom: 8px; color: var(--ink-80); font-weight: 600; letter-spacing: -0.224px; }
    .pw-wrap { position: relative; margin-bottom: 22px; }
    input[type="password"], input[type="text"] {
      width: 100%;
      height: 44px;
      padding: 0 64px 0 16px;
      border-radius: 11px;
      border: 1px solid var(--hairline);
      background: var(--canvas);
      color: var(--ink);
      font-family: var(--font-mono);
      font-size: 15px;
      outline: none;
    }
    input:focus { border: 2px solid var(--primary-focus); padding: 0 63px 0 15px; }
    .toggle-pw {
      position: absolute;
      right: 10px;
      top: 50%;
      transform: translateY(-50%);
      border: 0;
      background: transparent;
      color: var(--primary);
      font-size: 14px;
      cursor: pointer;
    }
    .actions { display: flex; gap: 12px; }
    .actions button {
      flex: 1;
      padding: 11px 22px;
      border-radius: 9999px;
      font-size: 17px;
      font-weight: 400;
      letter-spacing: -0.374px;
      font-family: var(--font-text);
      cursor: pointer;
      transition: transform 0.12s ease;
    }
    .actions button:active { transform: scale(0.95); }
    .allow { background: var(--primary); border: 0; color: #ffffff; }
    .deny { background: transparent; border: 1px solid var(--primary); color: var(--primary); }
    .note {
      margin-top: 20px;
      padding-top: 16px;
      border-top: 1px solid var(--divider-soft);
      font-size: 12px;
      line-height: 1.45;
      letter-spacing: -0.12px;
      color: var(--ink-48);
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="eyebrow">Mac Remote MCP · OAuth 2.1 PKCE</div>
    <h1>授权连接到你的 Mac。</h1>
    <p class="lead">远程 AI 客户端正在请求通过 MCP 访问你的本地电脑。请核对以下来源并输入 Owner Passphrase。</p>
    ${errBanner}

    <div class="meta">
      <div class="meta-row">
        <span class="meta-key">客户端名称</span>
        <span class="meta-val">${escapeHtml(params.clientName)}</span>
      </div>
      <div class="meta-row">
        <span class="meta-key">Client ID</span>
        <span class="meta-val mono">${escapeHtml(params.clientId)}</span>
      </div>
      <div class="meta-row">
        <span class="meta-key">回调地址</span>
        <span class="meta-val mono">${escapeHtml(params.redirectUri)}</span>
      </div>
      <div class="meta-row">
        <span class="meta-key">申请权限</span>
        <span class="meta-val mono">${escapeHtml(params.scope)}</span>
      </div>
    </div>

    <form method="POST" action="/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
      <input type="hidden" name="scope" value="${escapeHtml(params.scope)}" />
      <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.codeChallengeMethod)}" />
      <input type="hidden" name="resource" value="${escapeHtml(params.resource)}" />
      <input type="hidden" name="csrf" value="${escapeHtml(params.csrf)}" />
      <label for="passphrase">Owner Passphrase</label>
      <div class="pw-wrap">
        <input id="passphrase" name="passphrase" type="password" autocomplete="current-password" placeholder="输入本机访问口令" autofocus />
        <button type="button" class="toggle-pw" onclick="var i=document.getElementById('passphrase');if(i.type==='password'){i.type='text';this.textContent='隐藏';}else{i.type='password';this.textContent='显示';}">显示</button>
      </div>
      <div class="actions">
        <button class="deny" type="submit" name="action" value="deny">拒绝</button>
        <button class="allow" type="submit" name="action" value="approve">允许并连接</button>
      </div>
    </form>

    <div class="note">连接后，你可随时在 Mac 顶部菜单栏或本地控制台切换审批模式或一键撤销全部令牌。</div>
  </div>
</body>
</html>`;
}

function extractClientAuth(req: Request): {
  clientId?: string;
  clientSecret?: string;
  method: "basic" | "post" | "none";
} {
  const authHeader = req.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("basic ")) {
    const encoded = authHeader.slice(6).trim();
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    const colonIdx = decoded.indexOf(":");
    if (colonIdx >= 0) {
      return {
        clientId: decodeURIComponent(decoded.slice(0, colonIdx)),
        clientSecret: decodeURIComponent(decoded.slice(colonIdx + 1)),
        method: "basic",
      };
    }
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const clientId = typeof body.client_id === "string" ? body.client_id : undefined;
  const clientSecret = typeof body.client_secret === "string" ? body.client_secret : undefined;
  return {
    clientId,
    clientSecret,
    method: clientSecret ? "post" : "none",
  };
}

export function createOAuthRouter(store: OAuthStore, config: ServerConfig): {
  router: Router;
  requireBearerAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
} {
  const router = express.Router();
  const registerBuckets = new Map<string, RateBucket>();
  const authFailBuckets = new Map<string, RateBucket>();

  const protectedResourceHandler = (req: Request, res: Response) => {
    const origin = getPublicOrigin(req);
    res.json({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: [SCOPE_MAC_CONTROL],
      bearer_methods_supported: ["header"],
      resource_name: "Mac Remote MCP",
    });
  };

  router.get("/.well-known/oauth-protected-resource", protectedResourceHandler);
  router.get("/.well-known/oauth-protected-resource/mcp", protectedResourceHandler);

  const authServerMetadataHandler = (req: Request, res: Response) => {
    const origin = getPublicOrigin(req);
    res.json({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      registration_endpoint: `${origin}/register`,
      revocation_endpoint: `${origin}/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: [
        "none",
        "client_secret_post",
        "client_secret_basic",
      ],
      scopes_supported: [SCOPE_MAC_CONTROL],
    });
  };

  router.get("/.well-known/oauth-authorization-server", authServerMetadataHandler);
  router.get("/.well-known/openid-configuration", authServerMetadataHandler);

  // RFC 7591 Dynamic Client Registration (DCR)
  router.post("/register", (req: Request, res: Response) => {
    const ip = getClientIp(req);
    if (!checkRateLimit(registerBuckets, ip, 30, 60 * 60 * 1000)) {
      res.status(429).json({
        error: "too_many_requests",
        error_description: "Dynamic client registration rate limit exceeded",
      });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const rawRedirects = body.redirect_uris;
    if (!Array.isArray(rawRedirects) || rawRedirects.length === 0) {
      res.status(400).json({
        error: "invalid_client_metadata",
        error_description: "redirect_uris must be a non-empty array",
      });
      return;
    }
    if (rawRedirects.length > MAX_REDIRECT_URIS) {
      res.status(400).json({
        error: "invalid_client_metadata",
        error_description: `redirect_uris supports at most ${MAX_REDIRECT_URIS} entries`,
      });
      return;
    }

    const redirectUris: string[] = [];
    for (const item of rawRedirects) {
      if (typeof item !== "string" || !isValidRedirectUri(item)) {
        res.status(400).json({
          error: "invalid_redirect_uri",
          error_description: `Invalid redirect_uri: ${String(item)}`,
        });
        return;
      }
      redirectUris.push(item);
    }

    const rawAuthMethod =
      typeof body.token_endpoint_auth_method === "string"
        ? body.token_endpoint_auth_method
        : "none";
    if (
      rawAuthMethod !== "none" &&
      rawAuthMethod !== "client_secret_post" &&
      rawAuthMethod !== "client_secret_basic"
    ) {
      res.status(400).json({
        error: "invalid_client_metadata",
        error_description: `Unsupported token_endpoint_auth_method: ${rawAuthMethod}`,
      });
      return;
    }

    const clientName =
      typeof body.client_name === "string" && body.client_name.trim()
        ? body.client_name.trim().slice(0, 120)
        : "MCP Client";

    const { client, plainSecret } = store.registerClient({
      clientName,
      redirectUris,
      tokenEndpointAuthMethod: rawAuthMethod,
    });

    const issuedAt = Math.floor(Date.now() / 1000);
    res.status(201).json({
      client_id: client.clientId,
      ...(plainSecret ? { client_secret: plainSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: issuedAt,
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: client.tokenEndpointAuthMethod,
    });
  });

  // Authorization Endpoint (GET consent screen)
  router.get("/authorize", (req: Request, res: Response) => {
    const q = req.query as Record<string, unknown>;
    const responseType = typeof q.response_type === "string" ? q.response_type : "";
    const clientId = typeof q.client_id === "string" ? q.client_id : "";
    const redirectUri = typeof q.redirect_uri === "string" ? q.redirect_uri : "";
    const state = typeof q.state === "string" ? q.state : "";
    const scope = typeof q.scope === "string" && q.scope.trim() ? q.scope.trim() : SCOPE_MAC_CONTROL;
    const codeChallenge = typeof q.code_challenge === "string" ? q.code_challenge : "";
    const codeChallengeMethod =
      typeof q.code_challenge_method === "string" ? q.code_challenge_method : "";
    const resource = typeof q.resource === "string" ? q.resource : "";

    if (state.length > MAX_STATE_LENGTH) {
      res.status(400).send(`Invalid request: state exceeds ${MAX_STATE_LENGTH} characters.`);
      return;
    }
    const client = store.getClient(clientId);
    if (!client) {
      res.status(400).send("Unknown client_id.");
      return;
    }
    if (!redirectUri || !store.matchesStaticRedirectFallback(client, redirectUri)) {
      res.status(400).send("Unregistered redirect_uri for client_id.");
      return;
    }
    if (responseType !== "code") {
      const target = new URL(redirectUri);
      target.searchParams.set("error", "unsupported_response_type");
      if (state) target.searchParams.set("state", state);
      res.redirect(302, target.toString());
      return;
    }
    if (!codeChallenge || codeChallengeMethod !== "S256") {
      const target = new URL(redirectUri);
      target.searchParams.set("error", "invalid_request");
      target.searchParams.set("error_description", "PKCE with S256 is required");
      if (state) target.searchParams.set("state", state);
      res.redirect(302, target.toString());
      return;
    }

    const csrf = store.issueCsrfToken();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(
      renderAuthorizeHtml({
        clientName: client.clientName,
        clientId: client.clientId,
        redirectUri,
        scope,
        state,
        codeChallenge,
        codeChallengeMethod,
        resource,
        csrf,
      })
    );
  });

  // Authorization Endpoint (POST consent submission)
  router.post("/authorize", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const clientId = typeof body.client_id === "string" ? body.client_id : "";
    const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri : "";
    const scope =
      typeof body.scope === "string" && body.scope.trim() ? body.scope.trim() : SCOPE_MAC_CONTROL;
    const state = typeof body.state === "string" ? body.state : "";
    const codeChallenge = typeof body.code_challenge === "string" ? body.code_challenge : "";
    const codeChallengeMethod =
      typeof body.code_challenge_method === "string" ? body.code_challenge_method : "";
    const resource = typeof body.resource === "string" ? body.resource : "";
    const csrf = typeof body.csrf === "string" ? body.csrf : "";
    const action = typeof body.action === "string" ? body.action : "deny";
    const passphrase = typeof body.passphrase === "string" ? body.passphrase : "";

    if (state.length > MAX_STATE_LENGTH) {
      res.status(400).send(`Invalid state length.`);
      return;
    }
    const client = store.getClient(clientId);
    if (!client || !redirectUri || !store.matchesStaticRedirectFallback(client, redirectUri)) {
      res.status(400).send("Invalid client_id or redirect_uri.");
      return;
    }
    if (!csrf || !store.consumeCsrfToken(csrf)) {
      const nextCsrf = store.issueCsrfToken();
      res.status(403).setHeader("Content-Type", "text/html; charset=utf-8").send(
        renderAuthorizeHtml({
          clientName: client.clientName,
          clientId: client.clientId,
          redirectUri,
          scope,
          state,
          codeChallenge,
          codeChallengeMethod,
          resource,
          csrf: nextCsrf,
          errorMessage: "授权页面会话已过期，请重新输入口令提交。",
        })
      );
      return;
    }

    if (action !== "approve") {
      const target = new URL(redirectUri);
      target.searchParams.set("error", "access_denied");
      if (state) target.searchParams.set("state", state);
      res.redirect(302, target.toString());
      return;
    }

    if (!codeChallenge || codeChallengeMethod !== "S256") {
      const target = new URL(redirectUri);
      target.searchParams.set("error", "invalid_request");
      target.searchParams.set("error_description", "PKCE S256 required");
      if (state) target.searchParams.set("state", state);
      res.redirect(302, target.toString());
      return;
    }

    const ip = getClientIp(req);
    const now = Date.now();
    const bucket = authFailBuckets.get(ip);
    if (bucket && bucket.resetAtMs > now && bucket.count >= 10) {
      const nextCsrf = store.issueCsrfToken();
      res.status(429).setHeader("Content-Type", "text/html; charset=utf-8").send(
        renderAuthorizeHtml({
          clientName: client.clientName,
          clientId: client.clientId,
          redirectUri,
          scope,
          state,
          codeChallenge,
          codeChallengeMethod,
          resource,
          csrf: nextCsrf,
          errorMessage: "密码尝试失败次数过多，请 15 分钟后再试。",
        })
      );
      return;
    }

    if (!passphrase || !timingSafeStringEqual(passphrase, config.ownerPassphrase)) {
      checkRateLimit(authFailBuckets, ip, 1000, 15 * 60 * 1000);
      const nextCsrf = store.issueCsrfToken();
      res.status(401).setHeader("Content-Type", "text/html; charset=utf-8").send(
        renderAuthorizeHtml({
          clientName: client.clientName,
          clientId: client.clientId,
          redirectUri,
          scope,
          state,
          codeChallenge,
          codeChallengeMethod,
          resource,
          csrf: nextCsrf,
          errorMessage: "Owner Passphrase 不正确，请检查本地控制台中的口令。",
        })
      );
      return;
    }

    authFailBuckets.delete(ip);
    const scopes = scope.split(/\s+/).filter(Boolean);
    const code = store.createAuthCode({
      clientId: client.clientId,
      redirectUri,
      codeChallenge,
      scopes: scopes.length ? scopes : [SCOPE_MAC_CONTROL],
      ...(resource ? { resource } : {}),
    });

    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    if (state) target.searchParams.set("state", state);
    res.redirect(302, target.toString());
  });

  // Token Endpoint
  router.post("/token", (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");

    const body = (req.body || {}) as Record<string, unknown>;
    const grantType = typeof body.grant_type === "string" ? body.grant_type : "";
    const auth = extractClientAuth(req);

    if (!auth.clientId) {
      res.status(400).json({ error: "invalid_request", error_description: "Missing client_id" });
      return;
    }

    const client = store.getClient(auth.clientId);
    if (!client) {
      res.status(401).json({ error: "invalid_client", error_description: "Unknown client_id" });
      return;
    }

    // Verify client_secret if confidential client
    if (client.clientSecretHash) {
      if (!auth.clientSecret || !timingSafeStringEqual(sha256Hex(auth.clientSecret), client.clientSecretHash)) {
        res.status(401).json({
          error: "invalid_client",
          error_description: "Invalid client_secret",
        });
        return;
      }
    }

    if (grantType === "authorization_code") {
      const code = typeof body.code === "string" ? body.code : "";
      const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri : "";
      const codeVerifier = typeof body.code_verifier === "string" ? body.code_verifier : "";
      const reqResource = typeof body.resource === "string" ? body.resource : undefined;

      if (!code || !redirectUri || !codeVerifier) {
        res.status(400).json({
          error: "invalid_request",
          error_description: "code, redirect_uri, and code_verifier are required",
        });
        return;
      }

      const codeRec = store.consumeAuthCode(code);
      if (!codeRec) {
        res.status(400).json({
          error: "invalid_grant",
          error_description: "Invalid, expired, or already-used authorization code",
        });
        return;
      }

      if (codeRec.clientId !== client.clientId || codeRec.redirectUri !== redirectUri) {
        res.status(400).json({
          error: "invalid_grant",
          error_description: "client_id or redirect_uri mismatch",
        });
        return;
      }

      if (codeRec.resource && reqResource && codeRec.resource !== reqResource) {
        res.status(400).json({
          error: "invalid_target",
          error_description: "Resource indicator mismatch",
        });
        return;
      }

      const computedChallenge = crypto
        .createHash("sha256")
        .update(codeVerifier, "ascii")
        .digest("base64url");
      if (!timingSafeStringEqual(computedChallenge, codeRec.codeChallenge)) {
        res.status(400).json({
          error: "invalid_grant",
          error_description: "PKCE code_verifier verification failed",
        });
        return;
      }

      const resource = reqResource || codeRec.resource || `${getPublicOrigin(req)}/mcp`;
      const tokens = store.mintTokenPair({
        clientId: client.clientId,
        scopes: codeRec.scopes,
        resource,
      });

      res.json({
        access_token: tokens.accessToken,
        token_type: "Bearer",
        expires_in: tokens.expiresIn,
        refresh_token: tokens.refreshToken,
        scope: codeRec.scopes.join(" "),
      });
      return;
    }

    if (grantType === "refresh_token") {
      const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : "";
      if (!refreshToken) {
        res.status(400).json({
          error: "invalid_request",
          error_description: "Missing refresh_token",
        });
        return;
      }
      const refreshRec = store.consumeRefreshToken(refreshToken, client.clientId);
      if (!refreshRec) {
        res.status(400).json({
          error: "invalid_grant",
          error_description: "Invalid or expired refresh_token",
        });
        return;
      }

      const tokens = store.mintTokenPair({
        clientId: client.clientId,
        scopes: refreshRec.scopes,
        resource: refreshRec.resource,
      });

      res.json({
        access_token: tokens.accessToken,
        token_type: "Bearer",
        expires_in: tokens.expiresIn,
        refresh_token: tokens.refreshToken,
        scope: refreshRec.scopes.join(" "),
      });
      return;
    }

    res.status(400).json({
      error: "unsupported_grant_type",
      error_description: `Unsupported grant_type: ${grantType}`,
    });
  });

  router.post("/revoke", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const token = typeof body.token === "string" ? body.token : "";
    if (token) {
      store.revokeToken(token);
    }
    res.status(200).json({ ok: true });
  });

  const requireBearerAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const origin = getPublicOrigin(req);
    const wwwAuth = `Bearer realm="mac-remote-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`;

    const authHeader = req.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.setHeader("WWW-Authenticate", wwwAuth);
      res.status(401).json({
        error: "unauthorized",
        error_description: "Missing Bearer access token",
      });
      return;
    }

    const token = authHeader.slice(7).trim();
    const tokenRec = store.verifyAccessToken(token);
    if (!tokenRec) {
      res.setHeader("WWW-Authenticate", wwwAuth);
      res.status(401).json({
        error: "invalid_token",
        error_description: "Access token is invalid or expired",
      });
      return;
    }

    let resourceUrl: URL | undefined;
    if (tokenRec.resource) {
      try {
        resourceUrl = new URL(tokenRec.resource);
      } catch {
        resourceUrl = undefined;
      }
    }

    req.auth = {
      token,
      clientId: tokenRec.clientId,
      scopes: tokenRec.scopes,
      expiresAt: tokenRec.expiresAt,
      ...(resourceUrl ? { resource: resourceUrl } : {}),
    };
    next();
  };

  return { router, requireBearerAuth };
}
