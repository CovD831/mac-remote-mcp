#!/usr/bin/env bash
set -euo pipefail

ADMIN_BASE="${MAC_REMOTE_MCP_ADMIN_URL:-http://127.0.0.1:3848}"
CMD="${1:-status}"
shift || true

require_server() {
  if ! curl -sf --max-time 2 "${ADMIN_BASE}/api/queue" >/dev/null 2>&1; then
    echo "Error: Mac Remote MCP local API (${ADMIN_BASE}) is not reachable. Launch Mac Remote MCP.app or run 'npm run service:restart'." >&2
    exit 1
  fi
}

case "$CMD" in
  submit)
    TITLE=""
    PROJECT=""
    PROMPT=""
    SOURCE="antigravity"
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --title) TITLE="${2:-}"; shift 2 ;;
        --project) PROJECT="${2:-}"; shift 2 ;;
        --prompt) PROMPT="${2:-}"; shift 2 ;;
        --source) SOURCE="${2:-}"; shift 2 ;;
        *) shift ;;
      esac
    done
    if [[ -z "$PROMPT" && ! -t 0 ]]; then
      PROMPT="$(cat)"
    fi
    if [[ -z "$PROMPT" ]]; then
      echo "Usage: delegate.sh submit --title <title> [--project <name>] --prompt <text>" >&2
      exit 1
    fi
    require_server
    PAYLOAD="$(python3 - "$TITLE" "$PROJECT" "$PROMPT" "$SOURCE" <<'PY'
import json, sys
title, project, prompt, source = sys.argv[1:5]
body = {"title": title or prompt[:40], "prompt": prompt, "source": source}
if project:
    body["project"] = project
print(json.dumps(body, ensure_ascii=False))
PY
)"
    curl -fsS -X POST "${ADMIN_BASE}/api/queue/submit" \
      -H "Content-Type: application/json" \
      -d "$PAYLOAD"
    echo ""
    ;;

  status)
    TARGET_ID="${1:-}"
    require_server
    RAW_JSON="$(curl -fsS "${ADMIN_BASE}/api/queue")"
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
    print(f"[{t['id']}] {t['status']} ({t['progress']}%) | {t['title']} — {t['stage']}")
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
    RAW_JSON="$(curl -fsS "${ADMIN_BASE}/api/queue")"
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
