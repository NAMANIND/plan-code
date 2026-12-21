#!/usr/bin/env node
// Plan Code hook script: one entry for every host hook, reading the host's JSON from stdin.
// This is the gate. Claude Code's names are used here; another provider's adapter maps its own events onto the same few
// steps (before a tool, a prompt, a stop, a start and an end) and calls the same core.
//
//   PreToolUse        the gate: deny edits to files that are not approved; tag our own tools with the chat id
//   UserPromptSubmit  a short typed "Approved, go" approves what is waiting; messages from the viewer ride in
//   Stop              keep going while approved files are unwritten; otherwise end the run
//   SessionStart/End  the chat's line in the registry
// A hook that fails lets the call through: a broken hook must never lock the person out of their own project.
import { spawnSync } from 'node:child_process';
import { abandonRun, applyAction, approvedPaths, finishRun, isApproval } from '../core/state.js';
import { check, claudeCall } from '../core/gate.js';
import { checkCodex, codexCall } from '../adapters/codex.js';
import { handleAntigravity, isAntigravityPayload } from '../adapters/antigravity.js';
import { main as runCursor } from '../adapters/cursor.js';
import { runCopilot } from '../adapters/copilot.js';
import { runGemini } from '../adapters/gemini.js';
import { applyPending, chatPaths, drainInbox, initChat, loadPlan, mirrorChat, pushInbox, readMeta, updatePlan, writeEntry, writeMeta, writePid } from '../core/store.js';
const OWN = /^mcp__(?:plugin_plan-code_plan-code|plan-code)__/;
async function readStdin() {
    let s = '';
    for await (const c of process.stdin)
        s += c;
    return s;
}
const out = (o) => {
    process.stdout.write(JSON.stringify(o) + '\n');
};
const parentOf = (pid) => {
    const r = spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' });
    const n = parseInt(String(r.stdout).trim(), 10);
    return Number.isFinite(n) && n > 1 ? n : 0;
};
// Which host is calling: `--host=<name>` (or `--host <name>`) in the hook command, else PLAN_CODE_PROVIDER, else Claude Code.
// Each host adapter in src/adapters/ maps its own payload onto the same gate and fails closed on a payload it cannot read.
function hostName() {
    const a = process.argv;
    const i = a.findIndex(x => x === '--host' || x.startsWith('--host='));
    const v = i < 0 ? '' : a[i].includes('=') ? a[i].split('=')[1] : a[i + 1] ?? '';
    return (v || process.env.PLAN_CODE_PROVIDER || '').toLowerCase();
}
async function main() {
    const host = hostName();
    if (host === 'cursor')
        return runCursor();
    const raw = await readStdin();
    if (host === 'gemini')
        return runGemini(raw);
    if (host === 'copilot') {
        const o = await runCopilot(raw);
        if (o)
            out(o);
        return;
    }
    const input = JSON.parse(raw);
    if (isAntigravityPayload(input))
        return handleAntigravity(input, out, [process.ppid, parentOf(process.ppid)]);
    const codex = host === 'codex';
    const ev = input.hook_event_name;
    const cwd = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
    const chat = chatPaths(cwd, input.session_id);
    initChat(chat);
    const meta = readMeta(chat.dir);
    const remember = (extra) => writeMeta(chat, { ...meta, transcript: input.transcript_path || meta.transcript, ...extra });
    if (ev === 'SessionStart') {
        remember({ working: false, since: 0 });
        // The MCP server is a child of the same host process; a file named after it tells the server which chat it serves.
        for (const pid of [process.ppid, parentOf(process.ppid)])
            if (pid)
                writePid(pid, { id: chat.raw, cwd });
        return;
    }
    if (ev === 'SessionEnd') {
        remember({ working: false, since: 0 });
        mirrorChat(chat, input.transcript_path || meta.transcript, false, 0); // the finished conversation, for the viewer's history
        writeEntry(chat, loadPlan(chat.dir).goal, 0);
        return;
    }
    if (ev === 'UserPromptSubmit') {
        remember({ working: true, since: Date.now() });
        for (const pid of [process.ppid, parentOf(process.ppid)])
            if (pid)
                writePid(pid, { id: chat.raw, cwd });
        await applyPending(chat);
        // A short typed "approved" approves everything waiting and starts the run, the same as the Approve button.
        if (isApproval(input.prompt)) {
            let prompt;
            await updatePlan(chat, s => {
                if (!s.active || !s.nodes.some(n => n.phase === 'proposed'))
                    return s;
                const r = applyAction(s, { type: 'approveBuild' });
                prompt = r.prompt;
                return r.state;
            });
            if (prompt)
                await pushInbox(chat, [prompt]);
        }
        const said = await drainInbox(chat);
        if (said.length)
            out({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: said.join('\n') } });
        return;
    }
    if (ev === 'PreToolUse') {
        const tool = String(input.tool_name ?? '');
        await applyPending(chat);
        if (OWN.test(tool)) {
            // Our own tools are always allowed, and they learn which chat is calling.
            out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...(input.tool_input ?? {}), _sid: chat.raw } } });
            return;
        }
        const call = { ...(codex ? codexCall(tool, input.tool_input) : claudeCall(tool, input.tool_input)), tool };
        if (call.kind === 'other')
            return;
        let result;
        await updatePlan(chat, cur => {
            const r = (codex ? checkCodex : check)(call, cur, cwd, input.tool_use_id || '');
            result = r;
            return r.plan;
        });
        if (result?.decision === 'deny')
            out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: result.reason } });
        return;
    }
    if (ev === 'Stop') {
        await applyPending(chat);
        const said = await drainInbox(chat);
        if (said.length)
            return out({ decision: 'block', reason: said.join('\n') });
        const s = loadPlan(chat.dir);
        const left = approvedPaths(s);
        // Approved files are still unwritten: keep going once. If it stops again anyway, the run ends below.
        if (s.active && !s.manualOff && s.run === 'running' && left.length && !input.stop_hook_active) {
            return out({ decision: 'block', reason: `[plan-code] These approved files are not written yet: ${left.join(', ')}. Write them now (plan_note before each, plan_changed after), or tell the user why you cannot.` });
        }
        remember({ working: false, since: 0 });
        // Save the conversation as it stands now, so a chat that ends right after this stop never keeps a cut-off history.
        mirrorChat(chat, input.transcript_path || meta.transcript, false, 0);
        // Stopped again with approved files unwritten: they go back to waiting. Otherwise the run ends the usual way.
        await updatePlan(chat, (cur) => (cur.run !== 'running' ? cur : left.length && input.stop_hook_active ? abandonRun(cur) : finishRun(cur)));
    }
}
main().catch(() => { });
