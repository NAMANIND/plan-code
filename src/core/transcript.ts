// Reads a Claude Code transcript (JSON lines) into plain messages: { role, text, toolUses }.
// Only the visible conversation: what the person typed, what the agent said, and which tools it used.
// Thinking and tool output are skipped. A provider adapter for another tool brings its own reader that returns the same shape.
import type { RawMessage, ToolUse } from './types.js'

export function messagesFromTranscript(text: string, cutAtStart = false): RawMessage[] {
  const lines = text.split('\n')
  if (cutAtStart) lines.shift() // the first line of a tail read may be cut in half
  const out: RawMessage[] = []
  for (const line of lines) {
    if (!line.includes('"message"')) continue
    let j: any
    try {
      j = JSON.parse(line)
    } catch {
      continue
    }
    if ((j.type !== 'user' && j.type !== 'assistant') || j.isSidechain || j.isMeta) continue
    const m = j.message
    if (!m) continue
    const role = j.type === 'user' ? 'user' : 'assistant'
    if (typeof m.content === 'string') {
      out.push({ role, text: m.content })
      continue
    }
    if (!Array.isArray(m.content)) continue
    const texts: string[] = []
    const toolUses: ToolUse[] = []
    for (const b of m.content as any[]) {
      if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
      else if (b.type === 'tool_use') toolUses.push({ tool: b.name, input: b.input })
    }
    if (texts.length || toolUses.length) out.push({ role, text: texts.join('\n'), toolUses })
  }
  return out
}
