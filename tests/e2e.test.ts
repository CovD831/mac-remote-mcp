import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import http from "node:http";
import { promisify } from "node:util";
import { after, before, describe, it } from "node:test";
import { HELPER_BINARY } from "../src/config.js";
import { loadExternalModelsStore } from "../src/external-models.js";
import { withFileLockSync } from "../src/file-lock.js";
import { startServers } from "../src/index.js";
import { clearSecretCacheForTests, getSecret } from "../src/keychain.js";
import { dotStuffSmtpBody, loadQueueNotifyConfig, sendSmtpTrigger } from "../src/queue-notify.js";

const execFileAsync = promisify(execFile);

let tmpRoot = "";
let tmpDataDir = "";
let tmpWorkspace = "";
let tmpPluginsDir = "";
let prevDataDirEnv: string | undefined;
let prevPluginsDirEnv: string | undefined;
let mcpBase = "";
let mcpPort = 0;
let adminBase = "";
let adminPort = 0;
let adminToken = "";
let companionToken = "";
let ownerPassphrase = "";
let staticClientId = "";
let staticClientSecret = "";
let stopServers: (() => Promise<void>) | null = null;
let primaryAccessToken = "";
let primaryRefreshToken = "";
let primaryClientId = "";

function adminFetch(reqPath: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("X-Admin-Token", adminToken);
  return fetch(`${adminBase}${reqPath}`, { ...init, headers });
}

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

function extractCsrf(html: string): string {
  const m = html.match(/name="csrf"\s+value="([^"]+)"/);
  assert.ok(m, "Expected CSRF token hidden field in /authorize HTML");
  return m[1];
}

