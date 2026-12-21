# Plan Code on GitHub Copilot CLI

**Status: NOT run on the real Copilot CLI.** The adapter is built from the documentation and tested with doc-shaped fixtures only.

**Verified against:** https://docs.github.com/en/copilot/reference/hooks-reference (read 2026-12-21). The MCP config location below is **not** in that page and is from memory: check it against the Copilot CLI docs before relying on it.

## What it does

`src/adapters/copilot.ts` reads the `preToolUse` payload, maps it to the gate's `{ kind: 'edit', files }` / `{ kind: 'shell', command }`, and prints the documented output. Nothing is printed to allow (Copilot keeps its normal permission flow); a denial prints `{"permissionDecision":"deny","permissionDecisionReason":"..."}`.

| Copilot tool | Gate call |
|---|---|
| `edit`, `create`, `str_replace_editor`, `apply_patch` (and Claude names `Edit`, `Write` in the PascalCase form) | edit; the path comes from `path` / `file_path` / `filePath` / `file`, or from the `*** Add/Update/Delete File:` headers of an `apply_patch` body |
| `bash`, `powershell` | shell (best-effort write guard, same as Claude Code) |
| `view`, `grep`, `glob`, `web_fetch`, `task`, `ask_user`, our own MCP tools | not gated |

The docs do not list the argument names of `edit` / `create` / `apply_patch`. A gated edit whose path cannot be found is **refused** while a plan is active, never guessed.

## Fail behaviour

- Unreadable stdin, bad JSON, or an internal error: the adapter prints a deny.
- Copilot itself denies a `preToolUse` command hook that crashes or exits non-zero (including 2).
- A hook **timeout fails open** (documented). Keep the hook fast; `timeoutSec` below is 15.

## Hook config

Save as `.github/hooks/plan-code.json` (repository) or `~/.copilot/hooks/plan-code.json` (user). Replace the path with your checkout of Plan Code.

```json
{
  "version": 1,
  "hooks": {
    "sessionStart": [
      {
        "type": "command",
        "exec": "node",
        "args": ["/ABSOLUTE/PATH/TO/plan-code/dist/bin/hook.js"],
        "env": { "PLAN_CODE_PROVIDER": "copilot" },
        "timeoutSec": 15
      }
    ],
    "preToolUse": [
      {
        "type": "command",
        "exec": "node",
        "args": ["/ABSOLUTE/PATH/TO/plan-code/dist/bin/hook.js"],
        "env": { "PLAN_CODE_PROVIDER": "copilot" },
        "timeoutSec": 15
      }
    ]
  }
}
```

`sessionStart` lets the MCP server learn which chat it serves (via the parent process id). Without it the MCP tools still work but the viewer cannot tie the gate's chat to the MCP chat.

## MCP config

Plan Code's MCP server is `node dist/bin/mcp.js` over stdio. For Copilot CLI (unverified location, `~/.copilot/mcp-config.json`):

```json
{
  "mcpServers": {
    "plan-code": {
      "type": "local",
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/plan-code/dist/bin/mcp.js"],
      "env": { "PLAN_CODE_PROVIDER": "copilot" },
      "tools": ["*"]
    }
  }
}
```

## Not supported (degrades gracefully)

- **Typed "Approved, go" and viewer messages riding into the next prompt**: Copilot drops the output of command `userPromptSubmitted` hooks (only SDK programmatic hooks can use it). Approve in the viewer, or let the agent call `wait_for_approval`.
- **"Keep going while approved files are unwritten"** (Stop hook): not registered for Copilot in this version, although `agentStop` supports `decision: "block"`.
- **Transcript reader**: the docs name a `transcriptPath` on `agentStop` but do not document the file format, so no reader is shipped. The viewer's chat panel stays empty for Copilot chats.
- `run_program` (programmatic tool calling) runs other tools through hooks too; not specially handled.
- `modifiedArgs` (used on Claude Code to tag our MCP calls with the chat id) is not used; the pid file from `sessionStart` does that job.

## Registration needed

Only `src/bin/hook.ts` needs wiring (no change to `gate.ts`, `transcript.ts` or the README). Add the import with the other imports:

```ts
import { runCopilot } from '../adapters/copilot.js'
```

and at the very top of `main()`, before `JSON.parse(await readStdin())`:

```ts
  if (process.env.PLAN_CODE_PROVIDER === 'copilot') {
    const o = await runCopilot(await readStdin())
    if (o) out(o)
    return
  }
```

Then rebuild `dist/`. Until this is wired, the hook config above does nothing useful. The unit tests call `runCopilot` directly, so they do not depend on this registration; the wired `hook.js` path itself is untested.
