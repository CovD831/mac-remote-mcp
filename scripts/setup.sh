#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${MAC_REMOTE_MCP_DATA_DIR:-${PROJECT_DIR}/data}"
TUNNEL_JSON="${DATA_DIR}/tunnel.json"
MCP_PORT="${MCP_PORT:-3847}"
ADMIN_PORT="${ADMIN_PORT:-3848}"

TOKEN=""
DOMAIN=""
MODE=""
INSTALL_SERVICE="auto"
OPEN_DASHBOARD="true"
FORCE_BUILD="false"

# Colors (safe fallback when not tty)
if [[ -t 1 ]]; then
  C_RESET='\033[0m'
  C_BOLD='\033[1m'
  C_DIM='\033[2m'
  C_GREEN='\033[0;32m'
  C_BLUE='\033[0;34m'
  C_AMBER='\033[0;33m'
  C_RED='\033[0;31m'
else
  C_RESET='' C_BOLD='' C_DIM='' C_GREEN='' C_BLUE='' C_AMBER='' C_RED=''
fi

step() { printf "\n${C_BLUE}${C_BOLD}▸ %s${C_RESET}\n" "$1"; }
ok()   { printf "  ${C_GREEN}✓${C_RESET} %s\n" "$1"; }
warn() { printf "  ${C_AMBER}!${C_RESET} %s\n" "$1"; }
err()  { printf "  ${C_RED}✗${C_RESET} %s\n" "$1" >&2; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --token)
      TOKEN="${2:-}"
      shift 2
      ;;
    --domain)
      DOMAIN="${2:-}"
      shift 2
      ;;
    --mode)
      MODE="${2:-}"
      shift 2
      ;;
    --no-service)
      INSTALL_SERVICE="false"
      shift
      ;;
    --no-open)
      OPEN_DASHBOARD="false"
      shift
      ;;
    --force)
      FORCE_BUILD="true"
      shift
      ;;
    -h|--help)
      cat <<'HELP'
Mac Remote MCP 一键自动化配置与部署脚本

用法:
  npm run setup [-- 选项]

选项:
  --token <AUTHTOKEN>   直接传入 ngrok Authtoken（免交互）
  --domain <DOMAIN>     直接传入 ngrok 固定域名（免交互）
  --mode <strict|auto|turbo>  设置初始审批模式
  --no-service          仅完成编译与配置，不安装开机后台常驻服务
  --no-open             完成后不自动打开 Mac Remote MCP.app
  --force               强制重新安装依赖并重新编译
  -h, --help            显示此帮助信息
HELP
      exit 0
      ;;
    *)
      err "未知参数: $1（使用 --help 查看帮助）"
      exit 1
      ;;
  esac
done

printf "${C_BOLD}╔══════════════════════════════════════════════════════════╗${C_RESET}\n"
printf "${C_BOLD}║         Mac Remote MCP · 一键自动化配置与部署            ║${C_RESET}\n"
printf "${C_BOLD}╚══════════════════════════════════════════════════════════╝${C_RESET}\n"

cd "$PROJECT_DIR"

# 1. Check prerequisites
step "1/5 检查本机运行环境"

if ! command -v node >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    warn "未检测到 Node.js，正在通过 Homebrew 自动安装..."
    HOMEBREW_NO_AUTO_UPDATE=1 brew install node
  else
    err "未检测到 Node.js，请先安装 Node.js (>= 20): https://nodejs.org/"
    exit 1
  fi
fi
NODE_BIN="$(command -v node)"
ok "Node.js: $($NODE_BIN -v)"

if ! command -v swiftc >/dev/null 2>&1; then
  err "未检测到 swiftc（Xcode Command Line Tools）。请先运行: xcode-select --install"
  exit 1
fi
ok "Swift 编译器已就绪"

if ! command -v ngrok >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    warn "未检测到 ngrok，正在通过 Homebrew 自动安装..."
    HOMEBREW_NO_AUTO_UPDATE=1 brew install --cask ngrok
    ok "ngrok 安装完成"
  else
    warn "未检测到 ngrok 且无 Homebrew，稍后可手动安装或使用 Pinggy 临时隧道"
  fi
else
  ok "ngrok: $(ngrok version 2>/dev/null | head -n1 || echo '已安装')"
fi

