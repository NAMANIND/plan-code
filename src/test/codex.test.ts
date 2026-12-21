import { test } from 'node:test'
import { expect } from './expect.js'
import { checkCodex, codexCall, messagesFromCodexRollout, parsePatch } from '../adapters/codex.js'
import type { Phase, Plan, PlanNode } from '../core/types.js'

const CWD = '/p/proj'
const node = (path: string, phase: Phase): PlanNode => ({ path, change: 'modify', phase, intent: 'why', risk: 'low' })
const plan = (): Plan => ({ active: true, goal: 'g', nodes: [node('a.ts', 'approved'), node('b.ts', 'proposed'), node('old.ts', 'approved'), node('moved.ts', 'approved')], violations: [], log: [], qa: [] })
const patch = (...body: string[]): string => ['*** Begin Patch', ...body, '*** End Patch'].join('\n')

test('parsePatch reads add, update and delete headers', () => {
  const r = parsePatch(patch('*** Add File: a.ts', '+x', '*** Update File: src/b.ts', '@@', '-1', '+2', '*** Delete File: old.ts'))
  expect(r.files).toEqual(['a.ts', 'src/b.ts', 'old.ts'])
})

test('parsePatch reads both sides of a move', () => {
  const r = parsePatch(patch('*** Update File: old.ts', '*** Move to: moved.ts', '@@', '-a', '+b'))
  expect(r.files).toEqual(['old.ts', 'moved.ts'])
})

test('a hunk line that looks like content is not a header', () => {
  const r = parsePatch(patch('*** Update File: a.ts', '@@', '+*** Add File: evil.ts', ' ctx'))
  expect(r.files).toEqual(['a.ts'])
})

test('multi-file patch with one unapproved file: the whole call is denied', () => {
  const call = codexCall('apply_patch', { command: patch('*** Update File: a.ts', '@@', '-1', '+2', '*** Add File: b.ts', '+x') })
  const r = checkCodex(call, plan(), CWD)
  expect(r.decision).toBe('deny')
  expect(r.reason).toMatch(/b\.ts/)
  expect(r.plan.nodes[0].phase).toBe('approved') // the denied patch leaves earlier files untouched
  expect(r.plan.violations.length).toBe(1)
})

test('a patch of approved files is allowed', () => {
  const r = checkCodex(codexCall('apply_patch', { command: patch('*** Update File: a.ts', '@@', '-1', '+2') }), plan(), CWD)
  expect(r.decision).toBe('allow')
})

test('move: denied when the destination is not approved, allowed when both are', () => {
  const bad = codexCall('apply_patch', { command: patch('*** Update File: old.ts', '*** Move to: elsewhere.ts') })
  expect(checkCodex(bad, plan(), CWD).decision).toBe('deny')
  const ok = codexCall('apply_patch', { command: patch('*** Update File: old.ts', '*** Move to: moved.ts') })
  expect(checkCodex(ok, plan(), CWD).decision).toBe('allow')
})

test('delete of a file outside the plan is denied', () => {
  const r = checkCodex(codexCall('apply_patch', { command: patch('*** Delete File: z.ts') }), plan(), CWD)
  expect(r.decision).toBe('deny')
})

test('malformed patches fail closed while a plan is active', () => {
  for (const body of ['', 'not a patch', '*** Begin Patch\n*** Update File: a.ts\n@@\n-1', patch(), patch('*** Frobnicate File: a.ts'), patch('*** Move to: a.ts'), patch('*** Add File: ')]) {
    const call = codexCall('apply_patch', { command: body })
    expect(checkCodex(call, plan(), CWD).decision).toBe('deny')
  }
  expect(checkCodex(codexCall('apply_patch', {}), plan(), CWD).decision).toBe('deny')
})

test('a malformed patch is allowed when no plan is active', () => {
  const p = { ...plan(), active: false }
  expect(checkCodex(codexCall('apply_patch', { command: 'junk' }), p, CWD).decision).toBe('allow')
})

test('absolute paths are checked against the project folder', () => {
  const r = checkCodex(codexCall('apply_patch', { command: patch('*** Add File: /p/proj/b.ts', '+x') }), plan(), CWD)
  expect(r.decision).toBe('deny')
  expect(checkCodex(codexCall('apply_patch', { command: patch('*** Add File: /tmp/x.ts', '+x') }), plan(), CWD).decision).toBe('allow')
})

test('Bash maps to the shell guard', () => {
  expect(checkCodex(codexCall('Bash', { command: 'echo hi > out.txt' }), plan(), CWD).decision).toBe('deny')
  expect(checkCodex(codexCall('Bash', { command: 'ls -la' }), plan(), CWD).decision).toBe('allow')
  expect(codexCall('Bash', { command: ['git', 'status'] }).command).toBe('git status')
})

test('apply_patch run through a shell heredoc is read as an edit', () => {
  const cmd = `apply_patch <<'EOF'\n${patch('*** Add File: b.ts', '+x')}\nEOF`
  const call = codexCall('Bash', { command: cmd })
  expect(call.kind).toBe('edit')
  expect(call.files).toEqual(['b.ts'])
  expect(checkCodex(call, plan(), CWD).decision).toBe('deny')
})

test('other tools pass through', () => {
  expect(codexCall('update_plan', {}).kind).toBe('other')
})

test('rollout reader keeps the visible conversation and skips injected context', () => {
  const L = (type: string, payload: unknown): string => JSON.stringify({ timestamp: 't', type, payload })
  const text = [
    L('session_meta', { id: 'x' }),
    L('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] }),
    L('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'add a button' }] }),
    L('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'On it.' }] }),
    L('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'ls'] }), call_id: 'c' }),
    L('response_item', { type: 'custom_tool_call', name: 'apply_patch', input: patch('*** Add File: a.ts', '+x'), call_id: 'd' }),
    'not json',
  ].join('\n')
  const m = messagesFromCodexRollout(text)
  expect(m.map(x => x.role)).toEqual(['user', 'assistant'])
  expect(m[0].text).toBe('add a button')
  expect(m[1].toolUses?.map(t => t.tool)).toEqual(['Bash', 'apply_patch'])
})
