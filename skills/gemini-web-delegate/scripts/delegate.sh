#!/usr/bin/env bash
set -euo pipefail

ADMIN_BASE="${MAC_REMOTE_MCP_ADMIN_URL:-http://127.0.0.1:3848}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ADMIN_TOKEN=""
CMD="${1:-status}"
shift || true

load_admin_token() {
  if [[ -n "${MAC_REMOTE_MCP_ADMIN_TOKEN:-}" ]]; then
    ADMIN_TOKEN="$MAC_REMOTE_MCP_ADMIN_TOKEN"
    return 0
  fi
  local candidates=()
  if [[ -n "${MAC_REMOTE_MCP_DATA_DIR:-}" ]]; then
    candidates+=("${MAC_REMOTE_MCP_DATA_DIR}/admin.token")
  fi
  candidates+=("${SCRIPT_DIR}/../../../data/admin.token")
  local plist_root=""
  plist_root="$(defaults read "/Applications/Mac Remote MCP.app/Contents/Info.plist" MacRemoteMCPProjectRoot 2>/dev/null || true)"
  if [[ -n "$plist_root" ]]; then
    candidates+=("${plist_root}/data/admin.token")
  fi
  candidates+=("${HOME}/Documents/flow/mac-remote-mcp/data/admin.token")
  local p=""
  for p in "${candidates[@]}"; do
    if [[ -f "$p" ]]; then
      ADMIN_TOKEN="$(tr -d '\r\n' < "$p" 2>/dev/null || true)"
      if [[ -n "$ADMIN_TOKEN" ]]; then
        return 0
      fi
    fi
  done
  return 1
}

require_server() {
  if ! curl -sf --max-time 2 "${ADMIN_BASE}/api/health" >/dev/null 2>&1; then
    echo "Error: Mac Remote MCP local API (${ADMIN_BASE}) is not reachable. Launch Mac Remote MCP.app or run 'npm run service:restart'." >&2
    exit 1
  fi
  if ! load_admin_token; then
    echo "Error: Local admin token (data/admin.token) not found. Ensure Mac Remote MCP service is running locally." >&2
    exit 1
  fi
}

case "$CMD" in
  submit)
    TITLE=""
    PROJECT=""
    PROMPT=""
    SESSION_ID="${ANTIGRAVITY_CONVERSATION_ID:-}"
    SUBTASKS_JSON=""
    SOURCE="antigravity"
    WAIT_FOR_RESULT=0
    WAIT_TIMEOUT=180
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --title) TITLE="${2:-}"; shift 2 ;;
        --project) PROJECT="${2:-}"; shift 2 ;;
        --prompt) PROMPT="${2:-}"; shift 2 ;;
        --session) SESSION_ID="${2:-}"; shift 2 ;;
        --subtasks) SUBTASKS_JSON="${2:-}"; shift 2 ;;
        --source) SOURCE="${2:-}"; shift 2 ;;
        --wait) WAIT_FOR_RESULT=1; shift ;;
        --timeout) WAIT_TIMEOUT="${2:-180}"; shift 2 ;;
        *) shift ;;
      esac
    done
    if [[ -z "$PROMPT" && ! -t 0 ]]; then
      PROMPT="$(cat)"
    fi
    if [[ -z "$PROMPT" ]]; then
      echo "Usage: delegate.sh submit --title <title> [--project <name>] [--session <id>] [--subtasks <json>] [--wait] [--timeout 180] --prompt <text>" >&2
      exit 1
    fi
    if [[ -z "$SESSION_ID" && -n "$PROJECT" ]]; then
      SESSION_ID="$PROJECT"
    fi
    require_server
    PAYLOAD="$(python3 - "$TITLE" "$PROJECT" "$PROMPT" "$SOURCE" "$SESSION_ID" "$SUBTASKS_JSON" <<'PY'
import json, sys
title, project, prompt, source, session_id, subtasks_raw = sys.argv[1:7]
body = {"title": title or prompt[:40], "prompt": prompt, "source": source}
if project:
    body["project"] = project
if session_id:
    body["agSessionId"] = session_id
if subtasks_raw:
    try:
        parsed = json.loads(subtasks_raw)
        if isinstance(parsed, list):
            body["subTasks"] = parsed
    except Exception:
        pass
