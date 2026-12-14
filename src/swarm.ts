/**
 * Host runtime of dsh-swarm. Mounted once at Host level, it reaches agents of
 * every preset (Skadi included) because Host-level prompt sections, contexts,
 * tools and tool policy are inherited by preset and agent scopes:
 * - a policy section (root vs child text chosen per assembling agent),
 * - a depth/occupancy runtime context,
 * - the `swarm_delegate` tool (native subagent runtime, subagent tree UI),
 * - an optional `swarm_merge` tool,
 * - a `tools/pre-execute` guard over native `subagent` calls,
 * - lifecycle listeners for tier accounting, queue draining and fallback,
 * - the session panel snapshot (`status()`), published by `StatusPublisher`.
 * Only `import type` from DSH packages, except one lazy import of the Host's
 * own `@deepseek-ai/dsh-session-store` (a peer) in panel.ts for plugin records;
 * if that fails only the panel is off.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { SubagentActivation, SubagentResult, SubagentRunEndInfo, SubagentRunInfo } from '@deepseek-ai/dsh-subagent'
import type { Config } from './config.ts'
import { effectivePolicy, effectiveTaskTypes } from './config.ts'
import type { Difficulty, Profile, Route, TaskType, Tier } from './types.ts'
import { autofillFromCatalog, deriveEffortCosts, normalizeProfiles, profilesFromRoutes, routeKey } from './profiles.ts'
import type { CatalogReader } from './profiles.ts'
import { select } from './select.ts'
import type { Decision, EffortChoice, EffortContext } from './select.ts'
import type { EffortPolicy } from './effort.ts'
import { canonicalRank, depthCeiling, offeredEfforts, rankOf } from './effort.ts'
import { HealthBook, isProviderFailure, Ledger, LoadTracker } from './state.ts'
import type { LedgerRecord } from './state.ts'
import { childPolicy, depthContext, rootPolicy } from './prompt.ts'
import { createWorktree, mergeSerial } from './isolation.ts'
import type { WorktreeEntry } from './isolation.ts'
import { ADAPTERS, calibrate, loadSnapshot } from './leaderboard/calibrate.ts'
import type { LedgerRow, RunRow, SwarmStatus, TierRow, WarningRow } from './status.ts'
import { STATUS_VERSION, compact } from './status.ts'
import { StatusPublisher } from './panel.ts'
import type { Appender } from './panel.ts'
import type { FetchLike } from './leaderboard/types.ts'

export interface DelegateArgs {
  description: string
  prompt: string
  task_type: string
  difficulty?: Difficulty
  reason: string
  profile?: string
  name?: string
  isolation?: 'none' | 'worktree'
  /** Requested reasoning effort; omitted = default for task type × difficulty. */
  reasoning_effort?: string
}

export type DelegateResult =
  | { kind: 'activation'; name: string; tier: Tier; profile: string; requested_tier: Tier; notes: string[]; worktree?: string; branch?: string
      effort?: string; requested_effort?: string; effort_source?: 'explicit' | 'default' | 'inherited'; effective_cost?: number; accounting_tier?: Tier }
  | { kind: 'queued'; ticket: string; position: number; requested_tier: Tier; notes: string[] }

interface Pending {
  ticket: string
  args: DelegateArgs
  parent: Agent
  root: string
  enqueuedAt: number
  controller: AbortController
  /** Queued because the requested tier was full (queue-then-downgrade may downgrade it later). */
  tierHold: boolean
  requestedTier: Tier
}

interface Started {
  childId: string
  name: string
  root: string
  parent: Agent
  args: DelegateArgs
  profile?: Profile
  tier: Tier
  attempt: number
  tried: Set<string>
  worktree?: WorktreeEntry
}

const DEPTH_ORDER_FALLBACK = 121
const SECTION_ORDER = 9950

export function depthOf(agent: Agent): number {
  const runtime = agent.options?.subagentDepth
  const header = agent.session?.header?.delegationDepth
  return Math.max(typeof header === 'number' ? header : 0, typeof runtime === 'number' ? runtime : 0)
}

function currentRoute(agent: Agent): Route | undefined {
  try {
    const cur = agent.model?.current?.() as { provider?: string; model?: string; reasoningEffort?: string } | undefined
    if (cur?.provider && cur.model) return { provider: cur.provider, model: cur.model, ...cur.reasoningEffort ? { reasoningEffort: cur.reasoningEffort } : {} }
  } catch { /* fall through */ }
  const o = agent.options as { provider?: string; model?: string; reasoningEffort?: string } | undefined
  return o?.provider && o.model ? { provider: o.provider, model: o.model, ...o.reasoningEffort ? { reasoningEffort: o.reasoningEffort } : {} } : undefined
}

function textOf(result: SubagentResult): string {
  return result.output.map(b => (b.type === 'text' ? (b as { text: string }).text : '')).join('\n')
}

export class Swarm {
  profiles: Profile[] = []
  warnings: string[] = []
  readonly tracker = new LoadTracker()
  readonly health: HealthBook
  readonly ledger: Ledger
  readonly worktrees = new Map<string, WorktreeEntry[]>()
  private readonly pending: Pending[] = []
  private readonly started = new Map<string, Started>()
  private ready: Promise<void> = Promise.resolve()
  private seq = 0
  readonly taskTypes: TaskType[]
  readonly effort: EffortPolicy
  private readonly routingWarnings: string[]
  /** Child ids passed to startActivation by swarm_delegate, so subagent/start does not count them twice. */
  private readonly expecting = new Set<string>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  /** Session panel rows per tree root: queued tickets, live children, recent finished ones. */
  private readonly runs = new Map<string, Map<string, RunRow>>()
  /** Queue origin of a delegation started from the queue (keyed by its args object). */
  private readonly queueOrigin = new WeakMap<DelegateArgs, { ticket: string; queuedAt: number }>()
  /** Root agents seen by rootId(), so the panel finds the Session to publish to. */
  private readonly rootAgents = new Map<string, Agent>()
  readonly publisher: StatusPublisher | undefined

