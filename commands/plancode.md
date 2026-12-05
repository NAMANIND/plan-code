---
description: Plan Code: review the file tree before AI edits (/plancode off to stop, /plancode quit to stop everywhere, /plancode status to check)
argument-hint: "[off | quit | status]"
allowed-tools: mcp__plan-code__plancode, mcp__plugin_plan-code_plan-code__plancode
---

Call the `plancode` tool of the plan-code MCP server (`mcp__plan-code__plancode`).

- If the argument is `off`, call it with `action` set to `off`.
- If the argument is `quit`, call it with `action` set to `quit` (gate off in every chat and the viewer stopped).
- If the argument is `status`, call it with `action` set to `status`.
- Otherwise call it with `action` set to `on`.

Then tell the user the tool's answer in one or two lines, including the viewer address when it gives one. Do not edit any files and do not propose a plan unless the user also asked for a change.

Argument: $ARGUMENTS
