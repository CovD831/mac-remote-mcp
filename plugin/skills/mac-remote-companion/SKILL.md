---
name: mac-remote-companion
description: Orchestrate sandboxed local external subagent workers (Magpie, OpenAI, Anthropic, Gemini, Codex CLI) routed from Antigravity composer settings, and delegate heavy web research tasks to the Gemini Web async queue via native MCP tools.
---

# Mac Remote Companion Workflow

Use this skill when delegating work from Antigravity to local external LLMs or to Gemini Web through the `mac-remote-companion` MCP tools.

## 1. Local External Subagents (`external_*`)

1. Check active composer routing and available providers when needed:
   - Call `external_models_status`.
2. For single-turn second opinions, architecture critiques, or focused code review:
   - Call `external_ask` with `prompt` (and optional `systemPrompt`). Omit `providerId`/`modelId`/`model` to follow the user's active composer selection.
3. For multi-step repository exploration, edits, or test verification:
   - Call `external_worker_run` with:
     - `task`: clear, self-contained instructions
     - `cwd`: target workspace root path
     - `permissionCeiling`: `"read_only"` (default for analysis), `"write"` (file creation/edits inside `cwd`), or `"full"` (workspace edits + policy-checked shell commands)
     - `maxSteps`: typically `8`–`15`
     - `background`: `true` for longer jobs, then monitor with `external_worker_status` or cancel with `external_worker_cancel`.

## 2. Gemini Web Async Queue (`web_delegate_*`)

1. Submit a heavy web/research task with `web_delegate_submit` (`title`, `prompt`, optional `project`, `deliverables`, `notify`).
2. Poll progress cleanly with `web_delegate_status`.
3. Retrieve completed reports with `web_delegate_result`.
4. If the user is at their desk and wants to run the queued task immediately in an open Gemini tab, call `web_delegate_quick_claim` and share the claim prompt.
