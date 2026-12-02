#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${MAC_REMOTE_MCP_DATA_DIR:-${PROJECT_DIR}/data}"
LOG_FILE="${DATA_DIR}/update.log"
REPO="${MAC_REMOTE_MCP_REPO:-CovD831/mac-remote-mcp}"
RELAUNCH="false"

for arg in "$@"; do
  case "$arg" in
    --relaunch) RELAUNCH="true" ;;
  esac
done

mkdir -p "$DATA_DIR"
exec > >(tee -a "$LOG_FILE") 2>&1

echo ""
echo "=================================================="
echo "[$(date '+%Y-%m-%d %H:%M:%S')] 开始更新 Mac Remote MCP (repo: ${REPO})"
echo "=================================================="

cd "$PROJECT_DIR"
# Inherit macOS system proxy if HTTP_PROXY/HTTPS_PROXY are not already set
if [[ -z "${HTTPS_PROXY:-}" && -z "${https_proxy:-}" ]] && command -v scutil >/dev/null 2>&1; then
  PROXY_INFO="$(scutil --proxy 2>/dev/null || true)"
  HTTPS_EN="$(echo "$PROXY_INFO" | awk '/HTTPSEnable/{print $3; exit}')"
  HTTPS_HOST="$(echo "$PROXY_INFO" | awk '/HTTPSProxy/{print $3; exit}')"
  HTTPS_PORT="$(echo "$PROXY_INFO" | awk '/HTTPSPort/{print $3; exit}')"
  if [[ "$HTTPS_EN" == "1" && -n "$HTTPS_HOST" && -n "$HTTPS_PORT" ]]; then
    export HTTPS_PROXY="http://${HTTPS_HOST}:${HTTPS_PORT}"
    export HTTP_PROXY="http://${HTTPS_HOST}:${HTTPS_PORT}"
  fi
fi

OLD_LOCK_HASH="$(shasum package-lock.json 2>/dev/null | awk '{print $1}' || true)"

if [[ -d "${PROJECT_DIR}/.git" ]] && command -v git >/dev/null 2>&1; then
  echo "▸ 检测到 Git 仓库，正在从 origin 拉取最新代码..."
  git fetch origin --tags
  BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"
  if git rev-parse --verify "origin/${BRANCH}" >/dev/null 2>&1; then
    git pull --ff-only origin "$BRANCH"
  else
    git pull --ff-only origin main
  fi
else
  echo "▸ 未检测到 .git，正在从 GitHub 下载最新压缩包 (${REPO})..."
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  TARBALL="${TMP_DIR}/latest.tar.gz"
  curl -fsSL -H "User-Agent: mac-remote-mcp-updater" \
    "https://github.com/${REPO}/archive/refs/heads/main.tar.gz" \
    -o "$TARBALL"
  tar -xzf "$TARBALL" -C "$TMP_DIR"
  SRC_DIR="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [[ -z "$SRC_DIR" || ! -f "${SRC_DIR}/package.json" ]]; then
    echo "✗ 下载的归档结构异常，已中止更新。" >&2
    exit 1
  fi
  echo "▸ 正在同步源码文件（严格保留本机 data/ 配置与凭证）..."
  rsync -a --delete \
    --exclude 'data/' \
    --exclude 'node_modules/' \
    --exclude 'dist/' \
    --exclude 'bin/' \
    --exclude '.git/' \
    --exclude '.DS_Store' \
    "${SRC_DIR}/" "${PROJECT_DIR}/"
fi

NEW_LOCK_HASH="$(shasum package-lock.json 2>/dev/null | awk '{print $1}' || true)"
if [[ ! -d "${PROJECT_DIR}/node_modules" || "$OLD_LOCK_HASH" != "$NEW_LOCK_HASH" ]]; then
  echo "▸ 依赖有变更，正在执行 npm install..."
  npm install --no-audit --no-fund
else
  echo "▸ 依赖无变更，跳过 npm install。"
fi

echo "▸ 正在重新编译原生辅助程序与 TypeScript 服务端..."
npm run build

echo "▸ 正在重新编译原生 macOS 应用 (/Applications/Mac Remote MCP.app)..."
if [[ "$RELAUNCH" == "true" ]]; then
  pkill -f "Mac Remote MCP.app/Contents/MacOS/MacRemoteMCP$" 2>/dev/null || true
fi
npm run build:app

if [[ -d "${HOME}/.gemini/config/plugins" ]]; then
  echo "▸ 正在同步 Antigravity 伴生插件..."
  npm run install:plugin || true
fi

echo "▸ 正在重启后台 LaunchAgent 服务..."
bash "${PROJECT_DIR}/scripts/install-launchagents.sh" --auto-stop

if [[ "$RELAUNCH" == "true" ]]; then
  echo "▸ 正在重新打开 Mac Remote MCP.app..."
  sleep 0.8
  open "/Applications/Mac Remote MCP.app"
fi

# Record the latest GitHub Release tag so even if a Release tag was bumped without updating package.json,
# the app recognizes the update as installed and won't prompt repeatedly for the same release.
REMOTE_TAG="$(curl -sI --max-time 8 "https://github.com/${REPO}/releases/latest" 2>/dev/null \
  | awk -F'/releases/tag/' 'tolower($0) ~ /^location:/ {gsub(/\r/,"",$2); print $2; exit}' \
  | sed 's/^[vV]//' || true)"
PKG_VER="$(node -p 'require("./package.json").version' 2>/dev/null || echo '1.0.0')"
INSTALLED_VER="${REMOTE_TAG:-$PKG_VER}"
printf '%s\n' "$INSTALLED_VER" > "${DATA_DIR}/installed-version.txt"

echo "✓ 更新完成！当前版本：${INSTALLED_VER}"
