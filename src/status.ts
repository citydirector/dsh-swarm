/**
 * Session panel data: one whole-value snapshot of a subagent tree's swarm state
 * (children, tier occupancy, queue, native-guard reminders, recent ledger).
 *
 * Transport: the Host projection registry only folds committed Session events,
 * so the snapshot travels as an ignorable plugin record (`plugin:dsh-swarm/status`)
 * appended to the tree root's Session. The `swarmStatus` projection keeps the
 * latest record; the web client's `swarm` tab reads it with `useProjection`.
 * `/swarm-status` renders the same snapshot as text for clients without the tab.
 */
import type { Tier } from './types.ts'

export const STATUS_RECORD = 'plugin:dsh-swarm/status' as const
export const PROJECTION_KEY = 'swarmStatus' as const
export const STATUS_VERSION = 1 as const

/** queued: waiting for a slot · running · ended · dropped: queue timeout / cancelled before start. */
export type RunState = 'queued' | 'running' | 'ended' | 'dropped'

export interface RunRow {
  /** Child Session id, or the queue ticket (`q<n>`) while queued. */
  id: string
  /** Activation name in the subagent tree (absent while queued). */
  name?: string
  description?: string
  source: 'swarm' | 'native'
  state: RunState
  /** Started on a lower tier than requested (queue-then-downgrade, tier full, weak reason). */
  downgraded?: boolean
  profile?: string
  /** provider/model */
  model?: string
  effort?: string
  tier?: Tier
  requestedTier?: Tier
  taskType?: string
  difficulty?: string
  depth?: number
  /** Epoch ms. */
  queuedAt?: number
  startedAt?: number
  endedAt?: number
  /** Subagent stop reason, or `queue-timeout`. */
  stopReason?: string
}

export interface TierRow { tier: Tier; running: number; max: number; queued: number }

/** `version`: an upstream version-watch message (which release a profile serves, fallbacks); the others are native-guard reminders. */
export interface WarningRow { at: string; outcome: 'native-warned' | 'native-denied' | 'version'; text: string }

export interface LedgerRow {
  at: string
  outcome: string
  taskType: string
  difficulty: string
  requestedTier: string
  tier?: string
  profile?: string
  effort?: string
  child?: string
  depth: number
  note?: string
}

/** Token usage of one child (tokens are disjoint: input = uncached input only). */
export interface UsageRow {
  id: string
  name: string
  profile?: string
  calls: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  reasoning: number
  /** USD; absent when no counted route has a price (never estimated). */
  cost?: number
  /** Some routes of this child have no price. */
  unpriced?: boolean
  /** cacheRead / (input + cacheRead + cacheWrite). */
  hit?: number
  /** No local session could be read (external backend). */
  unknown?: boolean
  /** Usage records dropped for malformed counts. */
  skipped?: number
  ended: boolean
}

export interface UsageStatus {
  total: { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number; cost?: number; hit?: number; unpriced: string[] }
  rows: UsageRow[]
}

export interface SwarmStatus {
  v: typeof STATUS_VERSION
  /** Tree root agent id. */
  root: string
  /** Epoch ms of this snapshot. */
  at: number
  tiers: TierRow[]
  high: { running: number; max: number; threshold: string }
  tree: { running: number; limit: number; maxDepth?: number }
  /** Active rows first (queued, running), then the most recent finished rows. */
  runs: RunRow[]
  warnings: WarningRow[]
  ledger: LedgerRow[]
  /** Measured subagent token usage of this tree (optional: older records and trees without children lack it). */
  usage?: UsageStatus
}

const plain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Structural check used by the projection fold and the view schema; never throws on foreign data, only reports. */
export function isSwarmStatus(value: unknown): value is SwarmStatus {
  return plain(value) && value.v === STATUS_VERSION && typeof value.root === 'string' && typeof value.at === 'number'
    && Array.isArray(value.tiers) && Array.isArray(value.runs) && Array.isArray(value.warnings) && Array.isArray(value.ledger)
    && plain(value.high) && plain(value.tree)
}

