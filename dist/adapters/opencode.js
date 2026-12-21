const FILE_TOOLS = /^(edit|write|multiedit|patch|apply_patch)$/i;
const SHELL_TOOLS = /^(bash|shell)$/i;
export const guardedTool = (tool) => FILE_TOOLS.test(tool) || SHELL_TOOLS.test(tool);
// Paths named in an OpenCode/Codex style patch: "*** Add|Update|Delete File: p" and "*** Move to: p".
export function patchFiles(patchText) {
    const out = [];
    for (const line of patchText.split('\n')) {
        const m = /^\*\*\*\s+(?:(?:Add|Update|Delete)\s+File|Move\s+to):\s*(.+?)\s*$/.exec(line);
        if (m)
            out.push(m[1]);
    }
    return out;
}
const str = (v) => (typeof v === 'string' ? v : '');
// Unknown tools are not ours to gate. A guarded tool whose arguments cannot be read is refused (fail closed).
export function mapOpencodeCall(tool, args) {
    const name = typeof tool === 'string' ? tool : '';
    if (!name)
        return { ok: false, reason: 'plan-code: the tool call has no tool name, so it cannot be checked.' };
    if (!guardedTool(name))
        return { ok: true, call: { kind: 'other', tool: name } };
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args : null;
    if (!a)
        return { ok: false, reason: `plan-code: the ${name} call has no readable arguments, so it cannot be checked.` };
    if (SHELL_TOOLS.test(name)) {
        const command = str(a.command);
        if (!command)
            return { ok: false, reason: `plan-code: the ${name} call has no command string, so it cannot be checked.` };
        return { ok: true, call: { kind: 'shell', command, tool: name } };
    }
    let files;
    if (/^(patch|apply_patch)$/i.test(name))
        files = patchFiles(str(a.patchText) || str(a.patch) || str(a.input));
    else
        files = [str(a.path) || str(a.filePath) || str(a.file_path)].filter(Boolean);
    if (!files.length)
        return { ok: false, reason: `plan-code: no file path could be read from the ${name} call, so it cannot be checked.` };
    return { ok: true, call: { kind: 'edit', files, tool: name } };
}
// The Claude-shaped PreToolUse payload hook.js reads, so the decision comes from the very same code path.
export function toHookPayload(raw, call) {
    const cwd = str(raw.directory);
    return {
        hook_event_name: 'PreToolUse',
        session_id: str(raw.sessionID) || 'opencode',
        tool_use_id: str(raw.callID),
        ...(cwd ? { cwd } : {}),
        tool_name: call.kind === 'shell' ? 'Bash' : 'Edit',
        // hook.js reads one path per call for Edit, so a multi-file patch is checked file by file by the gate bin.
        tool_input: call.kind === 'shell' ? { command: call.command } : { file_path: call.files?.[0] },
    };
}
// OpenCode has no session transcript reader here: its storage format is not documented as stable, so the viewer's
// chat panel stays empty for OpenCode chats. Gating, plan and approvals are unaffected.
