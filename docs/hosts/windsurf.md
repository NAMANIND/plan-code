# Plan Code on Windsurf (Cascade)

**Status: NO ADAPTER SHIPPED. NOT run on the real host, and the hook contract could not be verified.**

**Verified against:** https://docs.windsurf.com/windsurf/cascade/hooks, read 2026-12-21. That URL now answers with a permanent redirect to `docs.devin.ai`, and the page it lands on is the "Devin Local Customizations" page, not Cascade hooks. Nothing on any page I could read (including the Devin CLI hooks pages) mentions `pre_write_code`, `pre_run_command`, `pre_mcp_tool_use`, `.windsurf/hooks.json`, `tool_info` or the other Cascade names. I did not open web-archive copies, and I did not fill the contract in from memory, because the tests would then only prove my memory.

## What is confirmed

Windsurf's docs now live with Devin. The Devin hooks reference (https://docs.devin.ai/cli/extensibility/hooks/overview.md and `.../lifecycle-hooks.md`) documents a **Claude-Code-shaped** system:

- config: `.devin/hooks.v1.json` (also `.devin/config.json`, `.claude/settings.json`), user: `~/.config/devin/config.json`
- event `PreToolUse` with stdin `{ hook_event_name, tool_name, tool_input, session_id, prompt_id }`
- exit code `2` blocks; `{"decision":"block","reason":"..."}` on stdout also blocks; other non-zero exits and timeouts do **not** block (fail open)
- tool names include `write`, `edit`, `apply_patch`, `exec` (shell), `mcp__<server>__<tool>`
- field names inside `tool_input` for `write` / `edit` are not documented

## What is not confirmed

Whether the editor-embedded Cascade agent (as opposed to Devin Local / Devin CLI) still uses the old `pre_*` hook family, which pre-hooks cover file writes versus shell commands, their payloads, and how stderr reaches the model. Until that is read from a live doc or checked on a machine with Windsurf, an adapter would be a guess.

## What would be needed

If Windsurf's agent now runs the Devin harness, the existing Claude Code path is close to usable: `hook.ts` already reads `tool_name` / `tool_input`. The missing pieces are the tool-name mapping (`write`, `edit`, `apply_patch`, `exec`), the unverified `tool_input` field names, and the exit-2 output. Do that as a "devin" adapter once the field names are confirmed.

It is **not** established that Windsurf cannot block a write; only that this session could not confirm how.

## Registration needed

None: no adapter file exists for this host, so nothing to register in `hook.ts`.