  constructor(readonly ctx: Context, readonly config: Config, private readonly fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike, options: { appender?: Appender } = {}) {
    this.health = new HealthBook(config.health.cooldownMs)
    this.ledger = new Ledger(config.ledger.file, config.ledger.keep, msg => ctx.logger.warn(msg), record => this.changed(record.root))
    const panel = config.panel
    this.publisher = panel?.enabled === false ? undefined : new StatusPublisher({
      debounceMs: panel?.debounceMs ?? 500,
      snapshot: root => {
        const agent = this.rootAgent(root)
        return agent?.session ? { status: this.status(root), session: agent.session } : undefined
      },
      warn: msg => ctx.logger.warn(msg),
      ...options.appender ? { appender: options.appender } : {},
    })
    const eff = effectiveTaskTypes(config)
    this.taskTypes = eff.taskTypes
    this.routingWarnings = eff.warnings
    this.effort = effectivePolicy(config)
    // Synchronous first view, so a prompt assembled before the async load already lists the configured profiles.
    this.profiles = normalizeProfiles(config.profiles, config.selection).profiles
    deriveEffortCosts(this.profiles, this.effort)
  }

  // ── profiles ────────────────────────────────────────────────────────────

  /** Build profiles: user config (or Host whitelist), catalog autofill, cached leaderboard calibration. */
  async loadProfiles(options: { refreshLeaderboard?: boolean | 'if-stale' } = {}): Promise<string[]> {
    const warnings: string[] = [...this.routingWarnings]
    let inputs = this.config.profiles
    if (inputs.length === 0) {
      const routes = this.allowedRoutes()
      if (routes && routes.length > 0) {
        inputs = profilesFromRoutes(routes)
        warnings.push('没有配置模型档案；已从 Host 子代理模型白名单生成中性档案（全部按 standard）。请在 dsh-swarm 配置里补上 tier/price/strengths。')
      } else {
        warnings.push('没有配置模型档案，Host 白名单也为空；swarm_delegate 不选模型，子代理继承父级模型。')
      }
    }
    const normalized = normalizeProfiles(inputs, this.config.selection)
    warnings.push(...normalized.warnings)
    if (this.config.catalogAutofill) {
      warnings.push(...await autofillFromCatalog(normalized.profiles, this.ctx.get('llm') as CatalogReader | undefined))
    }
    const lb = this.config.leaderboards.livebench
    const unknownTasks = Object.keys(this.config.effort?.byTask ?? {}).filter(k => !this.taskTypes.some(t => t.id === k))
    if (unknownTasks.length) warnings.push(`effort.byTask 里的任务类型 ${unknownTasks.join(', ')} 不存在，已忽略。`)
    if (lb.enabled) {
      const refresh = options.refreshLeaderboard === true ? true : options.refreshLeaderboard === 'if-stale' ? 'if-stale' as const : false
      const res = await loadSnapshot(ADAPTERS.livebench!, { fetch: this.fetchImpl, timeoutMs: lb.timeoutMs },
        { generation: lb.generation, release: lb.release }, lb.cacheFile, refresh, { maxAgeDays: lb.maxAgeDays })
      warnings.push(...res.warnings)
      // A stale cache that could not be refreshed is worth a warning in the Host log, not just an info line.
      if (res.staleDays !== undefined && res.refreshFailed) this.ctx.logger.warn(`dsh-swarm: ${res.warnings.find(w => w.includes('自动重新拉取失败')) ?? 'LiveBench 缓存已过期且重新拉取失败'}`)
      if (res.snapshot) {
        const report = calibrate(normalized.profiles, res.snapshot, lb.aliases, { fillPrice: lb.fillPrice, thresholds: this.config.selection.tierThresholds })
        warnings.push(...report.warnings)
        for (const a of report.applied) warnings.push(`LiveBench ${res.snapshot.release}：${a.profile} ← ${a.model}（${a.keys.join(', ') || '无新字段'}）`)
      }
    }
    deriveEffortCosts(normalized.profiles, this.effort)
    this.profiles = normalized.profiles
    this.warnings = warnings
    for (const w of warnings) this.ctx.logger.info(`dsh-swarm: ${w}`)
    return warnings
  }

  /** Startup refresh mode: `startup` always fetches; `manual` fetches only when the cache is older than maxAgeDays (> 0). */
  startupRefresh(): boolean | 'if-stale' {
    const lb = this.config.leaderboards.livebench
    if (lb.refresh === 'startup') return true
    return lb.maxAgeDays > 0 ? 'if-stale' : false
  }

  start(): void {
    this.ready = this.loadProfiles({ refreshLeaderboard: this.startupRefresh() })
      .then(() => undefined, (error: unknown) => { this.ctx.logger.warn(`dsh-swarm: profile load failed: ${String(error)}`) })
  }

  whenReady(): Promise<void> { return this.ready }

  /** Re-check one tree's queue after `ms` (queue-then-downgrade and queue timeouts need no child event). */
  private schedule(root: string, ms: number): void {
    const timer = setTimeout(() => { this.timers.delete(timer); this.drain(root) }, ms)
    ;(timer as { unref?: () => void }).unref?.()
    this.timers.add(timer)
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    this.publisher?.dispose()
  }

  // ── session panel ───────────────────────────────────────────────────────

  /** Something in this tree changed: schedule a (debounced) panel publication. */
  changed(root: string | undefined): void {
    if (root && root !== '-') this.publisher?.changed(root)
  }

