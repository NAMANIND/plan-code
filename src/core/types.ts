// Shared shapes. A plan moves a node proposed -> approved -> building -> done.
export type Phase = 'proposed' | 'approved' | 'building' | 'done'
export type Change = 'new' | 'modify' | 'delete'
export type Risk = 'low' | 'medium' | 'high'
export type Mark = 'new' | 'again' | 'queued'

export interface PlanNode {
  path: string
  change: Change
  phase?: Phase
  intent: string
  risk: Risk
  reuse?: string
  signatures?: string[]
  dependsOn?: string[]
  mark?: Mark
  queued?: string
  batch?: number
  did?: string
  why?: string
  [extra: string]: unknown
}
export interface Violation { id: string; path: string; tool?: string }
export interface QA { role: 'user' | 'claude'; text: string }
export interface LogLine { path: string; why: string }
export interface Plan {
  active: boolean
  manualOff?: boolean
  goal: string
  nodes: PlanNode[]
  violations: Violation[]
  log: LogLine[]
  qa: QA[]
  run?: 'running' | 'paused'
  lastBatch?: number
  seen?: number
  viewerUrl?: string
  [extra: string]: unknown
}
export interface Action { type: string; at?: number; path?: string; paths?: string[]; text?: string; id?: string; active?: boolean; [extra: string]: unknown }
export interface ToolUse { tool?: string; input?: Record<string, unknown> }
export interface RawMessage { role: string; text?: string; toolUses?: ToolUse[] }
export interface ChatLine { role: 'user' | 'claude' | 'tool'; text: string; verb?: string }
export interface RegEntry { id: string; cwd: string; goal: string; dir: string; seen: number; provider?: string }
export interface Call { kind: 'edit' | 'shell' | 'other'; files?: string[]; command?: string; tool?: string }
export interface Chat { id: string; raw: string; cwd: string; dir: string; reg: string; provider: string }
