# Plan Code on OpenAI Codex CLI

> **Status: NOT run on a real Codex.** This adapter was written from the official docs and tested with doc-accurate
> fixture patches and unit tests only (`src/test/codex.test.ts`). Nobody has installed it into a live Codex CLI yet.
> Treat the first real run as a test, and report what differs.

**Verified against:** the Codex hooks page (`developers.openai.com/codex/hooks`, now served at
`learn.chatgpt.com/docs/hooks`) and the Codex MCP page, read on 2026-12-21. Not checked against a Codex binary or its
source. The wire-format schemas on GitHub were not read.

## What the adapter does

- `PreToolUse` with `tool_name: "apply_patch"`: reads every path from the patch in `tool_input.command`
  (`*** Add File:`, `*** Update File:`, `*** Delete File:`, and `*** Move to:`, both sides of a move). If any one file is not approved, the **whole patch is denied** and no file in it is marked as being built.
- A patch it cannot read with certainty (no `*** Begin Patch` / `*** End Patch`, unknown header, empty path, a `Move to` with no `Update File`) is **denied while a plan is active** (fail closed). With no active plan everything passes.
- `tool_name: "Bash"` (shell and `exec_command`) goes through the same best-effort shell guard as on Claude Code. A shell call that runs `apply_patch` through a heredoc is read as a patch.
- Deny output is `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}` with exit 0. The current page documents this form, the older `{"decision":"block","reason":…}` form, and exit code 2 with the reason on stderr. (The "Proceed/Block" wording seen elsewhere is not on the current page.)
- Plan Code's own MCP tools are allowed, and the hook injects the chat id with `updatedInput`, which the page documents for MCP tools.
- Chat panel: reads Codex rollout files (`~/.codex/sessions/…/rollout-*.jsonl`) from the `transcript_path` the hook receives.

## Setup

Hooks are on by default (`[features] hooks = true`; `codex_hooks` is the deprecated name). Replace `/ABS/PATH/plan-code` with the folder where you built Plan Code (`npm run build`).

