import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from './expect.js'
import { check } from '../core/gate.js'
import { cursorCall, decide, normalizeRoot, parsePayload } from '../adapters/cursor.js'
import type { Plan } from '../core/types.js'

const CWD = '/p/proj'
const plan: Plan = {
  active: true,
  goal: 'g',
  nodes: [
    { path: 'a.ts', change: 'modify', phase: 'approved', intent: 'why', risk: 'low' },
    { path: 'b.ts', change: 'modify', phase: 'proposed', intent: 'why', risk: 'low' },
  ],
  violations: [],
  log: [],
  qa: [],
}
// Payload shapes follow https://cursor.com/docs/hooks (common fields + preToolUse). The docs show tool_input only for
// Shell; the Write/Delete field name `file_path` is an assumption (see docs/hosts/cursor.md).
const payload = (tool_name: string, tool_input: unknown): string =>
  JSON.stringify({ conversation_id: 'conv-1', generation_id: 'gen-1', model: 'x', hook_event_name: 'preToolUse', cursor_version: '2.x', workspace_roots: [CWD], user_email: null, transcript_path: null, tool_name, tool_input, tool_use_id: 'tu-1', cwd: CWD, agent_message: '' })
const run = async (raw: string) => {
  const p = parsePayload(raw)
  if (!p.ok) throw new Error(p.reason)
  return decide(p.input, async call => check(call, plan, p.input.cwd), 'pc-conv-1')
}

test('an approved file is allowed', async () => {
  expect((await run(payload('Write', { file_path: `${CWD}/a.ts`, contents: 'x' }))).permission).toBe('allow')
})
test('an unapproved file is denied with a message for user and agent', async () => {
  for (const tool of ['Write', 'StrReplace', 'Delete']) {
    const r = await run(payload(tool, { file_path: `${CWD}/b.ts` }))
    expect(r.permission).toBe('deny')
    expect(r.agent_message).toMatch(/not approved yet/)
    expect(r.user_message).toMatch(/b\.ts/)
  }
})
test('a shell write attempt is denied; a read-only command is allowed', async () => {
  expect((await run(payload('Shell', { command: 'echo hi > src/x.ts', working_directory: CWD }))).permission).toBe('deny')
  expect((await run(payload('Shell', { command: 'ls -la', working_directory: CWD }))).permission).toBe('allow')
})
test('read-only tools and our own MCP tools pass; our tools get the chat id', async () => {
  expect((await run(payload('Read', { file_path: `${CWD}/b.ts` }))).permission).toBe('allow')
  const r = await run(payload('MCP:propose_plan', { goal: 'x' }))
  expect(r.updated_input).toEqual({ goal: 'x', _sid: 'pc-conv-1' })
})
test('an edit tool whose path cannot be read fails closed', async () => {
  expect((await run(payload('Write', { something: 1 }))).permission).toBe('deny')
})
test('cursorCall maps tools', () => {
  expect(cursorCall('Delete', { path: 'a.ts' })).toEqual({ kind: 'edit', files: ['a.ts'] })
  expect(cursorCall('Shell', { command: 'ls' })).toEqual({ kind: 'shell', command: 'ls' })
  expect(cursorCall('Grep', {})).toEqual({ kind: 'other' })
})
test('malformed payloads do not parse; Windows roots are normalised', () => {
  expect(parsePayload('{nope').ok).toBe(false)
  expect(parsePayload('[]').ok).toBe(false)
  expect(parsePayload('{}').ok).toBe(false)
  expect(normalizeRoot('/c:/Users/me/proj')).toBe('c:/Users/me/proj')
})

test('the adapter process denies on malformed stdin (exit 0, deny JSON)', () => {
  const mod = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'adapters', 'cursor.js')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cursor-'))
  const r = spawnSync('node', ['-e', `import(${JSON.stringify(mod)}).then(m => m.main())`], { input: 'not json', encoding: 'utf8', env: { ...process.env, PLAN_CODE_TMP: tmp } })
  expect(r.status).toBe(0)
  expect(JSON.parse(r.stdout).permission).toBe('deny')
})
