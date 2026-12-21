// OpenAI Codex CLI adapter. Everything Codex-specific lives here; hook.ts and store.ts only register it
// (PLAN_CODE_PROVIDER=codex in the hook command).
//
// Codex PreToolUse hooks report file edits as tool_name "apply_patch" with the whole patch in tool_input.command, and
// shell calls as "Bash" (also for exec_command) with the command string in tool_input.command.
// The deny output Codex documents is the same shape Claude Code uses, so hook.ts needs no change there.
import path from 'node:path';
import { check } from '../core/gate.js';
const HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): (.*)$/;
const KNOWN_MARK = /^\*\*\* (Begin Patch|End Patch|End of File)\s*$/;
// Every path an apply_patch body touches: add, update, delete and both sides of a move.
// Returns { files } or { error }. Anything unexpected is an error, never a guess.
export function parsePatch(body) {
    const lines = body.replace(/\r\n?/g, '\n').split('\n');
    const first = lines.findIndex(l => l.trim() !== '');
    if (first < 0)
        return { error: 'empty patch' };
    if (lines[first].trim() !== '*** Begin Patch')
        return { error: 'missing "*** Begin Patch"' };
    let end = -1;
    for (let i = lines.length - 1; i > first; i--) {
        if (lines[i].trim() === '')
            continue;
        if (lines[i].trim() === '*** End Patch')
            end = i;
        break;
    }
    if (end < 0)
        return { error: 'missing "*** End Patch"' };
    const files = [];
    let prev = null; // the last header kind, so "Move to" must follow "Update File"
    for (let i = first + 1; i < end; i++) {
        const line = lines[i];
        if (!line.startsWith('*** '))
            continue; // hunk content: " ", "+", "-", "@@"
        if (KNOWN_MARK.test(line)) {
            if (!/End of File/.test(line))
                return { error: `unexpected "${line.trim()}" inside the patch` };
            continue;
        }
        const m = HEADER.exec(line);
        if (!m)
            return { error: `unknown patch header "${line.slice(0, 40)}"` };
        const p = m[2].trim();
        if (!p)
            return { error: `empty path after "${m[1]}"` };
        if (m[1] === 'Move to' && prev !== 'Update File')
            return { error: '"Move to" without a preceding "Update File"' };
        prev = m[1];
        files.push(p);
    }
    if (!files.length)
        return { error: 'no file headers' };
    return { files: [...new Set(files)] };
}
const commandOf = (input) => {
    const c = input.command ?? input.cmd;
    return Array.isArray(c) ? c.map(String).join(' ') : typeof c === 'string' ? c : '';
};
// Codex's version of claudeCall.
export function codexCall(tool, input = {}) {
    if (tool === 'apply_patch' || tool === 'Edit' || tool === 'Write') {
        const body = commandOf(input);
        const r = parsePatch(body);
        return r.error ? { kind: 'edit', files: [], malformed: r.error } : { kind: 'edit', files: r.files };
    }
    if (tool === 'Bash') {
        const command = commandOf(input);
        // A shell call that runs apply_patch through a heredoc is an edit. Read its paths the same way.
        if (/\bapply_patch\b/.test(command) && command.includes('*** Begin Patch')) {
            // The heredoc terminator or a closing quote may follow the patch: read only up to "*** End Patch".
            const from = command.indexOf('*** Begin Patch');
            const endAt = command.lastIndexOf('*** End Patch');
            const r2 = endAt >= from ? parsePatch(command.slice(from, endAt + '*** End Patch'.length)) : { error: 'missing "*** End Patch"' };
            return r2.error ? { kind: 'edit', files: [], malformed: r2.error } : { kind: 'edit', files: r2.files };
        }
        return { kind: 'shell', command };
    }
    return { kind: 'other' };
}
// The gate for Codex calls: the shared rules, plus fail-closed on a patch that could not be read.
export function checkCodex(call, plan, cwd, callId = '') {
    if (plan.active && call.malformed) {
        return { decision: 'deny', plan, reason: `plan-code: could not read this apply_patch (${call.malformed}), so it cannot be checked against the plan. Send a well-formed patch, or ask the user.` };
    }
    const r = check(call, plan, cwd, callId);
    // One patch is one call: when any file in it is denied the whole patch is, so files earlier in it must not be left
    // marked "building". Keep the violation record, restore the node phases.
    if (r.decision === 'deny')
        return { ...r, plan: { ...r.plan, nodes: plan.nodes } };
    return r;
}
// Resolve the files of a call the way the gate does; handy for tests and the viewer.
export const resolveAgainst = (cwd, f) => (path.isAbsolute(f) ? f : path.resolve(cwd || '/', f));
// ---- Codex rollout files (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl) ----
// Codex says the transcript format "isn't a stable interface for hooks and may change". This reader follows the
// format as observed in the open-source Codex (lines of {timestamp, type, payload}); it skips anything it does not
// recognise, so a format change shows an empty or partial chat panel and never breaks the gate.
const INJECTED = /^\s*(<environment_context>|<user_instructions>|<turn_aborted>|# AGENTS\.md instructions|<permissions instructions>|<user_shell_command>)/;
export function messagesFromCodexRollout(text, cutAtStart = false) {
    const lines = text.split('\n');
    if (cutAtStart)
        lines.shift();
    const out = [];
    const attach = (tu) => {
        const last = out[out.length - 1];
        if (last && last.role === 'assistant')
            (last.toolUses ??= []).push(tu);
        else
            out.push({ role: 'assistant', text: '', toolUses: [tu] });
    };
    for (const line of lines) {
        if (!line.includes('"payload"'))
            continue;
        let j;
        try {
            j = JSON.parse(line);
        }
        catch {
            continue;
        }
        const p = j?.payload;
        if (j?.type !== 'response_item' || !p)
            continue;
        if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant') && Array.isArray(p.content)) {
            const t = p.content
                .filter((b) => (b.type === 'input_text' || b.type === 'output_text') && typeof b.text === 'string')
                .map((b) => b.text)
                .join('\n');
            if (!t || (p.role === 'user' && INJECTED.test(t)))
                continue;
            out.push({ role: p.role, text: t, toolUses: [] });
        }
        else if (p.type === 'function_call' && typeof p.name === 'string') {
            let args = {};
            try {
                args = JSON.parse(p.arguments ?? '{}');
            }
            catch {
                /* keep empty */
            }
            const shell = /^(shell|exec_command|container\.exec|local_shell)$/.test(p.name);
            attach({ tool: shell ? 'Bash' : p.name, input: shell ? { command: commandOf(args) } : args });
        }
        else if (p.type === 'local_shell_call') {
            attach({ tool: 'Bash', input: { command: commandOf(p.action ?? {}) } });
        }
        else if (p.type === 'custom_tool_call' && typeof p.name === 'string') {
            attach({ tool: p.name, input: { command: String(p.input ?? '') } });
        }
    }
    return out;
}
