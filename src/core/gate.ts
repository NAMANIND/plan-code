// Plan Code gate: should this tool call go ahead? Pure: a call and the plan in, a decision and the next plan out.
// An adapter turns its provider's tool call into { kind, files | command }; the rules here are the same for everyone.
import path from 'node:path'
import { findNode, sameFile } from './state.js'
import type { Call, Plan } from './types.js'

// Best effort: shell writes that bypass the edit tools.
// A redirect counts only after whitespace or line start, so "=>" and "->" in code never match.
export const SHELL_WRITE = /(^|\s)\d?>{1,2}\s*(?!\/dev\/|&)[^\s|&;<>]+|\bsed\s+(-[a-z]*i|--in-place)|\btee\b|\bperl\s+-[a-z]*i/

// Best effort, part two: commands that change files without a redirect.
//  - a file-changing command used as a command word (start of line, or after ; & | or a subshell)
//  - git commands that rewrite the working tree
//  - an interpreter (python, node, ruby, perl, php, deno, bun) whose code calls a write API, inline or by heredoc
// Read-only uses of the same programs (python -c "print(1)", node -e "a => a") stay allowed.
export const SHELL_MUTATE = new RegExp(
  [
    String.raw`(^|[;&|(]|&&|\|\|)\s*(sudo\s+)?(cp|mv|rm|touch|install|ln|truncate|patch|rsync)\b`,
    String.raw`\bdd\b[^;&|]*\bof=`,
    String.raw`\bgit\s+(apply|checkout\s+--|restore|stash|reset\s+--hard|clean|rm|mv)(\s|$)`,
    String.raw`\b(python3?|node|ruby|perl|php|deno|bun)\b[\s\S]*(writeFile|appendFile|write_text|write_bytes|\.write\(|open\([^)]*['"][wax+]|fs\.(write|append|copy|rename|unlink|rm)|File\.write|shutil\.|os\.(remove|rename|unlink)|unlink)`,
  ].join('|'),
)

// Claude Code's tools. Another provider writes its own version of this one function.
export function claudeCall(tool: string, input: Record<string, unknown> = {}): Call {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return { kind: 'edit', files: [String(input.file_path ?? input.notebook_path ?? '')].filter(Boolean) }
  if (tool === 'Bash') return { kind: 'shell', command: String(input.command ?? '') }
  return { kind: 'other' }
}

// Only files inside the project folder are gated. Unknown folder: gate everything.
const inProject = (cwd: string, file: string): boolean => cwd === '' || file.startsWith(cwd.replace(/\/$/, '') + '/')

// -> { decision: 'allow' | 'deny', reason?, plan }. `plan` is the same object when nothing changed.
export function check(call: Call, plan: Plan, cwd: string, callId = ''): { decision: 'allow' | 'deny'; reason?: string; plan: Plan } {
  if (!plan.active) return { decision: 'allow', plan }
  if (call.kind === 'shell') {
    if (SHELL_WRITE.test(call.command ?? '') || SHELL_MUTATE.test(call.command ?? '')) {
      return { decision: 'deny', plan, reason: 'plan-code: while a plan is active, change files with the edit tools so the plan gate can check them (best-effort shell guard). If you need this command, ask the user.' }
    }
    return { decision: 'allow', plan }
  }
  if (call.kind !== 'edit') return { decision: 'allow', plan }

  let next = plan
  for (const raw of call.files ?? []) {
    const file = path.isAbsolute(raw) ? raw : path.resolve(cwd || '/', raw)
    if (!inProject(cwd, file)) continue
    if (next.run === 'paused') return { decision: 'deny', plan: next, reason: 'plan-code: paused by the user. Stop editing and wait until they resume; do not work around this.' }
    const node = findNode(next, file)
    if (node && (node.phase === 'approved' || node.phase === 'building')) {
      next = { ...next, nodes: next.nodes.map(n => (n === node || sameFile(n.path, file) ? { ...n, phase: 'building' } : n)) }
      continue
    }
    const reason = node ? 'is in the plan but not approved yet' : 'is not in the approved plan'
    const violations = next.violations.some(v => v.path === file) ? next.violations : [...next.violations, { id: callId || `v-${Date.now()}`, path: file, tool: call.tool ?? 'Edit' }]
    return {
      decision: 'deny',
      plan: { ...next, violations },
      reason: `plan-code: ${file} ${reason}. Do not work around this: tell the user why you need it; they can approve it in the Plan Code viewer.`,
    }
  }
  return { decision: 'allow', plan: next }
}
