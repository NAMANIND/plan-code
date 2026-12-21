# Plan Code on OpenCode

**Status: NOT run on a real OpenCode.** Nobody has installed this plugin in OpenCode yet. It is checked only by unit tests that use fixtures written from the docs, plus a test that runs the real gate process. Treat the first real run as the test.

## How it works

OpenCode has no external hook command. It loads JavaScript/TypeScript plugins instead, and a plugin's `tool.execute.before` handler can stop a tool call by throwing an error. Plan Code ships one small plugin that does only that:

1. OpenCode calls `tool.execute.before` for `edit`, `write`, `patch`, `multiedit`, `bash`/`shell`.
2. The plugin starts `node dist/bin/opencode-gate.js` and sends it the tool name and arguments.
3. The gate maps them with `src/adapters/opencode.ts` and runs the same `hook.js` PreToolUse path Claude Code uses, so allow/deny decisions are identical.
4. On deny, the plugin throws an `Error` with the reason, and OpenCode refuses the call.

**Why a separate `node` process and not an import:** the plugin runs inside OpenCode's own runtime, and the docs I could read do not say which Node/Bun modules a plugin may load or where a plugin's dependencies live. A copied single file cannot import `dist/` reliably. Running the gate as a child process needs only `node:child_process`, keeps the plugin to one dependency-free file, and means the gate logic exists in exactly one place.

## Install

1. In a plan-code checkout (the compiled `dist/` is committed, no build needed), note its path.
2. Copy the plugin into your project, or into your global plugins folder:

```bash
mkdir -p .opencode/plugins && cp /path/to/plan-code/plugins/opencode/plan-code.js .opencode/plugins/
# or global: ~/.config/opencode/plugins/plan-code.js
```

3. Tell the plugin where Plan Code lives (put it in the shell that starts OpenCode):

```bash
export PLAN_CODE_HOME=/path/to/plan-code
```

4. Add the MCP server to `opencode.json` (project) or `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "plan-code": {
      "type": "local",
      "command": ["node", "/path/to/plan-code/dist/bin/mcp.js"],
      "enabled": true
    }
  }
}
```

Restart OpenCode. Ask for a change; the agent should call `propose_plan` first, you approve in the viewer, and unapproved edits are refused.

## Registration needed

None. The adapter adds only new files and calls the existing `dist/bin/hook.js` PreToolUse path through a Claude-shaped payload, so `hook.ts`, `gate.ts`, `transcript.ts` and the README need no edits. Optional, for the parent pass:

- `src/core/providers.ts`: add `opencode: { name: 'OpenCode', color: '#211E1E', letter: 'O' }` to `KNOWN` (until then the viewer shows a name-based badge for provider id `opencode`; the gate sets `PLAN_CODE_PROVIDER=opencode`).
- README "Other providers": mention OpenCode and link this page.
- `dist/` must be rebuilt once (`npm run build`) to contain `dist/adapters/opencode.js` and `dist/bin/opencode-gate.js`.

## Limits you should know

- **Subagents may bypass the gate.** OpenCode issue [#5894](https://github.com/anomalyco/opencode/issues/5894) reports that tool calls made by subagents (started through the task tool) do not reach `tool.execute.before`. In plain words: if the main agent hands work to a subagent, that subagent may be able to edit files that are not approved. The issue was closed as stale, not fixed; a maintainer could not reproduce it and a commenter says subagent calls do reach the hook but calls through the `batch` tool do not. I could not settle which is true. The hook also does not receive which agent is calling, so the plugin cannot single subagents out. The only mitigation I found is OpenCode's own per-agent tool restrictions in `opencode.json` (disable `edit`/`write`/`patch`/`bash` for subagents you do not trust); I did not read that page, so check it yourself.
- **Best-effort shell guard**, same as every host: it catches redirects and common file-changing commands, not everything.
- **No chat panel.** OpenCode's session storage is not documented as a stable format that I could find, so there is no transcript reader. The plan, approvals and gate work; the viewer's chat history for OpenCode sessions stays empty.
- **No typed "Approved, go" and no stop hook.** Those use host events I did not map. Approve with the viewer buttons, and the agent picks it up through `wait_for_approval`.
- **Fails open on infrastructure errors**, like the other adapters: if the gate cannot be found (`PLAN_CODE_HOME` unset) the plugin logs an error and lets the call through. A guarded call with unreadable arguments is refused (fails closed).
- Chat linking: the gate writes a pid file for the OpenCode process so the MCP server (its child) knows which chat it serves. This assumes OpenCode starts the MCP server as a direct child; unverified.

## Verified against

- opencode.ai/docs/plugins (read 2026-12-21): plugin locations (`.opencode/plugins/`, `~/.config/opencode/plugins/`), config.
- opencode.ai/docs/tools (read 2026-12-21): `edit`/`write` take `path`; `patch` takes `patchText` (`*** Add/Update/Delete File:` sections); the shell tool is documented as `shell` (older: `bash`); `subagent` (older: `task`). The adapter accepts both spellings and `filePath`.
- GitHub issue #5894: the plugin shape `export const X: Plugin = async ({ project }) => ({ 'tool.execute.before': async (input, output) => { ... throw new Error(...) } })`, with `input.tool`.

**Could not confirm** (the authoring page `/build/plugins` returned 404 and the mintlify mirror 410): the full list of plugin context arguments, the exact `input`/`output` fields (`output.args` is assumed), that the shell tool's argument is named `command`, whether a plugin may use `node:child_process`, whether `directory` is passed to plugins, and any session event or storage format. The plugin reads `input.tool`, `input.sessionID`, `input.callID`, `output.args` and `directory`, and degrades as described above if they are missing.
