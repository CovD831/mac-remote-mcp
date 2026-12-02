import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { ensureDataDir, getDataDir } from "./config.js";
import { atomicWriteJsonSync, withFileLockSync } from "./file-lock.js";
import { deleteSecret, getSecret, invalidateSecretCache, setSecret } from "./keychain.js";

export type ExternalProviderKind = "magpie" | "openai" | "anthropic" | "gemini" | "codex_cli";
export type ExternalRoutingMode = "off" | "single" | "orchestrator";

export interface ExternalProviderRecord {
  id: string;
  name: string;
  kind: ExternalProviderKind;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  models: string[];
  lastSyncAt: string;
  lastError: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalProviderPublic extends Omit<ExternalProviderRecord, "apiKey"> {
  hasApiKey: boolean;
}

export interface ExternalModelRef {
  providerId: string; // "native" allowed for plannerModel
  modelId: string;
}

export interface ExternalRoutingConfig {
  mode: ExternalRoutingMode;
  singleModel: ExternalModelRef;
  plannerModel: ExternalModelRef;
  executorModel: ExternalModelRef;
}

export interface ExternalModelsStoreFile {
  providers: ExternalProviderRecord[];
  routing: ExternalRoutingConfig;
  updatedAt: string;
}

export interface MagpieAutoStatus {
  detected: boolean;
  addr: string;
  modelCount: number;
  models: string[];
  lastSyncAt: string;
  lastError: string;
}

export interface CodexCliStatus {
  detected: boolean;
  binPath: string;
  version: string;
}

export interface ExternalModelsPublicState {
  magpieAuto: MagpieAutoStatus;
  codexCli: CodexCliStatus;
  providers: ExternalProviderPublic[];
  routing: ExternalRoutingConfig;
  availableModels: Array<{
    providerId: string;
    providerName: string;
    kind: ExternalProviderKind;
    modelId: string;
    displayLabel: string;
  }>;
  updatedAt: string;
}

export const MAGPIE_AUTO_PROVIDER_ID = "magpie_auto";
export const CODEX_CLI_PROVIDER_ID = "codex_cli_auto";

function providerSecretAccount(id: string): string {
  return `ext-provider:${id}`;
}

let codexCliCache: { checkedAt: number; status: CodexCliStatus } = {
  checkedAt: 0,
  status: { detected: false, binPath: "", version: "" },
};

export function detectLocalCodexCli(forceRefresh = false): CodexCliStatus {
  const overrideBin = (process.env.MAC_REMOTE_MCP_CODEX_BIN || "").trim();
  if (overrideBin) {
    if (fs.existsSync(overrideBin)) {
      return { detected: true, binPath: overrideBin, version: "custom" };
    }
    return { detected: false, binPath: "", version: "" };
  }
  if (process.env.NODE_ENV === "test") {
    return { detected: false, binPath: "", version: "" };
  }
  const now = Date.now();
  if (!forceRefresh && codexCliCache.checkedAt > 0 && now - codexCliCache.checkedAt < 60_000) {
    return { ...codexCliCache.status };
  }
  const candidates = [
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    path.join(os.homedir(), ".npm-global", "bin", "codex"),
    path.join(os.homedir(), ".local", "bin", "codex"),
  ];
  let binPath = candidates.find((p) => fs.existsSync(p)) || "";
  if (!binPath) {
    try {
      const found = execFileSync("/usr/bin/which", ["codex"], {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 1500,
      }).trim();
      if (found && fs.existsSync(found)) {
        binPath = found;
      }
    } catch {
      // codex not in PATH
    }
  }
  let status: CodexCliStatus = { detected: false, binPath: "", version: "" };
  if (binPath) {
    let version = "";
    try {
      version = execFileSync(binPath, ["--version"], {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 2000,
      })
        .trim()
        .split(/\r?\n/)[0] || "";
    } catch {
      // version flag optional
    }
    status = { detected: true, binPath, version };
  }
  codexCliCache = { checkedAt: now, status };
  return { ...status };
}

let magpieAutoCache: MagpieAutoStatus = {
  detected: false,
  addr: "",
  modelCount: 0,
  models: [],
  lastSyncAt: "",
  lastError: "",
};

function readLocalMagpieAddr(): string {
  try {
    const gwPath = path.join(os.homedir(), ".config", "magpie", "gateway.json");
    if (!fs.existsSync(gwPath)) return "";
    const raw = JSON.parse(fs.readFileSync(gwPath, "utf8")) as { addr?: string; port?: number };
    if (typeof raw.addr === "string" && raw.addr.trim()) {
      return raw.addr.trim().replace(/^https?:\/\//i, "");
    }
    if (typeof raw.port === "number" && raw.port > 0) {
      return `127.0.0.1:${raw.port}`;
    }
  } catch {
    // ignore
  }
  return "";
}

export async function refreshLocalMagpieModels(): Promise<MagpieAutoStatus> {
  if (process.env.NODE_ENV === "test") {
    return { ...magpieAutoCache };
  }
  const addr = readLocalMagpieAddr();
  if (!addr) {
    magpieAutoCache = {
      detected: false,
      addr: "",
      modelCount: 0,
      models: [],
      lastSyncAt: new Date().toISOString(),
      lastError: "",
    };
    return { ...magpieAutoCache };
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(`http://${addr}/v1/models`, {
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      magpieAutoCache = {
        detected: true,
        addr,
        modelCount: magpieAutoCache.models.length,
        models: magpieAutoCache.models,
        lastSyncAt: new Date().toISOString(),
        lastError: `HTTP ${resp.status}`,
      };
      return { ...magpieAutoCache };
    }
    const json = (await resp.json()) as { data?: Array<{ id?: string }> };
    const models = Array.isArray(json.data)
      ? Array.from(new Set(json.data.map((m) => String(m?.id || "").trim()).filter(Boolean)))
      : [];
    magpieAutoCache = {
      detected: true,
      addr,
      modelCount: models.length,
      models,
      lastSyncAt: new Date().toISOString(),
      lastError: "",
    };
  } catch (err) {
    magpieAutoCache = {
      detected: false,
      addr,
      modelCount: 0,
      models: [],
      lastSyncAt: new Date().toISOString(),
      lastError: err instanceof Error ? err.message : String(err),
    };
  }
  return { ...magpieAutoCache };
}

let magpieTimer: NodeJS.Timeout | null = null;
export function startLocalMagpieAutoSyncLoop(): void {
  if (magpieTimer || process.env.NODE_ENV === "test") return;
  void refreshLocalMagpieModels();
  magpieTimer = setInterval(() => {
    void refreshLocalMagpieModels();
  }, 30_000);
  magpieTimer.unref?.();
}

const DEFAULT_ROUTING: ExternalRoutingConfig = {
  mode: "off",
  singleModel: { providerId: "", modelId: "" },
  plannerModel: { providerId: "native", modelId: "Antigravity Native" },
  executorModel: { providerId: "", modelId: "" },
};

function getExternalModelsPath(): string {
  return path.join(getDataDir(), "external-models.json");
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function createEmptyStore(): ExternalModelsStoreFile {
  return {
    providers: [],
    routing: {
      mode: "off",
      singleModel: { providerId: "", modelId: "" },
      plannerModel: { providerId: "native", modelId: "Antigravity Native" },
      executorModel: { providerId: "", modelId: "" },
    },
    updatedAt: "",
  };
}

function readExternalModelsDiskUnlocked(): {
  store: ExternalModelsStoreFile;
  hasLegacyKeys: boolean;
} {
  const p = getExternalModelsPath();
  if (!fs.existsSync(p)) {
    return { store: createEmptyStore(), hasLegacyKeys: false };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<ExternalModelsStoreFile>;
    const rawProviders = Array.isArray(raw.providers)
      ? (raw.providers as ExternalProviderRecord[]).filter((x) => x && typeof x.id === "string")
      : [];
    const hasLegacyKeys = rawProviders.some(
      (x) => typeof x.apiKey === "string" && x.apiKey.trim().length > 0
    );
    const r = raw.routing;
    const mode: ExternalRoutingMode =
      r?.mode === "single" || r?.mode === "orchestrator" ? r.mode : "off";
    const routing: ExternalRoutingConfig = {
      mode,
      singleModel: {
        providerId: String(r?.singleModel?.providerId || ""),
        modelId: String(r?.singleModel?.modelId || ""),
      },
      plannerModel: {
        providerId: String(r?.plannerModel?.providerId || "native"),
        modelId: String(r?.plannerModel?.modelId || "Antigravity Native"),
      },
      executorModel: {
        providerId: String(r?.executorModel?.providerId || ""),
        modelId: String(r?.executorModel?.modelId || ""),
      },
    };
    return {
      store: {
        providers: rawProviders,
        routing,
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
      },
      hasLegacyKeys,
    };
  } catch {
    return { store: createEmptyStore(), hasLegacyKeys: false };
  }
}

function hydrateProvidersFromKeychain(store: ExternalModelsStoreFile): ExternalModelsStoreFile {
  return {
    ...store,
    providers: store.providers.map((prov) => ({
      ...prov,
      apiKey: getSecret(providerSecretAccount(prov.id)) || "",
    })),
  };
}

function loadExternalModelsStoreUnlocked(): ExternalModelsStoreFile {
  const { store, hasLegacyKeys } = readExternalModelsDiskUnlocked();
  if (hasLegacyKeys) {
    for (const prov of store.providers) {
      if (typeof prov.apiKey === "string" && prov.apiKey.trim()) {
        setSecret(providerSecretAccount(prov.id), prov.apiKey.trim());
      }
    }
    saveExternalModelsStore(store);
  }
  return hydrateProvidersFromKeychain(store);
}

let lastStorePath = "";
let lastStoreMtimeMs = -1;

function syncSecretCacheWithDiskStore(filePath: string): void {
  let mtimeMs = 0;
  try {
    if (fs.existsSync(filePath)) {
      mtimeMs = fs.statSync(filePath).mtimeMs;
    }
  } catch {
    mtimeMs = 0;
  }
  if (filePath !== lastStorePath || mtimeMs !== lastStoreMtimeMs) {
    lastStorePath = filePath;
    lastStoreMtimeMs = mtimeMs;
    invalidateSecretCache();
  }
}

export function loadExternalModelsStore(): ExternalModelsStoreFile {
  const p = getExternalModelsPath();
  syncSecretCacheWithDiskStore(p);
  const initial = readExternalModelsDiskUnlocked();
  if (initial.hasLegacyKeys) {
    withFileLockSync(p, () => {
      const latest = readExternalModelsDiskUnlocked();
      if (latest.hasLegacyKeys) {
        for (const prov of latest.store.providers) {
          if (typeof prov.apiKey === "string" && prov.apiKey.trim()) {
            setSecret(providerSecretAccount(prov.id), prov.apiKey.trim());
          }
        }
        saveExternalModelsStore(latest.store);
      }
    });
    syncSecretCacheWithDiskStore(p);
  }
  return hydrateProvidersFromKeychain(readExternalModelsDiskUnlocked().store);
}

export function saveExternalModelsStore(store: ExternalModelsStoreFile): ExternalModelsStoreFile {
  ensureDataDir();
  const updatedAt = new Date().toISOString();
  const sliced = store.providers.slice(0, 40);
  const diskStore: ExternalModelsStoreFile = {
    ...store,
    providers: sliced.map((prov) => ({ ...prov, apiKey: "" })),
    updatedAt,
  };
  const p = getExternalModelsPath();
  atomicWriteJsonSync(p, diskStore, 0o600);
  try {
    lastStorePath = p;
    lastStoreMtimeMs = fs.statSync(p).mtimeMs;
  } catch {
    // ignore stat failure
  }
  return {
    ...store,
    providers: sliced,
    updatedAt,
  };
}

function buildPublicState(store: ExternalModelsStoreFile): ExternalModelsPublicState {
  const providers: ExternalProviderPublic[] = store.providers.map(({ apiKey, ...rest }) => ({
    ...rest,
    hasApiKey: Boolean(apiKey),
  }));
  const availableModels: ExternalModelsPublicState["availableModels"] = [];
  // 1. Auto-synced local Magpie models first (zero manual setup)
  if (magpieAutoCache.detected && magpieAutoCache.models.length > 0) {
    for (const m of magpieAutoCache.models) {
      availableModels.push({
        providerId: MAGPIE_AUTO_PROVIDER_ID,
        providerName: "Magpie",
        kind: "magpie",
        modelId: m,
        displayLabel: `Magpie · ${m}`,
      });
    }
  }
  // 2. Local Codex CLI (if detected)
  const codexCli = detectLocalCodexCli();
  if (codexCli.detected) {
    availableModels.push({
      providerId: CODEX_CLI_PROVIDER_ID,
      providerName: "Codex CLI",
      kind: "codex_cli",
      modelId: "codex-default",
      displayLabel: "Codex CLI · 默认模型",
    });
  }
  // 3. User-configured custom URL / CLI providers
  for (const p of store.providers) {
    if (!p.enabled) continue;
    for (const m of p.models) {
      availableModels.push({
        providerId: p.id,
        providerName: p.name,
        kind: p.kind,
        modelId: m,
        displayLabel: `${p.name} · ${m}`,
      });
    }
  }
  return {
    magpieAuto: { ...magpieAutoCache },
    codexCli,
    providers,
    routing: store.routing,
    availableModels,
    updatedAt: store.updatedAt,
  };
}

export function getExternalModelsPublicState(): ExternalModelsPublicState {
  return buildPublicState(loadExternalModelsStore());
}

export function upsertExternalProvider(input: {
  id?: string;
  name: string;
  kind: ExternalProviderKind;
  baseUrl: string;
  apiKey?: string;
  enabled?: boolean;
  models?: string[];
}): { ok: boolean; error?: string; provider?: ExternalProviderPublic; state: ExternalModelsPublicState } {
  const name = input.name.trim();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  if (!name) {
    return { ok: false, error: "供应商名称不能为空", state: getExternalModelsPublicState() };
  }
  if (input.kind !== "codex_cli" && (!baseUrl || !/^https?:\/\//i.test(baseUrl))) {
    return { ok: false, error: "请输入有效的 http:// 或 https:// 接口地址", state: getExternalModelsPublicState() };
  }

  return withFileLockSync(getExternalModelsPath(), () => {
    const store = loadExternalModelsStoreUnlocked();
    const now = new Date().toISOString();
    const idx = input.id ? store.providers.findIndex((p) => p.id === input.id) : -1;

    const cleanModels = Array.isArray(input.models)
      ? Array.from(new Set(input.models.map((m) => String(m).trim()).filter(Boolean)))
      : undefined;

    const suppliedKey = typeof input.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : "";
    const resolvedBaseUrl = baseUrl || (input.kind === "codex_cli" ? "codex" : "");
    let saved: ExternalProviderRecord;

    if (idx >= 0) {
      const cur = store.providers[idx];
      const nextId = cur.id;
      if (suppliedKey) {
        setSecret(providerSecretAccount(nextId), suppliedKey);
      }
      const effectiveKey = suppliedKey || cur.apiKey;
      saved = {
        ...cur,
        name,
        kind: input.kind,
        baseUrl: resolvedBaseUrl,
        apiKey: effectiveKey,
        enabled: typeof input.enabled === "boolean" ? input.enabled : cur.enabled,
        models: cleanModels && cleanModels.length > 0 ? cleanModels : cur.models,
        updatedAt: now,
      };
      store.providers[idx] = saved;
    } else {
      const newId = `prov_${crypto.randomBytes(4).toString("hex")}`;
      if (suppliedKey) {
        setSecret(providerSecretAccount(newId), suppliedKey);
      }
      saved = {
        id: newId,
        name,
        kind: input.kind,
        baseUrl: resolvedBaseUrl,
        apiKey: suppliedKey,
        enabled: input.enabled !== false,
        models: cleanModels && cleanModels.length > 0 ? cleanModels : input.kind === "codex_cli" ? ["codex-default"] : [],
        lastSyncAt: "",
        lastError: "",
        createdAt: now,
        updatedAt: now,
      };
      store.providers.push(saved);
    }

    const updated = saveExternalModelsStore(store);
    const { apiKey: _hidden, ...pub } = saved;
    return {
      ok: true,
      provider: { ...pub, hasApiKey: Boolean(saved.apiKey) },
      state: buildPublicState(updated),
    };
  });
}

export function deleteExternalProvider(id: string): { ok: boolean; state: ExternalModelsPublicState } {
  return withFileLockSync(getExternalModelsPath(), () => {
    const store = loadExternalModelsStoreUnlocked();
    const next = store.providers.filter((p) => p.id !== id);
    if (next.length === store.providers.length) {
      return { ok: false, state: buildPublicState(store) };
    }
    store.providers = next;
    if (store.routing.singleModel.providerId === id) {
      store.routing.singleModel = { providerId: "", modelId: "" };
    }
    if (store.routing.plannerModel.providerId === id) {
      store.routing.plannerModel = { providerId: "native", modelId: "Antigravity Native" };
    }
    if (store.routing.executorModel.providerId === id) {
      store.routing.executorModel = { providerId: "", modelId: "" };
    }
    deleteSecret(providerSecretAccount(id));
    const updated = saveExternalModelsStore(store);
    return { ok: true, state: buildPublicState(updated) };
  });
}

export function updateExternalRouting(patch: Partial<ExternalRoutingConfig>): ExternalModelsPublicState {
  return withFileLockSync(getExternalModelsPath(), () => {
    const store = loadExternalModelsStoreUnlocked();
    if (patch.mode === "off" || patch.mode === "single" || patch.mode === "orchestrator") {
      store.routing.mode = patch.mode;
    }
    if (patch.singleModel) {
      store.routing.singleModel = {
        providerId: String(patch.singleModel.providerId || ""),
        modelId: String(patch.singleModel.modelId || ""),
      };
    }
    if (patch.plannerModel) {
      store.routing.plannerModel = {
        providerId: String(patch.plannerModel.providerId || "native"),
        modelId: String(patch.plannerModel.modelId || "Antigravity Native"),
      };
    }
    if (patch.executorModel) {
      store.routing.executorModel = {
        providerId: String(patch.executorModel.providerId || ""),
        modelId: String(patch.executorModel.modelId || ""),
      };
    }
    if (patch.mode === "single" && !patch.singleModel && !store.routing.singleModel.modelId) {
      const avail = buildPublicState(store).availableModels;
      if (avail.length > 0) {
        store.routing.singleModel = {
          providerId: avail[0].providerId,
          modelId: avail[0].modelId,
        };
      }
    }
    if (patch.mode === "orchestrator" && !patch.executorModel && !store.routing.executorModel.modelId) {
      const avail = buildPublicState(store).availableModels;
      if (avail.length > 0) {
        store.routing.executorModel = {
          providerId: avail[0].providerId,
          modelId: avail[0].modelId,
        };
      }
    }
    const updated = saveExternalModelsStore(store);
    return buildPublicState(updated);
  });
}

export async function syncExternalProviderModels(
  providerId: string
): Promise<{ ok: boolean; models: string[]; error?: string; state: ExternalModelsPublicState }> {
  const initialStore = loadExternalModelsStore();
  const prov = initialStore.providers.find((p) => p.id === providerId);
  if (!prov) {
    return {
      ok: false,
      models: [],
      error: `未找到供应商: ${providerId}`,
      state: buildPublicState(initialStore),
    };
  }

  if (prov.kind === "codex_cli") {
    const cli = detectLocalCodexCli(true);
    return withFileLockSync(getExternalModelsPath(), () => {
      const latestStore = loadExternalModelsStoreUnlocked();
      const idx = latestStore.providers.findIndex((p) => p.id === providerId);
      if (idx < 0) {
        return {
          ok: false,
          models: [],
          error: `供应商已被删除: ${providerId}`,
          state: buildPublicState(latestStore),
        };
      }
      const latestProv = latestStore.providers[idx];
      const now = new Date().toISOString();
      if (!cli.detected && (!latestProv.baseUrl || latestProv.baseUrl === "codex" || !fs.existsSync(latestProv.baseUrl))) {
        latestStore.providers[idx] = { ...latestProv, lastError: "未检测到本机 codex CLI", updatedAt: now };
        const saved = saveExternalModelsStore(latestStore);
        return {
          ok: false,
          models: latestProv.models,
          error: "未检测到本机 codex CLI",
          state: buildPublicState(saved),
        };
      }
      const merged = Array.from(new Set(["codex-default", "gpt-5-codex", "o3", ...latestProv.models])).slice(0, 100);
      latestStore.providers[idx] = {
        ...latestProv,
        models: merged,
        lastSyncAt: now,
        lastError: "",
        updatedAt: now,
      };
      const saved = saveExternalModelsStore(latestStore);
      return {
        ok: true,
        models: merged,
        state: buildPublicState(saved),
      };
    });
  }

  const buildModelsUrl = () => {
    const base = normalizeBaseUrl(prov.baseUrl);
    if (prov.kind === "gemini") {
      const root = base.endsWith("/v1beta") || base.endsWith("/v1") ? base : `${base}/v1beta`;
      return `${root}/models`;
    }
    if (base.endsWith("/v1")) return `${base}/models`;
    return `${base}/v1/models`;
  };

  let fetchedModels: string[] | null = null;
  let syncError = "";

  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (prov.apiKey) {
      if (prov.kind === "anthropic") {
        headers["x-api-key"] = prov.apiKey;
        headers["anthropic-version"] = "2023-06-01";
      } else if (prov.kind === "gemini") {
        headers["x-goog-api-key"] = prov.apiKey;
      } else {
        headers["Authorization"] = `Bearer ${prov.apiKey}`;
      }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const resp = await fetch(buildModelsUrl(), { headers, signal: ctrl.signal });
    clearTimeout(timer);

    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      syncError = `HTTP ${resp.status}: ${txt.slice(0, 120) || resp.statusText}`;
    } else {
      const json = (await resp.json()) as Record<string, unknown>;
      if (Array.isArray(json.data)) {
        fetchedModels = json.data
          .map((item) => String((item as Record<string, unknown>)?.id || "").trim())
          .filter(Boolean);
      } else if (Array.isArray(json.models)) {
        fetchedModels = json.models
          .map((item) => {
            const obj = item as Record<string, unknown>;
            return String(obj?.name || obj?.id || "").replace(/^models\//, "").trim();
          })
          .filter(Boolean);
      } else {
        fetchedModels = [];
      }
    }
  } catch (err) {
    syncError = err instanceof Error ? err.message : String(err);
  }

  return withFileLockSync(getExternalModelsPath(), () => {
    const latestStore = loadExternalModelsStoreUnlocked();
    const idx = latestStore.providers.findIndex((p) => p.id === providerId);
    if (idx < 0) {
      return {
        ok: false,
        models: [],
        error: `供应商已被删除: ${providerId}`,
        state: buildPublicState(latestStore),
      };
    }

    const latestProv = latestStore.providers[idx];
    const now = new Date().toISOString();

    if (fetchedModels === null) {
      latestStore.providers[idx] = { ...latestProv, lastError: syncError, updatedAt: now };
      const saved = saveExternalModelsStore(latestStore);
      return {
        ok: false,
        models: latestProv.models,
        error: syncError,
        state: buildPublicState(saved),
      };
    }

    const merged = Array.from(new Set([...fetchedModels, ...latestProv.models])).slice(0, 100);
    latestStore.providers[idx] = {
      ...latestProv,
      models: merged,
      lastSyncAt: now,
      lastError: "",
      updatedAt: now,
    };
    const saved = saveExternalModelsStore(latestStore);
    return {
      ok: true,
      models: merged,
      state: buildPublicState(saved),
    };
  });
}

function resolveCodexBinary(provider: ExternalProviderRecord): string {
  const custom = provider.baseUrl.trim();
  if (custom && custom !== "codex" && !/^https?:\/\//i.test(custom) && fs.existsSync(custom)) {
    return custom;
  }
  return detectLocalCodexCli().binPath;
}

export async function runCodexCliCommand(opts: {
  provider: ExternalProviderRecord;
  modelId: string;
  prompt: string;
  cwd?: string;
  sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  abortSignal?: AbortSignal;
}): Promise<{ text: string; exitCode: number }> {
  const binPath = resolveCodexBinary(opts.provider);
  if (!binPath) {
    throw new Error("未检测到本机 Codex CLI，请先安装 codex 或选择其它外部模型。");
  }
  const args = ["exec", "--skip-git-repo-check"];
  if (opts.sandboxMode) {
    args.push("--sandbox", opts.sandboxMode);
  }
  if (opts.modelId && opts.modelId !== "codex-default") {
    args.push("-m", opts.modelId);
  }
  args.push(opts.prompt);

  return await new Promise((resolve, reject) => {
    const child = spawn(binPath, args, {
      cwd: opts.cwd || process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    const onAbort = () => {
      child.kill("SIGTERM");
    };
    if (opts.abortSignal) {
      if (opts.abortSignal.aborted) {
        onAbort();
      } else {
        opts.abortSignal.addEventListener("abort", onAbort, { once: true });
      }
    }
    child.on("error", (err) => {
      opts.abortSignal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      opts.abortSignal?.removeEventListener("abort", onAbort);
      const exitCode = code ?? 1;
      const combined = (stdout.trim() || stderr.trim()).trim();
      if (opts.abortSignal?.aborted) {
        reject(new Error("Codex CLI execution cancelled"));
        return;
      }
      if (exitCode !== 0 && !stdout.trim()) {
        reject(new Error(`Codex CLI exited (${exitCode}): ${combined.slice(0, 300)}`));
        return;
      }
      resolve({ text: combined, exitCode });
    });
  });
}

export async function callExternalModelOnce(opts: {
  provider: ExternalProviderRecord;
  modelId: string;
  prompt: string;
  systemPrompt?: string;
  cwd?: string;
  abortSignal?: AbortSignal;
}): Promise<{ text: string; providerName: string; modelId: string; durationMs: number }> {
  const started = Date.now();
  const base = normalizeBaseUrl(opts.provider.baseUrl);
  const sys = opts.systemPrompt?.trim() || "You are a precise, concise engineering subagent.";

  if (opts.provider.kind === "codex_cli") {
    const combinedPrompt = `${sys}\n\n---\n\n${opts.prompt}`;
    const res = await runCodexCliCommand({
      provider: opts.provider,
      modelId: opts.modelId,
      prompt: combinedPrompt,
      cwd: opts.cwd,
      sandboxMode: "read-only",
      abortSignal: opts.abortSignal,
    });
    return { text: res.text, providerName: opts.provider.name, modelId: opts.modelId, durationMs: Date.now() - started };
  }

  if (opts.provider.kind === "anthropic") {
    const url = base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
    const resp = await fetch(url, {
      method: "POST",
      signal: opts.abortSignal,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": opts.provider.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: opts.modelId,
        max_tokens: 4096,
        system: sys,
        messages: [{ role: "user", content: opts.prompt }],
      }),
    });
    if (!resp.ok) throw new Error(`Anthropic HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
    const json = (await resp.json()) as { content?: Array<{ text?: string }> };
    const text = (json.content || []).map((c) => c.text || "").join("\n").trim();
    return { text, providerName: opts.provider.name, modelId: opts.modelId, durationMs: Date.now() - started };
  }

  if (opts.provider.kind === "gemini") {
    const root = base.endsWith("/v1beta") || base.endsWith("/v1") ? base : `${base}/v1beta`;
    const url = `${root}/models/${encodeURIComponent(opts.modelId)}:generateContent`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (opts.provider.apiKey) {
      headers["x-goog-api-key"] = opts.provider.apiKey;
    }
    const resp = await fetch(url, {
      method: "POST",
      signal: opts.abortSignal,
      headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
      }),
    });
    if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text =
      json.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("\n").trim() || "";
    return { text, providerName: opts.provider.name, modelId: opts.modelId, durationMs: Date.now() - started };
  }

  // OpenAI-compatible & Magpie local gateway (/v1/chat/completions)
  const url = base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.provider.apiKey) {
    headers["Authorization"] = `Bearer ${opts.provider.apiKey}`;
  }
  const resp = await fetch(url, {
    method: "POST",
    signal: opts.abortSignal,
    headers,
    body: JSON.stringify({
      model: opts.modelId,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: opts.prompt },
      ],
    }),
  });
  if (!resp.ok) throw new Error(`${opts.provider.name} HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = String(json.choices?.[0]?.message?.content || "").trim();
  return { text, providerName: opts.provider.name, modelId: opts.modelId, durationMs: Date.now() - started };
}

function buildMagpieAutoProvider(addr: string): ExternalProviderRecord {
  const now = new Date().toISOString();
  return {
    id: MAGPIE_AUTO_PROVIDER_ID,
    name: "Magpie",
    kind: "magpie",
    baseUrl: `http://${addr}`,
    apiKey: "",
    enabled: true,
    models: magpieAutoCache.models,
    lastSyncAt: magpieAutoCache.lastSyncAt,
    lastError: "",
    createdAt: now,
    updatedAt: now,
  };
}

function buildCodexCliAutoProvider(cli: CodexCliStatus): ExternalProviderRecord {
  const now = new Date().toISOString();
  return {
    id: CODEX_CLI_PROVIDER_ID,
    name: "Codex CLI",
    kind: "codex_cli",
    baseUrl: cli.binPath || "codex",
    apiKey: "",
    enabled: true,
    models: ["codex-default"],
    lastSyncAt: now,
    lastError: "",
    createdAt: now,
    updatedAt: now,
  };
}

export function resolveExternalModelTarget(opts?: {
  providerId?: string;
  modelId?: string;
  model?: string;
  role?: "executor" | "planner";
}): {
  provider: ExternalProviderRecord;
  modelId: string;
} | null {
  const store = loadExternalModelsStore();
  const role = opts?.role === "planner" ? "planner" : "executor";

  const resolveFromRef = (ref: ExternalModelRef | null): { provider: ExternalProviderRecord; modelId: string } | null => {
    if (!ref || !ref.providerId || ref.providerId === "native" || !ref.modelId) {
      return null;
    }
    if (ref.providerId === MAGPIE_AUTO_PROVIDER_ID) {
      const addr = magpieAutoCache.addr || readLocalMagpieAddr();
      if (!addr) return null;
      return {
        provider: buildMagpieAutoProvider(addr),
        modelId: ref.modelId,
      };
    }
    if (ref.providerId === CODEX_CLI_PROVIDER_ID) {
      const cli = detectLocalCodexCli();
      if (!cli.detected) return null;
      return {
        provider: buildCodexCliAutoProvider(cli),
        modelId: ref.modelId,
      };
    }
    const provider = store.providers.find((p) => p.id === ref.providerId && p.enabled);
    if (!provider) return null;
    return { provider, modelId: ref.modelId };
  };

  const explicitProviderId = opts?.providerId?.trim() || "";
  const explicitModelId = opts?.modelId?.trim() || "";
  const explicitModel = opts?.model?.trim() || "";

  if (explicitProviderId) {
    if (explicitProviderId === "native") return null;
    let modelId = explicitModelId || explicitModel;
    if (!modelId) {
      if (explicitProviderId === CODEX_CLI_PROVIDER_ID) {
        modelId = "codex-default";
      } else if (explicitProviderId === MAGPIE_AUTO_PROVIDER_ID) {
        modelId = magpieAutoCache.models[0] || "";
      } else {
        const matched = store.providers.find((p) => p.id === explicitProviderId && p.enabled);
        modelId = matched?.models[0] || "";
      }
    }
    return resolveFromRef({ providerId: explicitProviderId, modelId });
  }

  const shorthand = explicitModel || explicitModelId;
  if (shorthand) {
    // 1. Check explicit providerId/modelId or providerId:modelId prefix
    const sepMatch = shorthand.match(/^([^/:]+)[/:](.+)$/);
    if (sepMatch) {
      const [, prefix, rest] = sepMatch;
      const isKnownProvider =
        prefix === MAGPIE_AUTO_PROVIDER_ID ||
        prefix === CODEX_CLI_PROVIDER_ID ||
        store.providers.some((p) => p.id === prefix && p.enabled);
      if (isKnownProvider) {
        return resolveFromRef({ providerId: prefix, modelId: rest.trim() });
      }
    }

    // 2. Check Codex CLI auto shorthand
    if (shorthand === CODEX_CLI_PROVIDER_ID || shorthand === "codex-default" || shorthand === "Codex CLI · 默认模型") {
      return resolveFromRef({ providerId: CODEX_CLI_PROVIDER_ID, modelId: "codex-default" });
    }

    // 3. Check currently selected composer routing target first
    const activeRef =
      store.routing.mode === "single"
        ? store.routing.singleModel
        : store.routing.mode === "orchestrator"
          ? role === "planner"
            ? store.routing.plannerModel
            : store.routing.executorModel
          : null;
    if (activeRef && activeRef.providerId && activeRef.providerId !== "native") {
      if (activeRef.modelId === shorthand) {
        const hit = resolveFromRef(activeRef);
        if (hit) return hit;
      }
      const activeProv = store.providers.find((p) => p.id === activeRef.providerId && p.enabled);
      if (activeProv && activeProv.models.includes(shorthand)) {
        return { provider: activeProv, modelId: shorthand };
      }
    }

    // 4. Match across enabled user-configured providers
    for (const p of store.providers) {
      if (!p.enabled) continue;
      for (const m of p.models) {
        if (m === shorthand || `${p.name} · ${m}` === shorthand) {
          return { provider: p, modelId: m };
        }
      }
    }

    // 5. Match Magpie auto models
    const magpieAddr = magpieAutoCache.addr || readLocalMagpieAddr();
    if (magpieAddr) {
      for (const m of magpieAutoCache.models) {
        if (m === shorthand || `Magpie · ${m}` === shorthand) {
          return { provider: buildMagpieAutoProvider(magpieAddr), modelId: m };
        }
      }
    }

    return null;
  }

  // No explicit target specified: strictly follow composer routing mode
  if (store.routing.mode === "off") {
    return null;
  }
  if (store.routing.mode === "single") {
    return resolveFromRef(store.routing.singleModel);
  }
  const roleRef = role === "planner" ? store.routing.plannerModel : store.routing.executorModel;
  return resolveFromRef(roleRef);
}

export function resolveActiveModelForRole(role: "executor" | "planner"): {
  provider: ExternalProviderRecord;
  modelId: string;
} | null {
  return resolveExternalModelTarget({ role });
}
