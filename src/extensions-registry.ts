import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ensureDataDir, getDataDir } from "./config.js";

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
    name: "侧栏运行态与 Task 联动",
    summary: "在侧栏高亮运行中会话与绑定 Gemini Web Task 的绿/黄/红健康状态灯",
    category: "core",
    phase: "ready",
  },
  {
    id: "ag-session-branch",
    name: "会话分支与原位编辑",
    summary: "支持从任意历史轮次无损分支出新会话，长文本粘贴自动转 .txt 附件",
    category: "workflow",
    phase: "beta",
  },
  {
    id: "ag-liquid-beam",
    name: "单色液态玻璃流光动效",
    summary: "Agent 工作中沿输入框边框呈现克制单色流光，空闲自动停止零占用",
    category: "visual",
    phase: "beta",
  },
];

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
      return new Set(raw.enabledIds.map((v) => String(v)));
    }
  } catch {
    // ignore
  }
  return new Set(["ag-quota-ring", "ag-sidebar-dispatch"]);
}

function saveEnabledSet(set: Set<string>): void {
  ensureDataDir();
  const p = getExtensionsPath();
  const payload: ExtensionsStateFile = {
    enabledIds: Array.from(set),
    updatedAt: new Date().toISOString(),
  };
  const tmp = `${p}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, p);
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
  if (!BUNDLED_CATALOG.some((c) => c.id === id)) {
    return { ok: false, error: `Unknown extension: ${id}`, extensions: listCompanionExtensions() };
  }
  const set = loadEnabledSet();
  if (enabled) set.add(id);
  else set.delete(id);
  saveEnabledSet(set);
  return { ok: true, extensions: listCompanionExtensions() };
}