`~/.codex/config.toml` (or a trusted project's `.codex/config.toml`):

```toml
[mcp_servers.plan-code]
command = "node"
args = ["/ABS/PATH/plan-code/dist/bin/mcp.js"]
env = { PLAN_CODE_PROVIDER = "codex" }
# propose_plan waits up to 90 s for the person; Codex's default tool timeout is 60 s.
tool_timeout_sec = 120

[[hooks.PreToolUse]]
matcher = "^(apply_patch|Bash|mcp__plan-code__.*)$"
[[hooks.PreToolUse.hooks]]
type = "command"
command = 'PLAN_CODE_PROVIDER=codex node "/ABS/PATH/plan-code/dist/bin/hook.js"'
timeout = 15
statusMessage = "Plan Code: checking edit"

[[hooks.UserPromptSubmit]]
[[hooks.UserPromptSubmit.hooks]]
type = "command"
command = 'PLAN_CODE_PROVIDER=codex node "/ABS/PATH/plan-code/dist/bin/hook.js"'
timeout = 15

[[hooks.Stop]]
[[hooks.Stop.hooks]]
type = "command"
command = 'PLAN_CODE_PROVIDER=codex node "/ABS/PATH/plan-code/dist/bin/hook.js"'
timeout = 15

[[hooks.SessionStart]]
[[hooks.SessionStart.hooks]]
type = "command"
command = 'PLAN_CODE_PROVIDER=codex node "/ABS/PATH/plan-code/dist/bin/hook.js"'
timeout = 15

[[hooks.SessionEnd]]
[[hooks.SessionEnd.hooks]]
type = "command"
command = 'PLAN_CODE_PROVIDER=codex node "/ABS/PATH/plan-code/dist/bin/hook.js"'
timeout = 3   # SessionEnd allows at most 3 seconds
```

Then open `/hooks` in the Codex CLI and **trust** each hook. Codex skips new or changed non-managed hooks until
they are reviewed (`--dangerously-bypass-hook-trust` skips the review; do not use it casually). If you also have a
`hooks.json` in the same folder, Codex loads both and warns; keep one format per layer.

The `Stop` hook uses `{"decision":"block"}`, which on Codex makes Codex continue with your reason as a new prompt, the same idea as on Claude Code.

## Where the gate is weaker than on Claude Code

Say this plainly to anyone who relies on the gate:

1. **Not every call reaches the hook.** OpenAI's page calls tool hooks "a useful guardrail, not a complete enforcement boundary" and says some tool paths can opt out. Issue #16732 reports intermittent `apply_patch` and MCP coverage. A missed hook means an edit goes through unchecked.
2. **A hook that errors or times out lets the call run** (the page says a malformed or failed `PreToolUse` can let the tool run). Plan Code's own rule is the same: a broken hook never locks you out.
3. **Shell writes are best effort**, as everywhere: a pattern match, not a sandbox.
4. **Trust review is on you.** If a hook is not trusted, it silently does not run. Check `/hooks` after every change to the hook text or the plugin.
5. **Matchers and hosted tools:** hosted tools such as web search and direct MCP-App button calls skip hooks entirely (irrelevant for editing, but listed for completeness).
6. **Subagents:** hooks report the parent `session_id` for subagents, so a subagent's edits are checked against the parent chat's plan. Not tested.
7. **Transcript:** Codex says the rollout format "isn't a stable interface and may change". The reader (`messagesFromCodexRollout`) is based on the format seen in the open-source Codex (`response_item` lines with `message`, `function_call`, `local_shell_call`, `custom_tool_call`) and ignores what it does not know. If the format changes, the viewer's chat panel and title go empty; the gate is unaffected.
8. **Project folder:** Codex does not set `CLAUDE_PROJECT_DIR`; the adapter uses the hook input's `cwd`. If Codex is started in a subfolder, only files under that folder are treated as the project.

## What could not be confirmed

- That the hook receives `transcript_path` pointing at the rollout file Plan Code expects, and the exact rollout line shapes of the current release.
- That `updatedInput` with the added `_sid` reaches the MCP server on a real Codex (documented, untested).
- That `tool_input.command` for `apply_patch` always holds the full patch text (documented; the heredoc-in-shell route is also handled).
- That one `PLAN_CODE_PROVIDER=…` shell prefix works in the hook `command` on Windows (it does not under `cmd.exe`; use `command_windows` or set the variable another way).
- That a 120 s `tool_timeout_sec` is honoured and that `propose_plan` waiting keeps the turn alive.

## Registration needed

`src/adapters/codex.ts` is self-contained. Three small edits to shared files wire it in (not applied; the parent session does this in one pass):

`src/bin/hook.ts`:
```ts
import { checkCodex, codexCall } from '../adapters/codex.js'
// in PreToolUse, replace the `const call = …claudeCall…` line with:
const codex = process.env.PLAN_CODE_PROVIDER === 'codex' // set in the Codex hook command
const call = { ...(codex ? codexCall(tool, input.tool_input) : claudeCall(tool, input.tool_input)), tool }
// and replace `const r = check(call, cur, cwd, input.tool_use_id || '')` with:
const r = (codex ? checkCodex : check)(call, cur, cwd, input.tool_use_id || '')
```

`src/core/store.ts` (chat panel):
```ts
import { messagesFromCodexRollout } from '../adapters/codex.js'
// in mirrorChat:
chatLines((chat.provider === 'codex' ? messagesFromCodexRollout : messagesFromTranscript)(buf.toString('utf8'), st.size > len), 100)
```

`checkCodex` is needed (not plain `check`) so a malformed patch is denied and a denied patch leaves no earlier file marked "building". The deny JSON is the same as Claude Code's, so no output change.
