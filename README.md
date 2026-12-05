# Plan Code

Review what an AI coding agent is about to change before it writes any code.

The agent proposes the files it wants to create, modify or delete, each with a reason, a risk level and a reuse check. You approve what you agree with in a local web viewer. Edits to files you did not approve are blocked. While the agent builds, the viewer shows the real file, what changed, and why.

Plan Code is the provider-neutral version of the Plan Gate plugin. It is a **local MCP server plus a small hook script**, with no dependencies and no use of any host's private plugin API. Everything the viewer does today is here: the three file states, run numbers, queued and "again" asks, dependencies, typed approval, the shared multi-chat viewer with 7 days of history, chat titles, and the "Why?" card.

## How it fits together

```
 core/state.mjs   the plan rules (merge, approve, runs, history)        shared by everyone
 core/gate.mjs    allow or deny one tool call                           shared by everyone
 core/store.mjs   the chat's files, locks, the viewer's clicks          shared by everyone
 bin/mcp.mjs      MCP server: propose_plan, wait_for_approval, ...      works in any MCP host
 bin/hook.mjs     the gate and the typed approval                       one small adapter per host
 viewer/          the local web page (unchanged from Plan Gate)
```

An MCP server alone cannot stop an edit: tools are things the model chooses to call. The hook is what makes the gate real, and it is the only part that differs between hosts. This first version has the Claude Code adapter.

## Install (Claude Code)

You need Node.js 18 or newer.

From the marketplace (once the repo is shared with you), in a terminal session:

```
/plugin install plan-code --marketplace NAMANIND/plan-code
```

or from a shell: `claude plugin install plan-code --marketplace NAMANIND/plan-code`.

Try it from a clone, without installing:

```
claude --plugin-dir /path/to/plan-code
```

Then, in a session, run `/plangate` (or ask the agent to plan a change). The viewer opens at **http://127.0.0.1:1234/**.

## Use it

1. Run `/plangate`, or ask for a change. The agent calls `propose_plan` and the gate turns on.
2. Tick the files that look right and press **Approve** in the viewer, or type `Approved, go` in the chat. Nothing else counts as approval.
3. `propose_plan` **waits** for your answer and returns the approved files, so the agent carries on in the same turn. If you take longer than about 90 seconds it says "still waiting" and the agent calls `wait_for_approval` again.
4. Each file gets a one-line reason before it is edited and a plain sentence about what changed afterwards.
5. `/plangate off` or the viewer's Gate button turns the gate off. A plan proposed later never turns it back on; only `/plangate` or the Gate button does.

## How an approval reaches the agent

The viewer cannot start an agent turn, so the agent waits for it:

- **While the agent is waiting** in `propose_plan` or `wait_for_approval`, your click is returned straight away.
- **While it is working**, a click or a message typed in the viewer is delivered at its next stop (it is told to keep going) or at your next prompt.
- **If the agent has stopped completely**, a click cannot wake it. Send any short message, or type `Approved, go`, and it carries on.
- If the agent stops with approved files still unwritten, it is asked once to finish them. If it stops again, those files go back to waiting so Approve shows again.

## What the dots mean

| Dot | Meaning |
|---|---|
| ○ | Waiting for your review |
| ● orange, pulsing | In this run: every file you approved in one click |
| clock icon | Waiting for a file it depends on |
| Queued (label) | In a later run, or a further ask on a file being written |
| v2 tag | Another change to a file already written |
| ✓ | Written |
| ⊘ | Blocked: the agent tried to edit a file that is not in the plan |

## Checks that run when a plan is proposed

- **Risk floor.** Database, schema, migration, auth, payment, dependency, `.env` and CI paths are at least high, and a delete is at least medium. The rule only raises a risk. Test files are never raised.
- **Duplicate check.** A new file is compared with existing names, and names declared in its signatures are searched for in the repo.

## The viewer

One viewer serves every chat and project, on `127.0.0.1` only, with a per-run token. The Chats button opens a sidebar of running chats and 7 days of earlier ones (read-only). The header shows the chat's own title. See the Plan Gate README for the full tour; the viewer is the same code.

If the shared viewer does not start by itself: `node viewer/server.mjs --registry /tmp/plan-gate-registry --port 1234`.

## Other providers

Codex CLI, Gemini CLI and Antigravity all have hooks that can block a tool call and all speak MCP. For each one the work is:

1. A hook config that calls `bin/hook.mjs` on that host's events.
2. A `claudeCall`-style function in `core/gate.mjs` that turns the host's tool call into `{ kind: 'edit', files }`. For Codex, edits arrive as `apply_patch`, so the paths come from the patch headers.
3. A transcript reader (`core/transcript.mjs`) for that host's chat file, so the viewer's chat panel and title work.
4. A check that the host allows a tool call to wait long enough for `propose_plan`, and that its hook sees the session id.

Hosts with no blocking hook can still use the MCP tools and the viewer, but cannot enforce the gate.

## Things to know

- The gate is a pattern match, not a sandbox: the shell guard blocks redirects and in-place edits only.
- A hook that fails lets the call through, so a bug never locks you out of your own project.
- Only files inside the project folder are gated.
- State lives in the temp folder (`/tmp`, or `PLAN_CODE_TMP`), one folder per chat. The conversation is mirrored there for the viewer, with the viewer's token on every request.
- Plan Code and Plan Gate share the port, the registry and the viewer. Do not run both in the same chat.

## Tests

```
node --test test/*.test.mjs
```

The rules and hints are tested directly, the gate has its own tests, and one end-to-end test runs a real MCP server and real hook processes through propose, approve, edit, done, typed approval, a viewer message and gate off.

## Status

Early (0.1.0). Tested with unit tests, an end-to-end test of a real MCP server and hook processes, and live runs of `claude -p` in scratch folders: the plan reaches the viewer, the chat id links through the hook, the gate blocks an unapproved write, and an Approve click in the viewer returns through the waiting `propose_plan` call so the agent writes the file in the same turn.

Known limits: only the Claude Code adapter exists so far, and the Plan Gate plugin should not be loaded in the same chat (both offer a `propose_plan` tool, and the agent may pick the wrong one). Chat ids here are `pc-<session id>`, so the two never share state, but the agent can still get confused.

## License

MIT.
