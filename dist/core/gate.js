// Plan Code gate: should this tool call go ahead? Pure: a call and the plan in, a decision and the next plan out.
// An adapter turns its provider's tool call into { kind, files | command }; the rules here are the same for everyone.
import path from 'node:path';
import { findNode, sameFile } from './state.js';
// Best effort: shell writes that bypass the edit tools.
// A redirect counts only after whitespace or line start, so "=>" and "->" in code never match.
export const SHELL_WRITE = /(^|\s)\d?>{1,2}\s*(?!\/dev\/|&)[^\s|&;<>]+|\bsed\s+(-[a-z]*i|--in-place)|\btee\b|\bperl\s+-[a-z]*i/;
// Best effort, part two: commands that change files without a redirect.
//  - a file-changing command used as a command word (start of line, or after ; & | or a subshell)
//  - git commands that rewrite the working tree
//  - an interpreter (python, node, ruby, perl, php, deno, bun) whose code calls a write API, inline or by heredoc
// Read-only uses of the same programs (python -c "print(1)", node -e "a => a") stay allowed.
export const SHELL_MUTATE = new RegExp([
    String.raw `(^|[;&|(]|&&|\|\|)\s*(sudo\s+)?(cp|mv|rm|touch|install|ln|truncate|patch|rsync)\b`,
    String.raw `\bdd\b[^;&|]*\bof=`,
    String.raw `\bgit\s+(apply|checkout\s+--|restore|stash|reset\s+--hard|clean|rm|mv)(\s|$)`,
    String.raw `\b(python3?|node|ruby|perl|php|deno|bun)\b[\s\S]*(writeFile|appendFile|write_text|write_bytes|\.write\(|open\([^)]*['"][wax+]|fs\.(write|append|copy|rename|unlink|rm)|File\.write|shutil\.|os\.(remove|rename|unlink)|unlink)`,
].join('|'));
// Claude Code's tools. Another provider writes its own version of this one function.
export function claudeCall(tool, input = {}) {
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool))
        return { kind: 'edit', files: [String(input.file_path ?? input.notebook_path ?? '')].filter(Boolean) };
    if (tool === 'Bash')
        return { kind: 'shell', command: String(input.command ?? '') };
    return { kind: 'other' };
}
// Only files inside the project folder are gated. Unknown folder: gate everything.
const inProject = (cwd, file) => cwd === '' || file.startsWith(cwd.replace(/\/$/, '') + '/');
// A plain `rm`, `mv` or `cp` on files the plan approves: the one shell file change the gate lets through, because the
// edit tools cannot delete or rename. Strict on purpose: one simple command (no chaining, quotes, globs, redirects or
// substitution), only -f/-i/-v flags, and every path inside the project and approved (cp: the destination).
// Returns the plan with those files marked building, or null when the command is not that.
function planFileOp(command, plan, cwd) {
    const cmd = command.trim();
    if (!cmd || plan.run === 'paused' || /[;&|<>`$()'"\\*?[\]{}~!#\n]/.test(cmd))
        return null;
    const [verb, ...rest] = cmd.split(/\s+/);
    if (verb !== 'rm' && verb !== 'mv' && verb !== 'cp')
        return null;
    if (rest.some(t => t.startsWith('-') && !/^-[fiv]+$/.test(t)))
        return null;
    const args = rest.filter(t => !t.startsWith('-'));
    if (args.length < (verb === 'rm' ? 1 : 2))
        return null;
    const abs = args.map(a => (path.isAbsolute(a) ? a : path.resolve(cwd || '/', a)));
    if (!abs.every(f => inProject(cwd, f)))
        return null;
    // rm and mv change every path named; cp changes only its destination.
    const changed = verb === 'cp' ? [abs[abs.length - 1]] : abs;
    const nodes = changed.map(f => findNode(plan, f));
    if (!nodes.every(n => n && (n.phase === 'approved' || n.phase === 'building')))
        return null;
    return { ...plan, nodes: plan.nodes.map(n => (changed.some(f => sameFile(n.path, f)) ? { ...n, phase: 'building' } : n)) };
}
// -> { decision: 'allow' | 'deny', reason?, plan }. `plan` is the same object when nothing changed.
export function check(call, plan, cwd, callId = '') {
    if (!plan.active)
        return { decision: 'allow', plan };
    if (call.kind === 'shell') {
        const cmd = call.command ?? '';
        if (SHELL_WRITE.test(cmd) || SHELL_MUTATE.test(cmd)) {
            const ok = SHELL_WRITE.test(cmd) ? null : planFileOp(cmd, plan, cwd);
            if (ok)
                return { decision: 'allow', plan: ok };
            return { decision: 'deny', plan, reason: 'plan-code: while a plan is active, change files with the edit tools so the plan gate can check them (best-effort shell guard). rm, mv and cp are allowed only as one plain command on files approved in the plan. If you need this command, ask the user.' };
        }
        return { decision: 'allow', plan };
    }
    if (call.kind !== 'edit')
        return { decision: 'allow', plan };
    let next = plan;
    for (const raw of call.files ?? []) {
        const file = path.isAbsolute(raw) ? raw : path.resolve(cwd || '/', raw);
        if (!inProject(cwd, file))
            continue;
        if (next.run === 'paused')
            return { decision: 'deny', plan: next, reason: 'plan-code: paused by the user. Stop editing and wait until they resume; do not work around this.' };
        const node = findNode(next, file);
        if (node && (node.phase === 'approved' || node.phase === 'building')) {
            next = { ...next, nodes: next.nodes.map(n => (n === node || sameFile(n.path, file) ? { ...n, phase: 'building' } : n)) };
            continue;
        }
        const reason = node ? 'is in the plan but not approved yet' : 'is not in the approved plan';
        const violations = next.violations.some(v => v.path === file) ? next.violations : [...next.violations, { id: callId || `v-${Date.now()}`, path: file, tool: call.tool ?? 'Edit' }];
        return {
            decision: 'deny',
            plan: { ...next, violations },
            reason: `plan-code: ${file} ${reason}. Do not work around this: tell the user why you need it; they can approve it in the Plan Code viewer.`,
        };
    }
    return { decision: 'allow', plan: next };
}
