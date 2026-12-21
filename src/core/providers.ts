// Which agent a chat belongs to, and how the viewer shows it: a name, a letter and a colour.
// The viewer gets this from the server, so a new provider only needs adding here (or nothing: an unknown id gets a
// name-based badge, its first letter in a circle, with a colour taken from the name).
export interface ProviderInfo { id: string; name: string; letter: string; color: string; icon?: string }

const KNOWN: Record<string, { name: string; color: string; letter?: string; icon?: string }> = {
  // icon = a file in assets/providers (Simple Icons, CC0); the viewer serves it at /provider/<icon>.svg
  claude: { name: 'Claude', color: '#C15F3C', icon: 'claude' },
  codex: { name: 'Codex', color: '#10A37F', letter: 'X', icon: 'openai' },
  gemini: { name: 'Gemini', color: '#4285F4', icon: 'googlegemini' },
  copilot: { name: 'Copilot', color: '#6E40C9', icon: 'githubcopilot' },
  cursor: { name: 'Cursor', color: '#1F1F1F', icon: 'cursor' },
  mistral: { name: 'Mistral', color: '#FA520F', icon: 'mistralai' },
  perplexity: { name: 'Perplexity', color: '#1F8A8A', icon: 'perplexity' },
  ollama: { name: 'Ollama', color: '#333333', icon: 'ollama' },
  antigravity: { name: 'Antigravity', color: '#7C5CFC' },
  opencode: { name: 'OpenCode', color: '#211E1E' },
  cline: { name: 'Cline', color: '#3B82F6' },
  windsurf: { name: 'Windsurf', color: '#0B7285' },
}

export const DEFAULT_PROVIDER = 'claude'

// A provider id is a short lowercase word; anything else falls back to the default.
export const cleanProvider = (id: unknown): string => {
  const s = String(id ?? '').trim().toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{0,29}$/.test(s) ? s : DEFAULT_PROVIDER
}

const hueOf = (s: string): number => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h % 360
}

export function providerInfo(id?: unknown): ProviderInfo {
  const key = cleanProvider(id)
  const k = KNOWN[key]
  if (k) return { id: key, name: k.name, letter: k.letter ?? k.name[0], color: k.color, icon: k.icon }
  const name = key.charAt(0).toUpperCase() + key.slice(1)
  return { id: key, name, letter: name[0], color: `hsl(${hueOf(key)} 55% 42%)` }
}