print(json.dumps(body, ensure_ascii=False))
PY
)"
    RESP="$(curl -fsS -X POST "${ADMIN_BASE}/api/queue/submit" \
      -H "Content-Type: application/json" \
      -H "X-Admin-Token: ${ADMIN_TOKEN}" \
      -d "$PAYLOAD")"

    if [[ "$WAIT_FOR_RESULT" -eq 0 ]]; then
      echo "$RESP"
      exit 0
    fi

    TASK_ID="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("task",{}).get("id",""))' "$RESP")"
    DISPATCH_HEALTH="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]).get("dispatcher") or {}; print(d.get("health","")+"|"+d.get("healthReason",""))' "$RESP")"
    if [[ -z "$TASK_ID" ]]; then
      echo "$RESP" >&2
      exit 1
    fi
    echo "[delegate] Submitted ${TASK_ID}; waiting up to ${WAIT_TIMEOUT}s for Gemini Web result..." >&2

    START_TS="$(date +%s)"
    LAST_STAGE=""
    while true; do
      NOW_TS="$(date +%s)"
      ELAPSED=$((NOW_TS - START_TS))
      if [[ "$ELAPSED" -ge "$WAIT_TIMEOUT" ]]; then
        echo "[delegate] Timed out after ${WAIT_TIMEOUT}s waiting for ${TASK_ID}. Check later via: delegate.sh status ${TASK_ID}" >&2
        exit 124
      fi

      QJSON="$(curl -fsS -H "X-Admin-Token: ${ADMIN_TOKEN}" "${ADMIN_BASE}/api/queue")"
      STATE_LINE="$(python3 - "$TASK_ID" "$QJSON" <<'PY'
import json, sys
tid = sys.argv[1]
for t in json.loads(sys.argv[2]).get("tasks", []):
    if t.get("id") == tid:
        print(f"{t.get('status','')}\t{t.get('progress',0)}\t{t.get('stage','')}\t{t.get('resultPath','')}\t{t.get('error','')}")
        sys.exit(0)
print("missing\t0\t\t\t")
PY
)"
      IFS=$'\t' read -r ST PROG STAGE RPATH TERR <<< "$STATE_LINE"
      if [[ "${ST}:${PROG}:${STAGE}" != "$LAST_STAGE" ]]; then
        echo "[delegate] ${TASK_ID} ${ST} (${PROG}%) — ${STAGE}" >&2
        LAST_STAGE="${ST}:${PROG}:${STAGE}"
      fi

      if [[ "$ST" == "completed" ]]; then
        if [[ -n "$RPATH" && -f "$RPATH" ]]; then
          cat "$RPATH"
          echo ""
        else
          echo "Task ${TASK_ID} completed."
        fi
        H_LEVEL="${DISPATCH_HEALTH%%|*}"
        H_REASON="${DISPATCH_HEALTH#*|}"
        if [[ "$H_LEVEL" == "warn" || "$H_LEVEL" == "rotate" ]]; then
          echo "> [Mac Remote MCP 调度器提醒] ${H_REASON}"
        fi
        exit 0
      elif [[ "$ST" == "failed" ]]; then
        echo "[delegate] Task ${TASK_ID} failed: ${TERR}" >&2
        exit 1
      fi
      sleep 2
    done
    ;;

  status)
    TARGET_ID="${1:-}"
    require_server
    RAW_JSON="$(curl -fsS -H "X-Admin-Token: ${ADMIN_TOKEN}" "${ADMIN_BASE}/api/queue")"
    python3 - "$TARGET_ID" "$RAW_JSON" <<'PY'
import json, sys
target = sys.argv[1]
data = json.loads(sys.argv[2])
tasks = data.get("tasks", [])
if target:
    tasks = [t for t in tasks if t.get("id") == target]
if not tasks:
    print("No matching tasks in queue.")
    sys.exit(0)
for t in tasks[:10]:
    route = f" [{t['routeKey']}]" if t.get("routeKey") else ""
    print(f"[{t['id']}]{route} {t['status']} ({t['progress']}%) | {t['title']} — {t['stage']}")
    for s in t.get("subTasks") or []:
        icon = {"done": "✓", "running": "●", "failed": "✗"}.get(s.get("status"), "○")
        print(f"    {icon} {s.get('label')}")
    if t.get("resultPath"):
        print(f"    resultPath: {t['resultPath']}")
PY
    ;;

  result)
    TARGET_ID="${1:-}"
    if [[ -z "$TARGET_ID" ]]; then
      echo "Usage: delegate.sh result <taskId>" >&2
      exit 1
    fi
    require_server
    RAW_JSON="$(curl -fsS -H "X-Admin-Token: ${ADMIN_TOKEN}" "${ADMIN_BASE}/api/queue")"
    RES_PATH="$(python3 - "$TARGET_ID" "$RAW_JSON" <<'PY'
import json, sys
target = sys.argv[1]
for t in json.loads(sys.argv[2]).get("tasks", []):
    if t.get("id") == target:
        print(t.get("resultPath") or "")
        sys.exit(0)
PY
)"
    if [[ -z "$RES_PATH" || ! -f "$RES_PATH" ]]; then
      echo "Result file not ready yet for task ${TARGET_ID}." >&2
      exit 1
    fi
    cat "$RES_PATH"
    ;;

  *)
    echo "Usage: delegate.sh <submit|status|result> ..." >&2
    exit 1
    ;;
esac
