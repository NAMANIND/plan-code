// Plan Code adapter for Gemini CLI. Everything specific to Gemini lives here; hook.ts only dispatches to runGemini().
//
// Gemini events used (hooks.<Event> in .gemini/settings.json):
//   BeforeTool    the gate: write_file / replace / run_shell_command checked by core/gate.ts
//   BeforeAgent   typed "Approved, go" approves what is waiting; viewer messages ride in as additionalContext
//   AfterAgent    keep going while approved files are unwritten (decision "deny" = retry with `reason` as a new prompt)
//   SessionStart / SessionEnd   the chat's line in the registry
// Output rules from the Gemini docs: exit 0 + JSON on stdout; stdout must be JSON only; { decision: 'deny', reason } blocks a
// tool; exit 2 + stderr also blocks. A malformed payload FAILS CLOSED (exit 2). Other internal errors let the call through,
// as in the Claude adapter, so a bug in the store never locks the person out.
// Transcript: Gemini documents transcript_path only as "Absolute path to session transcript JSON" with no format, so no
// reader is shipped: the viewer's chat panel stays empty for Gemini chats (the plan, gate and approval all still work).
import { spawnSync } from 'node:child_process';
import { abandonRun, applyAction, approvedPaths, finishRun, isApproval } from '../core/state.js';
import { check } from '../core/gate.js';
import { applyPending, chatPaths, drainInbox, initChat, loadPlan, pushInbox, readMeta, updatePlan, writeEntry, writeMeta, writePid } from '../core/store.js';
// MCP tools are named mcp_{server}_{tool}; ours are the plan-code server's.
export const GEMINI_OWN = /^mcp_(?:plan-code|plan_code)_/;
// Gemini's tool call -> the shape the gate uses. Tools in the docs' "Tool argument keys" table:
// write_file{file_path,content}, replace{file_path,old_string,new_string}, run_shell_command{command}.
export function geminiCall(tool, input = {}) {
    if (tool === 'write_file' || tool === 'replace')
        return { kind: 'edit', files: [String(input.file_path ?? '')].filter(Boolean), tool };
    if (tool === 'run_shell_command')
        return { kind: 'shell', command: String(input.command ?? ''), tool };
    return { kind: 'other', tool };
}
export const allow = (extra = {}) => ({ decision: 'allow', ...extra });
export const deny = (reason) => ({ decision: 'deny', reason });
// Pure core of BeforeTool: payload + plan in, Gemini's answer + next plan out. A payload without a string tool_name is malformed.
export function geminiBeforeTool(input, plan, cwd) {
    if (!input || typeof input !== 'object' || typeof input.tool_name !== 'string' || !input.tool_name || (input.tool_input != null && typeof input.tool_input !== 'object')) {
        return { out: deny('plan-code: malformed BeforeTool payload, refusing to run the tool (fail closed).'), plan };
    }
    const call = geminiCall(input.tool_name, input.tool_input ?? {});
    if (call.kind === 'other')
        return { out: allow(), plan };
    if (call.kind === 'edit' && !call.files?.length)
        return { out: deny('plan-code: write call without a file_path, refusing (fail closed).'), plan };
    const r = check(call, plan, cwd, '');
    return { out: r.decision === 'deny' ? deny(r.reason ?? 'plan-code: denied') : allow(), plan: r.plan };
}
const parentOf = (pid) => {
    const r = spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' });
    const n = parseInt(String(r.stdout).trim(), 10);
    return Number.isFinite(n) && n > 1 ? n : 0;
};
const out = (o) => void process.stdout.write(JSON.stringify(o) + '\n');
export async function runGemini(raw) {
    let input;
    try {
        input = JSON.parse(raw);
        if (!input || typeof input !== 'object' || Array.isArray(input))
            throw new Error('not an object');
    }
    catch {
        process.stderr.write('plan-code: malformed hook payload, blocking (fail closed).\n');
        process.exitCode = 2;
        return;
    }
    process.env.PLAN_CODE_PROVIDER ||= 'gemini'; // chatPaths reads the provider id from here
    const ev = String(input.hook_event_name ?? '');
    try {
        const cwd = process.env.GEMINI_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
        const sid = input.session_id || process.env.GEMINI_SESSION_ID;
        const chat = chatPaths(cwd, sid);
        initChat(chat);
        const meta = readMeta(chat.dir);
        const remember = (extra) => writeMeta(chat, { ...meta, ...extra });
        const tagPids = () => {
            for (const pid of [process.ppid, parentOf(process.ppid)])
                if (pid)
                    writePid(pid, { id: chat.raw, cwd });
        };
        if (ev === 'SessionStart') {
            remember({ working: false, since: 0 });
            tagPids();
            return out({});
        }
        if (ev === 'SessionEnd') {
            remember({ working: false, since: 0 });
            writeEntry(chat, loadPlan(chat.dir).goal, 0);
            return out({});
        }
        if (ev === 'BeforeAgent') {
            remember({ working: true, since: Date.now() });
            tagPids();
            await applyPending(chat);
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
            return out(said.length ? { hookSpecificOutput: { hookEventName: 'BeforeAgent', additionalContext: said.join('\n') } } : {});
        }
        if (ev === 'BeforeTool') {
            await applyPending(chat);
            const tool = typeof input.tool_name === 'string' ? input.tool_name : '';
            if (GEMINI_OWN.test(tool)) {
                // Our own tools always pass, and learn which chat is calling (hookSpecificOutput.tool_input merges into the arguments).
                return out(allow({ hookSpecificOutput: { hookEventName: 'BeforeTool', tool_input: { _sid: chat.raw } } }));
            }
            let res;
            await updatePlan(chat, cur => {
                res = geminiBeforeTool(input, cur, cwd);
                return res.plan;
            });
            return out(res?.out ?? allow());
        }
        if (ev === 'AfterAgent') {
            await applyPending(chat);
            const said = await drainInbox(chat);
            if (said.length)
                return out(deny(said.join('\n')));
            const s = loadPlan(chat.dir);
            const left = approvedPaths(s);
            if (s.active && !s.manualOff && s.run === 'running' && left.length && !input.stop_hook_active) {
                return out(deny(`[plan-code] These approved files are not written yet: ${left.join(', ')}. Write them now (plan_note before each, plan_changed after), or tell the user why you cannot.`));
            }
            remember({ working: false, since: 0 });
            await updatePlan(chat, (cur) => (cur.run !== 'running' ? cur : left.length && input.stop_hook_active ? abandonRun(cur) : finishRun(cur)));
            return out({});
        }
        out({});
    }
    catch {
        // internal failure: let the call through (BeforeTool wants an explicit allow)
        out(ev === 'BeforeTool' ? allow() : {});
    }
}
