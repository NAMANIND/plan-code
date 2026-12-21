// Plan Code gate for OpenCode. Copy this file to .opencode/plugins/plan-code.js (project) or
// ~/.config/opencode/plugins/plan-code.js (global), and point PLAN_CODE_HOME at your plan-code checkout.
// It stays thin: it hands each guarded tool call to plan-code's own gate (dist/bin/opencode-gate.js, which runs the same
// check as the Claude Code hook) in a separate `node` process, and throws if the gate says deny.
// Not run on a real OpenCode yet. See docs/hosts/opencode.md.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const GUARDED = /^(edit|write|patch|apply_patch|multiedit|bash|shell)$/i

function gatePath() {
  const home = process.env.PLAN_CODE_HOME
  const here = path.dirname(fileURLToPath(import.meta.url))
  const cands = [home && path.join(home, 'dist/bin/opencode-gate.js'), path.join(here, '../../dist/bin/opencode-gate.js')].filter(Boolean)
  return cands.find(p => existsSync(p))
}

export const PlanCode = async ({ directory } = {}) => {
  const gate = gatePath()
  return {
    'tool.execute.before': async (input, output) => {
      const tool = input && typeof input.tool === 'string' ? input.tool : ''
      if (!GUARDED.test(tool)) return
      // Gate missing (not installed): the call goes through, like a broken hook in the other adapters. Say so once per call.
      if (!gate) { console.error('plan-code: gate not found; set PLAN_CODE_HOME to your plan-code folder. Edits are NOT being gated.'); return }
      const r = spawnSync('node', [gate], {
        input: JSON.stringify({ tool, args: output && output.args, sessionID: input.sessionID, callID: input.callID, directory: directory || process.cwd() }),
        encoding: 'utf8',
        timeout: 20000,
      })
      let d
      try { d = JSON.parse(String(r.stdout).trim().split('\n').pop()) } catch { d = undefined }
      if (d && d.decision === 'deny') throw new Error(d.reason || 'plan-code: blocked')
      if (!d && !r.error) throw new Error('plan-code: the gate gave no answer for a guarded call, refused.')
    },
  }
}
export default PlanCode
