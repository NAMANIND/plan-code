---
description: Plan Code: review the file tree before AI edits (/plangate off to stop, /plangate status to check)
argument-hint: "[off | status]"
allowed-tools: mcp__plan-code__plangate
---

Call the `plangate` tool of the plan-code MCP server (`mcp__plan-code__plangate`).

- If the argument is `off`, call it with `action` set to `off`.
- If the argument is `status`, call it with `action` set to `status`.
- Otherwise call it with `action` set to `on`.

Then tell the user the tool's answer in one or two lines, including the viewer address when it gives one. Do not edit any files and do not propose a plan unless the user also asked for a change.

Argument: $ARGUMENTS
