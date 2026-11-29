#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SKILL_NAME="gemini-web-delegate"
SRC_DIR="${PROJECT_DIR}/skills/${SKILL_NAME}"

if [[ ! -f "${SRC_DIR}/SKILL.md" ]]; then
  echo "✗ 未找到 ${SRC_DIR}/SKILL.md" >&2
  exit 1
fi

chmod +x "${SRC_DIR}/scripts/delegate.sh" 2>/dev/null || true

install_to() {
  local target_base="$1"
  local label="$2"
  mkdir -p "$target_base"
  local dest="${target_base}/${SKILL_NAME}"
  rm -rf "$dest"
  cp -R "$SRC_DIR" "$dest"
  echo "✓ 已安装 ${SKILL_NAME} 到 ${label}: ${dest}"
}

# 1. Google Antigravity global skills directory
install_to "${HOME}/.gemini/antigravity/skills" "Antigravity"

# 2. Cross-agent standard directory (~/.agents/skills — Codex / Cursor / etc.)
install_to "${HOME}/.agents/skills" "Agent Skills 通用目录 (~/.agents/skills)"

# 3. Optional: Claude Code if ~/.claude/skills exists
if [[ -d "${HOME}/.claude/skills" ]]; then
  install_to "${HOME}/.claude/skills" "Claude Code"
fi

echo ""
echo "安装完成！现在在 Antigravity / Claude Code / Codex 中直接用自然语言说："
echo "  「把这个深度调研交给网页版 Gemini 去做」或「看看网页版任务跑完了吗」即可自动触发。"
