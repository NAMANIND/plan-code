// Plan Code adapter for Cursor (hooks: https://cursor.com/docs/hooks). NOT yet run on a real Cursor; see docs/hosts/cursor.md.
//
// One `preToolUse` entry in hooks.json calls `node dist/bin/hook.js --host cursor`. It routes by tool name here, so
// the config needs no matcher and no second entry (a second preToolUse entry is reported to silence every hook).
// Cursor's permission hooks block on exit 2, on a response that is not valid JSON, and (failClosed) on a crash; so
// unlike the Claude adapter this one answers `deny` whenever it cannot make sense of the payload.
import { applyPending, chatPaths, initChat, updatePlan } from '../core/store.js'
import { check } from '../core/gate.js'
import type { Call } from '../core/types.js'

// Tools that write, replace or delete files. The docs list Write and Delete; StrReplace is seen in a forum report and
// the rest are cheap insurance. An unknown tool that carries a file path is gated too (see cursorCall).
const EDIT_TOOLS = /^(Write|StrReplace|Delete|EditNotebook|ApplyPatch|Edit|MultiEdit|SearchReplace)$/
const SHELL_TOOLS = /^(Shell|Bash|Terminal|run_terminal_cmd)$/
// The docs name MCP tools "MCP:<tool_name>". Our own tools are always allowed.
const OWN_MCP = /^MCP:(propose_plan|wait_for_approval|plan_note|plan_changed|plan_reply|plancode)$/
const PATH_KEYS = ['file_path', 'path', 'target_file', 'filePath', 'target_notebook', 'notebook_path', 'relative_workspace_path', 'file']

// The docs do not list tool_input fields for Write/Delete, so read every plausible key. Returns null when none found.
export function pathsOf(input: unknown): string[] | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  const found: string[] = []
  for (const k of PATH_KEYS) if (typeof o[k] === 'string' && o[k]) found.push(o[k] as string)
  for (const k of ['paths', 'files']) if (Array.isArray(o[k])) for (const p of o[k] as unknown[]) if (typeof p === 'string' && p) found.push(p)
  return found.length ? found : null
}

// Cursor's tool call -> the gate's Call. An edit tool with no readable path is an error (fail closed), not 'other'.
export function cursorCall(tool: string, input: unknown): Call {
  if (SHELL_TOOLS.test(tool)) {
    const cmd = input && typeof input === 'object' ? (input as any).command : undefined
    return { kind: 'shell', command: typeof cmd === 'string' ? cmd : '' }
  }
  const files = pathsOf(input)
  if (EDIT_TOOLS.test(tool)) return { kind: 'edit', files: files ?? [] }
  return { kind: 'other' }
}

// Cursor sends workspace_roots on Windows like "/c:/Users/x"; Node cannot use that.
export const normalizeRoot = (p: string): string => p.replace(/^\/([A-Za-z]:)/, '$1')

export interface CursorInput { tool: string; toolInput: unknown; conversationId: string; cwd: string; toolUseId: string }
export type Parsed = { ok: true; input: CursorInput } | { ok: false; reason: string }

export function parsePayload(raw: string): Parsed {
  let j: any
  try {
    j = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'the hook input was not valid JSON' }
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, reason: 'the hook input was not an object' }
  if (typeof j.tool_name !== 'string' || !j.tool_name) return { ok: false, reason: 'the hook input had no tool_name' }
  const root = Array.isArray(j.workspace_roots) && typeof j.workspace_roots[0] === 'string' ? j.workspace_roots[0] : ''
  const cwd = normalizeRoot(root || (typeof j.cwd === 'string' ? j.cwd : '') || process.cwd())
  return { ok: true, input: { tool: j.tool_name, toolInput: j.tool_input, conversationId: typeof j.conversation_id === 'string' ? j.conversation_id : '', cwd, toolUseId: typeof j.tool_use_id === 'string' ? j.tool_use_id : '' } }
}

// Cursor's response shape for permission hooks.
export type CursorResponse = { permission: 'allow' | 'deny'; user_message?: string; agent_message?: string; updated_input?: Record<string, unknown> }
export const allow = (extra: Partial<CursorResponse> = {}): CursorResponse => ({ permission: 'allow', ...extra })
export const deny = (reason: string): CursorResponse => ({ permission: 'deny', user_message: reason, agent_message: reason })

// Pure routing: no files touched, so tests can drive it. `run` applies the gate to the stored plan.
export async function decide(input: CursorInput, gate: (call: Call, tool: string) => Promise<{ decision: 'allow' | 'deny'; reason?: string }>, sid: string): Promise<CursorResponse> {
  const { tool, toolInput } = input
  if (OWN_MCP.test(tool)) {
    // Our MCP tools learn which chat is calling, the same as under Claude Code.
    return toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput) ? allow({ updated_input: { ...(toolInput as object), _sid: sid } }) : allow()
  }
  const call = { ...cursorCall(tool, toolInput), tool }
  if (call.kind === 'other') return allow()
  if (call.kind === 'edit' && !call.files?.length) return deny(`plan-code: could not read which file ${tool} changes, so it cannot be checked against the plan. Tell the user.`)
  const r = await gate(call, tool)
  return r.decision === 'deny' ? deny(r.reason ?? 'plan-code: denied') : allow()
}

export async function main(): Promise<void> {
  const emit = (o: CursorResponse): void => void process.stdout.write(JSON.stringify(o) + '\n')
  process.env.PLAN_CODE_PROVIDER ||= 'cursor'
  try {
    let raw = ''
    for await (const c of process.stdin) raw += c
    const p = parsePayload(raw)
    if (!p.ok) return emit(deny(`plan-code: ${p.reason}; blocked to be safe.`))
    const { input } = p
    const chat = chatPaths(input.cwd, input.conversationId || undefined)
    initChat(chat)
    await applyPending(chat)
    emit(
      await decide(input, async call => {
        let result: ReturnType<typeof check> | undefined
        await updatePlan(chat, cur => {
          result = check(call, cur, input.cwd, input.toolUseId)
          return result.plan
        })
        return result ?? { decision: 'deny', reason: 'plan-code: no decision' }
      }, chat.raw),
    )
  } catch (e) {
    emit(deny(`plan-code: the gate failed (${(e as Error).message}); blocked to be safe.`))
  }
}