/** Equality key: the snapshot minus its own timestamp, so an unchanged tree appends nothing. */
export function statusKey(status: SwarmStatus): string {
  const { at: _at, ...rest } = status
  return JSON.stringify(rest)
}

/** Drop `undefined` keys so the record is lossless JSON (the store snapshots it with JSON rules). */
export function compact<T extends object>(row: T): T {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined && !(typeof v === 'number' && !Number.isFinite(v)))) as T
}

// ── projection ───────────────────────────────────────────────────────────────

interface RecordEvent { type: string; data?: unknown; ignorable?: boolean }

/** Fold: the latest status record wins; every other event keeps the same state reference. */
export function applyStatusEvent(state: SwarmStatus | null, event: RecordEvent): SwarmStatus | null {
  try {
    if (event.type !== STATUS_RECORD || event.ignorable !== true) return state
    return isSwarmStatus(event.data) ? event.data : state
  } catch {
    // The registry calls apply synchronously for snapshots, restores and pushes; never let a bad record throw.
    return state
  }
}

const nullableStatus = {
  parse(value: unknown): SwarmStatus | null {
    if (value === null || isSwarmStatus(value)) return value
    throw new Error('invalid dsh-swarm status')
  },
}

/** Definition registered on `ctx.sessionProjections` (schemas only need `.parse`). */
export function statusProjection() {
  return {
    key: PROJECTION_KEY,
    stateSchema: nullableStatus,
    stateVersion: 1,
    init: () => null,
    apply: (state: SwarmStatus | null, event: RecordEvent) => applyStatusEvent(state, event),
    // The view is the state itself: same reference for unchanged state, so nothing republishes. Not a list-row summary.
    wire: { viewSchema: nullableStatus, view: (state: SwarmStatus | null) => state, summary: false },
  }
}

// ── text (/swarm-status) ─────────────────────────────────────────────────────

