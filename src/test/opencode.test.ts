// OpenCode adapter: payload mapping (shapes from opencode.ai/docs/tools) and the real gate process, plus the plugin file.
import { test, after } from 'node:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from './expect.js'
import { mapOpencodeCall, patchFiles } from '../adapters/opencode.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.join(root, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-code-oc-'))
const project = path.join(tmp, 'proj')
fs.mkdirSync(project)
const env = { ...process.env, PLAN_CODE_TMP: path.join(tmp, 'state'), PLAN_CODE_NO_VIEWER: '1' }
process.env.PLAN_CODE_TMP = env.PLAN_CODE_TMP
const { chatPaths, initChat, updatePlan } = await import('../core/store.js')
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const chat = chatPaths(project, 'ses_1')
initChat(chat)
const node = (p: string, phase: string) => ({ path: p, change: 'new', phase, intent: 'x', risk: 'low' })
await updatePlan(chat, s => ({ ...s, active: true, goal: 'g', nodes: [node('a.js', 'approved'), node('b.js', 'proposed')] as any }))

function gate(raw: unknown, input?: string): { decision: string; reason?: string } {
  const r = spawnSync('node', [path.join(root, 'bin/opencode-gate.js')], { input: input ?? JSON.stringify(raw), env, encoding: 'utf8' })
  return JSON.parse(String(r.stdout).trim().split('\n').pop()!)
}
const ev = (tool: string, args: unknown) => ({ tool, args, sessionID: 'ses_1', callID: 'c1', directory: project })

test('mapping: edit and write read `path` (and the older filePath)', () => {
  expect(mapOpencodeCall('edit', { path: 'a.js', oldString: 'x', newString: 'y' })).toEqual({ ok: true, call: { kind: 'edit', files: ['a.js'], tool: 'edit' } })
  expect(mapOpencodeCall('write', { filePath: '/p/a.js', content: '' })).toEqual({ ok: true, call: { kind: 'edit', files: ['/p/a.js'], tool: 'write' } })
})
test('mapping: patch headers, shell command, unknown tools', () => {
  const patch = '*** Begin Patch\n*** Add File: src/n.ts\n+x\n*** Update File: a.js\n*** Move to: c.js\n*** Delete File: old.js\n*** End Patch'
  expect(patchFiles(patch)).toEqual(['src/n.ts', 'a.js', 'c.js', 'old.js'])
  expect(mapOpencodeCall('patch', { patchText: patch })).toEqual({ ok: true, call: { kind: 'edit', files: ['src/n.ts', 'a.js', 'c.js', 'old.js'], tool: 'patch' } })
  expect(mapOpencodeCall('bash', { command: 'ls' })).toEqual({ ok: true, call: { kind: 'shell', command: 'ls', tool: 'bash' } })
  expect(mapOpencodeCall('read', { path: 'x' })).toEqual({ ok: true, call: { kind: 'other', tool: 'read' } })
})
test('mapping: malformed guarded calls are refused', () => {
  expect(mapOpencodeCall('edit', undefined).ok).toBe(false)
  expect(mapOpencodeCall('edit', {}).ok).toBe(false)
  expect(mapOpencodeCall('patch', { patchText: 'nothing' }).ok).toBe(false)
  expect(mapOpencodeCall('bash', { command: 42 }).ok).toBe(false)
  expect(mapOpencodeCall(undefined, {}).ok).toBe(false)
})

test('gate: an approved file is allowed', () => {
  expect(gate(ev('edit', { path: 'a.js', oldString: 'a', newString: 'b' })).decision).toBe('allow')
})
test('gate: an unapproved file is denied with the reason', () => {
  const r = gate(ev('write', { path: path.join(project, 'z.js'), content: 'x' }))
  expect(r.decision).toBe('deny')
  expect(r.reason).toMatch(/not in the approved plan/)
  expect(gate(ev('edit', { path: 'b.js' })).reason).toMatch(/not approved yet/)
})
test('gate: a patch touching one unapproved file is denied', () => {
  const r = gate(ev('patch', { patchText: '*** Update File: a.js\n*** Add File: z.js\n' }))
  expect(r.decision).toBe('deny')
})
test('gate: a shell write is denied, a read-only command is allowed', () => {
  expect(gate(ev('bash', { command: 'echo hi > out.txt' })).decision).toBe('deny')
  expect(gate(ev('shell', { command: 'sed -i s/a/b/ a.js' })).decision).toBe('deny')
  expect(gate(ev('bash', { command: 'ls -la' })).decision).toBe('allow')
})
test('gate: malformed input fails closed', () => {
  expect(gate(null, 'not json').decision).toBe('deny')
  expect(gate(null, 'null').decision).toBe('deny')
  expect(gate(ev('edit', {})).decision).toBe('deny')
})
test('gate: tools that are not edits are never blocked', () => {
  expect(gate(ev('read', { path: 'z.js' })).decision).toBe('allow')
})

test('plugin: throws on deny, resolves on allow (real gate, fake host call)', async () => {
  process.env.PLAN_CODE_HOME = repo
  const mod: any = await import(path.join(repo, 'plugins/opencode/plan-code.js'))
  const hooks = await mod.PlanCode({ directory: project })
  const before = hooks['tool.execute.before']
  await before({ tool: 'edit', sessionID: 'ses_1', callID: 'c' }, { args: { path: 'a.js' } })
  let err = ''
  try {
    await before({ tool: 'write', sessionID: 'ses_1', callID: 'c' }, { args: { path: 'zz.js', content: '' } })
  } catch (e: any) {
    err = e.message
  }
  expect(err).toMatch(/plan-code/)
  let err2 = ''
  try {
    await before({ tool: 'edit', sessionID: 'ses_1', callID: 'c' }, { args: undefined })
  } catch (e: any) {
    err2 = e.message
  }
  expect(err2).toMatch(/cannot be checked/)
  await before({ tool: 'read', sessionID: 'ses_1' }, { args: {} })
})
