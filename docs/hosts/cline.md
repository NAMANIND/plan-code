# Plan Code on Cline

**Status: NO ADAPTER SHIPPED. NOT run on the real host, and the hook contract in the brief could not be verified.**

**Verified against:** https://docs.cline.bot/customization/hooks.md (read 2026-12-21). The whole page now reads "See details under SDK Plugins" and points to https://docs.cline.bot/sdk/plugins.md. Neither that page nor https://docs.cline.bot/customization/plugins.md documents a file-based `PreToolUse` hook that gets JSON on stdin and prints `{ "cancel": true }`. I found no `cancel` field, no stdin payload, no tool names for file writes, and no script-file hook form.

## What the current docs do describe

Hooks are TypeScript/JavaScript functions inside an `AgentPlugin` (`hooks: { beforeRun, afterRun, beforeModel, afterModel, beforeTool, afterTool, onEvent }`), loaded in the Cline CLI / SDK / Kanban (not VS Code or JetBrains, per the docs):

- `beforeTool(context)` can return `{ skip: true, reason }`; the docs say the reason goes back to the model. That is a block, under different names than the brief assumed.
- plugins install with `cline plugin install <path | git | npm:...>` into `~/.cline/plugins/` or `.cline/plugins/`
- each hook call has a 3 s timeout; `hookErrorMode` defaults to `"ignore"` (a failing hook does **not** block), `"throw"` fails the run
- the tool names and argument names for file writes and shell are **not** listed, so a plugin cannot be mapped to `{ kind: 'edit', files }` from the docs alone

## Why no adapter

Mapping needs the `beforeTool` context shape and the tool names, neither documented. A plugin is also not a command hook: it would be a separate TypeScript package that calls Plan Code's gate in-process or spawns `dist/bin/hook.js`, which is a design decision, not a registration.

The older file-based hooks (`PreToolUse` with a JSON `cancel` result) may still exist in some Cline versions, but the current docs do not say so, so nothing here relies on them.

## To finish this later

Read the `beforeTool` context type from the SDK source or a live install, confirm the file-write tool names and the `skip`/`reason` behaviour, and set `hookErrorMode: "throw"` so a crashing gate blocks. Then add `src/adapters/cline.ts` and a plugin wrapper.

## Registration needed

None: no adapter file exists for this host, so nothing to register in `hook.ts`.