export function duration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '-'
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}h${m}m` : m > 0 ? `${m}m${s % 60}s` : `${s}s`
}

/** Elapsed time of a row: waiting time while queued, run time once started. */
export function elapsed(row: RunRow, now: number): number | undefined {
  if (row.state === 'queued') return row.queuedAt === undefined ? undefined : now - row.queuedAt
  if (row.state === 'dropped') return row.queuedAt === undefined ? undefined : (row.endedAt ?? now) - row.queuedAt
  if (row.startedAt === undefined) return undefined
  return (row.endedAt ?? now) - row.startedAt
}

const STATE_ZH: Record<RunState, string> = { queued: '排队', running: '运行', ended: '结束', dropped: '已取消' }
const STATE_EN: Record<RunState, string> = { queued: 'queued', running: 'running', ended: 'ended', dropped: 'dropped' }

export function stateLabel(row: RunRow, language: 'zh' | 'en'): string {
  const base = (language === 'zh' ? STATE_ZH : STATE_EN)[row.state]
  if (!row.downgraded || row.state === 'queued' || row.state === 'dropped') return base
  return language === 'zh' ? `${base}·降档` : `${base} (downgraded)`
}

/** Plain-text rendering of the same snapshot the panel shows. */
export function formatStatus(status: SwarmStatus, options: { language?: 'zh' | 'en'; now?: number; recent?: number } = {}): string {
  const zh = (options.language ?? 'zh') === 'zh'
  const now = options.now ?? Date.now()
  const lines: string[] = []
  const tierText = status.tiers.map(t => `${t.tier} ${t.running}/${t.max}${t.queued ? (zh ? ` 排队${t.queued}` : ` q${t.queued}`) : ''}`).join(' · ')
  lines.push(zh ? `dsh-swarm 状态（树根 ${status.root}）` : `dsh-swarm status (tree root ${status.root})`)
  lines.push(`${zh ? '档位' : 'tiers'}: ${tierText}`)
  const tree = `${status.tree.running}/${status.tree.limit}${status.tree.maxDepth !== undefined ? (zh ? `，最大深度 ${status.tree.maxDepth}` : `, max depth ${status.tree.maxDepth}`) : ''}`
  lines.push(`${zh ? '子代理树' : 'tree'}: ${tree} · ${zh ? '高强度' : 'high effort'} ${status.high.running}/${status.high.max}${zh ? `（≥${status.high.threshold}）` : ` (≥${status.high.threshold})`}`)
  lines.push('')
  if (status.runs.length === 0) lines.push(zh ? '子代理：无' : 'subagents: none')
  else {
    lines.push(zh ? '子代理：' : 'subagents:')
    for (const r of status.runs) {
      const tier = r.tier ?? r.requestedTier ?? '-'
      const tierShown = r.downgraded && r.requestedTier && r.tier ? `${r.requestedTier}→${r.tier}` : tier
      const label = r.name ?? r.id
      const what = r.description ? (zh ? ` 「${r.description}」` : ` "${r.description}"`) : ''
      lines.push(`- ${label}${what} · ${stateLabel(r, zh ? 'zh' : 'en')} · ${r.profile ?? '-'} (${r.model ?? '-'}) · ${zh ? '强度' : 'effort'} ${r.effort ?? '-'} · ${tierShown} · ${duration(elapsed(r, now))}${r.source === 'native' ? (zh ? ' · 原生' : ' · native') : ''}${r.stopReason && r.state !== 'running' ? ` · ${r.stopReason}` : ''}`)
    }
  }
  const guard = status.warnings.filter(w => w.outcome !== 'version')
  if (guard.length > 0) {
    lines.push('')
    lines.push(zh ? '原生守卫提醒：' : 'native guard:')
    for (const w of guard) lines.push(`- ${w.at} ${w.outcome}: ${w.text}`)
  }
  const versions = status.warnings.filter(w => w.outcome === 'version')
  if (versions.length > 0) {
    lines.push('')
    lines.push(zh ? '上游版本提醒：' : 'upstream versions:')
    for (const w of versions) lines.push(`- ${w.at} ${w.text}`)
  }
  if (status.usage?.rows.length) {
    const u = status.usage
    const hit = (h: number | undefined) => (h === undefined ? '-' : `${Math.round(h * 1000) / 10}%`)
    const usd = (c: number | undefined) => (c === undefined ? '-' : `$${c.toFixed(4)}`)
    lines.push('')
    lines.push(`${zh ? '子代理用量' : 'subagent usage'}: ${u.total.calls} ${zh ? '次调用' : 'calls'} · in ${u.total.input} · cache ${u.total.cacheRead}/${u.total.cacheWrite} · out ${u.total.output} · ${zh ? '命中率' : 'hit'} ${hit(u.total.hit)} · ${usd(u.total.cost)}${u.total.unpriced.length ? (zh ? `（未计价：${u.total.unpriced.join(', ')}）` : ` (unpriced: ${u.total.unpriced.join(', ')})`) : ''}`)
    for (const r of u.rows) lines.push(`- ${r.name}${r.profile ? ` (${r.profile})` : ''} · ${r.unknown ? (zh ? '用量未知' : 'usage unknown') : `${r.calls} · in ${r.input} · cache ${r.cacheRead}/${r.cacheWrite} · out ${r.output} · ${hit(r.hit)} · ${usd(r.cost)}`}`)
  }
  const recent = options.recent === undefined ? status.ledger : status.ledger.slice(-options.recent)
  if (recent.length > 0) {
    lines.push('')
    lines.push(zh ? `最近分派台账（${recent.length} 条）：` : `recent dispatch ledger (${recent.length}):`)
    for (const l of recent) {
      const tier = l.tier && l.tier !== l.requestedTier ? `${l.requestedTier}→${l.tier}` : (l.tier ?? l.requestedTier)
      lines.push(`- ${l.at} ${l.outcome} ${l.taskType}/${l.difficulty} ${tier}${l.profile ? ` ${l.profile}` : ''}${l.effort ? ` ${l.effort}` : ''}${l.child ? ` → ${l.child}` : ''}${l.note ? ` · ${l.note}` : ''}`)
    }
  }
  return lines.join('\n')
}
