#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${MAC_REMOTE_MCP_DATA_DIR:-${PROJECT_DIR}/data}"
TUNNEL_JSON="${DATA_DIR}/tunnel.json"

TOKEN=""
DOMAIN=""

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
    -h|--help)
      echo "用法: bash scripts/setup-ngrok.sh [--token <NGROK_AUTHTOKEN>] [--domain <STATIC_DOMAIN>]"
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 1
      ;;
  esac
done

if ! command -v ngrok >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "未检测到 ngrok，正在通过 Homebrew 自动安装..."
    HOMEBREW_NO_AUTO_UPDATE=1 brew install --cask ngrok
  else
    echo "未检测到 ngrok，请先安装: HOMEBREW_NO_AUTO_UPDATE=1 brew install --cask ngrok" >&2
    exit 1
  fi
fi

# Check if authtoken already exists so user only needs to enter it once
has_existing_token() {
  for f in "${HOME}/Library/Application Support/ngrok/ngrok.yml" "${HOME}/.config/ngrok/ngrok.yml" "${HOME}/.ngrok2/ngrok.yml"; do
    if [[ -f "$f" ]] && grep -q "authtoken:" "$f" 2>/dev/null; then
      return 0
    fi
  done
  return 1
}

if [[ -z "$TOKEN" ]]; then
  if has_existing_token; then
    echo "检测到本机已配置 ngrok Authtoken（直接回车保留现有 Token，或粘贴新 Token 覆盖）。"
    read -r -s -p "ngrok Authtoken (回车保留现有): " TOKEN
    echo ""
  else
    echo "请登录 ngrok 后台获取免费凭证（只需一次）："
    echo "  1) Authtoken: https://dashboard.ngrok.com/get-started/your-authtoken"
    echo "  2) 免费固定域名: https://dashboard.ngrok.com/domains -> Create Domain"
    echo ""
    read -r -s -p "请输入你的 ngrok Authtoken (输入时隐藏): " TOKEN
    echo ""
    if [[ -z "$TOKEN" ]]; then
      echo "Authtoken 不能为空。" >&2
      exit 1
    fi
  fi
fi

if [[ -z "$DOMAIN" ]]; then
  read -r -p "请输入你的 ngrok 固定域名 (例如 your-name.ngrok-free.app): " DOMAIN
fi

# Strip protocol and path if the user pasted a full URL
DOMAIN="${DOMAIN#https://}"
DOMAIN="${DOMAIN#http://}"
DOMAIN="${DOMAIN%%/*}"
DOMAIN="$(printf '%s' "$DOMAIN" | tr -d '[:space:]')"

if [[ -z "$DOMAIN" ]] || ! [[ "$DOMAIN" =~ ^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$ ]]; then
  echo "无效域名: '${DOMAIN}'（示例格式: xxx.ngrok-free.app）" >&2
  exit 1
fi

if [[ -n "$TOKEN" ]]; then
  ngrok config add-authtoken "$TOKEN"
fi

mkdir -p "$DATA_DIR"
chmod 700 "$DATA_DIR" 2>/dev/null || true

NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"
"$NODE_BIN" -e '
const fs = require("node:fs");
const [file, domain] = process.argv.slice(1);
const payload = {
  provider: "ngrok",
  domain,
  updatedAt: new Date().toISOString()
};
fs.writeFileSync(file, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
fs.chmodSync(file, 0o600);
' "$TUNNEL_JSON" "$DOMAIN"

echo "✓ ngrok 固定域名配置已保存: https://${DOMAIN}/mcp"