  private rootAgent(root: string): Agent | undefined {
    const live = (this.ctx.get('agents') as { get(id: string): unknown } | undefined)?.get(root) as Agent | undefined
    return live ?? this.rootAgents.get(root)
  }

  private setRun(root: string, row: RunRow): void {
    let rows = this.runs.get(root)
    if (!rows) { rows = new Map(); this.runs.set(root, rows) }
    rows.set(row.id, compact(row))
    this.pruneRuns(rows)
    this.changed(root)
  }

  private patchRun(root: string | undefined, id: string, patch: Partial<RunRow>): void {
    const trees = root !== undefined ? [[root, this.runs.get(root)] as const] : [...this.runs.entries()]
    for (const [r, rows] of trees) {
      const row = rows?.get(id)
      if (!rows || !row) continue
      rows.set(id, compact({ ...row, ...patch }))
      this.pruneRuns(rows)
      this.changed(r)
      return
    }
  }

  private dropRun(root: string, id: string): void {
    if (this.runs.get(root)?.delete(id)) this.changed(root)
  }

  private pruneRuns(rows: Map<string, RunRow>): void {
    const keep = this.config.panel?.keepEnded ?? 10
    const done = [...rows.values()].filter(r => r.state === 'ended' || r.state === 'dropped')
    if (done.length <= keep) return
    done.sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    for (const r of done.slice(0, done.length - keep)) rows.delete(r.id)
  }

  /** Root agent ended: publish its last state, then free the bookkeeping. */
  forgetRoot(root: string): void {
    this.runs.delete(root)
    this.rootAgents.delete(root)
    this.publisher?.forget(root)
  }

  /** The panel snapshot of one tree (also the data behind `/swarm-status`). */
  status(root: string): SwarmStatus {
    const agent = this.rootAgent(root)
    const tree = agent ? this.treeFree(agent, root) : { running: 0, limit: (() => { try { return this.ctx.subagents.maxActiveSubagents } catch { return 0 } })() }
    const queuedByTier = (tier: Tier) => this.pending.filter(p => p.root === root && p.requestedTier === tier).length
    const tiers: TierRow[] = (['cheap', 'standard', 'strong'] as const).map(tier => ({
      tier, running: this.tracker.tierLoad(root, tier), max: this.config.tiers[tier].maxConcurrent, queued: queuedByTier(tier),
    }))
    const rows = [...this.runs.get(root)?.values() ?? []]
    const order: Record<RunRow['state'], number> = { running: 0, queued: 1, ended: 2, dropped: 2 }
    rows.sort((a, b) => order[a.state] - order[b.state]
      || (order[a.state] === 2 ? (b.endedAt ?? 0) - (a.endedAt ?? 0) : (a.startedAt ?? a.queuedAt ?? 0) - (b.startedAt ?? b.queuedAt ?? 0)))
    const records = this.ledger.records.filter(r => r.root === root)
    const recent = this.config.panel?.recent ?? 10
    const warnings: WarningRow[] = records.filter(r => r.outcome === 'native-warned' || r.outcome === 'native-denied').slice(-5)
      .map(r => ({ at: r.at, outcome: r.outcome as WarningRow['outcome'], text: (r.notes[0] ?? '').replace(/^dsh-swarm：/, '').slice(0, 300) }))
    const ledger: LedgerRow[] = records.slice(-recent).map(r => compact({
      at: r.at, outcome: r.outcome, taskType: r.taskType, difficulty: r.difficulty, requestedTier: r.requestedTier, depth: r.depth,
      tier: r.tier, profile: r.profile, effort: r.effort, child: r.child, note: r.notes[0]?.slice(0, 100),
    }))
    const maxDepth = this.maxDepth()
    return {
      v: STATUS_VERSION, root, at: Date.now(), tiers,
      high: { running: this.tracker.highLoad(root), max: this.effort.highConcurrency, threshold: this.effort.highThreshold },
      tree: { running: tree.running, limit: tree.limit, ...maxDepth !== undefined ? { maxDepth } : {} },
      runs: rows, warnings, ledger,
    }
  }

  /** Working directory of the tree's root agent: where a relative ledger path is resolved. */
  ledgerCwd(agent: Agent | undefined): string | undefined {
    if (!agent) return undefined
    let root: Agent = agent
    try { root = this.ctx.subagents.rootOf(agent) as Agent ?? agent } catch { /* keep agent */ }
    try { return this.cwdOf(root) } catch { return undefined }
  }

  allowedRoutes(): Route[] | undefined {
    try {
      return (this.ctx.get('subagentModelSelection') as { allowedRoutes(): Route[] | undefined } | undefined)?.allowedRoutes()
    } catch { return undefined }
  }

  profileByRoute(route: Pick<Route, 'provider' | 'model'>): Profile | undefined {
    return this.profiles.find(p => p.route.provider === route.provider && p.route.model === route.model)
  }

  // ── tree facts ──────────────────────────────────────────────────────────

  rootId(agent: Agent): string {
    let root: Agent = agent
    try { root = (this.ctx.subagents.rootOf(agent) as Agent | undefined) ?? agent } catch { /* keep agent */ }
    if (this.publisher && !this.rootAgents.has(root.id)) this.rootAgents.set(root.id, root)
    return root.id
  }

  maxDepth(): number | undefined {
    try { return this.ctx.subagents.resolveMaxDepth() } catch { return undefined }
  }

  /** The agent's own effort: its recorded/explicit selection, else the profile's model default. */
  agentEffort(agent: Agent): { id?: string; source: 'selected' | 'model-default' | 'unknown' } {
    const route = currentRoute(agent)
    if (route?.reasoningEffort) return { id: route.reasoningEffort, source: 'selected' }
    const def = route && this.profileByRoute(route)?.defaultEffort
    return def ? { id: def, source: 'model-default' } : { source: 'unknown' }
  }

