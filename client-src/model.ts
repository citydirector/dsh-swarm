/**
 * Pure view model of the `swarm` tab: turns the `swarmStatus` projection value
 * into display rows. No React, no DOM, so it is unit-tested directly.
 */
import type { RunRow, SwarmStatus, UsageRow, UsageStatus } from '../src/status.ts'
import { duration, elapsed, stateLabel } from '../src/status.ts'

export type Lang = 'zh' | 'en'

export const COPY = {
  zh: {
    tab: 'swarm',
    empty: '本会话还没有子代理分派。子代理会话的状态显示在主会话的 swarm 标签页里；任何界面都可以用 /swarm-status 查看。',
    tiers: '档位占用', tree: '子代理树', high: '高强度', depth: '最大深度', queuedN: (n: number) => `排队 ${n}`,
    runs: '子代理', none: '无',
    cols: ['名称', 'profile', '模型', '强度', '档位', '状态', '耗时'],
    native: '原生', warnings: '原生守卫提醒', versions: '上游版本提醒', ledger: (n: number) => `最近分派（${n} 条）`,
    updated: (s: string) => `更新于 ${s} 前`,
    usage: '子代理用量', usageCols: ['名称', 'profile', '调用', '输入', '缓存读/写', '输出', '命中率', '花费'],
    usageTotal: '合计', unknown: '用量未知', unpriced: (r: string) => `未计价：${r}`,
  },
  en: {
    tab: 'swarm',
    empty: 'No delegations in this conversation yet. A subagent session shows its tree in the main conversation\'s swarm tab; /swarm-status works in any client.',
    tiers: 'Tiers', tree: 'Tree', high: 'High effort', depth: 'max depth', queuedN: (n: number) => `${n} queued`,
    runs: 'Subagents', none: 'none',
    cols: ['Name', 'Profile', 'Model', 'Effort', 'Tier', 'State', 'Time'],
    native: 'native', warnings: 'Native guard', versions: 'Upstream versions', ledger: (n: number) => `Recent dispatches (${n})`,
    updated: (s: string) => `updated ${s} ago`,
    usage: 'Subagent usage', usageCols: ['Name', 'Profile', 'Calls', 'Input', 'Cache r/w', 'Output', 'Hit', 'Cost'],
    usageTotal: 'Total', unknown: 'usage unknown', unpriced: (r: string) => `unpriced: ${r}`,
  },
} as const

export interface RunView {
  key: string
  name: string
  title: string
  profile: string
  model: string
  effort: string
  tier: string
  state: string
  tone: 'active' | 'queued' | 'done' | 'warn'
  time: string
  native: boolean
}

export interface UsageRowView {
  key: string
  name: string
  profile: string
  calls: string
  input: string
  cache: string
  output: string
  hit: string
  cost: string
  unknown: boolean
}

export interface UsageView {
  rows: UsageRowView[]
  total: UsageRowView
  note?: string
}

export interface PanelView {
  empty: boolean
  /** Measured token usage of this tree's subagents; absent before any child is followed. */
  usage?: UsageView
  summary: string[]
  tiers: Array<{ tier: string; text: string; full: boolean }>
  runs: RunView[]
  warnings: string[]
  /** Upstream version-watch messages (WarningRow outcome `version`), kept apart from the guard reminders. */
  versions: string[]
  ledger: string[]
  ledgerTitle: string
  updated: string
  live: boolean
}

function runView(r: RunRow, now: number, lang: Lang): RunView {
  const tone: RunView['tone'] = r.state === 'running' ? (r.downgraded ? 'warn' : 'active') : r.state === 'queued' ? 'queued' : r.state === 'dropped' ? 'warn' : 'done'
  const tier = r.downgraded && r.requestedTier && r.tier ? `${r.requestedTier}→${r.tier}` : (r.tier ?? r.requestedTier ?? '-')
  const stop = r.stopReason && r.state !== 'running' && r.stopReason !== 'completed' ? ` · ${r.stopReason}` : ''
  return {
    key: r.id,
    name: r.name ?? r.id,
    title: [r.description, r.taskType && `${r.taskType}/${r.difficulty ?? '-'}`, r.depth !== undefined && `depth ${r.depth}`].filter(Boolean).join(' · '),
    profile: r.profile ?? '-',
    model: r.model ?? '-',
    effort: r.effort ?? '-',
    tier,
    state: stateLabel(r, lang) + stop,
    tone,
    time: duration(elapsed(r, now)),
    native: r.source === 'native',
  }
}

