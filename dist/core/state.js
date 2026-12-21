// Plan Code core: the plan rules as plain functions. No engine, no provider, no I/O, so every adapter shares them
// and they can be tested alone. Ported one-to-one from the Plan Gate plugin's bridge.ts.
//
// A plan is { active, manualOff?, goal, nodes, violations, log, qa, run?, lastBatch?, seen?, viewerUrl? }.
// A node is { path, change, phase, intent, risk, ... } and moves proposed -> approved -> building -> done.
import { toPosix } from './paths.js';
export const hashOf = (s) => {
    let h = 5381;
    for (let i = 0; i < s.length; i++)
        h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(16);
};
// One folder per chat: the project plus the session id, so two chats in one project never share a plan.
// The folder keeps the "plan-gate-" prefix because the shared viewer only reads folders named that way.
export const stateDir = (tmp, cwd, sid = '') => `${tmp.replace(/[\\/]+$/, '')}/plan-gate-${hashOf(sid ? toPosix(cwd) + '\0' + sid : toPosix(cwd))}`;
export const emptyPlan = () => ({ active: false, goal: '', nodes: [], violations: [], log: [], qa: [] });
// ---- the registry: every chat writes one small entry, and the single viewer reads them all ----
export const registryDir = (tmp) => `${tmp.replace(/[\\/]+$/, '')}/plan-gate-registry`;
export const ENTRY_MAX_AGE = 60_000; // a chat silent for longer than this is no longer running
export const regEntry = (id, cwd, goal, dir, now, provider) => ({ id, cwd, goal: String(goal).slice(0, 200), dir, seen: now, ...(provider ? { provider } : {}) });
export function parseEntry(text) {
    try {
        const e = JSON.parse(text);
        if (typeof e.id !== 'string' || typeof e.cwd !== 'string' || typeof e.dir !== 'string' || typeof e.seen !== 'number')
            return undefined;
        return { id: e.id, cwd: e.cwd, goal: String(e.goal ?? ''), dir: e.dir, seen: e.seen, ...(typeof e.provider === 'string' ? { provider: e.provider } : {}) };
    }
    catch {
        return undefined;
    }
}
export const isAlive = (e, now) => now - e.seen <= ENTRY_MAX_AGE;
// History: a chat that is no longer running stays listed for a week, read-only. A closed chat writes seen 0 and a
// crashed one just stops updating, so the time of its last real activity (its state file) is passed in too.
export const HISTORY_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
export const isRecent = (e, now, lastActive = 0) => now - Math.max(e.seen, lastActive) <= HISTORY_MAX_AGE;
// 'running' while it keeps writing its entry, 'ended' once silent or closed; undefined when too old to list.
export function chatStatus(e, now, lastActive = 0) {
    if (e.seen > 0 && isAlive(e, now))
        return 'running';
    return isRecent(e, now, lastActive) ? 'ended' : undefined;
}
// A short message the person typed that approves what is waiting: "Approved, go", "approve". Anything longer,
// a question, or a message with a "but" or "wait" in it is just conversation. Messages from the tool never count.
export function isApproval(text) {
    const t = String(text).trim();
    if (!t || t.startsWith('['))
        return false;
    if (/\?/.test(t) || /\b(but|not|don'?t|wait|except|only|unless|never)\b/i.test(t))
        return false;
    if (t.split(/\s+/).length > 6)
        return false;
    return /^approved?\b/i.test(t);
}
// One port, always, so the viewer's link never changes.
export const VIEWER_PORT = 1234;
// Anything the viewer sends is one line of plain text before it can reach the model.
const clip = (s, n = 500) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
export const buildPrompt = (paths) => `[plan-code] Build these approved files now: ${paths.map(p => clip(p, 200)).join(', ')}. Before each edit call plan_note with a one-line why. After each file is written, call plan_changed with one or two plain sentences on what you changed in it. Stay inside the plan; if you need another file, stop and ask. When they are all written, stop and say so.`;
// The files the person has approved and that are not written yet.
export const approvedPaths = (s) => s.nodes.filter(n => n.phase === 'approved' || n.phase === 'building').map(n => n.path);
// The agent finished its turn during a run: the run is over and what it wrote counts as done.
// Only once it has really started editing, so a turn that was already running when Approve was clicked does not end it.
export function finishRun(s) {
    if (s.run !== 'running')
        return s;
    const building = s.nodes.filter(n => n.phase === 'building');
    if (building.length === 0 && s.nodes.some(n => n.phase === 'approved'))
        return s;
    // A later run that was approved while this one was going is still to come, so the build stays on for it.
    const doneBatch = Math.max(0, ...building.map(n => n.batch ?? 0));
    const isLater = (n) => n.phase === 'approved' && n.batch !== undefined && doneBatch > 0 && n.batch > doneBatch;
    return {
        ...s,
        run: s.nodes.some(isLater) ? 'running' : undefined,
        nodes: s.nodes.map((n) => {
            // An approved file of this run that was never started goes back to waiting, so Approve shows again.
            if (n.phase === 'approved')
                return isLater(n) ? n : { ...n, phase: 'proposed', mark: undefined, batch: undefined };
            if (n.phase !== 'building')
                return n;
            if (n.mark !== 'queued')
                return { ...n, phase: 'done' };
            // A file with a queued ask is written, then goes straight back to waiting for that ask to be approved.
            return { ...n, phase: 'proposed', mark: 'again', intent: n.queued || n.intent, queued: undefined, batch: undefined };
        }),
    };
}
// The agent stopped for good with approved files unwritten (it was asked to continue and did not): they go back to
// waiting so Approve shows again, then the run ends the usual way for whatever it did write.
export function abandonRun(s) {
    const back = { ...s, nodes: s.nodes.map((n) => (n.phase === 'approved' ? { ...n, phase: 'proposed', mark: undefined, batch: undefined } : n)) };
    return back.run === 'running' ? finishRun(back) : back;
}
// The agent says it changed a file: that file is done (unless a further ask is queued behind it; finishRun handles that one).
export function markChanged(nodes, matches, summary) {
    return nodes.map(n => {
        if (!matches(n.path))
            return n;
        const finished = (n.phase === 'approved' || n.phase === 'building') && n.mark !== 'queued';
        return { ...n, did: String(summary).slice(0, 600), phase: finished ? 'done' : n.phase };
    });
}
// Each Approve click is a run, and its files carry that run's number. The oldest run still going is the active one;
// a file from a later run waits behind it (the viewer shows that as Queued).
const going = (n) => n.phase === 'approved' || n.phase === 'building';
export function activeBatch(nodes) {
    const b = nodes.filter(n => going(n) && n.batch !== undefined).map(n => n.batch);
    return b.length ? Math.min(...b) : undefined;
}
export function isQueuedRun(nodes, n) {
    const a = activeBatch(nodes);
    return going(n) && n.batch !== undefined && a !== undefined && n.batch > a;
}
// Files being started that have no run number yet get the next one.
function stamp(s, nodes, pick) {
    const batch = (s.lastBatch ?? 0) + 1;
    let used = false;
    const out = nodes.map(n => {
        if (!pick(n) || n.batch !== undefined)
            return n;
        used = true;
        return { ...n, batch };
    });
    return { nodes: out, lastBatch: used ? batch : s.lastBatch };
}
// A new proposal folded into the current round, never wiping it.
//  - Nothing in progress (no plan, or every file done): the proposal replaces the plan, a fresh round.
//  - Otherwise: approved, building and done files stay as they are. New files wait, marked 'new'.
//    A finished file proposed again goes back to waiting, marked 'again'. A file being written keeps going,
//    and the new ask is added to its note. Waiting files the proposal leaves out disappear.
// A gate the person turned off stays off: a proposal is stored for them to look at, never switches enforcement back on.
const key = (p) => p.replace(/^\.\//, '');
export function mergePlan(s, goal, incoming) {
    const fresh = (!s.active && !s.manualOff) || s.nodes.length === 0 || s.nodes.every(n => n.phase === 'done');
    if (fresh)
        return { state: { ...s, active: s.manualOff ? false : true, goal, violations: [], nodes: incoming.map(n => ({ ...n, mark: undefined })) }, notes: [] };
    const inc = new Map(incoming.map(n => [key(n.path), n]));
    const seen = new Set();
    const notes = [];
    const nodes = [];
    for (const n of s.nodes) {
        const k = key(n.path);
        const next = inc.get(k);
        seen.add(k);
        if (n.phase === 'proposed') {
            if (next)
                nodes.push({ ...next, phase: 'proposed', mark: n.mark });
            continue;
        }
        if (!next) {
            nodes.push(n);
            continue;
        }
        if (n.phase === 'done') {
            nodes.push({ ...next, phase: 'proposed', mark: 'again', did: n.did });
            notes.push(`${n.path} was already written; the new change waits for the user's approval.`);
        }
        else {
            // The work in progress keeps its own intent; the new ask waits in `queued`. A second ask replaces the first.
            nodes.push({ ...n, mark: 'queued', queued: clip(next.intent, 600) });
            notes.push(`${n.path} is already approved, so it keeps going as planned; the new ask is queued and comes back for approval once this pass is written.`);
        }
    }
    for (const n of incoming) {
        if (!seen.has(key(n.path)))
            nodes.push({ ...n, phase: 'proposed', mark: 'new' });
    }
    return { state: { ...s, violations: [], nodes }, notes };
}
// Plan mode switched off: what was still waiting for approval is stale, so it goes. Files already approved, being
// written or written stay as they are (history). With nothing left, the goal goes too, so the page starts clean.
export function dropWaiting(s) {
    const nodes = s.nodes.filter(n => n.phase !== 'proposed');
    if (nodes.length === s.nodes.length && s.violations.length === 0)
        return s;
    return { ...s, nodes, violations: [], goal: nodes.length ? s.goal : '' };
}
// ---- the chat, as the viewer shows it ----
const baseName = (p) => String(p ?? '').split('/').pop() ?? '';
const OWN = /^mcp__(?:plugin_plan-code_plan-code|plan-code|plan-gate)__/;
function toolLine(t) {
    const name = t.tool ?? '';
    const input = t.input ?? {};
    const file = baseName(input.file_path ?? input.notebook_path ?? input.path);
    if (name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit')
        return { verb: 'edit', text: file };
    if (name === 'Write')
        return { verb: 'write', text: file };
    if (name === 'Read')
        return { verb: 'read', text: file };
    if (name === 'Bash')
        return { verb: 'run', text: clip(input.command, 80) };
    if (OWN.test(name))
        return { verb: 'plan', text: name.replace(OWN, '') };
    // Any other tool: a readable name, so mcp__Claude_Browser__computer shows as "Claude Browser: computer".
    return name ? { verb: 'other', text: name.replace(/^mcp__/, '').replace(/__/g, ': ').replace(/_/g, ' ') } : undefined;
}
// Raw messages ({ role, text?, toolUses? }) in, at most `max` short lines out: text (trimmed) and one line per tool use.
// A message that starts with "<" is the engine's own bookkeeping, not conversation, and is skipped.
export function chatLines(messages, max = 120) {
    const out = [];
    for (const m of messages) {
        const text = String(m.text ?? '').trim();
        if (text && !text.startsWith('<'))
            out.push({ role: m.role === 'user' ? 'user' : 'claude', text: text.length > 1500 ? text.slice(0, 1500) + '…' : text });
        for (const t of m.toolUses ?? []) {
            const line = toolLine(t);
            if (line)
                out.push({ role: 'tool', verb: line.verb, text: line.text });
        }
    }
    return out.slice(-max);
}
export function parseActions(text) {
    const out = [];
    for (const line of text.split('\n')) {
        if (!line.trim())
            continue;
        try {
            const a = JSON.parse(line);
            if (typeof a.type === 'string')
                out.push(a);
        }
        catch {
            // a half-written last line: it is read again on the next tick
        }
    }
    return out.sort((x, y) => (x.at ?? 0) - (y.at ?? 0));
}
// One click from the viewer, applied to the plan. Pure: the caller writes the state and delivers the prompt.
// Returns { state, prompt? }.
export function applyAction(s, a) {
    switch (a.type) {
        case 'remove':
            return { state: { ...s, nodes: s.nodes.filter(n => n.path !== a.path) } };
        case 'done':
            return { state: { ...s, nodes: s.nodes.map(n => (n.path === a.path && (n.phase === 'building' || n.phase === 'approved') ? { ...n, phase: 'done' } : n)) } };
        case 'addViolation': {
            const v = s.violations.find(x => x.id === a.id);
            if (!v)
                return { state: s };
            return {
                state: {
                    ...s,
                    violations: s.violations.filter(x => x.id !== a.id),
                    nodes: [...s.nodes, { path: v.path, change: 'modify', phase: 'approved', intent: 'Added by you after the agent asked.', risk: 'medium' }],
                },
            };
        }
        case 'rejectViolation':
            return { state: { ...s, violations: s.violations.filter(x => x.id !== a.id) } };
        case 'gate':
            return { state: a.active ? { ...s, active: true, manualOff: false } : { ...dropWaiting(s), active: false, manualOff: true } };
        case 'clearPlan':
            // The person empties a chat's plan from the list. Plan mode is left as it is.
            return { state: { ...s, nodes: [], violations: [], goal: '', run: undefined } };
        case 'build': {
            const paths = (a.paths ?? []).filter(p => s.nodes.some(n => n.path === p && (n.phase === 'approved' || n.phase === 'building')));
            if (paths.length === 0)
                return { state: s };
            const st = stamp(s, s.nodes, n => paths.includes(n.path));
            return { state: { ...s, nodes: st.nodes, lastBatch: st.lastBatch, run: 'running' }, prompt: buildPrompt(paths) };
        }
        case 'pause':
            if (s.run !== 'running')
                return { state: s };
            return { state: { ...s, run: 'paused' }, prompt: '[plan-code] Paused by the user. Stop editing now and wait; do not try to work around the pause.' };
        case 'resume': {
            if (s.run !== 'paused')
                return { state: s };
            const left = approvedPaths(s);
            if (left.length === 0)
                return { state: { ...s, run: undefined } };
            return { state: { ...s, run: 'running' }, prompt: buildPrompt(left) };
        }
        case 'stop':
            if (!s.run)
                return { state: s };
            return {
                state: { ...s, run: undefined, nodes: s.nodes.map(n => (n.phase === 'building' ? { ...n, phase: 'approved' } : n)) },
                prompt: '[plan-code] Stopped by the user. Do not edit any more files; wait for the next instruction.',
            };
        case 'unapproveAll':
            return { state: { ...s, nodes: s.nodes.map(n => (n.phase === 'approved' ? { ...n, phase: 'proposed', batch: undefined } : n)) } };
        case 'commit': {
            const paths = s.nodes.filter(n => n.phase === 'done' && (a.paths ?? []).includes(n.path)).map(n => n.path);
            if (paths.length === 0)
                return { state: s };
            return { state: s, prompt: `[plan-code] Commit only these finished files: ${paths.map(p => clip(p, 200)).join(', ')}. Stage just those paths, write a one-line message that says why, and do not push.` };
        }
        case 'say': {
            // What the person typed in the viewer's chat reaches the agent as an ordinary message, line breaks kept
            // (trailing spaces, odd control characters and runs of blank lines tidied).
            const text = String(a.text ?? '')
                .replace(/\r/g, '')
                .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
                .split('\n')
                .map(l => l.replace(/\s+$/, ''))
                .join('\n')
                .replace(/\n{3,}/g, '\n\n')
                .trim()
                .slice(0, 2000);
            if (!text)
                return { state: s };
            return { state: s, prompt: text };
        }
        case 'approveBuild': {
            // One click: approve the chosen files and start on exactly them. With no list, every waiting file.
            // A file that is not chosen stays waiting.
            const chosen = a.paths && a.paths.length > 0 ? new Set(a.paths) : undefined;
            const wanted = (n) => !chosen || chosen.has(n.path);
            const approved = s.nodes.map((n) => (n.phase === 'proposed' && wanted(n) ? { ...n, phase: 'approved', mark: undefined } : n));
            const paths = approved.filter(n => going(n) && wanted(n)).map(n => n.path);
            if (paths.length === 0)
                return { state: s };
            // Everything started by this click is one run, with the next run number.
            const st = stamp(s, approved, n => going(n) && wanted(n));
            return { state: { ...s, nodes: st.nodes, lastBatch: st.lastBatch, run: 'running' }, prompt: buildPrompt(paths) };
        }
        case 'ask': {
            const text = clip(a.text);
            if (!text)
                return { state: s };
            const where = a.path ? ` about ${clip(a.path, 200)}` : '';
            return {
                state: { ...s, qa: [...s.qa, { role: 'user', text }].slice(-100) },
                prompt: `[plan-code] Question from the Plan Code viewer${where}: ${text} Answer briefly in chat and also post the same answer to the viewer with plan_reply.`,
            };
        }
        default:
            return { state: s };
    }
}
// ---- files that match a plan node ----
// Plan paths come from the agent: a backslash there is a Windows separator, never a filename character.
const norm = (p) => toPosix(p.replace(/\\/g, '/')).replace(/^\.\//, '');
export const sameFile = (node, file) => {
    const f = toPosix(file);
    const n = norm(node);
    return f === n || f.endsWith('/' + n);
};
// Several nodes can match one file (duplicates): an approved one wins over a proposed one.
export const findNode = (s, file) => {
    const hits = s.nodes.filter(n => sameFile(n.path, file));
    return hits.find(n => n.phase === 'approved' || n.phase === 'building') ?? hits[0];
};