# 2. Install dependencies & build
step "2/5 安装依赖并编译服务与原生辅助程序"

if [[ "$FORCE_BUILD" == "true" || ! -d "${PROJECT_DIR}/node_modules" ]]; then
  npm install --no-audit --no-fund
  ok "npm 依赖安装完成"
else
  ok "已检测到 node_modules（跳过重复安装，如需重装请加 --force）"
fi

if [[ "$FORCE_BUILD" == "true" || ! -f "${PROJECT_DIR}/bin/mac-gui-helper" || "${PROJECT_DIR}/native/mac_gui_helper.swift" -nt "${PROJECT_DIR}/bin/mac-gui-helper" ]]; then
  npm run build:native
  ok "原生 mac-gui-helper 编译完成"
else
  ok "原生 mac-gui-helper 已是最新"
fi

npm run build:ts
ok "TypeScript 编译完成"

APP_BIN="/Applications/Mac Remote MCP.app/Contents/MacOS/MacRemoteMCP"
if [[ "$FORCE_BUILD" == "true" || ! -d "/Applications/Mac Remote MCP.app" || ! -f "$APP_BIN" || -n "$(find "${PROJECT_DIR}/native/MacRemoteMCPApp" -name '*.swift' -newer "$APP_BIN" 2>/dev/null | head -n 1)" ]]; then
  npm run build:app
  ok "原生应用 /Applications/Mac Remote MCP.app 构建完成"
else
  ok "原生应用 /Applications/Mac Remote MCP.app 已是最新"
fi

# 3. Configure ngrok tunnel (skip if already configured and no override passed)
step "3/5 自动检测与配置公网固定域名隧道 (ngrok)"

EXISTING_DOMAIN=""
if [[ -f "$TUNNEL_JSON" ]]; then
  EXISTING_DOMAIN="$("$NODE_BIN" -e '
    const fs = require("node:fs");
    try {
      const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (d && typeof d.domain === "string") process.stdout.write(d.domain.trim());
    } catch {}
  ' "$TUNNEL_JSON")"
fi

has_ngrok_authtoken() {
  local cfg1="${HOME}/Library/Application Support/ngrok/ngrok.yml"
  local cfg2="${HOME}/.config/ngrok/ngrok.yml"
  local cfg3="${HOME}/.ngrok2/ngrok.yml"
  for f in "$cfg1" "$cfg2" "$cfg3"; do
    if [[ -f "$f" ]] && grep -q "authtoken:" "$f" 2>/dev/null; then
      return 0
    fi
  done
  return 1
}

if [[ -n "$TOKEN" || -n "$DOMAIN" ]]; then
  ARGS=()
  [[ -n "$TOKEN" ]] && ARGS+=(--token "$TOKEN")
  [[ -n "$DOMAIN" ]] && ARGS+=(--domain "$DOMAIN")
  bash "${PROJECT_DIR}/scripts/setup-ngrok.sh" "${ARGS[@]}"
elif [[ -n "$EXISTING_DOMAIN" ]] && has_ngrok_authtoken; then
  ok "已检测到现有固定域名配置: https://${EXISTING_DOMAIN}/mcp（免重复配置）"
elif command -v ngrok >/dev/null 2>&1; then
  if [[ -t 0 ]]; then
    warn "尚未配置 ngrok 固定域名。你也可以直接回车跳过，稍后在 Mac Remote MCP.app 内一键配置。"
    echo "  1) 获取 Authtoken: https://dashboard.ngrok.com/get-started/your-authtoken"
    echo "  2) 领取免费域名:   https://dashboard.ngrok.com/domains -> Create Domain"
    echo ""
    read -r -p "是否现在配置 ngrok 固定域名？[Y/n]: " DO_NGROK
    DO_NGROK="${DO_NGROK:-Y}"
    if [[ "$DO_NGROK" =~ ^[Yy]$ ]]; then
      bash "${PROJECT_DIR}/scripts/setup-ngrok.sh"
    else
      warn "已跳过 ngrok 配置（可随时在 Mac Remote MCP.app「连接」页配置）"
    fi
  else
    warn "非交互模式下跳过 ngrok 提示（可传 --token 与 --domain 或在 Mac Remote MCP.app 配置）"
  fi
fi

