# Plan Code on Cursor

> **Status: NOT run on a real Cursor.** Nobody has installed this in Cursor yet. It is written against Cursor's documentation and checked with unit tests on payloads copied from it. Expect to fix small things on first contact.

**Verified against:** the Cursor hooks and MCP docs (cursor.com/docs/hooks, /docs/context/mcp, read 2026-12-21; both now redirect to a differently branded docs host and carry no version or date) and the Cursor forum thread 154608 (hooks stopped firing on Windows after a second `preToolUse` entry was added; Cursor 2.6.18).

## Registration needed (for the parent session)

One edit to `src/bin/hook.ts`: replace the last line `main().catch(() => {})` with

```ts
if (process.argv.join(' ').includes('--host cursor')) import('../adapters/cursor.js').then(m => m.main())
else main().catch(() => {})
```

If another host registers the same way, chain them as `else if` lines before the final `else`. Nothing is needed in `gate.ts` or `transcript.ts` (the adapter has its own tool mapping; no transcript reader, see below). Then run the repo build so `dist/adapters/cursor.js` exists.

## What works, what does not

| Feature | Cursor |
|---|---|
| Block edits to unapproved files (`Write`, `StrReplace`, `Delete`, ...) | Yes, `preToolUse` deny |
| Shell write guard (redirects, `sed -i`, rm/mv/cp rules) | Yes, same `preToolUse` entry (`Shell` tool) |
| Our MCP tools learn which chat is calling | Yes, via `updated_input._sid` (`MCP:<tool>` names) |
| Typed "Approved, go" approval, viewer messages delivered at the next prompt | **No.** `beforeSubmitPrompt` cannot inject context. Use the viewer's Approve button. |
| Stop hook that asks the agent to finish approved files | Not implemented (Cursor's `stop` can send a `followup_message`; left for later) |
| Chat panel and title from Cursor's chat file | **No.** `transcript_path` is documented but its file format is not, so there is no reader. The viewer shows the plan without the chat text. |

## 1. Hooks: `.cursor/hooks.json`

One entry, no `matcher`, routed inside Plan Code. Do not add a second `preToolUse` entry: a forum report says that made all hooks stop firing. Replace the path with where Plan Code is installed.

```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "command": "node /ABSOLUTE/PATH/TO/plan-code/dist/bin/hook.js --host cursor",
        "timeout": 30,
        "failClosed": true
      }
    ]
  }
}
```

- Project: `.cursor/hooks.json`. Global: `~/.cursor/hooks.json`. Hooks reload on save; restart Cursor if they do not.
- `failClosed: true` makes a crash or timeout block the edit. The adapter itself already answers `deny` for malformed input, an unreadable edit path or an internal error. Remove `failClosed` if you would rather a broken hook let calls through.
- Windows: the forum thread reports `cmd /c node ...` as the command wrapper, and that `workspace_roots` arrives as `/c:/Users/...` (the adapter strips the leading slash). Do not edit `hooks.json` mid-session; restart afterwards.

## 2. MCP: `.cursor/mcp.json`

```json
{
  "mcpServers": {
    "plan-code": {
      "type": "stdio",
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/plan-code/dist/bin/mcp.js"],
      "env": { "PLAN_CODE_PROVIDER": "cursor" }
    }
  }
}
```

Project `.cursor/mcp.json` or global `~/.cursor/mcp.json`. Cursor asks for approval on MCP tools by default; approve the Plan Code ones (`propose_plan`, `wait_for_approval`, `plan_note`, `plan_changed`, `plan_reply`).

## 3. How it decides

`preToolUse` input carries `tool_name`, `tool_input`, `conversation_id`, `workspace_roots`, `cwd`. The adapter (`src/adapters/cursor.ts`) maps `Write|StrReplace|Delete|EditNotebook|ApplyPatch|...` to `{ kind: 'edit', files }` and `Shell` to `{ kind: 'shell', command }`, runs the shared gate, and answers `{"permission":"allow"|"deny","user_message":...,"agent_message":...}`. The chat id is Cursor's `conversation_id`.

## What could NOT be confirmed

- **`tool_input` field names for `Write`, `StrReplace` and `Delete`.** The docs show only the `Shell` input. The adapter tries `file_path`, `path`, `target_file`, `filePath`, `notebook_path`, `relative_workspace_path`, `file`, `paths[]`, `files[]`. If none is present the edit is denied (fail closed), so a wrong guess shows as "could not read which file", not as a hole.
- **`StrReplace` as a tool name.** Not in the docs' list (Shell, Read, Write, Grep, Delete, Task, `MCP:<name>`); only a forum matcher uses it. Handled anyway. If Cursor edits through a tool name not in the adapter's list, those edits are not gated. Check View > Output > Hooks on first run.
- Whether `MCP:<tool>` tool calls reach `preToolUse` with an object `tool_input` (for `beforeMCPExecution` the docs say it is a JSON string). If the `_sid` injection does not apply, the MCP server falls back to its process-id lookup and then to one chat per project.
- Whether the Agents Window and the Terminal UI behave alike (the docs say the Terminal UI uses a different config location and PascalCase events).
- The forum thread's Windows root cause is the reporter's own and not confirmed by staff.
