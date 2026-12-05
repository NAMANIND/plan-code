<p align="center">
  <img src="assets/logo.svg" alt="Plan Code" width="96" height="96">
</p>

<h1 align="center">Plan Code</h1>

<p align="center">
  <strong>Review what your AI coding agent is about to change, before it writes a line.</strong><br>
  Approve the file tree. Unplanned edits are blocked. Watch the build live.
</p>

<p align="center">
  <img alt="version 0.1.0" src="https://img.shields.io/badge/version-0.1.0-C15F3C">
  <img alt="node 18+" src="https://img.shields.io/badge/node-%E2%89%A518-2B2926">
  <img alt="zero dependencies" src="https://img.shields.io/badge/dependencies-0-2B2926">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2B2926">
</p>

---

## Why Plan Code

AI agents edit fast and explain later. Plan Code flips the order. The agent proposes every file it wants to create, modify or delete, each with a reason, a risk level and a reuse check. You approve what you agree with in a local web viewer. Anything you did not approve cannot be written.

- **Plan first.** See the whole file tree and the reason for each file before any edit.
- **Real enforcement.** A hook blocks edits to files outside the approved plan. It is a gate, not a suggestion.
- **Live build view.** While the agent works, the viewer shows the real file, what changed, and why.
- **Local and private.** Everything runs on `127.0.0.1` with a per-run token. No account, no cloud, no dependencies.

## Quick start

You need Node.js 18 or newer and Claude Code.

```
/plugin install plan-code --marketplace NAMANIND/plan-code
```

Or from a shell: `claude plugin install plan-code --marketplace NAMANIND/plan-code`.

To try it from a clone without installing:

```
claude --plugin-dir /path/to/plan-code
```

Then run `/plancode` in a session, or ask the agent to plan a change. The viewer opens at **http://127.0.0.1:1234/**.

## How it works

1. Run `/plancode`, or ask for a change. The agent calls `propose_plan` and the gate turns on.
2. Tick the files that look right and press **Approve** in the viewer, or type `Approved, go` in the chat. Nothing else counts as approval.
3. `propose_plan` waits for your answer and returns the approved files, so the agent carries on in the same turn. After about 90 seconds it says "still waiting" and the agent calls `wait_for_approval` again.
4. Each file gets a one-line reason before it is edited and a plain sentence about what changed afterwards.
5. `/plancode off` or the viewer's **Plan mode** switch turns the gate off. The settings menu has a **Quit Plan Code** button (same as `/plancode quit`). Your theme choice is saved. `/plancode status` tells you where it stands. A plan proposed later never turns the gate back on; only `/plancode` or the Gate button does.

### Commands

| Command | What it does |
|---|---|
| `/plancode` | Turn the gate on and open the viewer |
| `/plancode status` | Say whether the gate is on, and give the viewer address |
| `/plancode off` | Turn the gate off for this chat |
| `/plancode quit` | Gate off in every chat, and stop the viewer so port 1234 is free |

## Features

- **Risk floor.** Database, schema, migration, auth, payment, dependency, `.env` and CI paths are at least high, and a delete is at least medium. The rule only raises a risk. Test files are never raised.
- **Duplicate check.** A new file is compared with existing names, and names declared in its signatures are searched for in the repo.
- **Dependencies.** A file can wait for another file in the plan to be written first.
- **Runs and re-asks.** Every file you approve in one click is one run. Later asks are queued, and further changes to a written file show as v2.
- **Many chats, one viewer.** The Chats sidebar lists running chats and 7 days of earlier ones (read-only). Each chat has its own title.
- **Typed approval.** `Approved, go` in the chat works exactly like the Approve button.

### What the dots mean

| Dot | Meaning |
|---|---|
| ○ | Waiting for your review |
| ● orange, pulsing | In this run: every file you approved in one click |
| clock icon | Waiting for a file it depends on |
| Queued (label) | In a later run, or a further ask on a file being written |
| v2 tag | Another change to a file already written |
| ✓ | Written |
| ⊘ | Blocked: the agent tried to edit a file that is not in the plan |

### How an approval reaches the agent

The viewer cannot start an agent turn, so the agent waits for it.

- **While the agent is waiting** in `propose_plan` or `wait_for_approval`, your click is returned straight away.
- **While it is working**, a click or a message typed in the viewer is delivered at its next stop or at your next prompt.
- **If the agent has stopped completely**, a click cannot wake it. Send any short message, or type `Approved, go`, and it carries on.
- If the agent stops with approved files still unwritten, it is asked once to finish them. If it stops again, those files go back to waiting so Approve shows again.

