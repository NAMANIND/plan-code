#!/usr/bin/env node
// Gate entry for the OpenCode plugin. stdin: { tool, args, sessionID, callID, directory }.
// stdout: { decision: 'allow' | 'deny', reason? }. The decision is made by dist/bin/hook.js (the same PreToolUse code
// Claude Code uses), one call per file, so every adapter shares one gate.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapOpencodeCall, toHookPayload } from '../adapters/opencode.js';
import { writePid } from '../core/store.js';
const out = (o) => {
    process.stdout.write(JSON.stringify(o) + '\n');
};
async function main() {
    let s = '';
    for await (const c of process.stdin)
        s += c;
    let raw;
    try {
        raw = JSON.parse(s);
    }
    catch {
        return out({ decision: 'deny', reason: 'plan-code: unreadable tool call (malformed input), refused.' });
    }
    if (!raw || typeof raw !== 'object')
        return out({ decision: 'deny', reason: 'plan-code: unreadable tool call (malformed input), refused.' });
    const m = mapOpencodeCall(raw.tool, raw.args);
    if (!m.ok)
        return out({ decision: 'deny', reason: m.reason });
    if (m.call.kind === 'other')
        return out({ decision: 'allow' });
    const cwd = typeof raw.directory === 'string' ? raw.directory : process.cwd();
    // The plugin runs inside OpenCode and spawned us, so our parent is OpenCode: the MCP server (also its child) finds the chat by it.
    const sid = typeof raw.sessionID === 'string' && raw.sessionID ? raw.sessionID : 'opencode';
    if (process.ppid > 1)
        writePid(process.ppid, { id: `pc-${sid.replace(/[^A-Za-z0-9_-]/g, '_')}`, cwd });
    const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), 'hook.js');
    const env = { ...process.env, PLAN_CODE_PROVIDER: 'opencode', CLAUDE_PROJECT_DIR: cwd };
    const files = m.call.kind === 'edit' ? m.call.files ?? [] : [undefined];
    for (let i = 0; i < files.length; i++) {
        const one = m.call.kind === 'edit' ? { ...m.call, files: [files[i]] } : m.call;
        const payload = toHookPayload(raw, one);
        const r = spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), env, encoding: 'utf8', timeout: 15000 });
        try {
            const j = JSON.parse(String(r.stdout).trim().split('\n').pop() || '{}');
            const h = j.hookSpecificOutput;
            if (h?.permissionDecision === 'deny')
                return out({ decision: 'deny', reason: String(h.permissionDecisionReason ?? 'plan-code: denied') });
        }
        catch {
            /* hook.js printed nothing: it allowed the call */
        }
    }
    out({ decision: 'allow' });
}
main().catch(() => out({ decision: 'deny', reason: 'plan-code: the gate failed while checking a guarded call, refused.' }));
