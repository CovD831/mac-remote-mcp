#!/usr/bin/env bash
set -euo pipefail

LAUNCH_DIR="${HOME}/Library/LaunchAgents"
SERVER_PLIST="${LAUNCH_DIR}/com.mac-remote-mcp.server.plist"
NGROK_PLIST="${LAUNCH_DIR}/com.mac-remote-mcp.ngrok.plist"
UID_NUM="$(id -u)"

for plist in "$SERVER_PLIST" "$NGROK_PLIST"; do
  if [[ -f "$plist" ]]; then
    launchctl bootout "gui/${UID_NUM}" "$plist" >/dev/null 2>&1 || true
    rm -f "$plist"
    echo "已卸载并移除: $plist"
  else
    echo "未安装（跳过）: $plist"
  fi
done
