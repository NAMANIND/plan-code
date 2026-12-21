// Google Antigravity adapter. Host facts come from https://antigravity.google/docs/hooks (read 2026-12-21).
// NOT run against a real Antigravity: see docs/hosts/antigravity.md.
//
// stdin  (camelCase): { hookEventName, conversationId, rootConversationId, workspacePaths, cwd, transcriptPath,
//                       toolCall: { id, name, args }, stepIdx, ... }
// stdout (PreToolUse): { "decision": "deny" | "allow", "reason": "..." } with exit code 0.
// Hooks that fail open for user/workspace hooks (non-zero exit, bad JSON, timeout), so every decision is printed, exit 0.
import path from 'node:path'
import { check } from '../core/gate.js'
import { toPosix } from '../core/paths.js'
import { chatPaths, initChat, readMeta, updatePlan, writeMeta, writePid, applyPending } from '../core/store.js'
import type { Call, Plan } from '../core/types.js'

// The one place the deny output shape lives. Documented form: exit 0 and {"decision":"deny","reason":"..."}.
export const ANTIGRAVITY_DENY = (reason: string): { decision: 'deny'; reason: string } => ({ decision: 'deny', reason })
export const ANTIGRAVITY_ALLOW = { decision: 'allow' } as const

// Current file tools (docs: write_file, edit_file take `Path`) and the retired legacy names the task brief and some
// builds still use (write_to_file, replace_file_content, multi_replace_file_content take `TargetFile`).
const EDIT_TOOLS = /^(write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content)$/
const SHELL_TOOLS = /^run_command$/
const PATH_KEYS = ['Path', 'TargetFile', 'AbsolutePath', 'FilePath', 'file_path', 'path']
const OWN_MCP = /plan[-_]code/i

export const isAntigravityPayload = (i: any): boolean =>
  !!i && typeof i === 'object' && typeof i.hookEventName === 'string' && ('toolCall' in i || 'conversationId' in i)

// Map one Antigravity tool call to the gate's shape. An edit tool without a readable path comes back as an edit with
// no files and `unreadable: true`, so the caller can fail closed instead of letting an unknown file through.
export function antigravityCall(name: string, args: unknown): Call & { unreadable?: boolean } {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  if (EDIT_TOOLS.test(name)) {
    const files = PATH_KEYS.map(k => a[k]).filter((v): v is string => typeof v === 'string' && v !== '')
    return files.length ? { kind: 'edit', files: [files[0]] } : { kind: 'edit', files: [], unreadable: true }
  }
  if (SHELL_TOOLS.test(name)) return { kind: 'shell', command: typeof a.CommandLine === 'string' ? a.CommandLine : '' }
  return { kind: 'other' }
}

const isOwnTool = (name: string, args: any): boolean =>
  OWN_MCP.test(name) || (name === 'call_mcp_tool' && OWN_MCP.test(String(args?.ServerName ?? '')))

// Pure decision for a PreToolUse payload: output to print (undefined = print nothing) and the next plan.
export function decidePreToolUse(input: any, plan: Plan, cwd: string): { out?: object; plan: Plan } {
  const tc = input?.toolCall
  if (!tc || typeof tc !== 'object' || typeof tc.name !== 'string' || !tc.name) {
    // Recognised as ours (PreToolUse) but unreadable: fail closed.
    return { out: ANTIGRAVITY_DENY('plan-code: could not read this tool call from the Antigravity hook payload, so it is blocked. Ask the user.'), plan }
  }
  if (isOwnTool(tc.name, tc.args)) return { plan }
  const call = { ...antigravityCall(tc.name, tc.args), tool: tc.name }
  if (call.kind === 'other') return { plan }
  if (!plan.active) return { out: ANTIGRAVITY_ALLOW, plan }
  if (call.unreadable) {
    return { out: ANTIGRAVITY_DENY(`plan-code: ${tc.name} was called without a file path the gate can read, so it is blocked while a plan is active. Do not work around this; tell the user.`), plan }
  }
  const r = check(call, plan, cwd, String(tc.id ?? ''))
  return { out: r.decision === 'deny' ? ANTIGRAVITY_DENY(r.reason ?? 'plan-code: blocked') : ANTIGRAVITY_ALLOW, plan: r.plan }
}

// Hook entry for an Antigravity payload (called from bin/hook.ts). Events handled: SessionStart, PreToolUse.
// Stop / prompt hooks are not wired: typed approval and viewer messages are not delivered on this host yet.
export async function handleAntigravity(input: any, write: (o: unknown) => void, ppids: number[] = []): Promise<void> {
  const ev = input.hookEventName
  const root = Array.isArray(input.workspacePaths) && typeof input.workspacePaths[0] === 'string' ? input.workspacePaths[0] : ''
  const cwd = toPosix(path.resolve(root || (typeof input.cwd === 'string' ? input.cwd : '') || process.cwd()))
  const sid = String(input.rootConversationId || input.conversationId || '')
  const chat = { ...chatPaths(cwd, sid || undefined), provider: 'antigravity' }
  initChat(chat)
  if (ev === 'SessionStart') {
    writeMeta(chat, { ...readMeta(chat.dir), working: false, since: 0, provider: 'antigravity' })
    for (const pid of ppids) if (pid) writePid(pid, { id: chat.raw, cwd })
    return
  }
  if (ev !== 'PreToolUse') return
  await applyPending(chat)
  let out: object | undefined
  await updatePlan(chat, cur => {
    const r = decidePreToolUse(input, cur, cwd)
    out = r.out
    return r.plan
  })
  if (out) write(out)
}

// Transcript: the path is documented (transcriptPath, <app_data_dir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl)
// but the line format is not, so there is no reader. The viewer shows the plan without the chat panel for this host.
export const ANTIGRAVITY_TRANSCRIPT_DOCUMENTED = false