## Architecture

```
 core/state.mjs   the plan rules (merge, approve, runs, history)        shared by everyone
 core/gate.mjs    allow or deny one tool call                           shared by everyone
 core/store.mjs   the chat's files, locks, the viewer's clicks          shared by everyone
 bin/mcp.mjs      MCP server: propose_plan, wait_for_approval, ...      works in any MCP host
 bin/hook.mjs     the gate and the typed approval                       one small adapter per host
 viewer/          the local web page
```

An MCP server alone cannot stop an edit, because tools are things the model chooses to call. The hook is what makes the gate real, and it is the only part that differs between hosts. This version ships the Claude Code adapter.

## Other providers

Codex CLI, Gemini CLI and Antigravity all have hooks that can block a tool call and all speak MCP. For each one the work is:

1. A hook config that calls `bin/hook.mjs` on that host's events.
2. A `claudeCall`-style function in `core/gate.mjs` that turns the host's tool call into `{ kind: 'edit', files }`. For Codex, edits arrive as `apply_patch`, so the paths come from the patch headers.
3. A transcript reader (`core/transcript.mjs`) for that host's chat file, so the viewer's chat panel and title work.
4. A check that the host allows a tool call to wait long enough for `propose_plan`, and that its hook sees the session id.

Hosts with no blocking hook can still use the MCP tools and the viewer, but cannot enforce the gate.

## Good to know

- The gate is a pattern match, not a sandbox: the shell guard blocks redirects and in-place edits only.
- A hook that fails lets the call through, so a bug never locks you out of your own project.
- Only files inside the project folder are gated.
- State lives in the temp folder (`/tmp`, or `PLAN_CODE_TMP`), one folder per chat.
- Plan Code shares its port, registry and viewer with the older Plan Gate plugin. Do not load both in the same chat, because both offer a `propose_plan` tool and the agent may pick the wrong one. Chat ids here are `pc-<session id>`, so the two never share state.
- If the shared viewer does not start by itself: `node viewer/server.mjs --registry /tmp/plan-gate-registry --port 1234`.

## Development

```
node --test test/*.test.mjs
```

The rules and hints are tested directly, the gate has its own tests, and one end-to-end test runs a real MCP server and real hook processes through propose, approve, edit, done, typed approval, a viewer message and gate off.

Status: early (0.1.0). Checked with unit tests, the end-to-end test, and live runs of `claude -p` in scratch folders. Only the Claude Code adapter exists so far.

## License

MIT.

---

## Example: the Claude Code plugin

Plan Code is a standard Claude Code plugin. These are the three files that wire it up, as they ship in this repo.

**`.claude-plugin/plugin.json`**: the plugin's identity.

```json
{
  "name": "plan-code",
  "version": "0.1.0",
  "description": "Review the file-tree plan before an AI agent writes code: approve files, block unplanned edits, watch the build live. Local MCP server plus hooks, no dependencies.",
  "author": { "name": "NAMANIND", "url": "https://github.com/NAMANIND" },
  "license": "MIT"
}
```

**`.mcp.json`**: starts the MCP server that provides `propose_plan`, `wait_for_approval` and `plancode`.

```json
{
  "mcpServers": {
    "plan-code": {
      "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/bin/mcp.mjs"]
    }
  }
}
```

**`hooks/hooks.json`**: the gate. `PreToolUse` blocks unapproved edits; the other events carry typed approval and chat state.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit|NotebookEdit|Bash|mcp__plugin_plan-code_plan-code__.*|mcp__plan-code__.*",
        "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/bin/hook.mjs\"", "timeout": 15 }]
      }
    ],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/bin/hook.mjs\"", "timeout": 15 }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/bin/hook.mjs\"", "timeout": 15 }] }],
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/bin/hook.mjs\"", "timeout": 15 }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/bin/hook.mjs\"", "timeout": 15 }] }]
  }
}
```

**`commands/plancode.md`**: the `/plancode` slash command, which calls the `plancode` tool with `on`, `off` or `status`.

```markdown
---
description: Plan Code: review the file tree before AI edits (/plancode off to stop, /plancode status to check)
argument-hint: "[off | status]"
allowed-tools: mcp__plan-code__plancode, mcp__plugin_plan-code_plan-code__plancode
---

Call the `plancode` tool of the plan-code MCP server (`mcp__plan-code__plancode`).

- If the argument is `off`, call it with `action` set to `off`.
- If the argument is `status`, call it with `action` set to `status`.
- Otherwise call it with `action` set to `on`.

Argument: $ARGUMENTS
```
