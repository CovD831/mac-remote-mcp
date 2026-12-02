---
name: gemini-web-delegate
description: Delegate tasks from a local IDE agent (Antigravity, Claude Code, Codex, Cursor) to Gemini Web via Mac Remote MCP's local async queue (127.0.0.1:3848), check live progress, or read finished results from outbox. Use proactively whenever the user says things like "交给网页版", "丢给 Gemini 网页版", "让网页版去调研/写报告/查资料", "省本地/反重力额度", "放进任务队列", "看看网页版跑完了吗", "查一下队列进度", "把网页版的结果拿回来", "delegate to Gemini web", "offload research to web", or "check async queue status", even if they do not mention MCP, curl, or the word "queue". Do NOT use for quick local code edits or local shell commands that should run directly in the IDE.
compatibility: macOS with Mac Remote MCP running locally on http://127.0.0.1:3848 (requires curl and python3).
---

# Gemini Web Async Delegation (`mac-remote-mcp`)

Offload heavy web research, multi-source comparisons, long-form reports, or Google Workspace tasks to **Gemini Web** through the local `mac-remote-mcp` queue, while keeping local source-code edits clean and conflict-free.

## Quick Routing by User Intent

| User Intent (any paraphrase) | Action |
|---|---|
| "把这个调研/写报告交给网页版" / "省点反重力额度" / "offload to Gemini web" | Run `scripts/delegate.sh submit` with a clear title, self-contained prompt, and current project name |
| "网页版跑完了吗" / "看看进度" / "check queue status" | Run `scripts/delegate.sh status [taskId]` and summarize `%`, `stage`, and `subTasks` |
| "把网页版产出的报告拿回来" / "读取结果继续写代码" | Run `scripts/delegate.sh result <taskId>` (or read `resultPath` directly) and integrate findings |

## Helper Script (`scripts/delegate.sh`)

Always prefer the bundled script over hand-crafting `curl` JSON so quotes and Chinese characters never break:

```bash
# 1. Check service & list recent tasks
bash scripts/delegate.sh status

# 2. Submit a new delegated task (supports --wait for synchronous return, --session for dedicated Web Task routing)
bash scripts/delegate.sh submit \
  --title "调研 2026 主流方案对比" \
  --project "$(basename "$PWD")" \
  --session "${ANTIGRAVITY_CONVERSATION_ID:-$(basename "$PWD")}" \
  --wait \
  --timeout 180 \
  --prompt "请联网对比 A/B/C 三种方案的优缺点，输出结构化 Markdown 报告，不要修改本地源码。"

# 3. Check a specific task's live progress & sub-tasks
bash scripts/delegate.sh status task_a1b2c3d4

# 4. Print the completed Markdown deliverable (once status == completed)
bash scripts/delegate.sh result task_a1b2c3d4
```

*(Resolve `scripts/delegate.sh` relative to this `SKILL.md` directory.)*

## Guardrails & Conflict Prevention
1. **Check local service first**: If `delegate.sh` reports `127.0.0.1:3848` unreachable, tell the user to open `Mac Remote MCP.app` or run `npm run service:restart` rather than retrying in a loop.
2. **Never create concurrent source-code write conflicts**: When delegating while actively editing code locally, explicitly instruct Gemini Web in `--prompt` to **only deliver research/specs/Markdown to the queue outbox** and NOT edit local source files concurrently.
3. **Self-contained prompts**: Gemini Web cannot see your current IDE chat history—include the goal, constraints, target files/paths to inspect (if read-only), and desired output format inside `--prompt`.
4. **Pending task hint**: After submitting, return the `taskId` and tell the user that progress will appear automatically in their macOS floating HUD once Gemini Web claims the task (via scheduled action or by telling Gemini Web "领一下本地队列任务").
