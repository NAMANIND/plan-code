// Automatic hints on plan nodes. Pure rules, plus two small searches of the repo.
//   riskFloor: the lowest risk a path can have, whatever the agent says about it
//   symbolsIn / similarFiles: where the agent may be about to duplicate something that already exists
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const ORDER = { low: 0, medium: 1, high: 2 };
export const maxRisk = (a, b) => (ORDER[a] >= ORDER[b] ? a : b);
const HIGH = [
    [/(^|\/)(db|database|migrations?|schema|prisma)(\/|\.|$)/i, 'touches the database or its schema'],
    [/(^|\/)(auth|authn|authz|security|oauth|session)(\/|\.|-|_|$)/i, 'touches authentication or security'],
    [/(^|\/)(payments?|billing|checkout|stripe)(\/|\.|-|_|$)/i, 'touches payments'],
    [
        /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.(toml|lock)|go\.(mod|sum)|requirements[^/]*\.txt|pyproject\.toml|Gemfile(\.lock)?)$/,
        'changes dependencies',
    ],
    [/(^|\/)\.env(\.|$)|secrets?|credentials|\.(pem|key)$/i, 'may hold secrets'],
    [/(^|\/)(Dockerfile|docker-compose[^/]*\.ya?ml)$|(^|\/)\.github\/workflows\/|(^|\/)(terraform|infra|deploy|k8s|helm)\//, 'changes build, CI or infrastructure'],
];
const MEDIUM = [
    [/(^|\/)(config|routes?|middleware|api|server)(\/|\.|$)/i, 'shared runtime code'],
    [/(^|\/)(server|app|main|index)\.(ts|tsx|js|mjs|py)$/, 'an application entry point'],
];
const isTest = (p) => /(^|\/)(tests?|__tests__|spec)\//.test(p) || /\.(test|spec)\.[a-z]+$/.test(p);
// The lowest risk this path can have. A test file never counts as high: it changes no behaviour by itself.
export function riskFloor(path, change) {
    if (isTest(path))
        return { risk: 'low', why: [] };
    let risk = 'low';
    const why = [];
    if (change === 'delete') {
        risk = 'medium';
        why.push('deletes a file');
    }
    for (const [rx, reason] of HIGH) {
        if (rx.test(path)) {
            risk = 'high';
            why.push(reason);
        }
    }
    for (const [rx, reason] of MEDIUM) {
        if (rx.test(path)) {
            risk = maxRisk(risk, 'medium');
            why.push(reason);
        }
    }
    return { risk, why };
}
// Names a plan's signatures declare (functions, classes, consts, types), for a search of the repo.
export function symbolsIn(signatures) {
    const seen = new Set();
    const rx = /\b(?:function|class|const|let|var|type|interface|enum|def)\s+([A-Za-z_][A-Za-z0-9_]*)/g;
    for (const m of String(signatures).matchAll(rx)) {
        const name = m[1];
        if (name && name.length >= 4)
            seen.add(name);
    }
    return [...seen].slice(0, 5);
}
const stemOf = (p) => (p.split('/').pop() ?? '').replace(/\.(test|spec)(?=\.)/, '').replace(/\.[^.]+$/, '');
// Existing files whose name looks like the planned one. Same folder first; at most three.
export function similarFiles(rawPath, all) {
    const path = rawPath.replace(/\\/g, '/');
    const stem = stemOf(path).toLowerCase();
    if (stem.length < 4)
        return [];
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const hits = all.filter(f => {
        if (f === path || f.endsWith('/' + path))
            return false;
        if (isTest(f) && !isTest(path))
            return false; // a test file is not a copy of the code it covers
        const other = stemOf(f).toLowerCase();
        if (other.length < 4)
            return false;
        return other === stem || (other.length >= 5 && stem.includes(other)) || (stem.length >= 5 && other.includes(stem));
    });
    const sameDir = (f) => (dir !== '' && f.startsWith(dir + '/') ? 0 : 1);
    return hits.sort((a, b) => sameDir(a) - sameDir(b) || a.length - b.length).slice(0, 3);
}
// ---- searches of the project folder (best effort: any failure means "nothing found") ----
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 8_000_000 });
// Bounded walk of the project folder, for machines without git or `find` (Windows) or outside a repo.
function walkFiles(root, dir = '', depth = 0, out = []) {
    if (depth > 6 || out.length > 20000)
        return out;
    let names = [];
    try {
        names = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const d of names) {
        if (d.name === 'node_modules' || d.name === '.git')
            continue;
        const rel = dir ? dir + '/' + d.name : d.name;
        if (d.isDirectory())
            walkFiles(root, rel, depth + 1, out);
        else if (d.isFile())
            out.push(rel);
    }
    return out;
}
// Files of the project: git when there is a repo, else a bounded walk.
export function repoFiles(cwd) {
    const git = run('git', ['ls-files', '-co', '--exclude-standard'], cwd);
    if (git.status === 0)
        return git.stdout.split(/\r?\n/).filter(Boolean);
    return walkFiles(cwd);
}
// Where a name is already declared in the project, as "file:line", or undefined.
export function definedAt(cwd, name) {
    const rx = `(function|class|const|let|var|type|interface|enum|def)[[:space:]]+${name}([^A-Za-z0-9_]|$)`;
    const r = run('grep', ['-rnE', rx, '--exclude-dir=node_modules', '--exclude-dir=.git', '--exclude-dir=dist', '.'], cwd);
    if (!r.error) {
        const line = r.status === 0 ? String(r.stdout).split('\n').find(Boolean) : undefined;
        return line ? line.replace(/^\.\//, '').split(':').slice(0, 2).join(':') : undefined;
    }
    // No grep (Windows): look through the source files ourselves.
    if (!/^[A-Za-z0-9_$]+$/.test(name))
        return undefined;
    const re = new RegExp(`(function|class|const|let|var|type|interface|enum|def)\\s+${name}([^A-Za-z0-9_]|$)`);
    for (const f of repoFiles(cwd).filter(f => !f.startsWith('dist/') && /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|php|cs)$/.test(f)).slice(0, 5000)) {
        let text = '';
        try {
            text = fs.readFileSync(path.join(cwd, f), 'utf8');
        }
        catch {
            continue;
        }
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++)
            if (re.test(lines[i]))
                return `${f}:${i + 1}`;
    }
    return undefined;
}
