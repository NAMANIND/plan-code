#!/usr/bin/env node
// Plan Code MCP server: a local stdio server, no dependencies. It gives the agent its plan tools and keeps the shared
// viewer running. It also holds the approval loop: propose_plan waits for the person's click, so the agent carries on
// in the same turn instead of stopping.
//
// Tools: propose_plan, wait_for_approval, plan_note, plan_changed, plan_reply, plancode.
// The hook script (bin/hook.ts) is the gate; this server is the conversation with the viewer.
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { VIEWER_PORT, approvedPaths, finishRun, markChanged, mergePlan, sameFile, dropWaiting } from '../core/state.js';
import { maxRisk, riskFloor, similarFiles, symbolsIn, repoFiles, definedAt } from '../core/hints.js';
import { viewerBuild } from '../core/build.js';
import { applyPending, chatPaths, gateOffEverywhere, drainInbox, initChat, inboxSize, loadPlan, mirrorChat, readMeta, readPid, updatePlan, writeEntry } from '../core/store.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const VIEWER = path.join(here, '..', 'viewer', 'server.js');
const WAIT_MS = Number(process.env.PLAN_CODE_WAIT_MS) || 90_000;
const GUIDE = 'Plan gate: when the user runs /plancode or asks to plan, do NOT edit files first. Call propose_plan with every file you intend to create, modify or delete (path, change, intent = why this file and why here, risk, reuse = closest existing code and why you are not reusing it, signatures = public contracts, dependsOn = paths of other files in this plan that must be written before this one, if any). The user reviews and approves nodes in the viewer; propose_plan waits for their answer and tells you which files are approved. If it says "still waiting", call wait_for_approval again; do not edit and do not stop. Revise with propose_plan again if they push back. While a plan is active you may only Edit/Write approved files; before editing one, call plan_note with a one-line why. A denied edit means you must ask the user, not work around it. When a message starts with [plan-code] Question, answer briefly in chat and also call plan_reply with the same answer. After you finish writing a file, call plan_changed with one or two plain sentences on what you changed in it.';
const nodeSchema = {
    type: 'object',
    required: ['path', 'change', 'intent', 'risk'],
    properties: {
        path: { type: 'string' },
        change: { enum: ['new', 'modify', 'delete'] },
        intent: { type: 'string' },
        risk: { enum: ['low', 'medium', 'high'] },
        reuse: { type: 'string' },
        signatures: { type: 'string' },
        dependsOn: { type: 'array', items: { type: 'string' } },
    },
};
const TOOLS = [
    {
        name: 'propose_plan',
        description: GUIDE + ' Show the user the planned file tree for review before any edit. Each node: path, change(new|modify|delete), intent, risk(low|medium|high), optional reuse, signatures and dependsOn (paths of files in this plan to write first).',
        inputSchema: { type: 'object', required: ['goal', 'nodes'], properties: { goal: { type: 'string' }, nodes: { type: 'array', items: nodeSchema } } },
    },
    {
        name: 'wait_for_approval',
        description: 'Keep waiting for the user to approve the plan in the viewer. Call it again whenever propose_plan or this tool says "still waiting". Returns when they approve, say something in the viewer, or the gate is turned off.',
        inputSchema: { type: 'object', properties: {} },
    },
    {
        name: 'plan_note',
        description: 'While a plan is active, before editing an approved file, record a one-line why the user sees live.',
        inputSchema: { type: 'object', required: ['path', 'why'], properties: { path: { type: 'string' }, why: { type: 'string' } } },
    },
    {
        name: 'plan_changed',
        description: 'After you finish writing a file, say in one or two plain sentences what you changed in it. The user reads it in the viewer.',
        inputSchema: { type: 'object', required: ['path', 'summary'], properties: { path: { type: 'string' }, summary: { type: 'string' } } },
    },
    {
        name: 'plan_reply',
        description: 'Post a short answer to a question the user asked in the Plan Code viewer. Also answer in chat.',
        inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
    },
    {
        name: 'plancode',
        description: 'Turn the plan gate on or off for this chat, ask whether it is on, or quit: gate off in every chat and the viewer stopped. Used by the /plancode command.',
        inputSchema: { type: 'object', properties: { action: { enum: ['on', 'off', 'status', 'quit'] } } },
    },
];
const clip = (s, n) => String(s ?? '').slice(0, n);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// ---- which chat is calling ----
// The hook script writes a file named after the host process, and passes the chat id in each call too. Either one
// is enough; with neither, one chat per project folder.
let me = null;
let loops = false;
function adopt(id, cwd) {
    if (me && id && me.raw === id)
        return me;
    me = chatPaths(cwd, id);
    initChat(me);
    if (!loops) {
        loops = true;
        startLoops();
    }
    return me;
}
function lookup() {
    const p = readPid(process.ppid);
    if (p)
        adopt(p.id, p.cwd);
}
function chatFor(args) {
    const cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    if (args && typeof args._sid === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(args._sid))
        return adopt(args._sid, cwd);
    if (!me)
        lookup();
    return me || adopt('', cwd);
}
// ---- the shared viewer ----
let viewerChild = null;
let viewerTried = 0;
// null = no viewer answering; otherwise the build it reports ('' for an older viewer that reports none).
const ping = () => new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: VIEWER_PORT, path: '/ping', timeout: 1500 }, res => {
        let body = '';
        res.on('data', d => (body += d));
        res.on('end', () => {
            try {
                const j = JSON.parse(body);
                resolve(j.app === 'plan-gate-viewer' ? String(j.build ?? '') : null);
            }
            catch {
                resolve(null);
            }
        });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
        req.destroy();
        resolve(null);
    });
});
const askShutdown = () => new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port: VIEWER_PORT, path: '/shutdown', method: 'POST', headers: { 'x-plan-code': 'shutdown' }, timeout: 1500 }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode === 200));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
        req.destroy();
        resolve(false);
    });
    req.end();
});
async function ensureViewer(chat) {
    if (!chat || process.env.PLAN_CODE_NO_VIEWER)
        return; // the tests run without a viewer
    const link = `http://localhost:${VIEWER_PORT}/?s=${chat.id}`;
    // A viewer from an older version of the plugin is asked to step aside, then replaced by the current one.
    let running = await ping();
    if (running !== null && running !== viewerBuild(path.dirname(VIEWER))) {
        if (await askShutdown())
            for (let i = 0; i < 25 && (await ping()) !== null; i++)
                await sleep(120);
        running = await ping();
    }
    if (running === null) {
        if (Date.now() - viewerTried < 15000)
            return;
        viewerTried = Date.now();
        try {
            viewerChild = spawn('node', [VIEWER, '--registry', chat.reg, '--port', String(VIEWER_PORT)], { cwd: chat.cwd, stdio: 'ignore' });
            viewerChild.on('error', () => { });
        }
        catch {
            return;
        }
        for (let i = 0; i < 25 && (await ping()) === null; i++)
            await sleep(120);
    }
    if (loadPlan(chat.dir).viewerUrl !== link)
        await updatePlan(chat, s => ({ ...s, viewerUrl: link }));
}
function stopViewer() {
    try {
        viewerChild?.kill();
    }
    catch {
        /* already gone */
    }
}
// ---- background work, once the chat is known ----
function startLoops() {
    setInterval(() => me && void applyPending(me).catch(() => { }), 500);
    setInterval(() => {
        if (!me)
            return;
        const m = readMeta(me.dir);
        mirrorChat(me, m.transcript, m.working, m.since);
    }, 1000);
    setInterval(() => {
        if (!me)
            return;
        writeEntry(me, loadPlan(me.dir).goal);
        if (loadPlan(me.dir).active)
            void ensureViewer(me);
    }, 5000);
}
setInterval(() => {
    if (!me)
        lookup();
}, 1000);
// ---- waiting for the person ----
// Returns once something needs the agent's attention, or after `ms`.
async function waitForDecision(chat, ms) {
    const end = Date.now() + ms;
    for (;;) {
        await applyPending(chat);
        const s = loadPlan(chat.dir);
        if (!s.active || s.manualOff)
            return { kind: 'gate-off', plan: s };
        if (inboxSize(chat) > 0)
            return { kind: 'said', prompts: await drainInbox(chat), plan: loadPlan(chat.dir) };
        const waiting = s.nodes.some(n => n.phase === 'proposed');
        if (!waiting && approvedPaths(s).length === 0)
            return { kind: 'nothing', plan: s };
        if (Date.now() >= end)
            return { kind: 'timeout', plan: s };
        await sleep(300);
    }
}
function describe(d) {
    const files = approvedPaths(d.plan);
    const todo = d.plan.nodes.filter(n => n.phase === 'proposed').map(n => n.path);
    switch (d.kind) {
        case 'gate-off':
            return 'The gate is OFF (the user turned it off), so nothing is blocked and no approval is needed. Carry on with the work.';
        case 'said':
            return `The user answered in the viewer.${files.length ? ` Approved files: ${files.join(', ')}.` : ''}${todo.length ? ` Still waiting for approval: ${todo.join(', ')}.` : ''}\n${d.prompts.join('\n')}`;
        case 'nothing':
            return 'Nothing is waiting for approval.';
        default:
            return `Still waiting for the user to approve${todo.length ? `: ${todo.join(', ')}` : ''}. Call wait_for_approval again. Do not edit any file and do not stop.`;
    }
}
// ---- the tools ----
async function proposePlan(args) {
    const chat = chatFor(args);
    const goal = clip(args.goal, 300);
    const raw = Array.isArray(args.nodes) ? args.nodes.slice(0, 80) : [];
    if (!goal || raw.length === 0)
        throw new Error('propose_plan needs a goal and at least one node');
    // Plan mode off (the user switched it off): nothing is enforced, so nothing is stored or shown for approval.
    if (loadPlan(chat.dir).manualOff)
        return 'The gate is OFF (the user turned plan mode off), so nothing is blocked, no plan was stored and no approval is needed. Carry on with the work; do not turn it back on.';
    // The tool checks the plan: path rules can only raise a risk, and the repo is searched for duplicates.
    const files = repoFiles(chat.cwd);
    let searches = 0;
    const nodes = [];
    for (const n of raw) {
        if (!n || typeof n.path !== 'string' || !n.path.trim())
            continue;
        const change = ['new', 'modify', 'delete'].includes(n.change) ? n.change : 'modify';
        const given = ['low', 'medium', 'high'].includes(n.risk) ? n.risk : 'medium';
        const floor = riskFloor(n.path, change);
        const risk = maxRisk(given, floor.risk);
        const hints = (change === 'new' ? similarFiles(n.path, files) : []).map(f => `Similar file already exists: ${f}`);
        for (const sym of symbolsIn(n.signatures ?? '')) {
            if (searches++ >= 12)
                break;
            const at = definedAt(chat.cwd, sym);
            if (at && !sameFile(n.path, at.split(':')[0] ?? ''))
                hints.push(`"${sym}" is already declared at ${at}`);
        }
        const reasons = floor.why.join(', ');
        const riskNote = risk !== given ? `Raised from ${given}: ${reasons}` : reasons || undefined;
        const dependsOn = Array.isArray(n.dependsOn) ? n.dependsOn.filter((d) => typeof d === 'string' && !!d.trim()).map((d) => d.slice(0, 300)).slice(0, 12) : undefined;
        nodes.push({
            path: clip(n.path, 400),
            change,
            intent: clip(n.intent, 1200),
            risk,
            reuse: n.reuse ? clip(n.reuse, 800) : undefined,
            signatures: n.signatures ? clip(n.signatures, 1500) : undefined,
            riskNote,
            hints,
            dependsOn: dependsOn?.length ? dependsOn : undefined,
            phase: 'proposed',
            _given: given,
        });
    }
    const notes = [
        ...nodes.filter(n => n.risk !== n._given).map(n => `Risk on ${n.path} was raised to ${n.risk}: ${n.riskNote}`),
        ...nodes.flatMap(n => (n.hints ?? []).map(h => `${n.path}: ${h}`)),
    ];
    for (const n of nodes)
        delete n._given;
    // Merged against the newest state in one step, so an approval clicked during the scan above is never lost.
    let merged = [];
    await updatePlan(chat, s => {
        const m = mergePlan(s, goal, nodes);
        merged = m.notes;
        return m.state;
    });
    await ensureViewer(chat);
    const checks = notes.length ? ` Plugin checks, revise the plan if a duplicate is real: ${notes.join(' | ')}.` : '';
    const kept = merged.length ? ` Merged into the current round, nothing approved was removed: ${merged.join(' ')}` : '';
    const link = loadPlan(chat.dir).viewerUrl;
    if (loadPlan(chat.dir).manualOff) {
        return `Plan shown to the user, but the gate is OFF (they turned it off), so nothing is blocked and no approval is needed. Carry on with the work; do not turn the gate back on.${kept}${checks}`;
    }
    const d = await waitForDecision(chat, WAIT_MS);
    return `Plan shown to the user${link ? ` at ${link}` : ''}. ${describe(d)}${kept}${checks}`;
}
async function waitForApproval(args) {
    const chat = chatFor(args);
    await ensureViewer(chat);
    return describe(await waitForDecision(chat, WAIT_MS));
}
async function planNote(args) {
    const chat = chatFor(args);
    const path_ = clip(args.path, 400);
    const why = clip(args.why, 600);
    await updatePlan(chat, s => ({
        ...s,
        nodes: s.nodes.map(n => (sameFile(n.path, path_) ? { ...n, why } : n)),
        log: [...s.log, { path: path_, why }].slice(-200),
    }));
    return 'noted';
}
async function planChanged(args) {
    const chat = chatFor(args);
    const p = clip(args.path, 400);
    // When that was the last approved file, the run is over now: clear it here instead of waiting for the agent to stop.
    const s = await updatePlan(chat, cur => {
        const next = { ...cur, nodes: markChanged(cur.nodes, x => sameFile(x, p), clip(args.summary, 600)) };
        return approvedPaths(next).length === 0 ? finishRun(next) : next;
    });
    const left = approvedPaths(s);
    const todo = s.nodes.filter(n => n.phase === 'proposed').map(n => n.path);
    if (left.length)
        return `noted. Approved files still to write: ${left.join(', ')}.`;
    if (todo.length && s.active && !s.manualOff)
        return `noted. Everything approved is written. Still waiting for the user's approval of: ${todo.join(', ')}. Call wait_for_approval; do not stop.`;
    return 'noted';
}
async function planReply(args) {
    const chat = chatFor(args);
    await updatePlan(chat, s => ({ ...s, qa: [...s.qa, { role: 'claude', text: clip(args.text, 2000) }].slice(-100) }));
    return 'posted to the viewer';
}
const quitViewer = () => new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port: VIEWER_PORT, path: '/quit', method: 'POST', headers: { 'x-plan-code': 'quit' }, timeout: 1500 }, res => {
        res.resume();
        res.on('end', () => resolve(true));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
        req.destroy();
        resolve(false);
    });
    req.end();
});
async function plancode(args) {
    const chat = chatFor(args);
    if (args.action === 'quit') {
        const n = gateOffEverywhere(chat.reg);
        await updatePlan(chat, s => ({ ...dropWaiting(s), active: false, manualOff: true }));
        const stopped = await quitViewer();
        return `Plan Code quit. Gate off in ${n} chat${n === 1 ? '' : 's'}; viewer ${stopped ? `stopped (port ${VIEWER_PORT} is free)` : 'was not running'}. /plancode turns it on again.`;
    }
    const action = args.action === 'on' || args.action === 'off' ? args.action : 'status';
    if (action !== 'status')
        await updatePlan(chat, s => (action === 'off' ? { ...dropWaiting(s), active: false, manualOff: true } : { ...s, active: true, manualOff: false }));
    const s = loadPlan(chat.dir);
    if (action === 'on')
        await ensureViewer(chat);
    const link = loadPlan(chat.dir).viewerUrl || `http://localhost:${VIEWER_PORT}/?s=${chat.id}`;
    const elicit = ` Elicitation (native approval cards): ${clientElicits ? 'supported' : 'not supported'} by this client.`;
    if (!s.active)
        return 'Plan gate is off.' + elicit;
    return `Plan gate is on. Edits are blocked until the user approves files. Viewer: ${link}` + elicit;
}
const HANDLERS = { propose_plan: proposePlan, wait_for_approval: waitForApproval, plan_note: planNote, plan_changed: planChanged, plan_reply: planReply, plancode };
// The server's own description for the host. `icons` is how a host learns the logo (assets/logo.svg, built in as a data
// URI so it works offline); a host that does not show server icons just ignores the extra fields.
const LOGO_B64 = 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjAgMTIwIiB3aWR0aD0iMTIwIiBoZWlnaHQ9IjEyMCI+PHJlY3Qgd2lkdGg9IjEyMCIgaGVpZ2h0PSIxMjAiIHJ4PSIyNiIgZmlsbD0iI0MxNUYzQyIvPjxjaXJjbGUgY3g9IjYwIiBjeT0iMzQiIHI9IjkiIGZpbGw9IiNGQUY5RjUiLz48cGF0aCBkPSJNNjAgNDNWNTZNNjAgNTZIMzRWNzBNNjAgNTZIODZWNzAiIHN0cm9rZT0iI0ZBRjlGNSIgc3Ryb2tlLXdpZHRoPSI1IiBmaWxsPSJub25lIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48Y2lyY2xlIGN4PSIzNCIgY3k9IjgyIiByPSIxMCIgZmlsbD0iI0ZBRjlGNSIvPjxjaXJjbGUgY3g9Ijg2IiBjeT0iODIiIHI9IjEyIiBmaWxsPSIjMkIyOTI2Ii8+PHBhdGggZD0iTTgwIDgybDQgNCA4LTkiIHN0cm9rZT0iI0ZBRjlGNSIgc3Ryb2tlLXdpZHRoPSIzLjUiIGZpbGw9Im5vbmUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjwvc3ZnPgo=';
const SERVER_INFO = {
    name: 'plan-code',
    title: 'Plan Code',
    version: '0.1.0',
    websiteUrl: 'https://github.com/NAMANIND/plan-code',
    icons: [{ src: `data:image/svg+xml;base64,${LOGO_B64}`, mimeType: 'image/svg+xml', sizes: ['any'] }],
};
// ---- JSON-RPC over stdio, one message per line ----
let clientElicits = false; // whether the host can show a native form for a server's question (MCP elicitation)
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
async function handle(msg) {
    const { id, method, params } = msg;
    if (id === undefined)
        return; // a notification, such as notifications/initialized
    try {
        if (method === 'initialize') {
            clientElicits = !!params?.capabilities?.elicitation;
            return send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: SERVER_INFO } });
        }
        if (method === 'ping')
            return send({ jsonrpc: '2.0', id, result: {} });
        if (method === 'tools/list')
            return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        if (method === 'tools/call') {
            const fn = HANDLERS[params?.name];
            if (!fn)
                return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${params?.name}` } });
            try {
                const text = await fn(params.arguments ?? {});
                return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
            }
            catch (e) {
                return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(e?.message ?? e) }] } });
            }
        }
        return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `no such method ${method}` } });
    }
    catch (e) {
        send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message ?? e) } });
    }
}
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
    if (!line.trim())
        return;
    try {
        void handle(JSON.parse(line));
    }
    catch {
        /* not JSON: ignore */
    }
});
rl.on('close', () => {
    if (me) {
        const m = readMeta(me.dir);
        mirrorChat(me, m.transcript, false, 0); // one last save of the conversation, with no "working" left on
        writeEntry(me, loadPlan(me.dir).goal, 0); // the host closed us: this chat has ended
    }
    stopViewer();
    process.exit(0);
});
process.on('SIGTERM', () => {
    stopViewer();
    process.exit(0);
});
process.on('exit', stopViewer);
// A stray error must not take the server (and the agent's tools) down.
process.on('uncaughtException', () => { });
process.on('unhandledRejection', () => { });
