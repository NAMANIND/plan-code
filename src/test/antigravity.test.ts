// Fixtures follow the payload shape in https://antigravity.google/docs/hooks (camelCase, toolCall { id, name, args }).
// Not captured from a real Antigravity run.
import { test } from 'node:test'
import { expect } from './expect.js'
import { antigravityCall, decidePreToolUse, isAntigravityPayload } from '../adapters/antigravity.js'
import type { Phase, Plan, PlanNode } from '../core/types.js'

const CWD = '/p/proj'
const node = (path: string, phase: Phase): PlanNode => ({ path, change: 'modify', phase, intent: 'why', risk: 'low' })
const plan = (over: Partial<Plan> = {}): Plan => ({ active: true, goal: 'g', nodes: [node('a.ts', 'approved'), node('b.ts', 'proposed')], violations: [], log: [], qa: [], ...over })
const payload = (name: string, args: unknown): any => ({
  hookEventName: 'PreToolUse', conversationId: 'c1', rootConversationId: 'c1', workspacePaths: [CWD], cwd: CWD,
  transcriptPath: '/h/.gemini/antigravity-ide/brain/c1/.system_generated/logs/transcript.jsonl',
  toolCall: { id: 'toolu_01', name, args }, stepIdx: 3,
})

test('recognises an Antigravity payload and not a Claude one', () => {
  expect(isAntigravityPayload(payload('write_file', {}))).toBe(true)
  expect(isAntigravityPayload({ hook_event_name: 'PreToolUse', tool_name: 'Edit' })).toBe(false)
})

test('an approved file is allowed (write_file, documented current name)', () => {
  const r = decidePreToolUse(payload('write_file', { Path: `${CWD}/a.ts`, Content: 'x' }), plan(), CWD)
  expect(r.out).toEqual({ decision: 'allow' })
  expect(r.plan.nodes[0].phase).toBe('building')
})

test('an unapproved file is denied with the documented deny shape', () => {
  const r = decidePreToolUse(payload('edit_file', { Path: `${CWD}/b.ts`, Target: 'a', Replacement: 'b' }), plan(), CWD)
  expect((r.out as any).decision).toBe('deny')
  expect((r.out as any).reason).toMatch(/not approved yet/)
  expect(r.plan.violations).toHaveLength(1)
})

test('a file outside the plan is denied', () => {
  const r = decidePreToolUse(payload('replace_file_content', { TargetFile: `${CWD}/z.ts`, ReplacementChunks: [] }), plan(), CWD)
  expect((r.out as any).decision).toBe('deny')
})

test('multi_replace_file_content (legacy name) maps to one edit on TargetFile', () => {
  expect(antigravityCall('multi_replace_file_content', { TargetFile: '/p/proj/a.ts', ReplacementChunks: [{}, {}] })).toEqual({ kind: 'edit', files: ['/p/proj/a.ts'] })
  const ok = decidePreToolUse(payload('multi_replace_file_content', { TargetFile: `${CWD}/a.ts`, ReplacementChunks: [{ TargetContent: 'a' }] }), plan(), CWD)
  expect(ok.out).toEqual({ decision: 'allow' })
  const no = decidePreToolUse(payload('multi_replace_file_content', { TargetFile: `${CWD}/b.ts`, ReplacementChunks: [] }), plan(), CWD)
  expect((no.out as any).decision).toBe('deny')
})

test('a shell write is denied, a read-only command is allowed', () => {
  const w = decidePreToolUse(payload('run_command', { CommandLine: 'echo hi > src/a.ts', WaitMsBeforeAsync: 5000 }), plan(), CWD)
  expect((w.out as any).decision).toBe('deny')
  const r = decidePreToolUse(payload('run_command', { CommandLine: 'npm test' }), plan(), CWD)
  expect(r.out).toEqual({ decision: 'allow' })
})

test('tools the gate does not care about print nothing', () => {
  expect(decidePreToolUse(payload('read_file', { Path: `${CWD}/b.ts` }), plan(), CWD).out).toBeUndefined()
})

test('Plan Code\'s own MCP tools are never blocked', () => {
  expect(decidePreToolUse(payload('call_mcp_tool', { ServerName: 'plan-code', ToolName: 'propose_plan', Arguments: {} }), plan(), CWD).out).toBeUndefined()
})

test('no active plan: edits are allowed', () => {
  expect(decidePreToolUse(payload('write_file', { Path: `${CWD}/b.ts` }), plan({ active: false }), CWD).out).toEqual({ decision: 'allow' })
})

test('malformed payloads fail closed', () => {
  const noCall = decidePreToolUse({ hookEventName: 'PreToolUse', conversationId: 'c1' }, plan(), CWD)
  expect((noCall.out as any).decision).toBe('deny')
  const badArgs = decidePreToolUse(payload('write_file', 'not an object'), plan(), CWD)
  expect((badArgs.out as any).decision).toBe('deny')
  const noPath = decidePreToolUse(payload('replace_file_content', {}), plan(), CWD)
  expect((noPath.out as any).decision).toBe('deny')
})