  /** Highest effort a child of `parent` may run at: depth ceiling and (optionally) the parent's own effort. */
  effortCeiling(parent: Agent): { id: string; why: string } | undefined {
    const parentDepth = depthOf(parent)
    const childDepth = parentDepth + 1
    let best: { id: string; why: string; rank: number } | undefined
    const d = depthCeiling(this.effort.ceilingByDepth, childDepth)
    const dr = canonicalRank(d)
    if (d && dr !== undefined) best = { id: d, why: `深度 ${childDepth} 上限`, rank: dr }
    if (this.effort.childNotAboveParent && (parentDepth >= 1 || this.effort.parentCapAppliesToRoot)) {
      const own = this.agentEffort(parent)
      const r = canonicalRank(own.id)
      if (own.id && r !== undefined && (!best || r < best.rank)) best = { id: own.id, why: '子级不高于父级', rank: r }
    }
    return best ? { id: best.id, why: best.why } : undefined
  }

  treeFree(agent: Agent, root: string): { free: number; running: number; limit: number } {
    try {
      const cap = this.ctx.subagents.capacityOf(agent)
      return { free: cap.limit - cap.running - this.tracker.reservedCount(root), running: cap.running, limit: cap.limit }
    } catch {
      const limit = this.ctx.subagents.maxActiveSubagents
      return { free: limit - this.tracker.reservedCount(root), running: 0, limit }
    }
  }

  // ── prompt ──────────────────────────────────────────────────────────────

  policyText(agent: Agent | undefined): string {
    if (!agent || !this.config.enabled) return ''
    const depth = depthOf(agent)
    if (depth > 0) return childPolicy(depth, this.config.language, this.config.toolName)
    if (!this.config.rootPolicy) return ''
    return rootPolicy({
      toolName: this.config.toolName, tiers: this.config.tiers, taskTypes: this.taskTypes, profiles: this.profiles,
      minStrongReasonChars: this.config.selection.minStrongReasonChars, isolation: this.config.isolation.enabled, language: this.config.language,
      effort: this.effort,
    })
  }

  depthText(agent: Agent | undefined): string {
    if (!agent || !this.config.enabled || !this.config.depthContext) return ''
    const root = this.rootId(agent)
    const t = this.treeFree(agent, root)
    const ceiling = this.effortCeiling(agent)
    const cr = canonicalRank(ceiling?.id)
    const offered = offeredEfforts(this.profiles).filter(id => cr === undefined || (canonicalRank(id) ?? 0) <= cr)
    return depthContext({
      depth: depthOf(agent), maxDepth: this.maxDepth(), toolName: this.config.toolName, running: t.running, limit: t.limit,
      load: this.tracker.snapshot(root), tiers: this.config.tiers, language: this.config.language,
      effort: {
        own: this.agentEffort(agent).id, offered, ...ceiling ? { ceiling } : {},
        highLoad: this.tracker.highLoad(root), highCap: this.effort.highConcurrency, highThreshold: this.effort.highThreshold,
      },
    })
  }

  // ── delegate ────────────────────────────────────────────────────────────

  private decide(args: DelegateArgs, parent: Agent, root: string, exclude?: Set<string>, allowDowngrade = false): Decision {
    const allowed = this.allowedRoutes()
    // With queuing off there is nothing to wait in, so queue-then-downgrade downgrades at once.
    const downgrade = allowDowngrade || !this.config.queue.enabled
    return select({ taskType: args.task_type, difficulty: args.difficulty ?? 'medium', reason: args.reason ?? '', ...args.profile ? { profile: args.profile } : {}, ...args.reasoning_effort ? { effort: args.reasoning_effort } : {}, ...downgrade ? { allowDowngrade: true } : {} }, {
      profiles: this.profiles, taskTypes: this.taskTypes, tiers: this.config.tiers, policy: this.config.selection,
      ...allowed ? { allowed: (r: Route) => allowed.some(a => a.provider === r.provider && a.model === r.model) } : {},
      healthy: p => this.health.healthy(routeKey(p.route)),
      tierLoad: tier => this.tracker.tierLoad(root, tier),
      profileLoad: id => this.tracker.profileLoad(root, id),
      treeFree: this.treeFree(parent, root).free,
      ...exclude ? { exclude } : {},
      effort: this.effortContext(parent, root),
    })
  }

  private effortContext(parent: Agent, root: string): EffortContext {
    const ceiling = this.effortCeiling(parent)
    return { policy: this.effort, ...ceiling ? { ceiling } : {}, highLoad: this.tracker.highLoad(root) }
  }

  private record(parent: Agent, root: string, args: DelegateArgs, partial: Partial<LedgerRecord> & Pick<LedgerRecord, 'outcome' | 'requestedTier'>): void {
    this.ledger.add({
      at: new Date().toISOString(), root, parent: parent.id, depth: depthOf(parent) + 1, taskType: args.task_type,
      difficulty: args.difficulty ?? 'medium', reason: args.reason ?? '', notes: [], ...partial,
    }, this.ledgerCwd(parent))
  }