async function mcpPost(
  body: unknown,
  opts?: { token?: string; accept?: string }
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: opts?.accept ?? "application/json, text/event-stream",
  };
  if (opts?.token) {
    headers.Authorization = `Bearer ${opts.token}`;
  }
  const res = await fetch(`${mcpBase}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { rawText: text };
  }
  return { status: res.status, headers: res.headers, json };
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  token = primaryAccessToken
): Promise<{ isError?: boolean; text: string; raw: Record<string, unknown> }> {
  const res = await mcpPost(
    {
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name, arguments: args },
    },
    { token }
  );
  assert.equal(res.status, 200, `Expected HTTP 200 calling tool ${name}, got ${res.status}: ${JSON.stringify(res.json)}`);
  const result = (res.json.result || {}) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const text = (result.content || [])
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("\n");
  return { isError: result.isError, text, raw: res.json };
}

async function setAdminPolicy(patch: Record<string, unknown>): Promise<void> {
  const res = await adminFetch("/api/policy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  assert.equal(res.status, 200);
}

describe("mac-remote-mcp E2E", () => {
  before(async () => {
    prevDataDirEnv = process.env.MAC_REMOTE_MCP_DATA_DIR;
    prevPluginsDirEnv = process.env.ANTIGRAVITY_PLUGINS_DIR;
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mac-remote-mcp-e2e-"));
    tmpDataDir = path.join(tmpRoot, "data");
    tmpWorkspace = path.join(tmpRoot, "workspace");
    tmpPluginsDir = path.join(tmpRoot, "plugins");
    fs.mkdirSync(tmpWorkspace, { recursive: true });
    fs.mkdirSync(tmpPluginsDir, { recursive: true });
    process.env.MAC_REMOTE_MCP_DATA_DIR = tmpDataDir;
    process.env.ANTIGRAVITY_PLUGINS_DIR = tmpPluginsDir;

    const srv = await startServers({ mcpPort: 0, adminPort: 0, quiet: true });
    stopServers = srv.close;
    mcpBase = `http://127.0.0.1:${srv.mcpPort}`;
    mcpPort = srv.mcpPort;
    adminBase = `http://127.0.0.1:${srv.adminPort}`;
    adminPort = srv.adminPort;
    adminToken = srv.adminToken;
    companionToken = srv.companionToken;
    ownerPassphrase = srv.config.ownerPassphrase;
    staticClientId = srv.config.staticClientId;
    staticClientSecret = srv.config.staticClientSecret;

    await setAdminPolicy({ allowedRoots: [tmpWorkspace], approvalMode: "auto", paused: false });
  });

  after(async () => {
    delete process.env.MCP_DIALOG_MOCK;
    clearSecretCacheForTests();
    if (prevDataDirEnv === undefined) delete process.env.MAC_REMOTE_MCP_DATA_DIR;
    else process.env.MAC_REMOTE_MCP_DATA_DIR = prevDataDirEnv;
    if (prevPluginsDirEnv === undefined) delete process.env.ANTIGRAVITY_PLUGINS_DIR;
    else process.env.ANTIGRAVITY_PLUGINS_DIR = prevPluginsDirEnv;
    if (stopServers) await stopServers();
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("1. Rejects unauthenticated /mcp requests with 401 and RFC 9728 WWW-Authenticate", async () => {
    const postRes = await mcpPost({ jsonrpc: "2.0", id: 1, method: "initialize" });
    assert.equal(postRes.status, 401);
    const wwwAuth = postRes.headers.get("www-authenticate") || "";
    assert.match(wwwAuth, /Bearer/i);
    assert.match(wwwAuth, /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);

    const getRes = await fetch(`${mcpBase}/mcp`);
    assert.equal(getRes.status, 401);
    assert.match(getRes.headers.get("www-authenticate") || "", /resource_metadata=/);
  });

  it("2. Serves OAuth discovery metadata and honors reverse-proxy X-Forwarded-* headers", async () => {
    const fwdHeaders = {
      "X-Forwarded-Proto": "https",
      "X-Forwarded-Host": "mac-demo.trycloudflare.com",
    };

    const pr1 = await fetch(`${mcpBase}/.well-known/oauth-protected-resource`, { headers: fwdHeaders });
    assert.equal(pr1.status, 200);
    const pr1Json = (await pr1.json()) as Record<string, unknown>;
    assert.equal(pr1Json.resource, "https://mac-demo.trycloudflare.com/mcp");
    assert.deepEqual(pr1Json.authorization_servers, ["https://mac-demo.trycloudflare.com"]);

    const pr2 = await fetch(`${mcpBase}/.well-known/oauth-protected-resource/mcp`, { headers: fwdHeaders });
    assert.equal(pr2.status, 200);

    const asRes = await fetch(`${mcpBase}/.well-known/oauth-authorization-server`, { headers: fwdHeaders });
    assert.equal(asRes.status, 200);
    const asJson = (await asRes.json()) as Record<string, unknown>;
    assert.equal(asJson.issuer, "https://mac-demo.trycloudflare.com");
    assert.equal(asJson.authorization_endpoint, "https://mac-demo.trycloudflare.com/authorize");
    assert.equal(asJson.token_endpoint, "https://mac-demo.trycloudflare.com/token");
    assert.equal(asJson.registration_endpoint, "https://mac-demo.trycloudflare.com/register");
    assert.deepEqual(asJson.code_challenge_methods_supported, ["S256"]);

    const oidcRes = await fetch(`${mcpBase}/.well-known/openid-configuration`, { headers: fwdHeaders });
    assert.equal(oidcRes.status, 200);
  });

  it("3. Supports RFC 7591 DCR with 6+ Google redirect_uris and enforces strict redirect_uri allowlist", async () => {
    const badRes = await fetch(`${mcpBase}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Bad Client",
        redirect_uris: ["http://evil.example.com/callback"],
      }),
    });
    assert.equal(badRes.status, 400);

    const badHttpsRes = await fetch(`${mcpBase}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Bad HTTPS Client",
        redirect_uris: ["https://evil.example.com/callback"],
      }),
    });
    assert.equal(badHttpsRes.status, 400);

    const { challenge: staticCh } = pkcePair();
    const evilStaticAuth = new URL(`${mcpBase}/authorize`);
    evilStaticAuth.searchParams.set("response_type", "code");
    evilStaticAuth.searchParams.set("client_id", staticClientId);
    evilStaticAuth.searchParams.set("redirect_uri", "https://evil.googleusercontent.com/r");
    evilStaticAuth.searchParams.set("code_challenge", staticCh);
    evilStaticAuth.searchParams.set("code_challenge_method", "S256");
    const evilStaticRes = await fetch(evilStaticAuth);
    assert.equal(evilStaticRes.status, 400);

    const redirectUris = [
      "https://oauth-redirect.googleusercontent.com/r",
      "https://oauth-redirect-sandbox.googleusercontent.com/r",
      "https://gemini.google.com/oauth/callback",
      "https://gemini.google.com/u/0/oauth/callback",
      "https://gemini.google.com/u/1/oauth/callback",
      "http://localhost:7777/oauth/callback",
    ];
    const regRes = await fetch(`${mcpBase}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Gemini Web Mock",
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
      }),
    });
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as { client_id: string; redirect_uris: string[] };
    assert.ok(regJson.client_id);
    assert.equal(regJson.redirect_uris.length, 6);
    primaryClientId = regJson.client_id;
  });

  it("4. Completes OAuth 2.1 PKCE S256 flow with 3,000-char state, rejects bad passphrase/PKCE/reuse, and rotates refresh_token", async () => {
    const longState = "st_" + "a".repeat(3000);
    const redirectUri = "https://oauth-redirect.googleusercontent.com/r";
    const { verifier, challenge } = pkcePair();

    const authUrl = new URL(`${mcpBase}/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", primaryClientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", "mac:control");
    authUrl.searchParams.set("state", longState);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    // Wrong passphrase -> 401
    const get1 = await fetch(authUrl);
    assert.equal(get1.status, 200);
    const csrf1 = extractCsrf(await get1.text());

    const wrongPassRes = await fetch(`${mcpBase}/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        client_id: primaryClientId,
        redirect_uri: redirectUri,
        scope: "mac:control",
        state: longState,
        code_challenge: challenge,
        code_challenge_method: "S256",
        csrf: csrf1,
        action: "approve",
        passphrase: "wrong-password-123",
      }),
    });
    assert.equal(wrongPassRes.status, 401);
    const csrf2 = extractCsrf(await wrongPassRes.text());

    // Correct passphrase -> 302 with code & exact 3003-char state
    const okAuthRes = await fetch(`${mcpBase}/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        client_id: primaryClientId,
        redirect_uri: redirectUri,
        scope: "mac:control",
        state: longState,
        code_challenge: challenge,
        code_challenge_method: "S256",
        csrf: csrf2,
        action: "approve",
        passphrase: ownerPassphrase,
      }),
    });
    assert.equal(okAuthRes.status, 302);
    const loc1 = new URL(okAuthRes.headers.get("location") || "");
    const code1 = loc1.searchParams.get("code") || "";
    assert.ok(code1.length > 10);
    assert.equal(loc1.searchParams.get("state"), longState);

    // Wrong code_verifier fails
    const badPkceRes = await fetch(`${mcpBase}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: primaryClientId,
        code: code1,
        redirect_uri: redirectUri,
        code_verifier: "wrong-verifier-000",
      }),
    });
    assert.equal(badPkceRes.status, 400);

    // Obtain fresh code #2 for valid exchange
    const get2 = await fetch(authUrl);
    const csrf3 = extractCsrf(await get2.text());
    const okAuth2 = await fetch(`${mcpBase}/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        client_id: primaryClientId,
        redirect_uri: redirectUri,
        scope: "mac:control",
        state: longState,
        code_challenge: challenge,
        code_challenge_method: "S256",
        csrf: csrf3,
        action: "approve",
        passphrase: ownerPassphrase,
      }),
    });
    const code2 = new URL(okAuth2.headers.get("location") || "").searchParams.get("code") || "";

    const tokenRes = await fetch(`${mcpBase}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: primaryClientId,
        code: code2,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
    };
    assert.equal(tokenJson.token_type, "Bearer");
    assert.ok(tokenJson.access_token.startsWith("macat_"));
    assert.ok(tokenJson.refresh_token.startsWith("macrt_"));

    // Replay of code2 must fail
    const replayRes = await fetch(`${mcpBase}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: primaryClientId,
        code: code2,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    assert.equal(replayRes.status, 400);

    // Refresh token rotation
    const refreshRes = await fetch(`${mcpBase}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: primaryClientId,
        refresh_token: tokenJson.refresh_token,
      }),
    });
    assert.equal(refreshRes.status, 200);
    const rotated = (await refreshRes.json()) as { access_token: string; refresh_token: string };
    assert.notEqual(rotated.refresh_token, tokenJson.refresh_token);

    // Old refresh token is now invalid
    const staleRefreshRes = await fetch(`${mcpBase}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: primaryClientId,
        refresh_token: tokenJson.refresh_token,
      }),
    });
    assert.equal(staleRefreshRes.status, 400);

    primaryAccessToken = rotated.access_token;
    primaryRefreshToken = rotated.refresh_token;
    assert.ok(primaryRefreshToken);
  });

  it("5. Supports pre-registered static client credentials with Basic and POST auth", async () => {
    const redirectUri = "https://oauth-redirect.googleusercontent.com/r";
    const { verifier, challenge } = pkcePair();

    const authUrl = new URL(`${mcpBase}/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", staticClientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("state", "static-test");
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    const getRes = await fetch(authUrl);
    assert.equal(getRes.status, 200);
    const csrf = extractCsrf(await getRes.text());

    const postAuth = await fetch(`${mcpBase}/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        client_id: staticClientId,
        redirect_uri: redirectUri,
        scope: "mac:control",
        state: "static-test",
        code_challenge: challenge,
        code_challenge_method: "S256",
        csrf,
        action: "approve",
        passphrase: ownerPassphrase,
      }),
    });
    const code = new URL(postAuth.headers.get("location") || "").searchParams.get("code") || "";
    assert.ok(code);

    const basicCreds = Buffer.from(`${staticClientId}:${staticClientSecret}`).toString("base64");
    const tokenRes = await fetch(`${mcpBase}/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basicCreds}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const tokenData = (await tokenRes.json()) as { access_token: string; refresh_token: string };

    // Verify client_secret_post works on refresh_token too
    const refreshPost = await fetch(`${mcpBase}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: staticClientId,
        client_secret: staticClientSecret,
        refresh_token: tokenData.refresh_token,
      }),
    });
    assert.equal(refreshPost.status, 200);
  });

  it("6. Handles authenticated MCP initialize & tools/list with either Accept header and exposes no policy mutation tool", async () => {
    const initPayload = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "e2e-client", version: "1.0.0" },
      },
    };

    // Accept: application/json only
    const initJsonOnly = await mcpPost(initPayload, {
      token: primaryAccessToken,
      accept: "application/json",
    });
    assert.equal(initJsonOnly.status, 200);
    assert.ok((initJsonOnly.json.result as Record<string, unknown>)?.serverInfo);

    // Accept: application/json, text/event-stream
    const listRes = await mcpPost(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { token: primaryAccessToken, accept: "application/json, text/event-stream" }
    );
    assert.equal(listRes.status, 200);
    const tools = ((listRes.json.result as { tools?: Array<{ name: string }> })?.tools || []).map(
      (t) => t.name
    );
    for (const expected of [
      "get_policy_status",
      "list_directory",
      "read_file",
      "search_files",
      "write_file",
      "edit_file",
      "file_ops",
      "run_shell",
      "system_info",
      "open_application",
      "run_applescript",
      "clipboard",
      "send_notification",
      "take_screenshot",
      "list_windows",
      "get_ui_elements",
      "gui_action",
    ]) {
      assert.ok(tools.includes(expected), `Expected tool ${expected} in tools/list`);
    }
    assert.ok(!tools.some((t) => t.includes("set_mode") || t.includes("update_policy")));
    assert.ok(!tools.includes("external_worker_run"), "external_worker_run must not be exposed on remote 3847 MCP");
    assert.ok(!tools.includes("external_ask"), "external_ask must not be exposed on remote 3847 MCP");

    // Authenticated GET /mcp returns 405 Method Not Allowed
    const getAuthed = await fetch(`${mcpBase}/mcp`, {
      headers: { Authorization: `Bearer ${primaryAccessToken}` },
    });
    assert.equal(getAuthed.status, 405);
  });

  it("7. Enforces Strict, Auto, Turbo, Paused policies, sensitive-path blocks, catastrophic blocks, and audit logging", async () => {
    const testFile = path.join(tmpWorkspace, "hello.txt");

    // STRICT MODE
    await setAdminPolicy({ approvalMode: "strict", paused: false });
    process.env.MCP_DIALOG_MOCK = "deny";
    const strictDenied = await callTool("write_file", { path: testFile, content: "v1" });
    assert.equal(strictDenied.isError, true);
    assert.match(strictDenied.text, /denied_user/);

    process.env.MCP_DIALOG_MOCK = "allow";
    const strictAllowed = await callTool("write_file", { path: testFile, content: "v1" });
    assert.ok(!strictAllowed.isError);

    // AUTO MODE
    await setAdminPolicy({ approvalMode: "auto", paused: false });
    process.env.MCP_DIALOG_MOCK = "deny";
    // Safe write inside allowedRoots succeeds without dialog
    const autoWrite = await callTool("edit_file", {
      path: testFile,
      target: "v1",
      replacement: "v2",
    });
    assert.ok(!autoWrite.isError, autoWrite.text);

    // Safe read-only shell succeeds without dialog
    const safeShell = await callTool("run_shell", { command: "echo safe_ok", cwd: tmpWorkspace });
    assert.ok(!safeShell.isError, safeShell.text);
    assert.match(safeShell.text, /safe_ok/);

    // Compound shell triggers dialog -> denied when mock=deny, allowed when mock=allow
    const elevatedDenied = await callTool("run_shell", {
      command: "touch compound.txt && echo compound_ok",
      cwd: tmpWorkspace,
    });
    assert.equal(elevatedDenied.isError, true);
    assert.match(elevatedDenied.text, /denied_user/);

    process.env.MCP_DIALOG_MOCK = "allow";
    const elevatedAllowed = await callTool("run_shell", {
      command: "touch compound.txt && echo compound_ok",
      cwd: tmpWorkspace,
    });
    assert.ok(!elevatedAllowed.isError, elevatedAllowed.text);
    assert.match(elevatedAllowed.text, /compound_ok/);

    // TURBO MODE
    await setAdminPolicy({ approvalMode: "turbo", paused: false });
    process.env.MCP_DIALOG_MOCK = "deny"; // Even if mock says deny, turbo skips dialog for valid tools
    const turboShell = await callTool("run_shell", {
      command: "touch turbo.txt && echo turbo_ok",
      cwd: tmpWorkspace,
    });
    assert.ok(!turboShell.isError, turboShell.text);
    assert.match(turboShell.text, /turbo_ok/);

    // Hardcoded guardrails MUST still block in Turbo mode!
    const sshRead = await callTool("read_file", { path: "~/.ssh/id_rsa" });
    assert.equal(sshRead.isError, true);
    assert.match(sshRead.text, /denied_blocked/);

    const dataRead = await callTool("read_file", { path: path.join(tmpDataDir, "config.json") });
    assert.equal(dataRead.isError, true);
    assert.match(dataRead.text, /denied_blocked/);

    const rmRoot = await callTool("run_shell", { command: "rm -rf /", cwd: tmpWorkspace });
    assert.equal(rmRoot.isError, true);
    assert.match(rmRoot.text, /denied_blocked/);

    // Unified allowedRoots enforcement for BOTH reads and writes in Turbo mode
    const outsideFile = path.join(tmpRoot, "outside.txt");
    const outsidePng = path.join(tmpRoot, "outside.png");
    fs.writeFileSync(outsideFile, "outside-secret\n", "utf8");
    fs.writeFileSync(outsidePng, "not-read", "utf8");

    const outRead = await callTool("read_file", { path: outsideFile });
    assert.equal(outRead.isError, true);
    assert.match(outRead.text, /denied_blocked/);

    const outList = await callTool("list_directory", { path: tmpRoot });
    assert.equal(outList.isError, true);
    assert.match(outList.text, /denied_blocked/);

    const outSearch = await callTool("search_files", { rootPath: tmpRoot, pattern: "*" });
    assert.equal(outSearch.isError, true);
    assert.match(outSearch.text, /denied_blocked/);

    const outImg = await callTool("read_image", { path: outsidePng });
    assert.equal(outImg.isError, true);
    assert.match(outImg.text, /denied_blocked/);

    const outWrite = await callTool("write_file", { path: outsideFile, content: "overwrite" });
    assert.equal(outWrite.isError, true);
    assert.match(outWrite.text, /denied_blocked/);

    // Shell guardrails block targeting local admin control plane, admin.token, and Keychain CLI
    const curlAdmin = await callTool("run_shell", {
      command: `curl -s http://127.0.0.1:${adminPort}/api/state`,
      cwd: tmpWorkspace,
    });
    assert.equal(curlAdmin.isError, true);
    assert.match(curlAdmin.text, /denied_blocked/);

    const readAdminTokenShell = await callTool("run_shell", {
      command: "cat admin.token",
      cwd: tmpWorkspace,
    });
    assert.equal(readAdminTokenShell.isError, true);
    assert.match(readAdminTokenShell.text, /denied_blocked/);

    const keychainDumpShell = await callTool("run_shell", {
      command: "security find-generic-password -s com.mac-remote-mcp.secrets -w",
      cwd: tmpWorkspace,
    });
    assert.equal(keychainDumpShell.isError, true);
    assert.match(keychainDumpShell.text, /denied_blocked/);

    // PAUSED MODE
    await setAdminPolicy({ paused: true });
    const pausedRead = await callTool("read_file", { path: testFile });
    assert.equal(pausedRead.isError, true);
    assert.match(pausedRead.text, /denied_paused/);

    const statusDuringPause = await callTool("get_policy_status", {});
    assert.ok(!statusDuringPause.isError);
    assert.match(statusDuringPause.text, /"paused": true/);

    await setAdminPolicy({ paused: false, approvalMode: "auto" });

    // Audit log recorded calls
    const auditRes = await adminFetch("/api/audit?limit=50");
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as { entries: Array<{ tool: string; decision: string }> };
    assert.ok(auditJson.entries.some((e) => e.tool === "run_shell" && e.decision === "denied_blocked"));
    assert.ok(auditJson.entries.some((e) => e.tool === "read_file" && e.decision === "denied_paused"));
  });

  it("8. Protects local Admin API with random token, scoped CORS, DNS rebinding/CSRF guards, and revoking all tokens", async () => {
    const adminUrl = new URL(adminBase);
    const rawHttp = (
      method: string,
      reqPath: string,
      headers: Record<string, string>,
      body?: string
    ): Promise<number> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: Number(adminUrl.port),
            path: reqPath,
            method,
            headers,
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
          }
        );
        req.on("error", reject);
        if (body) req.write(body);
        req.end();
      });

    // Unauthenticated requests to /api/* must fail with 401
    const unauthState = await fetch(`${adminBase}/api/state`);
    assert.equal(unauthState.status, 401);

    const unauthPolicy = await fetch(`${adminBase}/api/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvalMode: "turbo" }),
    });
    assert.equal(unauthPolicy.status, 401);

    // /api/health is public and exposes no secrets
    const healthRes = await fetch(`${adminBase}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.credentials, undefined);

    // Arbitrary localhost CORS is blocked (no Access-Control-Allow-Origin header)
    const corsStateRes = await adminFetch("/api/state", {
      headers: { Origin: "http://localhost:5173" },
    });
    assert.equal(corsStateRes.status, 200);
    assert.equal(corsStateRes.headers.get("access-control-allow-origin"), null);

    // Companion-scoped token works ONLY on companion routes and is rejected on admin routes
    const compStateRes = await fetch(`${adminBase}/api/state`, {
      headers: { "X-Companion-Token": companionToken },
    });
    assert.equal(compStateRes.status, 401);

    const compPolicyRes = await fetch(`${adminBase}/api/policy`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Companion-Token": companionToken,
      },
      body: JSON.stringify({ approvalMode: "turbo" }),
    });
    assert.equal(compPolicyRes.status, 401);

    const compRoutingRes = await fetch(`${adminBase}/api/external-models/routing`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Companion-Token": companionToken,
        Origin: "https://127.0.0.1:9443",
      },
      body: JSON.stringify({ mode: "off" }),
    });
    assert.equal(compRoutingRes.status, 200);
    assert.equal(compRoutingRes.headers.get("access-control-allow-origin"), "https://127.0.0.1:9443");

    // Companion live-session endpoint: auth guard, validation, strict CORS, and non-fallback empty result
    const liveUnauth = await fetch(`${adminBase}/api/companion/live-session?conversationId=11111111-1111-1111-1111-111111111111`);
    assert.equal(liveUnauth.status, 401);

    const liveInvalid = await fetch(`${adminBase}/api/companion/live-session?conversationId=../etc`, {
      headers: { "X-Companion-Token": companionToken },
    });
    assert.equal(liveInvalid.status, 400);

    const liveOk = await fetch(`${adminBase}/api/companion/live-session?conversationId=`, {
      headers: {
        "X-Companion-Token": companionToken,
        Origin: "https://127.0.0.1:62187",
      },
    });
    assert.equal(liveOk.status, 200);
    assert.equal(liveOk.headers.get("access-control-allow-origin"), "https://127.0.0.1:62187");
    const liveJson = (await liveOk.json()) as { ok: boolean; liveSession: unknown };
    assert.equal(liveJson.ok, true);
    assert.equal(liveJson.liveSession, null);

    const rebindStatus = await rawHttp("GET", "/api/state", {
      Host: "evil.example.com",
      "X-Admin-Token": adminToken,
    });
    assert.equal(rebindStatus, 403);

    const csrfStatus = await rawHttp(
      "POST",
      "/api/policy",
      {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
        "X-Admin-Token": adminToken,
      },
      JSON.stringify({ approvalMode: "turbo" })
    );
    assert.equal(csrfStatus, 403);

    // Root returns clean JSON status (no redundant HTML console)
    const rootRes = await fetch(`${adminBase}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get("content-type") || "", /application\/json/i);
    const rootJson = (await rootRes.json()) as { ok: boolean; service: string };
    assert.equal(rootJson.ok, true);
    assert.equal(rootJson.service, "mac-remote-mcp-admin");

    // Revoke all tokens -> existing Bearer token must immediately return 401
    const revokeRes = await adminFetch("/api/tokens/revoke-all", { method: "POST" });
    assert.equal(revokeRes.status, 200);

    const postAfterRevoke = await mcpPost(
      { jsonrpc: "2.0", id: 99, method: "tools/list" },
      { token: primaryAccessToken }
    );
    assert.equal(postAfterRevoke.status, 401);
  });

  it("9. Native Swift helper binary returns valid JSON for check-permissions, screen-info, and windows", async () => {
    for (const cmd of ["check-permissions", "screen-info", "windows"]) {
      const { stdout } = await execFileAsync(HELPER_BINARY, [cmd], { timeout: 5000 });
      const parsed = JSON.parse(stdout) as { ok?: boolean };
      assert.equal(parsed.ok, true, `Expected ok:true for helper command ${cmd}`);
    }
  });

  it("10. Async collaboration Keychain secret storage, SMTP dot-stuffing, header validation, and skill install", async () => {
    // 1. Validation rejects invalid email
    const badEmailRes = await adminFetch("/api/queue/notify-save-and-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gmailUser: "not-an-email", gmailAppPassword: "fake test password 0000" }),
    });
    assert.equal(badEmailRes.status, 400);

    // 2. Save + test with spaces in 16-char app password -> auto-stripped, stored in Keychain, scrubbed from notify.json
    process.env.MCP_NOTIFY_MOCK = "ok";
    const saveTestRes = await adminFetch("/api/queue/notify-save-and-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gmailUser: "  collab.user@gmail.com  ",
        gmailAppPassword: "fake test password 0000",
      }),
    });
    assert.equal(saveTestRes.status, 200);
    const saveTestJson = (await saveTestRes.json()) as {
      ok: boolean;
      saved: boolean;
      tested: boolean;
      queueNotify: { enabled: boolean; gmailUser: string; hasAppPassword: boolean; subjectTag: string };
    };
    assert.equal(saveTestJson.ok, true);
    assert.equal(saveTestJson.saved, true);
    assert.equal(saveTestJson.tested, true);
    assert.equal(saveTestJson.queueNotify.enabled, true);
    assert.equal(saveTestJson.queueNotify.gmailUser, "collab.user@gmail.com");
    assert.equal(saveTestJson.queueNotify.hasAppPassword, true);
    assert.equal(saveTestJson.queueNotify.subjectTag, "[MCP-QUEUE]");

    // Verify stored notify.json contains ZERO plaintext password
    const storedNotify = JSON.parse(
      fs.readFileSync(path.join(tmpDataDir, "notify.json"), "utf8")
    ) as { senderPassword: string; gmailAppPassword: string; passwordInKeychain?: boolean };
    assert.equal(storedNotify.senderPassword, "");
    assert.equal(storedNotify.gmailAppPassword, "");
    assert.equal(storedNotify.passwordInKeychain, true);
    assert.equal(loadQueueNotifyConfig().senderPassword, "faketestpassword0000");

    // 3. Legacy plaintext migration: writing plaintext to notify.json auto-migrates to Keychain and scrubs file
    const notifyDiskPath = path.join(tmpDataDir, "notify.json");
    const rawDisk = JSON.parse(fs.readFileSync(notifyDiskPath, "utf8")) as Record<string, unknown>;
    rawDisk.senderPassword = "legacy-secret-pass";
    rawDisk.gmailAppPassword = "legacy-secret-pass";
    fs.writeFileSync(notifyDiskPath, JSON.stringify(rawDisk, null, 2));
    const migrated = loadQueueNotifyConfig();
    assert.equal(migrated.senderPassword, "legacy-secret-pass");
    const scrubbedDisk = JSON.parse(fs.readFileSync(notifyDiskPath, "utf8")) as {
      senderPassword: string;
      gmailAppPassword: string;
    };
    assert.equal(scrubbedDisk.senderPassword, "");
    assert.equal(scrubbedDisk.gmailAppPassword, "");

    // Verify SMTP RFC 5321 dot-stuffing & CRLF header-injection rejection
    assert.equal(
      dotStuffSmtpBody("hello\n.dot\n..two\n./file.ts"),
      "hello\r\n..dot\r\n...two\r\n../file.ts"
    );
    await assert.rejects(
      sendSmtpTrigger({
        senderEmail: "bad\r\n@gmail.com",
        senderPassword: "pass",
        recipientEmail: "ok@gmail.com",
        subject: "test",
        body: "body",
      })
    );
    await assert.rejects(
      sendSmtpTrigger({
        senderEmail: "ok@gmail.com",
        senderPassword: "pass",
        recipientEmail: "bad\n@gmail.com",
        subject: "test",
        body: "body",
      })
    );

    // 4. Re-saving with blank password preserves existing password in Keychain
    const preservePassRes = await adminFetch("/api/queue/notify-save-and-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gmailUser: "collab.user@gmail.com", gmailAppPassword: "" }),
    });
    assert.equal(preservePassRes.status, 200);
    const preservePassJson = (await preservePassRes.json()) as { ok: boolean; tested: boolean };
    assert.equal(preservePassJson.ok, true);
    assert.equal(preservePassJson.tested, true);

    // 5. Hot-reload works immediately when submitting a queue task
    const submitRes = await adminFetch("/api/queue/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Hot Reload Check", prompt: "Verify trigger email", project: "mac-remote-mcp" }),
    });
    assert.equal(submitRes.status, 200);
    const submitJson = (await submitRes.json()) as { ok: boolean; emailTriggered: boolean };
    assert.equal(submitJson.ok, true);
    assert.equal(submitJson.emailTriggered, true);

    // 6. SMTP error still reports saved:true, tested:false
    process.env.MCP_NOTIFY_MOCK = "fail";
    const failRes = await adminFetch("/api/queue/notify-save-and-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gmailUser: "collab.user@gmail.com" }),
    });
    assert.equal(failRes.status, 500);
    const failJson = (await failRes.json()) as { ok: boolean; saved: boolean; tested: boolean; error: string };
    assert.equal(failJson.ok, false);
    assert.equal(failJson.saved, true);
    assert.equal(failJson.tested, false);
    assert.match(failJson.error, /535/);
    delete process.env.MCP_NOTIFY_MOCK;

    // 7. One-click Antigravity skill install endpoint works and /api/state reflects installed=true
    const installRes = await adminFetch("/api/skills/install-antigravity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(installRes.status, 200);
    const installJson = (await installRes.json()) as { ok: boolean; installed: boolean };
    assert.equal(installJson.ok, true);
    assert.equal(installJson.installed, true);

    const stateRes = await adminFetch("/api/state");
    assert.equal(stateRes.status, 200);
    const stateJson = (await stateRes.json()) as {
      environment: { antigravitySkillInstalled: boolean };
      queueNotify: { enabled: boolean; gmailUser: string; hasAppPassword: boolean };
    };
    assert.equal(stateJson.environment.antigravitySkillInstalled, true);
    assert.equal(stateJson.queueNotify.gmailUser, "collab.user@gmail.com");
  });

  it("11. Google Drive sync route exports inbox tasks and auto-completes from outbox", async () => {
    const fakeDriveRoot = path.join(tmpWorkspace, "fake-google-drive");
    fs.mkdirSync(fakeDriveRoot, { recursive: true });

    // 1. Configure Drive route (hybrid) -> creates inbox/outbox/archive
    const cfgRes = await adminFetch("/api/queue/drive-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "drive", driveRoot: fakeDriveRoot }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as {
      ok: boolean;
      driveBridge: { mode: string; ready: boolean; inboxDir: string; outboxDir: string };
    };
    assert.equal(cfgJson.ok, true);
    assert.equal(cfgJson.driveBridge.mode, "drive");
    assert.equal(cfgJson.driveBridge.ready, true);
    assert.ok(fs.existsSync(cfgJson.driveBridge.inboxDir));
    assert.ok(fs.existsSync(cfgJson.driveBridge.outboxDir));

    // 2. Submit task -> exported to Drive inbox/<taskId>.md
    const submitRes = await adminFetch("/api/queue/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Drive Route E2E",
        prompt: "Analyze architecture via Google Drive route",
        project: "mac-remote-mcp",
        skipNotify: true,
      }),
    });
    assert.equal(submitRes.status, 200);
    const submitJson = (await submitRes.json()) as {
      ok: boolean;
      driveMode: string;
      driveExported: boolean;
      driveFilePath?: string;
      task: { id: string; status: string };
    };
    assert.equal(submitJson.ok, true);
    assert.equal(submitJson.driveMode, "drive");
    assert.equal(submitJson.driveExported, true);
    assert.ok(submitJson.driveFilePath && fs.existsSync(submitJson.driveFilePath));
    const inboxText = fs.readFileSync(submitJson.driveFilePath, "utf8");
    assert.match(inboxText, /Analyze architecture via Google Drive route/);

    // 3. Simulate Gemini Web writing raw JSON result to Drive outbox/<taskId>-result.json
    const driveOutFile = path.join(cfgJson.driveBridge.outboxDir, `${submitJson.task.id}-result.json`);
    fs.writeFileSync(
      driveOutFile,
      JSON.stringify({
        summary: "Drive Result JSON verified",
        resultMarkdown: "# Drive Result\n\nGoogle Drive route verified successfully.\n",
      }),
      "utf8"
    );

    // 4. Poll /api/queue -> auto-completes local task & archives inbox file
    const qRes = await adminFetch("/api/queue");
    assert.equal(qRes.status, 200);
    const qJson = (await qRes.json()) as {
      ok: boolean;
      tasks: Array<{ id: string; status: string; progress: number; resultSummary?: string; resultPath?: string }>;
    };
    const syncedTask = qJson.tasks.find((t) => t.id === submitJson.task.id);
    assert.ok(syncedTask, "Expected synced task in queue");
    assert.equal(syncedTask.status, "completed");
    assert.equal(syncedTask.progress, 100);
    assert.match(syncedTask.resultSummary || "", /Drive Result/);
    assert.ok(syncedTask.resultPath && fs.existsSync(syncedTask.resultPath));
    assert.ok(!fs.existsSync(submitJson.driveFilePath), "Expected inbox file to be archived after completion");
  });

  it("12. Single global dispatch mode, rotation, quick-claim, telemetry overview, and 4 real extensions", async () => {
    // 1. Default mode is safe_semi_auto and global dispatcher uses 30/40 thresholds
    const d0Res = await adminFetch("/api/dispatch");
    assert.equal(d0Res.status, 200);
    const d0 = (await d0Res.json()) as {
      ok: boolean;
      dispatchMode: string;
      experimentalRiskAccepted: boolean;
      global: {
        generation: number;
        warnThreshold: number;
        rotateThreshold: number;
        quickClaimPrompt: string;
        wakeupPrompt: string;
      };
    };
    assert.equal(d0.ok, true);
    assert.equal(d0.dispatchMode, "safe_semi_auto");
    assert.equal(d0.global.warnThreshold, 30);
    assert.equal(d0.global.rotateThreshold, 40);
    assert.ok(d0.global.quickClaimPrompt.length > 10);
    assert.match(d0.global.wakeupPrompt, /queue_register_dispatcher/);

    // 2. Rejects experimental_auto without explicit riskAccepted
    const rejectRes = await adminFetch("/api/dispatch/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "experimental_auto" }),
    });
    assert.equal(rejectRes.status, 400);

    // 3. Accepts experimental_auto with riskAccepted=true, then switches back to safe_semi_auto
    const acceptRes = await adminFetch("/api/dispatch/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "experimental_auto", riskAccepted: true }),
    });
    assert.equal(acceptRes.status, 200);
    const accJson = (await acceptRes.json()) as { ok: boolean; dispatchMode: string };
    assert.equal(accJson.dispatchMode, "experimental_auto");

    await adminFetch("/api/dispatch/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "safe_semi_auto" }),
    });

    // 4. Global rotate increments generation and resets dispatchCount
    const prevGen = d0.global.generation;
    const rotRes = await adminFetch("/api/dispatch/global/rotate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(rotRes.status, 200);
    const rotJson = (await rotRes.json()) as {
      ok: boolean;
      global: { generation: number; dispatchCount: number; routeKey: string };
      wakeupPrompt: string;
    };
    assert.equal(rotJson.ok, true);
    assert.equal(rotJson.global.generation, prevGen + 1);
    assert.equal(rotJson.global.dispatchCount, 0);
    assert.equal(rotJson.global.routeKey, `global-v${prevGen + 1}`);

    // 5. Instant quick-claim endpoint returns concise claim prompt
    const claimRes = await adminFetch("/api/dispatch/quick-claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(claimRes.status, 200);
    const claimJson = (await claimRes.json()) as { ok: boolean; prompt: string; copied: boolean };
    assert.equal(claimJson.ok, true);
    assert.equal(claimJson.copied, true);
    assert.ok(claimJson.prompt.length > 10);

    // 6. Telemetry overview & extensions list (only 4 real items; dead shells removed)
    const telRes = await adminFetch("/api/telemetry/overview");
    assert.equal(telRes.status, 200);
    const telJson = (await telRes.json()) as { ok: boolean; telemetry: { heatmap12Weeks: unknown[] } };
    assert.equal(telJson.ok, true);
    assert.equal(telJson.telemetry.heatmap12Weeks.length, 84);

    const extListRes = await adminFetch("/api/extensions");
    assert.equal(extListRes.status, 200);
    const extListJson = (await extListRes.json()) as {
      ok: boolean;
      extensions: Array<{ id: string; enabled: boolean }>;
    };
    assert.equal(extListJson.extensions.length, 4);
    assert.ok(!extListJson.extensions.some((e) => e.id === "ag-session-branch" || e.id === "ag-liquid-beam"));

    const extRes = await adminFetch("/api/extensions/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "ag-i18n-compact", enabled: true }),
    });
    assert.equal(extRes.status, 200);
    const extJson = (await extRes.json()) as {
      ok: boolean;
      extensions: Array<{ id: string; enabled: boolean }>;
    };
    assert.equal(extJson.ok, true);
    assert.equal(extJson.extensions.find((e) => e.id === "ag-i18n-compact")?.enabled, true);
  });

  it("13. External models Keychain storage, API key redaction, routing, and secret cleanup on delete", async () => {
    // 1. Add Magpie local gateway provider
    const p1Res = await adminFetch("/api/external-models/provider", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Magpie 本机",
        kind: "magpie",
        baseUrl: "http://127.0.0.1:47390",
        models: ["claude-sonnet-4", "deepseek-v3"],
        autoSync: false,
      }),
    });
    assert.equal(p1Res.status, 200);
    const p1 = (await p1Res.json()) as {
      ok: boolean;
      provider: { id: string; hasApiKey: boolean; apiKey?: string };
    };
    assert.equal(p1.ok, true);
    assert.equal(p1.provider.apiKey, undefined);

    // 2. Add a second custom OpenAI-compatible URL + API Key provider
    const p2Res = await adminFetch("/api/external-models/provider", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "DeepSeek 官方",
        kind: "openai",
        baseUrl: "https://api.deepseek.com",
        apiKey: "sk-test-secret-12345",
        models: ["deepseek-chat", "deepseek-reasoner"],
        autoSync: false,
      }),
    });
    assert.equal(p2Res.status, 200);
    const p2 = (await p2Res.json()) as {
      ok: boolean;
      provider: { id: string; hasApiKey: boolean; apiKey?: string };
      externalModels: { providers: Array<{ id: string; apiKey?: string }>; availableModels: unknown[] };
    };
    assert.equal(p2.ok, true);
    assert.equal(p2.provider.hasApiKey, true);
    assert.equal(p2.provider.apiKey, undefined);
    assert.equal(p2.externalModels.providers.length, 2);
    assert.equal(p2.externalModels.availableModels.length, 4);

    // Verify disk file has zero plaintext apiKey while Keychain hydrates in memory
    const diskExt = JSON.parse(
      fs.readFileSync(path.join(tmpDataDir, "external-models.json"), "utf8")
    ) as { providers: Array<{ id: string; apiKey: string }> };
    const diskP2 = diskExt.providers.find((x) => x.id === p2.provider.id);
    assert.ok(diskP2);
    assert.equal(diskP2.apiKey, "");
    const memStore = loadExternalModelsStore();
    assert.equal(memStore.providers.find((x) => x.id === p2.provider.id)?.apiKey, "sk-test-secret-12345");

    // 3. Switch to Orchestrator routing (Native Planner + DeepSeek Executor)
    const rRes = await adminFetch("/api/external-models/routing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "orchestrator",
        plannerModel: { providerId: "native", modelId: "Antigravity Native" },
        executorModel: { providerId: p2.provider.id, modelId: "deepseek-chat" },
      }),
    });
    assert.equal(rRes.status, 200);
    const rJson = (await rRes.json()) as {
      ok: boolean;
      externalModels: { routing: { mode: string; executorModel: { modelId: string } } };
    };
    assert.equal(rJson.externalModels.routing.mode, "orchestrator");
    assert.equal(rJson.externalModels.routing.executorModel.modelId, "deepseek-chat");

    // 4. Delete provider and verify routing cleanup AND Keychain secret deletion
    const delRes = await adminFetch("/api/external-models/provider/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: p2.provider.id }),
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as {
      ok: boolean;
      externalModels: { providers: unknown[]; routing: { executorModel: { providerId: string } } };
    };
    assert.equal(delJson.externalModels.providers.length, 1);
    assert.equal(delJson.externalModels.routing.executorModel.providerId, "");
    assert.equal(getSecret(`ext-provider:${p2.provider.id}`), "");
  });

  it("14. Concurrency protection: atomic queue claim prevents double-claim & file lock recovers from stale .lock", async () => {
    // Re-issue an access token via static client since test 8 revoked all tokens
    const redirectUri = "https://oauth-redirect.googleusercontent.com/r";
    const { verifier, challenge } = pkcePair();
    const authUrl = new URL(`${mcpBase}/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", staticClientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("state", "lock-test");
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    const getRes = await fetch(authUrl);
    const csrf = extractCsrf(await getRes.text());
    const postAuth = await fetch(`${mcpBase}/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        client_id: staticClientId,
        redirect_uri: redirectUri,
        scope: "mac:control",
        state: "lock-test",
        code_challenge: challenge,
        code_challenge_method: "S256",
        csrf,
        action: "approve",
        passphrase: ownerPassphrase,
      }),
    });
    const code = new URL(postAuth.headers.get("location") || "").searchParams.get("code") || "";
    const tokenRes = await fetch(`${mcpBase}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: staticClientId,
        client_secret: staticClientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const freshToken = ((await tokenRes.json()) as { access_token: string }).access_token;

    // Submit a task and ensure claiming it twice only succeeds once
    const subRes = await adminFetch("/api/queue/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Atomic Claim Check",
        prompt: "Only one worker should claim this task",
        skipNotify: true,
      }),
    });
    assert.equal(subRes.status, 200);
    const subTaskId = ((await subRes.json()) as { task: { id: string } }).task.id;

    const [claimA, claimB] = await Promise.all([
      callTool("queue_claim_task", { taskId: subTaskId }, freshToken),
      callTool("queue_claim_task", { taskId: subTaskId }, freshToken),
    ]);
    const resA = JSON.parse(claimA.text) as { hasTask: boolean };
    const resB = JSON.parse(claimB.text) as { hasTask: boolean };
    assert.equal([resA.hasTask, resB.hasTask].filter(Boolean).length, 1);

    // Verify stale .lock recovery and cleanup
    const lockTarget = path.join(tmpRoot, "lock-target.json");
    const staleLock = `${lockTarget}.lock`;
    fs.writeFileSync(staleLock, "999999\n0\n", "utf8");
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(staleLock, past, past);

    const lockOut = withFileLockSync(
      lockTarget,
      () => {
        fs.writeFileSync(lockTarget, "{\"ok\":true}\n", "utf8");
        return "acquired";
      },
      { staleMs: 500 }
    );
    assert.equal(lockOut, "acquired");
    assert.equal(fs.existsSync(staleLock), false);
  });

  it("15. Conflicting startServers rejects EADDRINUSE without clobbering admin.token, and routing mode=single auto-selects first model", async () => {
    const tokenPath = path.join(tmpDataDir, "admin.token");
    const beforeToken = fs.readFileSync(tokenPath, "utf8").trim();
    assert.equal(beforeToken, adminToken);

    await assert.rejects(
      () => startServers({ mcpPort, adminPort, quiet: true }),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "EADDRINUSE"
    );
    await assert.rejects(
      () => startServers({ mcpPort: 0, adminPort, quiet: true }),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "EADDRINUSE"
    );

    const afterToken = fs.readFileSync(tokenPath, "utf8").trim();
    assert.equal(afterToken, beforeToken, "Conflicting startup must never overwrite live admin.token");

    const stateRes = await adminFetch("/api/state");
    assert.equal(stateRes.status, 200);

    // Ensure mode=single auto-populates singleModel from availableModels when previously empty
    const singleRes = await adminFetch("/api/external-models/routing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "single" }),
    });
    assert.equal(singleRes.status, 200);
    const singleJson = (await singleRes.json()) as {
      ok: boolean;
      externalModels: {
        routing: { mode: string; singleModel: { providerId: string; modelId: string } };
      };
    };
    assert.equal(singleJson.ok, true);
    assert.equal(singleJson.externalModels.routing.mode, "single");
    assert.ok(singleJson.externalModels.routing.singleModel.providerId.length > 0);
    assert.ok(singleJson.externalModels.routing.singleModel.modelId.length > 0);

    const offRes = await adminFetch("/api/external-models/routing", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "off" }),
    });
    assert.equal(offRes.status, 200);
    const offJson = (await offRes.json()) as {
      ok: boolean;
      externalModels: { routing: { mode: string } };
    };
    assert.equal(offJson.externalModels.routing.mode, "off");
  });
});
