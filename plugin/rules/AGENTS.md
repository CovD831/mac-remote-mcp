# Mac Remote Companion Rules

You have access to the `mac-remote-companion` local MCP server (`external_*` and `web_delegate_*` tools).

## External Subagent Routing
- The user selects their preferred external subagent mode (`Off` / `Single` / `Orchestrator`) and model directly inside the Antigravity composer chip or Mac Remote MCP app.
- When delegating a subagent task with `external_ask` or `external_worker_run`, omit `providerId`, `modelId`, and `model` by default so your call automatically tracks the user's current composer selection. Only pass an explicit target when the user specifically requests a different model.
- Call `external_models_status` to inspect active routing, detected local Magpie gateway models, local Codex CLI availability, and enabled custom providers. When routing mode is `off` (Native), `external_*` tools will ask for an explicit model or tell you routing is disabled.

## Sandboxed Worker Guardrails
- Always set `cwd` to the target project workspace directory.
- Default `permissionCeiling` to `"read_only"` for audits, reviews, and codebase analysis.
- Only raise `permissionCeiling` to `"write"` when the user asks the external worker to create or edit files, and reserve `"full"` strictly for tasks that must run bounded workspace build/test commands.
- For long-running tasks, pass `background: true` to `external_worker_run` and poll with `external_worker_status` (or abort via `external_worker_cancel`).

## Gemini Web Async Delegation
- To offload deep web research, literature synthesis, or long-form analysis to Gemini Web without consuming Antigravity quota, use `web_delegate_submit`, track progress via `web_delegate_status`, retrieve finished reports via `web_delegate_result`, or generate an instant copy-paste prompt with `web_delegate_quick_claim`.
