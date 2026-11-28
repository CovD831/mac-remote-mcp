#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${MAC_REMOTE_MCP_DATA_DIR:-${PROJECT_DIR}/data}"
TUNNEL_JSON="${DATA_DIR}/tunnel.json"
MCP_PORT="${MCP_PORT:-3847}"
PROVIDER="${1:-auto}"

if [[ "$PROVIDER" == "-h" || "$PROVIDER" == "--help" ]]; then
  echo "用法: npm run tunnel [-- auto|ngrok|pinggy|cloudflared|tailscale]"
  exit 0
fi

read_ngrok_domain() {
  if [[ -n "${NGROK_DOMAIN:-}" ]]; then
    echo "$NGROK_DOMAIN"
    return 0
  fi
  if [[ -f "$TUNNEL_JSON" ]]; then
    local node_bin
    node_bin="$(command -v node || echo /opt/homebrew/bin/node)"
    "$node_bin" -e '
      const fs = require("node:fs");
      try {
        const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        if (d && typeof d.domain === "string" && d.domain.trim()) {
          process.stdout.write(d.domain.trim());
        }
      } catch {}
    ' "$TUNNEL_JSON"
  fi
}

run_ngrok() {
  if ! command -v ngrok >/dev/null 2>&1; then
    echo "未检测到 ngrok，请运行: HOMEBREW_NO_AUTO_UPDATE=1 brew install --cask ngrok" >&2
    exit 1
  fi
  local domain
  domain="$(read_ngrok_domain || true)"
  if [[ -n "$domain" ]]; then
    echo "启动 ngrok 永久固定域名隧道 -> https://${domain} -> http://127.0.0.1:${MCP_PORT}"
    echo "Gemini MCP Server URL: https://${domain}/mcp"
    exec ngrok http --url="https://${domain}" "http://127.0.0.1:${MCP_PORT}"
  else
    echo "提示: 尚未配置 ngrok 固定域名，当前将以临时域名启动。建议先运行 npm run setup:ngrok"
    exec ngrok http "http://127.0.0.1:${MCP_PORT}"
  fi
}

run_pinggy() {
  echo "启动 Pinggy 443 SSH 临时隧道 (60分钟有效期) -> http://127.0.0.1:${MCP_PORT}"
  echo "提示: 请将输出的 https://*.pinggy-free.link 加上 /mcp 填入 https://gemini.google.com/devmode"
  exec ssh -p 443 -o ServerAliveInterval=30 -R0:127.0.0.1:"${MCP_PORT}" a.pinggy.io
}

run_cloudflared() {
  if ! command -v cloudflared >/dev/null 2>&1; then
    echo "未检测到 cloudflared，请运行: HOMEBREW_NO_AUTO_UPDATE=1 brew install cloudflared" >&2
    exit 1
  fi
  echo "启动 Cloudflare Quick Tunnel (HTTP/2) -> http://127.0.0.1:${MCP_PORT}"
  echo "提示: 如遇 7844 握手超时，请在代理软件 fake-ip-filter 添加 +.argotunnel.com 并放行 7844"
  exec cloudflared tunnel --protocol http2 --url "http://127.0.0.1:${MCP_PORT}"
}

run_tailscale() {
  if ! command -v tailscale >/dev/null 2>&1; then
    echo "未检测到 tailscale" >&2
    exit 1
  fi
  if ! tailscale status >/dev/null 2>&1; then
    echo "检测到 tailscale 但尚未登录。请先运行 tailscale up" >&2
    exit 1
  fi
  echo "启动 Tailscale Funnel -> http://127.0.0.1:${MCP_PORT}"
  exec tailscale funnel "${MCP_PORT}"
}

case "$PROVIDER" in
  ngrok)
    run_ngrok
    ;;
  pinggy)
    run_pinggy
    ;;
  cloudflared)
    run_cloudflared
    ;;
  tailscale)
    run_tailscale
    ;;
  auto)
    DOMAIN="$(read_ngrok_domain || true)"
    if command -v ngrok >/dev/null 2>&1 && [[ -n "$DOMAIN" ]]; then
      run_ngrok
    elif command -v ngrok >/dev/null 2>&1; then
      echo "检测到已安装 ngrok，但尚未配置固定域名。"
      echo "  - 配置永久固定域名: npm run setup:ngrok"
      echo "  - 启动 60min 临时隧道: npm run tunnel -- pinggy"
      exit 1
    elif command -v tailscale >/dev/null 2>&1 && tailscale status >/dev/null 2>&1; then
      run_tailscale
    else
      run_pinggy
    fi
    ;;
  *)
    echo "未知隧道模式: $PROVIDER (可选: auto | ngrok | pinggy | cloudflared | tailscale)" >&2
    exit 1
    ;;
esac
