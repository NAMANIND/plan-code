import { test } from 'node:test'
import { expect } from './expect.js'

import { check, claudeCall, SHELL_WRITE } from '../core/gate.js'
import type { Call, Phase, Plan, PlanNode } from '../core/types.js'

const CWD = '/p/proj'
const node = (path: string, phase: Phase): PlanNode => ({ path, change: 'modify', phase, intent: 'why', risk: 'low' })
const plan = (over: Partial<Plan> = {}): Plan => ({
  active: true,
  goal: 'g',
  nodes: [node('a.ts', 'approved'), node('b.ts', 'proposed'), node('c.ts', 'building')],
  violations: [],
  log: [],
  qa: [],
  ...over,
})
const edit = (file: string): Call => ({ kind: 'edit', files: [file], tool: 'Edit' })

test('an approved file is allowed and marked building', () => {
  const r = check(edit(`${CWD}/a.ts`), plan(), CWD)
  expect(r.decision).toBe('allow')
  expect(r.plan.nodes[0].phase).toBe('building')
})

test('a file being built is allowed and the plan is untouched', () => {
  const p = plan()
  const r = check(edit(`${CWD}/c.ts`), p, CWD)
  expect(r.decision).toBe('allow')
})

test('a file waiting for approval is denied and recorded as a violation', () => {
  const r = check(edit(`${CWD}/b.ts`), plan(), CWD, 'id1')
  expect(r.decision).toBe('deny')
  expect(r.reason).toMatch(/in the plan but not approved yet/)
  expect(r.plan.violations).toEqual([{ id: 'id1', path: `${CWD}/b.ts`, tool: 'Edit' }])
})

test('a file that is not in the plan is denied, and one violation per file', () => {
  const first = check(edit(`${CWD}/z.ts`), plan(), CWD, 'v1')
  expect(first.decision).toBe('deny')
  expect(first.reason).toMatch(/not in the approved plan/)
  const again = check(edit(`${CWD}/z.ts`), first.plan, CWD, 'v2')
  expect(again.plan.violations).toHaveLength(1)
})

test('files outside the project folder are not gated', () => {
  expect(check(edit('/elsewhere/x.ts'), plan(), CWD).decision).toBe('allow')
})

test('a relative path is read against the project folder', () => {
  expect(check(edit('b.ts'), plan(), CWD).decision).toBe('deny')
  expect(check(edit('a.ts'), plan(), CWD).decision).toBe('allow')
})

test('paused blocks every edit, even an approved file', () => {
  const r = check(edit(`${CWD}/a.ts`), plan({ run: 'paused' }), CWD)
  expect(r.decision).toBe('deny')
  expect(r.reason).toMatch(/paused/)
})

test('with the gate off nothing is blocked', () => {
  expect(check(edit(`${CWD}/b.ts`), plan({ active: false }), CWD).decision).toBe('allow')
  expect(check({ kind: 'shell', command: 'echo hi > x.txt' }, plan({ active: false }), CWD).decision).toBe('allow')
})

test('a multi-file call is allowed only if every file in the project is approved', () => {
  expect(check({ kind: 'edit', files: [`${CWD}/a.ts`, `${CWD}/c.ts`] }, plan(), CWD).decision).toBe('allow')
  expect(check({ kind: 'edit', files: [`${CWD}/a.ts`, `${CWD}/b.ts`] }, plan(), CWD).decision).toBe('deny')
})

test('shell guard: redirects and in-place edits are blocked, arrows in code are not', () => {
  const sh = (command: string) => check({ kind: 'shell', command }, plan(), CWD).decision
  for (const bad of ['echo hi > out.txt', 'cat a >> b', 'sed -i s/a/b/ f.ts', 'sed --in-place s/a/b/ f', 'echo x | tee f.txt', 'perl -pi -e s/a/b/ f']) expect(sh(bad)).toBe('deny')
  for (const ok of ['ls -la', 'git status', 'node -e "const f = a => a"', 'npm test 2>&1', 'echo hi > /dev/null', 'grep -n "->" file.ts']) expect(sh(ok)).toBe('allow')
  expect(SHELL_WRITE.test('x => y')).toBe(false)
})

test('shell guard: file-changing commands and interpreter writes are blocked, read-only ones are not', () => {
  const sh = (command: string) => check({ kind: 'shell', command }, plan(), CWD).decision
  const bad = [
    'cp a b', 'mv a.ts b.ts', 'rm -rf src', 'ls && rm x', 'touch f', 'sudo rm x', 'git apply p.diff', 'git checkout -- f.ts', 'git restore f', 'git stash', 'git reset --hard',
    "python3 -c \"open('f','w').write('x')\"", "python - <<'EOF'\nfrom pathlib import Path\nPath('f').write_text('x')\nEOF", "node -e \"require('fs').writeFileSync('f','x')\"", 'dd if=a of=b',
  ]
  for (const b of bad) expect(sh(b)).toBe('deny')
  const ok = ['ls -la', 'cat f', 'git status', 'git diff', 'git log --oneline', 'npm test', 'npm run build', 'grep -rn rm src', 'echo "cp is a word"', 'python3 -c "print(1)"', "node -e \"console.log(1)\"", 'curl -s localhost:1234/ping']
  for (const o of ok) expect(sh(o)).toBe('allow')
})

test('shell guard: a plain rm, mv or cp is allowed only on files the plan approves', () => {
  const sh = (command: string, p: Plan = plan()) => check({ kind: 'shell', command }, p, CWD)
  // a.ts is approved, c.ts is being built, b.ts is only proposed
  for (const ok of [`rm ${CWD}/a.ts`, 'rm a.ts', 'rm -f a.ts', 'rm a.ts c.ts', 'mv a.ts c.ts', 'cp b.ts a.ts']) expect(sh(ok).decision).toBe('allow')
  expect(sh('rm a.ts').plan.nodes[0].phase).toBe('building')
  for (const bad of ['rm b.ts', 'rm a.ts b.ts', 'mv a.ts b.ts', 'cp a.ts b.ts', 'rm -rf a.ts', 'rm -r a.ts', 'rm a.ts && ls', 'rm "a.ts"', 'rm *.ts', 'rm a.ts > log', 'rm $(echo a.ts)', 'rm ../outside.ts', 'rm', 'mv a.ts', 'rm missing.ts']) expect(sh(bad).decision).toBe('deny')
  expect(sh('rm a.ts', plan({ run: 'paused' })).decision).toBe('deny')
  expect(sh('rm a.ts', plan({ active: false })).decision).toBe('allow')
})

test('Claude Code tool calls become gate calls', () => {
  expect(claudeCall('Edit', { file_path: '/p/a.ts' })).toEqual({ kind: 'edit', files: ['/p/a.ts'] })
  expect(claudeCall('Write', { file_path: '/p/a.ts' }).kind).toBe('edit')
  expect(claudeCall('MultiEdit', { file_path: '/p/a.ts' }).kind).toBe('edit')
  expect(claudeCall('NotebookEdit', { notebook_path: '/p/n.ipynb' }).files).toEqual(['/p/n.ipynb'])
  expect(claudeCall('Bash', { command: 'ls' })).toEqual({ kind: 'shell', command: 'ls' })
  expect(claudeCall('Read', { file_path: '/p/a.ts' }).kind).toBe('other')
})
