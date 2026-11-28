#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${MAC_REMOTE_MCP_DATA_DIR:-${PROJECT_DIR}/data}"
TUNNEL_JSON="${DATA_DIR}/tunnel.json"
NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"
NGROK_BIN="$(command -v ngrok || echo /opt/homebrew/bin/ngrok)"
LAUNCH_DIR="${HOME}/Library/LaunchAgents"
SERVER_LABEL="com.mac-remote-mcp.server"
NGROK_LABEL="com.mac-remote-mcp.ngrok"
SERVER_PLIST="${LAUNCH_DIR}/${SERVER_LABEL}.plist"
NGROK_PLIST="${LAUNCH_DIR}/${NGROK_LABEL}.plist"
MCP_PORT="${MCP_PORT:-3847}"
ADMIN_PORT="${ADMIN_PORT:-3848}"
AUTO_STOP="true"

for arg in "$@"; do
  case "$arg" in
    --no-auto-stop) AUTO_STOP="false" ;;
    --auto-stop) AUTO_STOP="true" ;;
  esac
done

# Auto-build if dist/index.js is missing
if [[ ! -f "${PROJECT_DIR}/dist/index.js" ]]; then
  echo "未找到 ${PROJECT_DIR}/dist/index.js，正在自动编译..."
  (cd "$PROJECT_DIR" && npm run build)
fi

mkdir -p "$LAUNCH_DIR" "$DATA_DIR"
UID_NUM="$(id -u)"

# Unload existing LaunchAgents first so re-installing/restarting is completely idempotent
launchctl bootout "gui/${UID_NUM}" "$SERVER_PLIST" >/dev/null 2>&1 || true
launchctl bootout "gui/${UID_NUM}" "$NGROK_PLIST" >/dev/null 2>&1 || true
sleep 0.4

# Cleanly stop any leftover foreground mac-remote-mcp process on MCP_PORT / ADMIN_PORT
stop_port_if_ours() {
  local port="$1"
  local pids
  pids="$(lsof -ti :"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -z "$pids" ]]; then
    return 0
  fi
  for pid in $pids; do
    local cmd
    cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
    if [[ "$AUTO_STOP" == "true" && ( "$cmd" == *"mac-remote-mcp"* || "$cmd" == *"dist/index.js"* || "$cmd" == *"src/index.ts"* ) ]]; then
      echo "正在停止旧的 Mac Remote MCP 进程 (PID ${pid})..."
      kill "$pid" 2>/dev/null || true
    else
      echo "检测到端口 ${port} 被其他进程占用 (PID ${pid}: ${cmd})，请先释放端口后重试。" >&2
      exit 1
    fi
  done
  for _ in 1 2 3 4 5 6; do
    if ! lsof -i :"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.3
  done
}

stop_port_if_ours "$MCP_PORT"
stop_port_if_ours "$ADMIN_PORT"

APP_WRAPPER="/Applications/Mac Remote MCP.app/Contents/MacOS/MacRemoteMCP"
if [[ -x "$APP_WRAPPER" ]]; then
  PROG_ARGS="    <string>${APP_WRAPPER}</string>
    <string>--server-only</string>"
else
  PROG_ARGS="    <string>${NODE_BIN}</string>
    <string>${PROJECT_DIR}/dist/index.js</string>"
fi

cat > "$SERVER_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVER_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${PROG_ARGS}
  </array>
  <key>WorkingDirectory</key>
  <string>${PROJECT_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>MCP_PORT</key>
    <string>${MCP_PORT}</string>
    <key>ADMIN_PORT</key>
    <string>${ADMIN_PORT}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${DATA_DIR}/server.log</string>
  <key>StandardErrorPath</key>
  <string>${DATA_DIR}/server.log</string>
</dict>
</plist>
EOF

launchctl bootstrap "gui/${UID_NUM}" "$SERVER_PLIST"

DOMAIN=""
if [[ -f "$TUNNEL_JSON" ]]; then
  DOMAIN="$("$NODE_BIN" -e '
    const fs = require("node:fs");
    try {
      const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.stdout.write((d && d.domain ? String(d.domain).trim() : ""));
    } catch {}
  ' "$TUNNEL_JSON")"
fi

NGROK_INSTALLED="false"
if [[ -x "$NGROK_BIN" && -n "$DOMAIN" && "$DOMAIN" =~ ^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$ ]]; then
  cat > "$NGROK_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${NGROK_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NGROK_BIN}</string>
    <string>http</string>
    <string>--url=https://${DOMAIN}</string>
    <string>http://127.0.0.1:${MCP_PORT}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${PROJECT_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${DATA_DIR}/ngrok.log</string>
  <key>StandardErrorPath</key>
  <string>${DATA_DIR}/ngrok.log</string>
</dict>
</plist>
EOF
  launchctl bootstrap "gui/${UID_NUM}" "$NGROK_PLIST"
  NGROK_INSTALLED="true"
fi

echo "已安装并启动开机自启后台服务："
echo "  - MCP 服务端: ${SERVER_PLIST}"
if [[ "$NGROK_INSTALLED" == "true" ]]; then
  echo "  - ngrok 隧道: ${NGROK_PLIST}"
  echo "  - Gemini MCP URL: https://${DOMAIN}/mcp"
else
  echo "  - ngrok 隧道: 未配置（可随时在本地控制台 http://127.0.0.1:${ADMIN_PORT} 配置后自动生效）"
fi
echo "  - 本地控制台: http://127.0.0.1:${ADMIN_PORT}"
echo "  - 日志位置: ${DATA_DIR}/server.log"