const num = (n: number) => n.toLocaleString('en-US')
const pct = (h: number | undefined) => (h === undefined ? '-' : `${Math.round(h * 1000) / 10}%`)
const usd = (c: number | undefined) => (c === undefined ? '-' : `$${c < 0.01 && c > 0 ? c.toFixed(4) : c.toFixed(2)}`)

function usageRowView(r: UsageRow, lang: Lang): UsageRowView {
  const t = COPY[lang]
  return {
    key: r.id, name: r.name, profile: r.profile ?? '-',
    calls: r.unknown ? t.unknown : num(r.calls), input: r.unknown ? '-' : num(r.input), cache: r.unknown ? '-' : `${num(r.cacheRead)} / ${num(r.cacheWrite)}`,
    output: r.unknown ? '-' : num(r.output), hit: pct(r.hit), cost: usd(r.cost), unknown: r.unknown === true,
  }
}

export function usageView(u: UsageStatus | undefined, lang: Lang): UsageView | undefined {
  if (!u?.rows.length) return undefined
  const t = COPY[lang]
  const total: UsageRowView = {
    key: 'total', name: t.usageTotal, profile: '', calls: num(u.total.calls), input: num(u.total.input),
    cache: `${num(u.total.cacheRead)} / ${num(u.total.cacheWrite)}`, output: num(u.total.output), hit: pct(u.total.hit), cost: usd(u.total.cost), unknown: false,
  }
  return { rows: u.rows.map(r => usageRowView(r, lang)), total, ...u.total.unpriced.length ? { note: t.unpriced(u.total.unpriced.join(', ')) } : {} }
}

export function panelView(status: SwarmStatus | null | undefined, now: number, lang: Lang): PanelView {
  const t = COPY[lang]
  if (!status || (status.runs.length === 0 && status.ledger.length === 0 && status.warnings.length === 0)) {
    return { empty: true, summary: [], tiers: [], runs: [], warnings: [], versions: [], ledger: [], ledgerTitle: '', updated: '', live: false }
  }
  const tiers = status.tiers.map(x => ({
    tier: x.tier,
    text: `${x.running}/${x.max}${x.queued ? ` · ${t.queuedN(x.queued)}` : ''}`,
    full: x.max > 0 && x.running >= x.max,
  }))
  const summary = [
    `${t.tree} ${status.tree.running}/${status.tree.limit}${status.tree.maxDepth !== undefined ? ` · ${t.depth} ${status.tree.maxDepth}` : ''}`,
    `${t.high} ${status.high.running}/${status.high.max} (≥${status.high.threshold})`,
  ]
  const ledger = status.ledger.slice().reverse().map((l) => {
    const time = l.at.length >= 19 ? l.at.slice(11, 19) : l.at
    const tier = l.tier && l.tier !== l.requestedTier ? `${l.requestedTier}→${l.tier}` : (l.tier ?? l.requestedTier)
    return `${time} ${l.outcome} · ${l.taskType}/${l.difficulty} · ${tier}${l.profile ? ` · ${l.profile}` : ''}${l.effort ? ` · ${l.effort}` : ''}${l.child ? ` → ${l.child}` : ''}`
  })
  const usage = usageView(status.usage, lang)
  return {
    empty: false,
    ...usage ? { usage } : {},
    summary,
    tiers,
    runs: status.runs.map(r => runView(r, now, lang)),
    warnings: status.warnings.filter(w => w.outcome !== 'version').reverse().map(w => `${w.at.length >= 19 ? w.at.slice(11, 19) : w.at} ${w.outcome}: ${w.text}`),
    versions: status.warnings.filter(w => w.outcome === 'version').map(w => w.text),
    ledger,
    ledgerTitle: t.ledger(ledger.length),
    updated: t.updated(duration(now - status.at)),
    live: status.runs.some(r => r.state === 'running' || r.state === 'queued'),
  }
}