# Re-read domain after possible setup
FINAL_DOMAIN=""
if [[ -f "$TUNNEL_JSON" ]]; then
  FINAL_DOMAIN="$("$NODE_BIN" -e '
    const fs = require("node:fs");
    try {
      const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (d && typeof d.domain === "string") process.stdout.write(d.domain.trim());
    } catch {}
  ' "$TUNNEL_JSON")"
fi

# 4. Install & start LaunchAgents background service
step "4/5 启动后台常驻服务 (macOS LaunchAgents)"

if [[ "$INSTALL_SERVICE" != "false" ]]; then
  bash "${PROJECT_DIR}/scripts/install-launchagents.sh" --auto-stop
else
  warn "已按 --no-service 参数跳过后台常驻安装"
fi

# Apply optional approval mode
if [[ -n "$MODE" ]]; then
  npm run mode -- "$MODE"
fi

# 5. Health check, permissions check, clipboard copy & open dashboard
step "5/5 健康检查、权限探测与连接信息汇总"

READY="false"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://127.0.0.1:${ADMIN_PORT}/api/health" >/dev/null 2>&1; then
    READY="true"
    break
  fi
  sleep 0.5
done

if [[ "$READY" == "true" ]]; then
  ok "本地管理 API 已在线: http://127.0.0.1:${ADMIN_PORT}"
else
  warn "本地服务尚未响应，请检查日志: ${DATA_DIR}/server.log"
fi

# Check macOS permissions
PERM_JSON="$("${PROJECT_DIR}/bin/mac-gui-helper" check-permissions 2>/dev/null || echo '{}')"
ACC_OK="$("$NODE_BIN" -e 'try{const p=JSON.parse(process.argv[1]);process.stdout.write(p.accessibility?"yes":"no")}catch{process.stdout.write("no")}' "$PERM_JSON")"
SCR_OK="$("$NODE_BIN" -e 'try{const p=JSON.parse(process.argv[1]);process.stdout.write(p.screenRecording?"yes":"no")}catch{process.stdout.write("no")}' "$PERM_JSON")"

if [[ "$ACC_OK" == "yes" ]]; then
  ok "辅助功能 (Accessibility): 已授权"
else
  warn "辅助功能 (Accessibility): 未授权（可在本地控制台一键打开系统设置）"
fi

if [[ "$SCR_OK" == "yes" ]]; then
  ok "屏幕录制 (Screen Recording): 已授权"
else
  warn "屏幕录制 (Screen Recording): 未授权（可在本地控制台一键打开系统设置）"
fi

# Read passphrase from config.json
PASSPHRASE="$("$NODE_BIN" -e '
  const fs = require("node:fs");
  try {
    const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(c.ownerPassphrase || "");
  } catch {}
' "${DATA_DIR}/config.json")"

echo ""
printf "${C_BOLD}═══════════════════════════════════════════════════════════${C_RESET}\n"
printf "${C_GREEN}${C_BOLD}  部署完成！直接按以下信息接入 Gemini：${C_RESET}\n"
printf "${C_BOLD}═══════════════════════════════════════════════════════════${C_RESET}\n"
echo "  本地管理 API:    http://127.0.0.1:${ADMIN_PORT}"
if [[ -n "$FINAL_DOMAIN" ]]; then
  MCP_URL="https://${FINAL_DOMAIN}/mcp"
  echo "  Gemini MCP URL:  ${MCP_URL}"
  if command -v pbcopy >/dev/null 2>&1; then
    printf '%s' "$MCP_URL" | pbcopy
    ok "已自动复制 Gemini MCP URL 到剪贴板！"
  fi
else
  echo "  Gemini MCP URL:  尚未配置固定域名（可在 Mac Remote MCP.app「连接」页一键配置 ngrok）"
fi
if [[ -n "$PASSPHRASE" ]]; then
  echo "  授权页口令:      ${PASSPHRASE}"
fi
echo "  Gemini 接入页:   https://gemini.google.com/devmode"
printf "${C_BOLD}═══════════════════════════════════════════════════════════${C_RESET}\n"

if [[ "$OPEN_DASHBOARD" == "true" && "$READY" == "true" ]] && command -v open >/dev/null 2>&1; then
  if [[ -d "/Applications/Mac Remote MCP.app" ]]; then
    open "/Applications/Mac Remote MCP.app" >/dev/null 2>&1 || true
  fi
fi
