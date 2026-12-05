// End to end: a real MCP server process and real hook processes, in a temp folder, with the viewer left out.
// The test plays the person's part by appending clicks to actions.jsonl, exactly as the viewer does.
import { test, after } from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { expect } from './expect.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-code-test-'))
const project = path.join(tmp, 'proj')
fs.mkdirSync(project)
const env = { ...process.env, PLAN_CODE_TMP: path.join(tmp, 'state'), PLAN_CODE_NO_VIEWER: '1', PLAN_CODE_WAIT_MS: '2500', CLAUDE_PROJECT_DIR: project }
process.env.PLAN_CODE_TMP = env.PLAN_CODE_TMP
const { chatPaths, loadPlan } = await import('../core/store.js')
const chat = chatPaths(project, 's1')
const planNow = () => loadPlan(chat.dir)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const click = (a: Record<string, unknown>) => fs.appendFileSync(path.join(chat.dir, 'actions.jsonl'), JSON.stringify({ ...a, at: Date.now() }) + '\n')

function hook(event: string, extra: Record<string, unknown> = {}): any {
  const r = spawnSync('node', [path.join(root, 'bin/hook.js')], { input: JSON.stringify({ hook_event_name: event, session_id: 's1', cwd: project, ...extra }), env, encoding: 'utf8' })
  const line = String(r.stdout).trim().split('\n').filter(Boolean).pop()
  return line ? JSON.parse(line) : null
}
const verdict = (out: any): string => out?.hookSpecificOutput?.permissionDecision ?? 'allow'

