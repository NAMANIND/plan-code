// Gemini CLI adapter. Payloads follow the field names in https://geminicli.com/docs/hooks/reference/ (BeforeTool: tool_name,
// tool_input) and the tool argument keys in https://geminicli.com/docs/reference/tools/. Not run against a real Gemini CLI.
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from './expect.js'
import { geminiBeforeTool, geminiCall, GEMINI_OWN } from '../adapters/gemini.js'
import { providerInfo } from '../core/providers.js'
import type { Phase, Plan } from '../core/types.js'

const CWD = '/p/proj'
const node = (p: string, phase: Phase) => ({ path: p, change: 'modify' as const, phase, intent: 'why', risk: 'low' as const })
const plan = (): Plan => ({ active: true, goal: 'g', nodes: [node('a.ts', 'approved'), node('b.ts', 'proposed')], violations: [], log: [], qa: [] })
const base = { session_id: 'sess-1', transcript_path: '/home/u/.gemini/tmp/h/chats/x.json', cwd: CWD, hook_event_name: 'BeforeTool', timestamp: '2026-01-01T00:00:00Z' }

const writeFile = (file: string) => ({ ...base, tool_name: 'write_file', tool_input: { file_path: file, content: 'x' } })
const shell = (command: string) => ({ ...base, tool_name: 'run_shell_command', tool_input: { command, description: 'd' } })

test('provider id gemini is known', () => {
  expect(providerInfo('gemini').name).toBe('Gemini')
})

test('tool mapping', () => {
  expect(geminiCall('write_file', { file_path: '/a', content: '' })).toEqual({ kind: 'edit', files: ['/a'], tool: 'write_file' })
  expect(geminiCall('replace', { file_path: '/b', old_string: 'a', new_string: 'b' })).toEqual({ kind: 'edit', files: ['/b'], tool: 'replace' })
  expect(geminiCall('run_shell_command', { command: 'ls', tool: 'run_shell_command' })).toEqual({ kind: 'shell', command: 'ls', tool: 'run_shell_command' })
  expect(geminiCall('read_file', { file_path: '/a' }).kind).toBe('other')
  expect(GEMINI_OWN.test('mcp_plan-code_propose_plan')).toBe(true)
  expect(GEMINI_OWN.test('mcp_other_propose_plan')).toBe(false)
})

test('an approved file is allowed with an explicit allow', () => {
  const r = geminiBeforeTool(writeFile(`${CWD}/a.ts`), plan(), CWD)
  expect(r.out).toEqual({ decision: 'allow' })
  expect(r.plan.nodes[0].phase).toBe('building')
})

test('replace on an unapproved file is denied with a reason', () => {
  const r = geminiBeforeTool({ ...base, tool_name: 'replace', tool_input: { file_path: `${CWD}/zzz.ts`, old_string: 'a', new_string: 'b' } }, plan(), CWD)
  expect(r.out.decision).toBe('deny')
  expect(String(r.out.reason)).toMatch('not in the approved plan')
  expect(r.plan.violations).toHaveLength(1)
})

test('a planned but unapproved file is denied', () => {
  expect(geminiBeforeTool(writeFile(`${CWD}/b.ts`), plan(), CWD).out.decision).toBe('deny')
})

test('a shell write is denied; a read-only command is allowed', () => {
  expect(geminiBeforeTool(shell('echo hi > out.txt'), plan(), CWD).out.decision).toBe('deny')
  expect(geminiBeforeTool(shell('ls -la'), plan(), CWD).out).toEqual({ decision: 'allow' })
})

test('a file outside the project and non-edit tools are allowed', () => {
  expect(geminiBeforeTool(writeFile('/elsewhere/x.ts'), plan(), CWD).out.decision).toBe('allow')
  expect(geminiBeforeTool({ ...base, tool_name: 'read_file', tool_input: { file_path: '/x' } }, plan(), CWD).out.decision).toBe('allow')
})

test('malformed payloads fail closed', () => {
  for (const bad of [null, {}, { ...base }, { ...base, tool_name: 42 }, { ...base, tool_name: 'write_file', tool_input: 'str' }, { ...base, tool_name: 'write_file', tool_input: {} }]) {
    expect(geminiBeforeTool(bad, plan(), CWD).out.decision).toBe('deny')
  }
})

// The real hook process: stdout JSON only, exit 2 on garbage.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-code-gemini-'))
// Runs the adapter's entry point directly (what `hook.js --host=gemini` calls), so this test does not depend on hook.ts wiring.
const runner = `import { runGemini } from ${JSON.stringify(path.join(root, 'adapters/gemini.js'))}; let s=''; for await (const c of process.stdin) s+=c; await runGemini(s)`
const run = (input: string) => spawnSync('node', ['--input-type=module', '-e', runner], { input, encoding: 'utf8', env: { ...process.env, PLAN_CODE_TMP: tmp, GEMINI_PROJECT_DIR: CWD } })

test('hook process: unparseable stdin exits 2 with stderr', () => {
  const r = run('not json {')
  expect(r.status).toBe(2)
  expect(r.stderr).toMatch('fail closed')
  expect(r.stdout).toBe('')
})

test('hook process: no active plan prints an explicit allow', () => {
  const r = run(JSON.stringify(writeFile(`${CWD}/a.ts`)))
  expect(r.status).toBe(0)
  expect(JSON.parse(r.stdout)).toEqual({ decision: 'allow' })
  fs.rmSync(tmp, { recursive: true, force: true })
})
