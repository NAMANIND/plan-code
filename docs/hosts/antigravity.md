# Plan Code on Google Antigravity

> **NOT TESTED ON A REAL ANTIGRAVITY.** This adapter was written from the public docs and checked only with unit tests
> and a local hook-process smoke test using doc-shaped payloads. Nobody has seen it block an edit inside Antigravity.

## Which surface works (read this first)

The docs list hooks as available in the App, the CLI and the IDE. A user report disagrees:
in the Google AI developers forum thread "Do Antigravity IDE 2.0 actually execute plugin hooks…" one user saw `agy` CLI
1.1.10 fire hooks on every call and honour `{"decision":"deny"}`, but **zero hook invocations in IDE 2.1.1 and App 2.5.0**
(workspace, global and plugin locations all tried). There is no official reply in the thread.

- **CLI (`agy`)**: expected to work (reported working by a third party).
- **IDE / desktop App**: documented, but reported NOT to run hooks. Treat the gate as **not enforced** there until
  confirmed. The MCP tools and the viewer still work; only the blocking hook is at risk.

If edits are not blocked, check that hooks fire at all with a probe hook before debugging Plan Code.

## 1. Hook config

Workspace: `.agents/hooks.json`, or global: `~/.gemini/config/hooks.json` (the CLI does not read `~/.gemini/antigravity-cli/settings.json` hooks).
Replace `/ABS/PATH/plan-code` with where you cloned it.

```json
{
  "plan-code": {
    "SessionStart": [
      { "type": "command", "command": "PLAN_CODE_PROVIDER=antigravity node /ABS/PATH/plan-code/dist/bin/hook.js", "timeout": 15 }
    ],
    "PreToolUse": [
      {
        "matcher": "write_file|edit_file|run_command|write_to_file|replace_file_content|multi_replace_file_content",
        "hooks": [
          { "type": "command", "command": "PLAN_CODE_PROVIDER=antigravity node /ABS/PATH/plan-code/dist/bin/hook.js", "timeout": 15 }
        ]
      }
    ]
  }
}
```

Notes:
- The docs' current file tools are `write_file` and `edit_file` (argument `Path`). `write_to_file`, `replace_file_content`
  and `multi_replace_file_content` (argument `TargetFile`) are called "retired legacy names" in the docs, and matchers compare
  the active name verbatim. Both sets are in the matcher and the adapter accepts both; the legacy names are harmless if unused.
- Commands run via `sh` on macOS/Linux. The `VAR=value cmd` prefix is not valid in `cmd.exe` (Windows).
- Only `SessionStart` and `PreToolUse` are wired. Stop and prompt hooks are not, so a typed "Approved, go" and
  viewer messages are **not** delivered on this host; approve in the viewer.

## 2. MCP config

Global `~/.gemini/config/mcp_config.json` (CLI, IDE, App) or workspace `.agents/mcp_config.json`:

```json
{
  "mcpServers": {
    "plan-code": {
      "command": "node",
      "args": ["/ABS/PATH/plan-code/dist/bin/mcp.js"],
      "env": { "PLAN_CODE_PROVIDER": "antigravity" },
      "timeoutSeconds": 600
    }
  }
}
```

`propose_plan` / `wait_for_approval` block until the human answers, hence the long `timeoutSeconds`. Whether Antigravity honours it for this server is unconfirmed.

## Registration needed (for the parent session)

`src/bin/hook.ts` must be wired by hand; this adapter does not edit it. Two lines:

```ts
import { handleAntigravity, isAntigravityPayload } from '../adapters/antigravity.js'   // with the other imports
...
  const input: any = JSON.parse(await readStdin())
  if (isAntigravityPayload(input)) return handleAntigravity(input, out, [process.ppid, parentOf(process.ppid)])  // right after this line in main()
```

It is detected from the payload (`hookEventName` plus `toolCall` or `conversationId`; Claude payloads use `hook_event_name`),
so no env var is needed for dispatch. `core/gate.ts` and `transcript.ts` need no change.

## What the adapter does

`src/adapters/antigravity.ts`, selected in `src/bin/hook.ts` when stdin has `hookEventName` plus `toolCall`/`conversationId`.

| Antigravity tool | Gate call |
| --- | --- |
| `write_file`, `edit_file` (`Path`) | `{ kind: 'edit', files: [Path] }` |
| `write_to_file`, `replace_file_content`, `multi_replace_file_content` (`TargetFile`) | `{ kind: 'edit', files: [TargetFile] }` |
| `run_command` (`CommandLine`) | `{ kind: 'shell', command }` |
| Plan Code's own MCP tools | always allowed |
| everything else | not gated |

Output (exit code 0, JSON on stdout): deny is `{"decision":"deny","reason":"…"}`, allow is `{"decision":"allow"}`.
The deny shape is documented; it lives in the `ANTIGRAVITY_DENY` function in the adapter, so one line changes it.

Fail closed: a PreToolUse payload with no readable `toolCall`, or a file-edit tool with no path, is denied while a plan is active.
Limit: if stdin is not JSON at all the hook prints nothing and exits 0 (allow). The docs say user hooks fail open on any
error anyway, so a hook can never hard-lock the person out.

The chat id is `rootConversationId` (else `conversationId`); the project folder is `workspacePaths[0]` (else `cwd`).

## Transcript

The docs give the location (`transcriptPath`, `<app_data_dir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`,
with `app_data_dir` `~/.gemini/antigravity`, `…/antigravity-cli` or `…/antigravity-ide`) but **not the line format**. No reader
was written, so the viewer shows the plan without the chat panel or title for Antigravity chats.

## Could not confirm

- Hooks firing in the IDE/App at all (see above).
- That `SessionStart` runs the hook as a child of the same process as the MCP server (the pid-file link that ties MCP calls to the chat; if it does not, `propose_plan` falls back to a per-folder chat id).
- Exit code 2 semantics (the docs do not say it is special; this adapter never uses it).
- The transcript line format.
- `overwrite`, `permissionOverrides` and Stop `{"decision":"continue"}` exist in the docs and are unused.

## Verified against

- https://antigravity.google/docs/hooks and https://www.antigravity.google/docs/ide/hooks (identical page), read 2026-12-21
- https://antigravity.google/docs/mcp (MCP config), same date
- https://discuss.ai.google.dev/t/do-antigravity-ide-2-0-actually-execute-plugin-hooks-pretooluse-posttooluse-or-is-that-cli-only-right-now/176814

Tests: `src/test/antigravity.test.ts` (allowed, unapproved, multi-replace, shell write, malformed).
