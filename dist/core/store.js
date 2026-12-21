// Plan Code store: the files one chat shares with the viewer and between its own processes.
// Same layout as the Plan Gate plugin, so the same viewer reads it:
//   <state dir>/plan.json      the plan (written here, read by the viewer)
//   <state dir>/actions.jsonl  the viewer's clicks, one JSON action per line (written by the viewer)
//   <state dir>/chat.json      the conversation, mirrored for the viewer's chat panel
//   <state dir>/baseline/      before-copies of files (written by the viewer)
//   <state dir>/inbox.jsonl    messages for the agent that came from the viewer, delivered by the next hook or wait
//   <state dir>/meta.json      this chat's id, folder and transcript file
//   <registry>/<id>.json       this chat's line in the registry the one viewer lists chats from
// The hook script and the MCP server are separate processes, so every read-change-write goes through a lock.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emptyPlan, applyAction, parseActions, regEntry, registryDir, stateDir, hashOf, chatLines } from './state.js';
import { messagesFromTranscript } from './transcript.js';
import { messagesFromCodexRollout } from '../adapters/codex.js';
import { toPosix } from './paths.js';
import { cleanProvider } from './providers.js';
export const tmpRoot = () => process.env.PLAN_CODE_TMP || (process.platform === 'win32' ? os.tmpdir() : '/tmp');
// Where one chat keeps its files. No session id (a host that does not give one): one chat per project folder.
// `raw` is the host's own session id. The chat id is "pc-" plus it, so Plan Code never shares a state folder or a
// registry line with the Plan Gate plugin, even when both are loaded in the same session.
export function chatPaths(cwd, sid) {
    cwd = toPosix(cwd);
    const raw = sid || hashOf(cwd);
    const id = `pc-${raw}`;
    const tmp = tmpRoot();
    return { id, raw, cwd, dir: stateDir(tmp, cwd, id), reg: registryDir(tmp), provider: cleanProvider(process.env.PLAN_CODE_PROVIDER) };
}
const readText = (f) => {
    try {
        return fs.readFileSync(f, 'utf8');
    }
    catch {
        return '';
    }
};
function writeAtomic(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
}
// A lock around read-change-write, shared by every process of the chat. A lock older than 5 s is a dead process's.
export async function withLock(dir, fn) {
    const lock = path.join(dir, '.lock');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const start = Date.now();
    for (;;) {
        try {
            fs.mkdirSync(lock);
            break;
        }
        catch {
            try {
                if (Date.now() - fs.statSync(lock).mtimeMs > 5000)
                    fs.rmdirSync(lock);
            }
            catch {
                /* someone else took it */
            }
            if (Date.now() - start > 8000)
                break; // give up waiting and go ahead: a stuck lock must never freeze the agent
            await new Promise(r => setTimeout(r, 25));
        }
    }
    try {
        return await fn();
    }
    finally {
        try {
            fs.rmdirSync(lock);
        }
        catch {
            /* already gone */
        }
    }
}
export function loadPlan(dir) {
    try {
        return { ...emptyPlan(), ...JSON.parse(readText(path.join(dir, 'plan.json'))) };
    }
    catch {
        return emptyPlan();
    }
}
function savePlan(chat, plan) {
    writeAtomic(path.join(chat.dir, 'plan.json'), JSON.stringify(plan));
    writeEntry(chat, plan.goal);
}
// Change the plan under the lock; fn gets the newest state and returns the next one.
export async function updatePlan(chat, fn) {
    return withLock(chat.dir, () => {
        const cur = loadPlan(chat.dir);
        const next = fn(cur);
        if (next !== cur)
            savePlan(chat, next); // fn returns the same object when nothing changed: no write
        return next;
    });
}
export function initChat(chat) {
    if (!fs.existsSync(path.join(chat.dir, 'plan.json')))
        savePlan(chat, emptyPlan());
    else
        writeEntry(chat, loadPlan(chat.dir).goal);
}
// This chat's line in the registry. seen = 0 is the "closed" marker the viewer reads as an ended chat.
export function writeEntry(chat, goal, seen = Date.now()) {
    try {
        writeAtomic(path.join(chat.reg, `${chat.id}.json`), JSON.stringify(regEntry(chat.id, chat.cwd, goal, chat.dir, seen, chat.provider)));
    }
    catch {
        /* the next beat tries again */
    }
}
// Turn the gate off in every chat listed in the registry: each chat's own server applies the click on its next beat.
export function gateOffEverywhere(reg) {
    let n = 0;
    let names = [];
    try {
        names = fs.readdirSync(reg).filter(f => f.endsWith('.json'));
    }
    catch {
        return 0;
    }
    for (const f of names) {
        try {
            const e = JSON.parse(fs.readFileSync(path.join(reg, f), 'utf8'));
            if (typeof e.dir !== 'string' || !path.basename(e.dir).startsWith('plan-gate-') || !fs.existsSync(e.dir))
                continue;
            fs.appendFileSync(path.join(e.dir, 'actions.jsonl'), JSON.stringify({ type: 'gate', active: false, at: Date.now() }) + '\n', { mode: 0o600 });
            n++;
        }
        catch {
            /* not a chat we can reach */
        }
    }
    return n;
}
// ---- messages for the agent, from the viewer ----
export async function pushInbox(chat, prompts) {
    if (!prompts.length)
        return;
    await withLock(chat.dir, () => fs.appendFileSync(path.join(chat.dir, 'inbox.jsonl'), prompts.map(p => JSON.stringify({ text: p })).join('\n') + '\n', { mode: 0o600 }));
}
export const inboxSize = (chat) => readText(path.join(chat.dir, 'inbox.jsonl')).split('\n').filter(Boolean).length;
// Everything waiting for the agent, removed from the inbox.
export async function drainInbox(chat) {
    return withLock(chat.dir, () => {
        const f = path.join(chat.dir, 'inbox.jsonl');
        const out = [];
        for (const l of readText(f).split('\n')) {
            try {
                if (l.trim())
                    out.push(String(JSON.parse(l).text));
            }
            catch {
                /* a torn line */
            }
        }
        if (out.length)
            fs.writeFileSync(f, '');
        return out;
    });
}
// Apply the viewer's clicks that are newer than the last one handled. What the agent should be told goes to the inbox.
export async function applyPending(chat) {
    const file = path.join(chat.dir, 'actions.jsonl');
    if (!fs.existsSync(file))
        return [];
    const prompts = [];
    await withLock(chat.dir, () => {
        let plan = loadPlan(chat.dir);
        const actions = parseActions(readText(file)).filter(a => (a.at ?? 0) > (plan.seen ?? 0));
        if (!actions.length)
            return;
        for (const a of actions) {
            const r = applyAction(plan, a);
            plan = { ...r.state, seen: a.at };
            if (r.prompt)
                prompts.push(r.prompt);
        }
        savePlan(chat, plan);
    });
    await pushInbox(chat, prompts);
    return prompts;
}
// ---- who is who: the hook script knows the chat's id, the MCP server does not ----
export const writeMeta = (chat, extra) => writeAtomic(path.join(chat.dir, 'meta.json'), JSON.stringify({ id: chat.id, cwd: chat.cwd, ...extra }));
export const readMeta = (dir) => {
    try {
        return JSON.parse(readText(path.join(dir, 'meta.json')));
    }
    catch {
        return {};
    }
};
// A small file per host process, so the MCP server (a child of the same host) can find its chat.
const pidFile = (pid) => path.join(tmpRoot(), 'plan-code-pids', `${pid}.json`);
export function writePid(pid, info) {
    try {
        writeAtomic(pidFile(pid), JSON.stringify({ ...info, at: Date.now() }));
    }
    catch {
        /* the MCP server then falls back to the id the hook passes in each call */
    }
}
export function readPid(pid) {
    try {
        const j = JSON.parse(readText(pidFile(pid)));
        return typeof j.id === 'string' && typeof j.cwd === 'string' ? j : undefined;
    }
    catch {
        return undefined;
    }
}
// ---- the conversation, from the host's transcript file, for the viewer's chat panel ----
const lastChat = new Map();
export function mirrorChat(chat, transcript, working, since) {
    try {
        if (!transcript || !fs.existsSync(transcript))
            return;
        const st = fs.statSync(transcript);
        const len = Math.min(st.size, 400 * 1024);
        const buf = Buffer.alloc(len);
        const fd = fs.openSync(transcript, 'r');
        try {
            fs.readSync(fd, buf, 0, len, st.size - len);
        }
        finally {
            fs.closeSync(fd);
        }
        const lines = chatLines((chat.provider === 'codex' ? messagesFromCodexRollout : messagesFromTranscript)(buf.toString('utf8'), st.size > len), 100);
        const json = JSON.stringify({ messages: lines, working: !!working, since: since || 0 });
        if (lastChat.get(chat.id) === json)
            return;
        lastChat.set(chat.id, json);
        writeAtomic(path.join(chat.dir, 'chat.json'), json);
    }
    catch {
        /* a missed beat is fine; the next one tries again */
    }
}
