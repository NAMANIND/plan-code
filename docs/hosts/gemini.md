# Plan Code on Gemini CLI

Status: **written from the docs, NOT run on a real Gemini CLI.** Provider id: `gemini`. Code: `src/adapters/gemini.ts`, dispatched from `src/bin/hook.ts` when the hook is started with `--host=gemini`.

## Registration needed (for the parent session)

In `src/bin/hook.ts` (shared file, not edited here). Add the import, and replace the first line of `main()` so stdin is read once and Gemini is dispatched before the Claude-specific `JSON.parse`:

```ts
import { runGemini } from '../adapters/gemini.js'
// ...
async function main(): Promise<void> {
  const raw = await readStdin()
  if (process.argv.includes('--host=gemini')) return runGemini(raw) // host adapters: src/adapters/
  const input: any = JSON.parse(raw)
```

Nothing is needed in `gate.ts`, `transcript.ts` or `providers.ts` (the `gemini` provider already exists; the adapter sets `PLAN_CODE_PROVIDER=gemini` itself). `hook.ts` must dispatch before parsing, because a malformed Gemini payload has to fail closed rather than be swallowed by the Claude path's `main().catch(() => {})`.

## 1. Hooks: `.gemini/settings.json` (project) or `~/.gemini/settings.json`

Replace `/ABS/PATH/plan-code` with where this repo lives (`dist/` is committed, no build needed).

```json
{
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "write_file|replace|run_shell_command",
        "hooks": [
          { "name": "plan-code-gate", "type": "command", "command": "node /ABS/PATH/plan-code/dist/bin/hook.js --host=gemini", "timeout": 10000 }
        ]
      },
      {
        "matcher": "mcp_plan-code_.*",
        "hooks": [
          { "name": "plan-code-own-tools", "type": "command", "command": "node /ABS/PATH/plan-code/dist/bin/hook.js --host=gemini", "timeout": 10000 }
        ]
      }
    ],
    "BeforeAgent": [
      { "matcher": "*", "hooks": [{ "name": "plan-code-prompt", "type": "command", "command": "node /ABS/PATH/plan-code/dist/bin/hook.js --host=gemini", "timeout": 10000 }] }
    ],
    "AfterAgent": [
      { "matcher": "*", "hooks": [{ "name": "plan-code-stop", "type": "command", "command": "node /ABS/PATH/plan-code/dist/bin/hook.js --host=gemini", "timeout": 10000 }] }
    ],
    "SessionStart": [
      { "matcher": "*", "hooks": [{ "name": "plan-code-start", "type": "command", "command": "node /ABS/PATH/plan-code/dist/bin/hook.js --host=gemini", "timeout": 10000 }] }
    ],
    "SessionEnd": [
      { "matcher": "*", "hooks": [{ "name": "plan-code-end", "type": "command", "command": "node /ABS/PATH/plan-code/dist/bin/hook.js --host=gemini", "timeout": 10000 }] }
    ]
  }
}
```

`timeout` is milliseconds (default 60000). The BeforeTool matcher is a regular expression on the tool name.

## 2. MCP server (same file)

```json
{
  "mcpServers": {
    "plan-code": {
      "command": "node",
      "args": ["/ABS/PATH/plan-code/dist/bin/mcp.js"],
      "env": { "PLAN_CODE_PROVIDER": "gemini" },
      "timeout": 600000
    }
  }
}
```

The server name must be `plan-code` with **no underscore** (Gemini names MCP tools `mcp_{server}_{tool}`, e.g. `mcp_plan-code_propose_plan`, and splits on the first underscore). `propose_plan` and `wait_for_approval` can wait on a human, so keep the tool timeout large (default tool execution timeout is 600000 ms).

## 3. What the adapter does

| Gemini | Plan Code |
|---|---|
| `write_file`, `replace` (`tool_input.file_path`) | `{ kind: 'edit', files }`, checked against the approved plan |
| `run_shell_command` (`tool_input.command`) | `{ kind: 'shell', command }`, same best-effort shell guard |
| `mcp_plan-code_*` | always allowed |
| other tools | allowed |

- Allow: stdout `{"decision":"allow"}`, exit 0. Deny: `{"decision":"deny","reason":"..."}`, exit 0.
- **Fail closed:** stdin that is not a JSON object, or a BeforeTool payload with no string `tool_name`, a non-object `tool_input`, or a write with no `file_path`, is blocked (unparseable stdin: exit 2 with stderr; otherwise a deny). Internal store errors still let the call through, like the Claude adapter.
- Typed `Approved, go` is handled in `BeforeAgent`; viewer messages arrive as `additionalContext`. `AfterAgent` returns `deny` (Gemini retries with `reason` as the next prompt) while approved files are unwritten, once, using `stop_hook_active`.

## 4. Chat panel / transcript

Gemini only documents `transcript_path` as "Absolute path to session transcript JSON" and sessions under `~/.gemini/tmp/<project_hash>/chats/`; **the file format is not documented**, so no reader is shipped. The plan, gate, approval and viewer all work; the viewer's chat panel and chat title stay empty for Gemini chats. Add a reader to `src/adapters/gemini.ts` once the format is confirmed on a real install.

## 5. Verified against

Read on 2026-12-21 (none of it executed):
- https://geminicli.com/docs/hooks/ and https://geminicli.com/docs/hooks/reference/ (events, stdin fields, decision/reason output, exit codes, matcher, timeout, env vars incl. `GEMINI_PROJECT_DIR`)
- https://geminicli.com/docs/hooks/writing-hooks
- https://geminicli.com/docs/reference/tools/ (tool names and argument keys)
- https://geminicli.com/docs/tools/mcp-server/ (`mcpServers` config, `mcp_{server}_{tool}` naming)
- https://geminicli.com/docs/cli/session-management/ (chat file location only)

**Not run on a real Gemini CLI.** Unconfirmed:
- No full BeforeTool stdin example is published; fixtures in `src/test/gemini.test.ts` are built from the documented field names.
- The docs show no `tool_use_id` for hooks, so violations are keyed by a timestamp id.
- Whether `hookSpecificOutput.tool_input` (used to tag our own MCP calls with the chat id) works in practice; if it does not, `propose_plan` falls back to the pid file written at SessionStart/BeforeAgent.
- Whether the hook sees the same session id as the MCP server's parent process, and whether hooks block long enough for `propose_plan`.
- The site banner says Gemini CLI was replaced by Antigravity CLI on 2026-06-18; check which one you run.
- Event names for the `deny`-retry on `AfterAgent` (docs use `deny`; one guide example uses `block`).
