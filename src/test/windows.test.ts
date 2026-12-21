import { test } from 'node:test'
import { expect } from './expect.js'

import { absPath, toPosix, within } from '../core/paths.js'
import { check } from '../core/gate.js'
import { sameFile, stateDir } from '../core/state.js'
import { chatPaths } from '../core/store.js'
import { similarFiles } from '../core/hints.js'
import { resolveAgainst } from '../adapters/codex.js'
import type { Call, Phase, Plan, PlanNode } from '../core/types.js'

const CWD = 'C:\\Users\\dev\\proj'
const node = (path: string, phase: Phase): PlanNode => ({ path, change: 'modify', phase, intent: 'why', risk: 'low' })
const plan = (nodes: PlanNode[]): Plan => ({ active: true, goal: 'g', nodes, violations: [], log: [], qa: [] })
const edit = (file: string): Call => ({ kind: 'edit', files: [file], tool: 'Edit' })

test('toPosix: slashes forward, drive letter lower case, POSIX paths untouched', () => {
  expect(toPosix('C:\\Users\\dev\\a.ts')).toBe('c:/Users/dev/a.ts')
  expect(toPosix('D:/x/y')).toBe('d:/x/y')
  expect(toPosix('/home/dev/a.ts')).toBe('/home/dev/a.ts')
  expect(toPosix('/home/dev/we\\ird.ts')).toBe('/home/dev/we\\ird.ts')
})

test('absPath resolves relative and Windows paths against a Windows cwd', () => {
  expect(absPath(CWD, 'src\\a.ts')).toBe('c:/Users/dev/proj/src/a.ts')
  expect(absPath(CWD, 'src/a.ts')).toBe('c:/Users/dev/proj/src/a.ts')
  expect(absPath(CWD, '..\\other\\b.ts')).toBe('c:/Users/dev/other/b.ts')
  expect(absPath(CWD, 'C:\\Users\\dev\\proj\\a.ts')).toBe('c:/Users/dev/proj/a.ts')
  expect(absPath(CWD, 'c:/Users/dev/proj/a.ts')).toBe('c:/Users/dev/proj/a.ts')
  expect(resolveAgainst(CWD, 'x.ts')).toBe('c:/Users/dev/proj/x.ts')
})

test('within: drive letter case and slash style do not matter, siblings do', () => {
  expect(within(CWD, absPath(CWD, 'a.ts'))).toBe(true)
  expect(within('c:/Users/dev/proj/', 'c:/Users/dev/proj/a.ts')).toBe(true)
  expect(within(CWD, 'c:/Users/dev/proj2/a.ts')).toBe(false)
})

test('gate: an approved file passes in any Windows spelling, an unplanned one is blocked', () => {
  const p = plan([node('src/auth/login.ts', 'approved')])
  for (const f of ['C:\\Users\\dev\\proj\\src\\auth\\login.ts', 'c:/Users/dev/proj/src/auth/login.ts', 'src\\auth\\login.ts']) {
    const r = check(edit(f), p, CWD)
    expect(r.decision).toBe('allow')
  }
  const bad = check(edit('C:\\Users\\dev\\proj\\src\\billing\\invoice.ts'), p, CWD)
  expect(bad.decision).toBe('deny')
  expect(bad.plan.violations.length).toBe(1)
})

test('gate: a plan written with backslashes still matches', () => {
  const p = plan([node('src\\auth\\login.ts', 'approved')])
  expect(check(edit('C:\\Users\\dev\\proj\\src\\auth\\login.ts'), p, CWD).decision).toBe('allow')
  expect(sameFile('src\\auth\\login.ts', 'c:/Users/dev/proj/src/auth/login.ts')).toBe(true)
})

test('gate: files outside the project folder are not gated', () => {
  const p = plan([node('a.ts', 'approved')])
  expect(check(edit('D:\\elsewhere\\x.ts'), p, CWD).decision).toBe('allow')
})

test('gate: rm of an approved file works with a Windows cwd', () => {
  const p = plan([node('old.ts', 'approved')])
  expect(check({ kind: 'shell', command: 'rm old.ts' }, p, CWD).decision).toBe('allow')
  expect(check({ kind: 'shell', command: 'rm other.ts' }, p, CWD).decision).toBe('deny')
})

test('the hook and the MCP server agree on the chat folder however the cwd is spelled', () => {
  const a = chatPaths('C:\\Users\\dev\\proj', 's1')
  const b = chatPaths('c:/Users/dev/proj', 's1')
  expect(a.dir).toBe(b.dir)
  expect(stateDir('C:\\Temp\\', 'C:\\x', 's')).toBe(stateDir('C:\\Temp', 'c:/x', 's'))
})

test('similarFiles takes backslash paths', () => {
  expect(similarFiles('src\\auth\\login.ts', ['src/auth/loginForm.ts', 'src/auth/login.helpers.ts']).length > 0).toBe(true)
})
