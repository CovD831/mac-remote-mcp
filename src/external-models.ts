import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDataDir, getDataDir } from "./config.js";
import { atomicWriteJsonSync, withFileLockSync } from "./file-lock.js";
import { deleteSecret, getSecret, setSecret } from "./keychain.js";

export type ExternalProviderKind = "magpie" | "openai" | "anthropic" | "gemini";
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

export interface ExternalModelsPublicState {
  magpieAuto: MagpieAutoStatus;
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

const MAGPIE_AUTO_PROVIDER_ID = "magpie_auto";

function providerSecretAccount(id: string): string {
  return `ext-provider:${id}`;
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

export function loadExternalModelsStore(): ExternalModelsStoreFile {
  const p = getExternalModelsPath();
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
  atomicWriteJsonSync(getExternalModelsPath(), diskStore, 0o600);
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
  // 2. User-configured custom URL providers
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
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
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
        baseUrl,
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
        baseUrl,
        apiKey: suppliedKey,
        enabled: input.enabled !== false,
        models: cleanModels || [],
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

  const buildModelsUrl = () => {
    const base = normalizeBaseUrl(prov.baseUrl);
    if (prov.kind === "gemini") {
      const sep = base.includes("?") ? "&" : "?";
      const root = base.endsWith("/v1beta") || base.endsWith("/v1") ? base : `${base}/v1beta`;
      return `${root}/models${prov.apiKey ? `${sep}key=${encodeURIComponent(prov.apiKey)}` : ""}`;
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
      } else if (prov.kind !== "gemini") {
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

export async function callExternalModelOnce(opts: {
  provider: ExternalProviderRecord;
  modelId: string;
  prompt: string;
  systemPrompt?: string;
}): Promise<{ text: string; providerName: string; modelId: string; durationMs: number }> {
  const started = Date.now();
  const base = normalizeBaseUrl(opts.provider.baseUrl);
  const sys = opts.systemPrompt?.trim() || "You are a precise, concise engineering subagent.";

  if (opts.provider.kind === "anthropic") {
    const url = base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
    const resp = await fetch(url, {
      method: "POST",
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
    const url = `${root}/models/${encodeURIComponent(opts.modelId)}:generateContent?key=${encodeURIComponent(opts.provider.apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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

export function resolveActiveModelForRole(role: "executor" | "planner"): {
  provider: ExternalProviderRecord;
  modelId: string;
} | null {
  const store = loadExternalModelsStore();
  let ref: ExternalModelRef | null = null;
  if (store.routing.mode === "single") {
    ref = store.routing.singleModel;
  } else if (store.routing.mode === "orchestrator") {
    ref = role === "planner" ? store.routing.plannerModel : store.routing.executorModel;
  } else {
    // Fallback to first configured model if user invokes tool directly
    ref = store.routing.executorModel.providerId
      ? store.routing.executorModel
      : store.routing.singleModel;
  }
  if (!ref || !ref.providerId || ref.providerId === "native" || !ref.modelId) {
    return null;
  }
  if (ref.providerId === MAGPIE_AUTO_PROVIDER_ID && magpieAutoCache.addr) {
    const now = new Date().toISOString();
    return {
      provider: {
        id: MAGPIE_AUTO_PROVIDER_ID,
        name: "Magpie",
        kind: "magpie",
        baseUrl: `http://${magpieAutoCache.addr}`,
        apiKey: "",
        enabled: true,
        models: magpieAutoCache.models,
        lastSyncAt: magpieAutoCache.lastSyncAt,
        lastError: "",
        createdAt: now,
        updatedAt: now,
      },
      modelId: ref.modelId,
    };
  }
  const provider = store.providers.find((p) => p.id === ref!.providerId && p.enabled);
  if (!provider) return null;
  return { provider, modelId: ref.modelId };
}