  async delegate(args: DelegateArgs, parent: Agent, signal: AbortSignal): Promise<DelegateResult> {
    await this.ready
    const maxDepth = this.maxDepth()
    const depth = depthOf(parent)
    if (maxDepth !== undefined && depth + 1 > maxDepth) {
      throw new Error(`委派深度已到上限：当前 ${depth}，上限 ${maxDepth}。不要再委派，直接完成这项工作。`)
    }
    const root = this.rootId(parent)
    if (this.profiles.length === 0) {
      // No profiles: delegate still works, the child inherits the parent's route.
      const notes = ['没有模型档案，子代理继承父级模型。']
      let effort: EffortChoice | undefined
      if (args.reasoning_effort) {
        const ceiling = this.effortCeiling(parent)
        let id = args.reasoning_effort
        const r = canonicalRank(id); const cr = canonicalRank(ceiling?.id)
        if (ceiling && r !== undefined && cr !== undefined && r > cr) { notes.push(`思考强度 ${id} 超过上限 ${ceiling.id}（${ceiling.why}），按 ${ceiling.id} 派。`); id = ceiling.id }
        effort = { id, requested: args.reasoning_effort, source: 'explicit', factor: 1, effectiveCost: 0, accountingTier: 'standard', high: (canonicalRank(id) ?? 0) >= (canonicalRank(this.effort.highThreshold) ?? 4) }
        notes.push('没有档案信息，无法核对该模型是否支持这个强度；不支持时 DSH 会拒绝启动。')
      }
      return this.startOn(args, parent, root, undefined, 'standard', 'standard', notes, signal, 0, new Set(), effort)
    }
    const decision = this.decide(args, parent, root)
    return this.act(decision, args, parent, root, signal, 0, new Set())
  }

  private async act(decision: Decision, args: DelegateArgs, parent: Agent, root: string, signal: AbortSignal, attempt: number, tried: Set<string>): Promise<DelegateResult> {
    if (decision.kind === 'reject') {
      this.record(parent, root, args, { outcome: 'rejected', requestedTier: '-', notes: decision.notes })
      throw new Error(`没有派出去：${decision.notes.join(' ')}`)
    }
    if (decision.kind === 'queue') {
      if (!this.config.queue.enabled) {
        this.record(parent, root, args, { outcome: 'rejected', requestedTier: decision.requestedTier, notes: decision.notes })
        throw new Error(`没有派出去：${decision.notes.join(' ')} 排队已关闭；等已有子代理完成后再派，或自己先做。`)
      }
      const ticket = `q${++this.seq}`
      const tierHold = this.config.selection.onTierFull === 'queue-then-downgrade' && this.treeFree(parent, root).free > 0
      const enqueuedAt = Date.now()
      this.pending.push({ ticket, args, parent, root, enqueuedAt, controller: new AbortController(), tierHold, requestedTier: decision.requestedTier })
      this.setRun(root, { id: ticket, source: 'swarm', state: 'queued', description: args.description, taskType: args.task_type, difficulty: args.difficulty ?? 'medium', requestedTier: decision.requestedTier, depth: depthOf(parent) + 1, queuedAt: enqueuedAt })
      const position = this.pending.filter(p => p.root === root).length
      const holdNote = tierHold ? `等待超过 ${Math.round(this.config.queue.downgradeAfterMs / 1000)} 秒仍满就自动降档启动。` : ''
      if (tierHold) this.schedule(root, this.config.queue.downgradeAfterMs + 50)
      this.schedule(root, this.config.queue.maxWaitMs + 50)
      this.record(parent, root, args, { outcome: 'queued', requestedTier: decision.requestedTier, notes: decision.notes })
      return { kind: 'queued', ticket, position, requested_tier: decision.requestedTier,
        notes: [...decision.notes, `已排队（第 ${position} 位），有空位时自动启动${holdNote ? `；${holdNote}` : '。'}完成后照常通知你。不要重复派发；没别的事就结束本轮。`] }
    }
    tried.add(decision.profile.id)
    try {
      return await this.startOn(args, parent, root, decision.profile, decision.tier, decision.requestedTier, decision.notes, signal, attempt, tried, decision.effort)
    } catch (error) {
      const message = String((error as Error).message ?? error)
      const code = (error as { code?: string }).code
      if (code === 'ACTIVATION_LIMIT_REACHED') return this.act({ kind: 'queue', requestedTier: decision.requestedTier, notes: [...decision.notes, '子代理树已满。'] }, args, parent, root, signal, attempt, tried)
      if (isProviderFailure(message) || /MODEL|LLM_|route/i.test(code ?? '')) {
        this.health.markDown(routeKey(decision.profile.route), message)
        if (attempt < this.config.health.maxRetries) {
          const next = this.decide(args, parent, root, tried)
          if (next.kind === 'start') next.notes.unshift(`${decision.profile.id} 启动失败（${message.slice(0, 120)}），改用同类备选。`)
          return this.act(next, args, parent, root, signal, attempt + 1, tried)
        }
      }
      throw error
    }
  }

