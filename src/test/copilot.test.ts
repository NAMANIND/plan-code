// Copilot CLI adapter. The payloads follow the shapes in the GitHub Copilot hooks reference (preToolUse, camelCase and the
// VS Code compatible PascalCase form). Not run against a real Copilot CLI.
import { test, after } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect } from './expect.js'
import { parseCopilotPreToolUse, runCopilot } from '../adapters/copilot.js'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-code-copilot-'))
const project = path.join(tmp, 'proj')
fs.mkdirSync(project)
process.env.PLAN_CODE_TMP = path.join(tmp, 'state')
after(() => fs.rmSync(tmp, { recursive: true, force: true }))
const { chatPaths, updatePlan, initChat } = await import('../core/store.js')
const chat = chatPaths(project, 'cs1')
initChat(chat)
await updatePlan(chat, cur => ({
  ...cur,
  active: true,
  goal: 'g',
  nodes: [
    { path: 'a.ts', change: 'new', phase: 'approved', intent: 'x', risk: 'low' },
    { path: 'b.ts', change: 'new', phase: 'proposed', intent: 'x', risk: 'low' },
  ],
}))

const pre = (toolName: string, toolArgs: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ sessionId: 'cs1', timestamp: 1, cwd: project, toolName, toolArgs, ...extra })
// runCopilot is what hook.ts calls when PLAN_CODE_PROVIDER=copilot; it returns the JSON to print (undefined = print nothing).
async function run(stdin: string): Promise<{ out: any }> {
  return { out: (await runCopilot(stdin)) ?? null }
}

test('parser: camelCase edit with toolArgs as an object or a JSON string', () => {
  const a = parseCopilotPreToolUse(pre('edit', { path: '/p/a.ts', old_str: 'x', new_str: 'y' }))
  expect(a.call).toEqual({ kind: 'edit', files: ['/p/a.ts'], tool: 'edit' })
  const b = parseCopilotPreToolUse(pre('create', JSON.stringify({ path: '/p/new.ts', file_text: 'z' })))
  expect(b.call?.files).toEqual(['/p/new.ts'])
})

test('parser: the PascalCase VS Code shape uses snake_case fields and Claude tool names', () => {
  const p = parseCopilotPreToolUse(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Edit', tool_input: { file_path: '/p/a.ts' } }))
  expect(p.sid).toBe('s')
  expect(p.call).toEqual({ kind: 'edit', files: ['/p/a.ts'], tool: 'Edit' })
})

test('parser: bash and powershell are shell calls; view and grep are other', () => {
  expect(parseCopilotPreToolUse(pre('bash', { command: 'ls' })).call).toEqual({ kind: 'shell', command: 'ls', tool: 'bash' })
  expect(parseCopilotPreToolUse(pre('powershell', { command: 'dir' })).call?.kind).toBe('shell')
  expect(parseCopilotPreToolUse(pre('view', { path: '/p/a.ts' })).call?.kind).toBe('other')
  expect(parseCopilotPreToolUse(pre('grep', { pattern: 'x' })).call?.kind).toBe('other')
})

test('parser: apply_patch paths come from the patch headers', () => {
  const patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n-x\n+y\n*** Add File: c.ts\n+z\n*** End Patch'
  expect(parseCopilotPreToolUse(pre('apply_patch', patch)).call?.files).toEqual(['a.ts', 'c.ts'])
  expect(parseCopilotPreToolUse(pre('apply_patch', { input: patch })).call?.files).toEqual(['a.ts', 'c.ts'])
})

test('parser: an edit with no readable path, or bad JSON, is marked unreadable', () => {
  expect(parseCopilotPreToolUse(pre('edit', { something: 1 })).call?.malformed).toMatch(/no file path/)
  expect(parseCopilotPreToolUse('{not json').error).toMatch(/not valid JSON/)
  expect(parseCopilotPreToolUse('[]').error).toMatch(/not a JSON object/)
})

test('an approved file is allowed: no output, so Copilot keeps its normal permission flow', async () => {
  const r = await run(pre('edit', { path: path.join(project, 'a.ts') }))
  expect(r.out).toBe(null)
})

test('an unapproved file is denied with the documented output shape', async () => {
  const r = await run(pre('create', { path: path.join(project, 'b.ts') }))
  expect(r.out.permissionDecision).toBe('deny')
  expect(r.out.permissionDecisionReason).toMatch(/not approved yet/)
  const z = await run(pre('edit', { path: path.join(project, 'z.ts') }))
  expect(z.out.permissionDecisionReason).toMatch(/not in the approved plan/)
})

test('a shell write is denied, a read-only command is allowed', async () => {
  expect((await run(pre('bash', { command: 'echo hi > a.ts' }))).out.permissionDecision).toBe('deny')
  expect((await run(pre('bash', { command: 'cat a.ts' }))).out).toBe(null)
})

test('an unapproved file named in an apply_patch is denied', async () => {
  const r = await run(pre('apply_patch', '*** Begin Patch\n*** Update File: b.ts\n*** End Patch'))
  expect(r.out.permissionDecision).toBe('deny')
})

test('malformed payloads fail closed', async () => {
  expect((await run('{not json')).out.permissionDecision).toBe('deny')
  expect((await run(pre('edit', { nothing: 'here' }))).out.permissionDecision).toBe('deny')
  expect((await run(pre('edit', null))).out.permissionDecision).toBe('deny')
})

test('files outside the project are not gated, and our own MCP tools pass', async () => {
  expect((await run(pre('edit', { path: '/elsewhere/x.ts' }))).out).toBe(null)
  expect((await run(pre('plan-code-propose_plan', { goal: 'g' }))).out).toBe(null)
})
