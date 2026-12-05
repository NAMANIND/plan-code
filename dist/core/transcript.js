export function messagesFromTranscript(text, cutAtStart = false) {
    const lines = text.split('\n');
    if (cutAtStart)
        lines.shift(); // the first line of a tail read may be cut in half
    const out = [];
    for (const line of lines) {
        if (!line.includes('"message"'))
            continue;
        let j;
        try {
            j = JSON.parse(line);
        }
        catch {
            continue;
        }
        if ((j.type !== 'user' && j.type !== 'assistant') || j.isSidechain || j.isMeta)
            continue;
        const m = j.message;
        if (!m)
            continue;
        const role = j.type === 'user' ? 'user' : 'assistant';
        if (typeof m.content === 'string') {
            out.push({ role, text: m.content });
            continue;
        }
        if (!Array.isArray(m.content))
            continue;
        const texts = [];
        const toolUses = [];
        for (const b of m.content) {
            if (b.type === 'text' && typeof b.text === 'string')
                texts.push(b.text);
            else if (b.type === 'tool_use')
                toolUses.push({ tool: b.name, input: b.input });
        }
        if (texts.length || toolUses.length)
            out.push({ role, text: texts.join('\n'), toolUses });
    }
    return out;
}