  private async startOn(args: DelegateArgs, parent: Agent, root: string, profile: Profile | undefined, tier: Tier, requestedTier: Tier, notes: string[], signal: AbortSignal, attempt: number, tried: Set<string>, effort?: EffortChoice): Promise<DelegateResult> {
    const slot = effort?.accountingTier ?? tier
    const reservation = this.tracker.reserve(root, { tier: slot, profileId: profile?.id ?? '(inherit)', ...effort?.id ? { effort: effort.id } : {}, ...effort?.high ? { high: true } : {} })
    // A reserved child id lets subagent/start recognize this child; rc.1 allows it only for local (continuable) backends.
    const local = (() => { try { return (this.ctx.subagents.getProvider(this.config.provider) as { continuable?: boolean } | undefined)?.continuable === true } catch { return false } })()
    const childId = local ? randomUUID() : undefined
    if (childId) this.expecting.add(childId)
    let worktree: WorktreeEntry | undefined
    let prompt = args.prompt
    try {
      if (args.isolation === 'worktree' && this.config.isolation.enabled) {
        const cwd = this.cwdOf(parent)
        const name = (args.name ?? `w${this.seq + 1}`).replace(/[^a-z0-9-]/gi, '-').toLowerCase()
        worktree = await createWorktree({ cwd, root: this.config.isolation.root, branchPrefix: this.config.isolation.branchPrefix, base: this.config.isolation.base, run: this.runIdOf(root), name: attempt > 0 ? `${name}-r${attempt}` : name })
        this.worktrees.set(root, [...this.worktrees.get(root) ?? [], worktree])
        prompt += `\n\n[dsh-swarm] 你在独立的 git worktree 里工作：${worktree.path}（分支 ${worktree.branch}）。只改这个目录。完成后尽量在该分支提交；没提交的改动会在合并前由主代理代为提交。最终回答写明：改了哪些文件、测试结果、未完成项。`
      }
      const maxDepth = this.maxDepth()
      const effortId = effort ? effort.id : profile?.pinnedEffort
      const agentOptions = profile
        ? { provider: profile.route.provider, model: profile.route.model, ...effortId ? { reasoningEffort: effortId as never } : {} }
        : effortId ? { reasoningEffort: effortId as never } : undefined
      const activation: SubagentActivation = await this.ctx.subagents.startActivation({
        ...childId ? { childId: childId as never } : {},
        provider: this.config.provider,
        label: args.description,
        ...args.name ? { name: attempt > 0 ? `${args.name}-r${attempt}`.slice(0, 32) : args.name } : {},
        prompt: [{ type: 'text', text: prompt }],
        parent,
        ...agentOptions ? { agentOptions } : {},
        ...maxDepth !== undefined ? { maxDepth } : {},
        ...worktree ? { cwd: worktree.path } : {},
        signal,
        delivery: 'parent',
      })
      reservation.bind(activation.childId)
      const started: Started = { childId: activation.childId, name: activation.name, root, parent, args, ...profile ? { profile } : {}, tier, attempt, tried, ...worktree ? { worktree } : {} }
      this.started.set(activation.childId, started)
      const origin = this.queueOrigin.get(args)
      if (origin) { this.queueOrigin.delete(args); this.dropRun(root, origin.ticket) }
      this.setRun(root, {
        id: activation.childId, name: activation.name, description: args.description, source: 'swarm', state: 'running',
        ...profile ? { profile: profile.id, model: routeKey(profile.route) } : { profile: '(inherit)' },
        effort: effort?.id ?? profile?.pinnedEffort, tier, requestedTier, downgraded: tier !== requestedTier,
        taskType: args.task_type, difficulty: args.difficulty ?? 'medium', depth: depthOf(parent) + 1,
        ...origin ? { queuedAt: origin.queuedAt } : {}, startedAt: Date.now(),
      })
      activation.result.then(result => this.onSettled(started, result), error => this.onSettled(started, { output: [], stopReason: 'error', diagnostic: String(error) }))
      this.record(parent, root, args, {
        outcome: attempt > 0 ? 'retried' : 'started', requestedTier, tier, child: activation.name, notes,
        ...profile ? { profile: profile.id, route: routeKey(profile.route) } : {},
        ...effortFields(effort, profile),
      })
      return {
        kind: 'activation', name: activation.name, tier, profile: profile?.id ?? '(inherit)', requested_tier: requestedTier, notes,
        ...worktree ? { worktree: worktree.path, branch: worktree.branch } : {},
        ...effort ? {
          ...effort.id ? { effort: effort.id } : {}, requested_effort: effort.requested, effort_source: effort.source,
          ...profile ? { effective_cost: effort.effectiveCost, accounting_tier: effort.accountingTier } : {},
        } : profile?.pinnedEffort ? { effort: profile.pinnedEffort } : {},
      }
    } catch (error) {
      reservation.release()
      throw error
    } finally {
      if (childId) this.expecting.delete(childId)
    }
  }

  private runIdOf(root: string): string {
    return root.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase() || 'run'
  }

  cwdOf(agent: Agent): string {
    try {
      const wd = this.ctx.get('workingDirectory') as { get(session: unknown): string } | undefined
      if (wd) return wd.get(agent.session)
    } catch { /* fall through */ }
    return (agent.session?.header?.cwd as string | undefined) ?? process.cwd()
  }

