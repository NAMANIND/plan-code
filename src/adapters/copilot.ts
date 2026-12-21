// GitHub Copilot CLI adapter. Everything Copilot-specific lives here; hook.ts only registers it
// (PLAN_CODE_PROVIDER=copilot in the hook's env, see docs/hosts/copilot.md).
//
// Verified against https://docs.github.com/en/copilot/reference/hooks-reference (read 2026-12-21):
//  - config event "preToolUse" (camelCase) delivers { sessionId, timestamp, cwd, toolName, toolArgs }
//  - the PascalCase "PreToolUse" delivers the snake_case VS Code shape { hook_event_name, session_id, tool_name, tool_input }
//    with Claude tool names (Edit, Write, Bash); both shapes are read here
//  - output: { permissionDecision: "allow"|"deny"|"ask", permissionDecisionReason } on stdout; empty output = default flow
//  - command preToolUse hooks fail closed (crash or non-zero exit denies), timeouts fail open
// The docs do NOT list the argument names of edit/create/apply_patch, so the path is read from the usual names and a
// call whose path cannot be found is refused (fail closed), never guessed.
import { spawnSync } from 'node:child_process'
import { check } from '../core/gate.js'
import { applyPending, chatPaths, initChat, readMeta, updatePlan, writeMeta, writePid } from '../core/store.js'
import type { Call } from '../core/types.js'

export interface CopilotCall extends Call {
  /** Set when the call could not be read with certainty. The gate must refuse it. */
  malformed?: string
}
export interface Parsed { sid: string; cwd: string; event: string; call?: CopilotCall; error?: string }

const OWN = /(^|[_-])plan-code([_-]|$)|^mcp__(?:plugin_plan-code_plan-code|plan-code)__/
const PATH_KEYS = ['path', 'file_path', 'filePath', 'file', 'filename', 'target_file', 'notebook_path']
const EDIT_TOOLS = /^(edit|create|str_replace_editor|str_replace_based_edit_tool|write|multiedit|notebookedit)$/i
const SHELL_TOOLS = /^(bash|powershell|shell)$/i
const HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm

const asObject = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

// toolArgs is "unknown": an object, or a JSON string of one, or (for apply_patch) the patch text itself.
function argsOf(v: unknown): { obj?: Record<string, unknown>; text?: string } {
  if (typeof v === 'string') {
    try {
      const o = asObject(JSON.parse(v))
      if (o) return { obj: o, text: v }
    } catch {
      /* plain text */
    }
    return { text: v }
  }
  return { obj: asObject(v) }
}

export function parseCopilotPreToolUse(raw: string): Parsed {
  let j: any
  try {
    j = JSON.parse(raw)
  } catch {
    return { sid: '', cwd: '', event: '', error: 'the hook payload is not valid JSON' }
  }
  if (!asObject(j)) return { sid: '', cwd: '', event: '', error: 'the hook payload is not a JSON object' }
  const sid = String(j.sessionId ?? j.session_id ?? '')
  const cwd = String(j.cwd ?? '')
  const event = String(j.hook_event_name ?? '') || (('toolName' in j || 'toolArgs' in j) ? 'preToolUse' : 'sessionStart' in j ? 'sessionStart' : '')
  const base = { sid, cwd, event }
  if (!('toolName' in j) && !('tool_name' in j)) return { ...base, event: event || 'other' }
  const tool = String(j.toolName ?? j.tool_name ?? '')
  if (!tool) return { ...base, error: 'the tool call has no tool name' }
  const { obj, text } = argsOf('toolArgs' in j ? j.toolArgs : j.tool_input)

  if (OWN.test(tool)) return { ...base, call: { kind: 'other', tool } }
  if (SHELL_TOOLS.test(tool)) {
    const command = obj?.command ?? obj?.cmd ?? (obj ? undefined : text)
    if (typeof command !== 'string') return { ...base, call: { kind: 'shell', command: '', tool, malformed: 'the shell command could not be read' } }
    return { ...base, call: { kind: 'shell', command, tool } }
  }
  if (EDIT_TOOLS.test(tool) || /^apply_patch$/i.test(tool)) {
    const files = PATH_KEYS.map(k => obj?.[k]).filter((x): x is string => typeof x === 'string' && x !== '')
    if (/^apply_patch$/i.test(tool)) {
      // The patch body may be the string itself or sit in a field; every header names a file it touches.
      const bodies = [text, ...(obj ? Object.values(obj) : [])].filter((x): x is string => typeof x === 'string')
      for (const b of bodies) for (const m of b.matchAll(HEADER)) files.push(m[1].trim())
    }
    if (!files.length) return { ...base, call: { kind: 'edit', files: [], tool, malformed: `no file path found in the ${tool} arguments` } }
    return { ...base, call: { kind: 'edit', files: [...new Set(files)], tool } }
  }
  return { ...base, call: { kind: 'other', tool } }
}

export const denyOutput = (reason: string): { permissionDecision: 'deny'; permissionDecisionReason: string } => ({ permissionDecision: 'deny', permissionDecisionReason: reason })

const parentOf = (pid: number): number => {
  const r = spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' })
  const n = parseInt(String(r.stdout).trim(), 10)
  return Number.isFinite(n) && n > 1 ? n : 0
}

// Runs one hook call. Returns the JSON to print on stdout, or undefined to print nothing (Copilot's default flow).
export async function runCopilot(raw: string): Promise<unknown> {
  const p = parseCopilotPreToolUse(raw)
  try {
    if (p.error) return denyOutput(`plan-code: ${p.error}; refusing the call (fail closed).`)
    const cwd = p.cwd || process.cwd()
    const chat = chatPaths(cwd, p.sid || undefined)
    if (/^sessionstart$/i.test(p.event)) {
      initChat(chat)
      writeMeta(chat, { ...readMeta(chat.dir), working: false, since: 0 })
      // The MCP server is a child of the same Copilot process; this file tells it which chat it serves.
      for (const pid of [process.ppid, parentOf(process.ppid)]) if (pid) writePid(pid, { id: chat.raw, cwd })
      return undefined
    }
    if (!p.call) return undefined
    const call = p.call
    if (call.kind === 'other') return undefined
    initChat(chat)
    await applyPending(chat)
    let result: ReturnType<typeof check> | undefined
    await updatePlan(chat, cur => {
      if (call.malformed && cur.active) {
        result = { decision: 'deny', plan: cur, reason: `plan-code: ${call.malformed}; while a plan is active the gate cannot tell which file this changes, so the call is refused. Use a file edit with a plain path, or ask the user.` }
        return cur
      }
      const r = check(call, cur, cwd, `copilot-${Date.now()}`)
      result = r
      return r.plan
    })
    return result?.decision === 'deny' ? denyOutput(result.reason ?? 'plan-code: denied') : undefined
  } catch (e) {
    return denyOutput(`plan-code: the gate failed (${(e as Error).message}); refusing the call (fail closed).`)
  }
}
