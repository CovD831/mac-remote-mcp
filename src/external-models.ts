import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDataDir, getDataDir } from "./config.js";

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

export function loadExternalModelsStore(): ExternalModelsStoreFile {
  const p = getExternalModelsPath();
  const empty: ExternalModelsStoreFile = {
    providers: [],
    routing: { ...DEFAULT_ROUTING },
    updatedAt: "",
  };
  if (!fs.existsSync(p)) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<ExternalModelsStoreFile>;
    const providers = Array.isArray(raw.providers)
      ? (raw.providers as ExternalProviderRecord[]).filter((x) => x && typeof x.id === "string")
      : [];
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
      providers,
      routing,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
    };
  } catch {
    return empty;
  }
}

export function saveExternalModelsStore(store: ExternalModelsStoreFile): ExternalModelsStoreFile {
  ensureDataDir();
  const next: ExternalModelsStoreFile = {
    ...store,
    providers: store.providers.slice(0, 40),
    updatedAt: new Date().toISOString(),
  };
  const p = getExternalModelsPath();
  const tmp = `${p}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, p);
  return next;
}

export function getExternalModelsPublicState(): ExternalModelsPublicState {
  const store = loadExternalModelsStore();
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

  const store = loadExternalModelsStore();
  const now = new Date().toISOString();
  const idx = input.id ? store.providers.findIndex((p) => p.id === input.id) : -1;

  const cleanModels = Array.isArray(input.models)
    ? Array.from(new Set(input.models.map((m) => String(m).trim()).filter(Boolean)))
    : undefined;

  let saved: ExternalProviderRecord;
  if (idx >= 0) {
    const cur = store.providers[idx];
    saved = {
      ...cur,
      name,
      kind: input.kind,
      baseUrl,
      apiKey: typeof input.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : cur.apiKey,
      enabled: typeof input.enabled === "boolean" ? input.enabled : cur.enabled,
      models: cleanModels && cleanModels.length > 0 ? cleanModels : cur.models,
      updatedAt: now,
    };
    store.providers[idx] = saved;
  } else {
    saved = {
      id: `prov_${crypto.randomBytes(4).toString("hex")}`,
      name,
      kind: input.kind,
      baseUrl,
      apiKey: (input.apiKey || "").trim(),
      enabled: input.enabled !== false,
      models: cleanModels || [],
      lastSyncAt: "",
      lastError: "",
      createdAt: now,
      updatedAt: now,
    };
    store.providers.push(saved);
  }

  saveExternalModelsStore(store);
  const { apiKey: _hidden, ...pub } = saved;
  return {
    ok: true,
    provider: { ...pub, hasApiKey: Boolean(saved.apiKey) },
    state: getExternalModelsPublicState(),
  };
}

export function deleteExternalProvider(id: string): { ok: boolean; state: ExternalModelsPublicState } {
  const store = loadExternalModelsStore();
  const next = store.providers.filter((p) => p.id !== id);
  if (next.length === store.providers.length) {
    return { ok: false, state: getExternalModelsPublicState() };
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
  saveExternalModelsStore(store);
  return { ok: true, state: getExternalModelsPublicState() };
}

export function updateExternalRouting(patch: Partial<ExternalRoutingConfig>): ExternalModelsPublicState {
  const store = loadExternalModelsStore();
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
  saveExternalModelsStore(store);
  return getExternalModelsPublicState();
}

export async function syncExternalProviderModels(
  providerId: string
): Promise<{ ok: boolean; models: string[]; error?: string; state: ExternalModelsPublicState }> {
  const store = loadExternalModelsStore();
  const idx = store.providers.findIndex((p) => p.id === providerId);
  if (idx < 0) {
    return { ok: false, models: [], error: `未找到供应商: ${providerId}`, state: getExternalModelsPublicState() };
  }
  const prov = store.providers[idx];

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
      const err = `HTTP ${resp.status}: ${txt.slice(0, 120) || resp.statusText}`;
      store.providers[idx] = { ...prov, lastError: err, updatedAt: new Date().toISOString() };
      saveExternalModelsStore(store);
      return { ok: false, models: prov.models, error: err, state: getExternalModelsPublicState() };
    }

    const json = (await resp.json()) as Record<string, unknown>;
    let fetched: string[] = [];
    if (Array.isArray(json.data)) {
      fetched = json.data
        .map((item) => String((item as Record<string, unknown>)?.id || "").trim())
        .filter(Boolean);
    } else if (Array.isArray(json.models)) {
      fetched = json.models
        .map((item) => {
          const obj = item as Record<string, unknown>;
          return String(obj?.name || obj?.id || "").replace(/^models\//, "").trim();
        })
        .filter(Boolean);
    }

    const merged = Array.from(new Set([...fetched, ...prov.models])).slice(0, 100);
    const now = new Date().toISOString();
    store.providers[idx] = {
      ...prov,
      models: merged,
      lastSyncAt: now,
      lastError: "",
      updatedAt: now,
    };
    saveExternalModelsStore(store);
    return { ok: true, models: merged, state: getExternalModelsPublicState() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    store.providers[idx] = { ...prov, lastError: msg, updatedAt: new Date().toISOString() };
    saveExternalModelsStore(store);
    return { ok: false, models: prov.models, error: msg, state: getExternalModelsPublicState() };
  }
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