  private notify(agent: Agent, text: string, wake: boolean): void {
    const message = { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'dsh-swarm', form: 'notice', summary: 'dsh-swarm' } }
    try {
      if (this.ctx.get('agents')?.get(agent.id) !== agent) return
      if (wake) agent.steer(message as never)
      else agent.inject(message as never)
    } catch (error) {
      this.ctx.logger.warn(`dsh-swarm: notice failed: ${String(error)}`)
    }
  }

  private onSettled(started: Started, result: SubagentResult): void {
    this.started.delete(started.childId)
    this.tracker.end(started.root, started.childId)
    this.patchRun(started.root, started.childId, { state: 'ended', endedAt: Date.now(), stopReason: result.stopReason })
    const failureText = `${result.diagnostic ?? ''}\n${textOf(result)}`
    const failed = started.profile
    if (result.stopReason === 'error' && failed && isProviderFailure(failureText)) {
      this.health.markDown(routeKey(failed.route), (result.diagnostic ?? '').slice(0, 200))
      if (this.config.health.autoRetry && started.attempt < this.config.health.maxRetries) {
        const decision = this.decide(started.args, started.parent, started.root, started.tried)
        if (decision.kind === 'start') {
          void this.act(decision, { ...started.args, name: started.args.name ?? started.name.split('/').pop() }, started.parent, started.root, new AbortController().signal, started.attempt + 1, started.tried)
            .then((r) => {
              if (r.kind === 'activation') this.notify(started.parent, `[dsh-swarm] 子代理 ${started.name} 在 ${failed.id} 上因供应商不可用或额度问题失败，已自动改派到 ${r.profile}（${r.tier}），新名字 ${r.name}。不要重复派发，等它的结果。`, false)
            })
            .catch((error: unknown) => this.notify(started.parent, `[dsh-swarm] 子代理 ${started.name} 失败后自动改派也失败：${String(error)}`, true))
        }
      }
    }
    this.drain(started.root)
  }

  /** Native child observed at start (e.g. via `subagent`): count it under its route's tier. */
  onChildStart(info: SubagentRunInfo): void {
    if (this.expecting.has(info.id) || this.started.has(info.id) || this.tracker.has(info.id)) return
    const child = info.local ? this.ctx.get('agents')?.get(info.id) as Agent | undefined : undefined
    if (!child) {
      // External backend (no local Agent): list it on the panel under its parent's tree; it takes no tier slot.
      const parent = this.ctx.get('agents')?.get(info.parentSessionId) as Agent | undefined
      if (parent) this.setRun(this.rootId(parent), { id: info.id, name: info.id, source: 'native', state: 'running', model: info.provider, depth: depthOf(parent) + 1, startedAt: Date.now() })
      return
    }
    const route = currentRoute(child)
    const profile = route && this.profileByRoute(route)
    const effort = route?.reasoningEffort ?? profile?.defaultEffort
    const high = this.isHigh(effort, profile)
    const root = this.rootId(child)
    // Every native child is listed on the panel; only profiled or high-effort ones count toward the slots.
    this.setRun(root, {
      id: info.id, name: (child as { name?: string }).name ?? info.id, source: 'native', state: 'running',
      ...profile ? { profile: profile.id, tier: profile.tier } : {}, ...route ? { model: routeKey(route) } : {},
      effort, depth: depthOf(child), startedAt: Date.now(),
    })
    if (!profile && !high) return
    this.tracker.add(root, info.id, { ...profile ? { tier: profile.tier } : {}, profileId: profile?.id ?? '(native)', ...effort ? { effort } : {}, ...high ? { high: true } : {} })
    this.ledger.add({
      at: new Date().toISOString(), root, parent: '-', depth: depthOf(child), child: info.id, taskType: '(native)', difficulty: '-', requestedTier: '-',
      reason: '', outcome: 'native-allowed', notes: [], ...profile ? { tier: profile.tier, profile: profile.id, route: routeKey(profile.route) } : {},
      ...effort ? { effort } : {}, effortSource: route?.reasoningEffort ? 'inherited' : 'default', highEffort: high,
    }, this.ledgerCwd(child))
  }

  isHigh(effort: string | undefined, profile?: Pick<Profile, 'efforts'>): boolean {
    const r = profile ? rankOf(profile, effort) : canonicalRank(effort)
    return r !== undefined && r >= (canonicalRank(this.effort.highThreshold) ?? 4)
  }

  onChildEnd(info: SubagentRunEndInfo): void {
    if (this.started.has(info.id)) return
    this.patchRun(undefined, info.id, { state: 'ended', endedAt: Date.now(), stopReason: info.stopReason })
    this.tracker.end(undefined, info.id)
    for (const root of new Set(this.pending.map(p => p.root))) this.drain(root)
  }

  /** Start queued delegations of one tree in FIFO order while capacity allows. */
  drain(root: string): void {
    const now = Date.now()
    for (const item of [...this.pending]) {
      if (item.root !== root) continue
      if (this.ctx.get('agents')?.get(item.parent.id) !== item.parent) {
        this.pending.splice(this.pending.indexOf(item), 1)
        this.patchRun(root, item.ticket, { state: 'dropped', endedAt: now, stopReason: 'parent-gone' })
        continue
      }
      if (now - item.enqueuedAt > this.config.queue.maxWaitMs) {
        this.pending.splice(this.pending.indexOf(item), 1)
        this.patchRun(root, item.ticket, { state: 'dropped', endedAt: now, stopReason: 'queue-timeout' })
        this.record(item.parent, root, item.args, { outcome: 'queue-dropped', requestedTier: '-', notes: ['排队超时'] })
        this.notify(item.parent, `[dsh-swarm] 排队的任务「${item.args.description}」（${item.ticket}）等待超时，已取消。需要的话重新派发或自己做。`, true)
        continue
      }
      const waited = now - item.enqueuedAt
      const downgrade = item.tierHold && waited >= this.config.queue.downgradeAfterMs
      const decision = this.decide(item.args, item.parent, root, undefined, downgrade)
      if (decision.kind !== 'start') break
      if (downgrade && decision.tier !== decision.requestedTier) decision.notes.unshift(`排队 ${Math.round(waited / 1000)} 秒后 ${decision.requestedTier} 档仍满，降档启动。`)
      this.pending.splice(this.pending.indexOf(item), 1)
      this.queueOrigin.set(item.args, { ticket: item.ticket, queuedAt: item.enqueuedAt })
      void this.act(decision, item.args, item.parent, root, item.controller.signal, 0, new Set())
        .then(() => this.record(item.parent, root, item.args, { outcome: 'queue-started', requestedTier: decision.requestedTier, tier: decision.tier, profile: decision.profile.id, notes: [item.ticket], ...effortFields(decision.effort, decision.profile) }))
        .catch((error: unknown) => {
          this.queueOrigin.delete(item.args)
          this.patchRun(root, item.ticket, { state: 'dropped', endedAt: Date.now(), stopReason: 'start-failed' })
          this.notify(item.parent, `[dsh-swarm] 排队的任务「${item.args.description}」（${item.ticket}）启动失败：${String(error)}`, true)
        })
        .finally(() => {
          // Re-queued (tree full again) instead of started: the old ticket row is superseded by the new one.
          if (this.queueOrigin.get(item.args)?.ticket === item.ticket) { this.queueOrigin.delete(item.args); this.dropRun(root, item.ticket) }
        })
    }
  }

  pendingCount(root?: string): number { return root ? this.pending.filter(p => p.root === root).length : this.pending.length }

  // ── native subagent guard ───────────────────────────────────────────────

  /**
   * Check a native `subagent` call. Returns the problem (a reason pointing at swarm_delegate), or undefined when
   * the call is fine. `nativeSubagent` decides what happens with it: warn = allow and remind, guard = deny.
   */
  guardNative(name: string, rawArgs: unknown, agent: Agent | undefined): string | undefined {
    if (this.config.nativeSubagent === 'allow' || !agent || !this.config.nativeToolNames.includes(name)) return undefined
    const args = (typeof rawArgs === 'string' ? (() => { try { return JSON.parse(rawArgs) } catch { return {} } })() : rawArgs ?? {}) as { provider?: string; model?: string; reasoning_effort?: string }
    const root = this.rootId(agent)
    const t = this.config.toolName
    const ep = this.effort
    const highCapFull = ep.highConcurrency > 0 && this.tracker.highLoad(root) >= ep.highConcurrency
    const ceiling = this.effortCeiling(agent)
    let profile: Profile | undefined
    let effort: string | undefined
    let inherited = false
    if (args.provider && args.model) {
      if (this.profiles.length > 0) {
        profile = this.profileByRoute({ provider: args.provider, model: args.model })
        if (!profile) return `dsh-swarm：路由 ${args.provider}/${args.model} 不在模型档案里。请改用 \`${t}\`（填 task_type、difficulty、reason，由插件选模型），或把这个模型加进档案。`
        if (profile.tier === 'strong') return `dsh-swarm：${profile.id} 属于 strong 档（≈Pro），需要写理由。请改用 \`${t}\` 并在 reason 里说明为什么便宜档做不好。`
      }
      // rc.1: an explicit route without reasoning_effort clears the parent's effort; the model default applies.
      effort = args.reasoning_effort ?? profile?.defaultEffort
      if (args.reasoning_effort && ceiling) {
        const r = canonicalRank(args.reasoning_effort); const cr = canonicalRank(ceiling.id)
        if (r !== undefined && cr !== undefined && r > cr) return `dsh-swarm：思考强度 ${args.reasoning_effort} 超过上限 ${ceiling.id}（${ceiling.why}）。降低 reasoning_effort，或改用 \`${t}\`（会自动限到上限）。`
      }
    } else {
      const settingsDefault = (() => { try { return (this.ctx.get('subagentModelSelection') as { defaultRoute(): Route | undefined } | undefined)?.defaultRoute() } catch { return undefined } })()
      // rc.1 tool-subagent: the settings default route clears inherited effort; otherwise the child inherits the parent's route and effort.
      const route = settingsDefault ?? currentRoute(agent)
      profile = route && this.profileByRoute(route)
      effort = settingsDefault ? profile?.defaultEffort : (currentRoute(agent)?.reasoningEffort ?? profile?.defaultEffort)
      inherited = !settingsDefault
      if (this.profiles.length > 0 && this.config.denyInheritedStrong && profile?.tier === 'strong') return `dsh-swarm：不指定模型时，子代理会继承你当前的模型 ${profile.id}（strong 档，≈Pro）。请改用 \`${t}\` 按任务类型选档；确实需要 strong 时在 reason 里写明理由。`
    }
    const high = this.isHigh(effort, profile)
    if (high && inherited && !args.reasoning_effort) {
      if (ep.nativeInheritedHigh === 'deny') return `dsh-swarm：不指定强度时，子代理会继承你当前的思考强度 ${effort}（≥${ep.highThreshold}）。请改用 \`${t}\`（按任务类型给默认强度），或在 subagent 里写明 provider/model/reasoning_effort。`
      if (ep.nativeInheritedHigh === 'deny-when-full' && highCapFull) return `dsh-swarm：高强度子代理已满（上限 ${ep.highConcurrency}），而这次会继承你的强度 ${effort}。请改用 \`${t}\`（会自动降强度）。`
    } else if (high && args.reasoning_effort && highCapFull) {
      return `dsh-swarm：高强度子代理已满（≥${ep.highThreshold}，上限 ${ep.highConcurrency}）。降低 reasoning_effort，或改用 \`${t}\`（会自动降强度）。`
    }
    if (profile) {
      const cap = this.config.tiers[profile.tier].maxConcurrent
      if (this.tracker.tierLoad(root, profile.tier) >= cap) return `dsh-swarm：${profile.tier} 档已满（上限 ${cap}）。等已有子代理完成，或改用 \`${t}\`（会自动降档或排队）。`
    }
    return undefined
  }

  // ── merge ───────────────────────────────────────────────────────────────

  async merge(agent: Agent, names: string[] | undefined, cleanup: boolean): Promise<unknown> {
    const root = this.rootId(agent)
    const all = this.worktrees.get(root) ?? []
    const chosen = names?.length ? all.filter(e => names.includes(e.name) || names.includes(e.branch)) : all
    if (chosen.length === 0) return { merged: [], conflicts: [], skipped: [], error: '这个会话没有可合并的 worktree。' }
    const busy = chosen.filter(e => [...this.started.values()].some(s => s.worktree === e))
    if (busy.length > 0) return { merged: [], conflicts: [], skipped: busy.map(e => ({ name: e.name, branch: e.branch, why: '子代理还在运行' })), error: '还有子代理在这些 worktree 里运行；等它们完成后再合并。' }
    return mergeSerial(chosen, { commitDirty: this.config.isolation.commitDirty, cleanup })
  }
}

export { DEPTH_ORDER_FALLBACK, SECTION_ORDER }

function effortFields(effort: EffortChoice | undefined, profile: Profile | undefined): Partial<LedgerRecord> {
  if (!effort) return profile?.pinnedEffort ? { effort: profile.pinnedEffort, effortSource: 'default' } : {}
  return {
    ...effort.id ? { effort: effort.id } : {}, requestedEffort: effort.requested, effortSource: effort.source,
    effortFactor: effort.factor, ...profile ? { effectiveCost: effort.effectiveCost, accountingTier: effort.accountingTier } : {}, highEffort: effort.high,
  }
}