// A tiny MCP client over the server's stdin and stdout.
const server = spawn('node', [path.join(root, 'bin/mcp.js')], { env, cwd: project, stdio: ['pipe', 'pipe', 'inherit'] })
const pending = new Map<number, (m: any) => void>()
let nextId = 1
readline.createInterface({ input: server.stdout }).on('line', l => {
  const m = JSON.parse(l)
  pending.get(m.id)?.(m)
})
const rpc = (method: string, params: unknown): Promise<any> =>
  new Promise(resolve => {
    const id = nextId++
    pending.set(id, resolve)
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
const call = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
  const m = await rpc('tools/call', { name, arguments: { ...args, _sid: 's1' } })
  return m.result.content[0].text
}
after(() => {
  server.kill()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const nodes = [
  { path: 'a.js', change: 'new', intent: 'first file', risk: 'low' },
  { path: 'b.js', change: 'new', intent: 'second file', risk: 'low' },
]

test('the server speaks MCP and lists the plan tools', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' })
  expect(init.result.serverInfo.name).toBe('plan-code')
  const list = await rpc('tools/list', {})
  const names = list.result.tools.map((t: { name: string }) => t.name).sort()
  expect(names).toEqual(['plan_changed', 'plan_note', 'plan_reply', 'plancode', 'propose_plan', 'wait_for_approval'])
})

test('the hook passes the chat id to our own tools and always allows them', () => {
  hook('SessionStart')
  const out = hook('PreToolUse', { tool_name: 'mcp__plan-code__propose_plan', tool_input: { goal: 'g' } })
  expect(out.hookSpecificOutput.permissionDecision).toBe('allow')
  expect(out.hookSpecificOutput.updatedInput._sid).toBe('s1')
  expect(out.hookSpecificOutput.updatedInput.goal).toBe('g')
})

test('propose, wait, approve in the viewer, then edit only the approved file', async () => {
  const proposed = call('propose_plan', { goal: 'two files', nodes }) // waits for the person
  await sleep(500)
  // nothing is approved yet: the gate refuses both files
  expect(verdict(hook('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: path.join(project, 'a.js') } }))).toBe('deny')
  expect(planNow().nodes.map(n => n.phase)).toEqual(['proposed', 'proposed'])

  click({ type: 'approveBuild', paths: ['a.js'] })
  const text = await proposed // returns as soon as the click is seen, in the same call
  expect(text).toMatch(/Approved files: a\.js/)
  expect(text).toMatch(/Build these approved files now: a\.js/)
  expect(text).toMatch(/Still waiting for approval: b\.js/)

  expect(verdict(hook('PreToolUse', { tool_name: 'Write', tool_input: { file_path: path.join(project, 'a.js') } }))).toBe('allow')
  expect(planNow().nodes[0].phase).toBe('building')
  const denied = hook('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: path.join(project, 'b.js') } })
  expect(verdict(denied)).toBe('deny')
  expect(denied.hookSpecificOutput.permissionDecisionReason).toMatch(/not approved yet/)
  expect(verdict(hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'echo hi > a.js' } }))).toBe('deny')
})

test('plan_changed marks the file done and says what is still waiting', async () => {
  await call('plan_note', { path: 'a.js', why: 'because' })
  expect(planNow().log[0]!.why).toBe('because')
  const text = await call('plan_changed', { path: 'a.js', summary: 'wrote it' })
  expect(text).toMatch(/Still waiting for the user's approval of: b\.js/)
  const a = planNow().nodes.find(n => n.path === 'a.js')!
  expect(a.phase).toBe('done')
  expect(a.did).toBe('wrote it')
})

test('a stop ends the run, and typed approval starts the next one', () => {
  hook('Stop')
  expect(planNow().run).toBe(undefined)
  const out = hook('UserPromptSubmit', { prompt: 'Approved, go' })
  expect(out.hookSpecificOutput.additionalContext).toMatch(/Build these approved files now: b\.js/)
  expect(planNow().nodes.find(n => n.path === 'b.js')!.phase).toBe('approved')
  // a longer message is just conversation
  expect(hook('UserPromptSubmit', { prompt: 'Approved but wait, why is that?' })).toBe(null)
})

test('stopping with approved files unwritten: told to continue once, then they go back to waiting', () => {
  const first = hook('Stop')
  expect(first.decision).toBe('block')
  expect(first.reason).toMatch(/not written yet: b\.js/)
  hook('Stop', { stop_hook_active: true })
  expect(planNow().nodes.find(n => n.path === 'b.js')!.phase).toBe('proposed')
  expect(planNow().run).toBe(undefined)
})

test('a viewer message reaches the agent at its next stop or prompt', async () => {
  click({ type: 'say', text: 'please also add tests' })
  await sleep(900) // the server applies the click and queues it
  const out = hook('Stop')
  expect(out.decision).toBe('block')
  expect(out.reason).toBe('please also add tests')
})

test('a gate turned off stays off when a plan is proposed', async () => {
  click({ type: 'gate', active: false })
  await sleep(900)
  expect(planNow().active).toBe(false)
  const text = await call('propose_plan', { goal: 'later', nodes: [{ path: 'c.js', change: 'new', intent: 'x', risk: 'low' }] })
  expect(text).toMatch(/gate is OFF/)
  expect(text).toMatch(/no plan was stored/)
  expect(planNow().nodes.some(n => n.path === 'c.js')).toBe(false)
  expect(planNow().active).toBe(false)
  expect(verdict(hook('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: path.join(project, 'zzz.js') } }))).toBe('allow')
  expect(await call('plancode', { action: 'status' })).toMatch(/off/)
})

test('plancode on turns it back on, and waiting times out cleanly', async () => {
  expect(await call('plancode', { action: 'on' })).toMatch(/Plan gate is on/)
  expect(planNow().active).toBe(true)
  // a proposal made now is stored and waits for the user
  expect(await call('propose_plan', { goal: 'again', nodes: [{ path: 'd.js', change: 'new', intent: 'x', risk: 'low' }] })).toMatch(/Still waiting/)
  const text = await call('wait_for_approval')
  expect(text).toMatch(/Still waiting/)
  expect(text).toMatch(/wait_for_approval again/)
})

test('Plan Code never shares a state folder or registry id with Plan Gate', async () => {
  const { stateDir } = await import('../core/state.js')
  expect(chat.id).toBe('pc-s1')
  expect(chat.raw).toBe('s1')
  expect(chat.dir === stateDir(env.PLAN_CODE_TMP, project, 's1')).toBe(false) // the folder the Plan Gate plugin would use
  expect(fs.existsSync(path.join(chat.reg, 'pc-s1.json'))).toBe(true)
  expect(fs.existsSync(path.join(chat.reg, 's1.json'))).toBe(false)
})

test('the chat history is saved at every stop and when the session ends', () => {
  const transcript = path.join(tmp, 't.jsonl')
  const line = (type: string, content: unknown) => JSON.stringify({ type, message: { role: type, content } })
  fs.writeFileSync(transcript, [line('user', 'hello there'), line('assistant', [{ type: 'text', text: 'Hi!' }]), line('assistant', [{ type: 'tool_use', name: 'Read', input: { file_path: '/p/a.ts' } }])].join('\n') + '\n')
  hook('SessionStart', { session_id: 's2', transcript_path: transcript })
  hook('Stop', { session_id: 's2', transcript_path: transcript })
  const c2 = chatPaths(project, 's2')
  const saved = () => JSON.parse(fs.readFileSync(path.join(c2.dir, 'chat.json'), 'utf8'))
  expect(saved().working).toBe(false)
  expect(saved().messages.map((m: { text: string }) => m.text)).toEqual(['hello there', 'Hi!', 'a.ts'])
  // a reply written after the stop is in the history once the session ends
  fs.appendFileSync(transcript, line('assistant', [{ type: 'text', text: 'Bye.' }]) + '\n')
  hook('SessionEnd', { session_id: 's2', transcript_path: transcript })
  expect(saved().messages.at(-1).text).toBe('Bye.')
})
