import fs from "node:fs";
import path from "node:path";
import { ensureDataDir, getDataDir } from "./config.js";
import { atomicWriteJsonSync, withFileLockSync } from "./file-lock.js";

export interface CompanionExtensionItem {
  id: string;
  name: string;
  summary: string;
  category: "core" | "workflow" | "visual";
  phase: "ready" | "beta";
  enabled: boolean;
}

interface ExtensionsStateFile {
  enabledIds: string[];
  updatedAt: string;
}

const BUNDLED_CATALOG: Array<Omit<CompanionExtensionItem, "enabled">> = [
  {
    id: "ag-external-models",
    name: "外脑模型选择（Magpie / 自定义 URL）",
    summary: "在 Antigravity 输入框旁挂载合规外部模型芯片，支持单模型与 Orchestrator（规划+执行）免重启切换",
    category: "core",
    phase: "ready",
  },
  {
    id: "ag-quota-ring",
    name: "输入框双环额度与上下文",
    summary: "在 Antigravity 输入框旁渲染 5 小时 + 周限额同心双环、上下文占用与缓存命中率",
    category: "core",
    phase: "ready",
  },
  {
    id: "ag-i18n-compact",
    name: "界面汉化与紧凑排版",
    summary: "支持 Antigravity 侧栏/菜单中文化与类 Codex 紧凑行高排版，不改客户端安装包",
    category: "core",
    phase: "ready",
  },
  {
    id: "ag-sidebar-dispatch",
    name: "队列状态微指示",
    summary: "在侧栏展示运行中会话与网页端异步队列任务实时进度（支持一键复制领任务口令）",
    category: "core",
    phase: "ready",
  },
];

const VALID_IDS = new Set(BUNDLED_CATALOG.map((c) => c.id));

function getExtensionsPath(): string {
  return path.join(getDataDir(), "extensions.json");
}

function loadEnabledSet(): Set<string> {
  const p = getExtensionsPath();
  if (!fs.existsSync(p)) {
    return new Set(["ag-external-models", "ag-quota-ring", "ag-sidebar-dispatch"]);
  }
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<ExtensionsStateFile>;
    if (Array.isArray(raw.enabledIds)) {
      return new Set(raw.enabledIds.map((v) => String(v)).filter((id) => VALID_IDS.has(id)));
    }
  } catch {
    // ignore
  }
  return new Set(["ag-quota-ring", "ag-sidebar-dispatch"]);
}

function saveEnabledSet(set: Set<string>): void {
  ensureDataDir();
  const payload: ExtensionsStateFile = {
    enabledIds: Array.from(set).filter((id) => VALID_IDS.has(id)),
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJsonSync(getExtensionsPath(), payload, 0o600);
}

export function listCompanionExtensions(): CompanionExtensionItem[] {
  const enabledSet = loadEnabledSet();
  return BUNDLED_CATALOG.map((item) => ({
    ...item,
    enabled: enabledSet.has(item.id),
  }));
}

export function toggleCompanionExtension(
  id: string,
  enabled: boolean
): { ok: boolean; error?: string; extensions: CompanionExtensionItem[] } {
  if (!VALID_IDS.has(id)) {
    return { ok: false, error: `Unknown extension: ${id}`, extensions: listCompanionExtensions() };
  }
  return withFileLockSync(getExtensionsPath(), () => {
    const set = loadEnabledSet();
    if (enabled) set.add(id);
    else set.delete(id);
    saveEnabledSet(set);
    return { ok: true, extensions: listCompanionExtensions() };
  });
}
