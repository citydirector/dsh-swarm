/**
 * Measured token usage of subagents, and the cache hit ratio used to fold cache
 * prices into cost.
 *
 * Sources (DSH session events, structural reads only, no runtime import):
 * - `assistant/message` carries the step's `usage` (TokenUsage) when the adapter
 *   reported it; `message.source.provider/model` names the route;
 * - `assistant/attempt` is a failed / retried / cancelled attempt that committed
 *   no message but may still be billed; its usage is the last `usage` chunk of
 *   its stream (raw `{ type: 'chunk', chunk: { type: 'usage', usage } }` record).
 * TokenUsage counts are disjoint: `inputTokens` is uncached input only; cache
 * reads and writes are separate. A record with a malformed count (negative,
 * non-integer, non-number) is dropped as a whole and counted in `skipped`.
 *
 * Bookkeeping:
 * - per root session: one row per child, and one rolling window per profile of
 *   the last N calls' (input, cacheRead, cacheWrite) — hit ratio token-weighted;
 * - global: per-profile totals, persisted atomically (temp file + rename).
 * Child sessions are folded incrementally from a per-child sequence cursor, so a
 * running child's finished steps count before its next sibling is routed, and
 * no event is ever counted twice.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Price } from './types.ts'
import { clampHit } from './price-tier.ts'
import { tr } from './i18n.ts'
import type { Lang } from './i18n.ts'

export interface TokenCounts {
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningTokens: number
}

export interface UsageTotals extends TokenCounts { calls: number }

export const UNKNOWN_ROUTE = '(unknown)'

export const emptyTotals = (): UsageTotals => ({ calls: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 })

export function addTotals(into: UsageTotals, add: UsageTotals): UsageTotals {
  into.calls += add.calls
  into.inputTokens += add.inputTokens
  into.cacheReadTokens += add.cacheReadTokens
  into.cacheWriteTokens += add.cacheWriteTokens
  into.outputTokens += add.outputTokens
  into.reasoningTokens += add.reasoningTokens
  return into
}

const callTotals = (c: TokenCounts): UsageTotals => ({ calls: 1, ...c })
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const errorText = (error: unknown): string => String((error as Error)?.message ?? error)

/** TokenUsage → counts, or undefined when any present count is malformed (the whole record is dropped). */
export function validUsage(u: unknown): TokenCounts | undefined {
  if (!u || typeof u !== 'object' || Array.isArray(u)) return undefined
  const r = u as Record<string, unknown>
  const opt = (k: string) => r[k] === undefined || isCount(r[k])
  if (!isCount(r.inputTokens) || !isCount(r.outputTokens) || !opt('cacheReadTokens') || !opt('cacheWriteTokens') || !opt('reasoningTokens')) return undefined
  return {
    inputTokens: r.inputTokens as number, outputTokens: r.outputTokens as number,
    cacheReadTokens: (r.cacheReadTokens as number | undefined) ?? 0,
    cacheWriteTokens: (r.cacheWriteTokens as number | undefined) ?? 0,
    reasoningTokens: (r.reasoningTokens as number | undefined) ?? 0,
  }
}

/** Usage of an attempt stream: the last raw `usage` chunk (same rule as the Host's lastAssistantStreamChunk). */
export function streamUsage(stream: unknown): unknown {
  if (!Array.isArray(stream)) return undefined
  for (let i = stream.length - 1; i >= 0; i--) {
    const r = stream[i] as { type?: string; chunk?: { type?: string; usage?: unknown } } | undefined
    if (r?.type === 'chunk' && r.chunk?.type === 'usage') return r.chunk.usage
  }
  return undefined
}

export interface EventLike { type: string; seq?: number; data?: unknown }

function routeOf(source: unknown): string | undefined {
  const s = source as { provider?: unknown; model?: unknown } | undefined
  return typeof s?.provider === 'string' && typeof s.model === 'string' && s.provider && s.model ? `${s.provider}/${s.model}` : undefined
}

export interface FoldResult {
  byRoute: Record<string, UsageTotals>
  /** Every counted call in order, with the route it is attributed to. */
  calls: Array<{ route: string; counts: TokenCounts }>
  /** Usage records dropped for malformed counts. */
  skipped: number
  /** Sequence number after the last event seen (the next cursor), when events carry `seq`. */
  nextSeq?: number
  /** Route of the last assistant message seen (attributes later attempts). */
  lastRoute?: string
}

/**
 * Sum the usage in a slice of session events. Attempts have no route of their own: they take the last
 * message route seen (also across slices via `lastRoute`), else `defaultRoute`, else UNKNOWN_ROUTE.
 * `isOwn` skips events of a fork-inherited prefix (they were billed to the parent).
 */
export function foldUsage(events: readonly EventLike[], opts: { defaultRoute?: string; lastRoute?: string; isOwn?: (seq: number) => boolean } = {}): FoldResult {
  const out: FoldResult = { byRoute: {}, calls: [], skipped: 0 }
  let last = opts.lastRoute
  for (const e of events) {
    if (typeof e.seq === 'number') out.nextSeq = Math.max(out.nextSeq ?? 0, e.seq + 1)
    if (opts.isOwn && typeof e.seq === 'number' && !opts.isOwn(e.seq)) continue
    let raw: unknown
    let route: string | undefined
    if (e.type === 'assistant/message') {
      const d = e.data as { usage?: unknown; message?: { source?: unknown } } | undefined
      route = routeOf(d?.message?.source)
      if (route) last = route
      raw = d?.usage
    } else if (e.type === 'assistant/attempt') {
      raw = streamUsage((e.data as { stream?: unknown } | undefined)?.stream)
    } else continue
    if (raw === undefined) continue
    const counts = validUsage(raw)
    if (!counts) { out.skipped++; continue }
    const r = route ?? last ?? opts.defaultRoute ?? UNKNOWN_ROUTE
    addTotals(out.byRoute[r] ??= emptyTotals(), callTotals(counts))
    out.calls.push({ route: r, counts })
  }
  if (last !== undefined) out.lastRoute = last
  return out
}

/** cacheRead / (input + cacheRead + cacheWrite); undefined without input tokens. */
export function hitRatio(t: Pick<TokenCounts, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): number | undefined {
  const d = t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens
  return d > 0 ? t.cacheReadTokens / d : undefined
}

/** USD spent: cache reads and writes at their prices, else at the input price (never cheaper for missing data). */
export function spend(t: TokenCounts, price: Price): number {
  return (t.inputTokens * price.input + t.cacheReadTokens * (price.cacheRead ?? price.input)
    + t.cacheWriteTokens * (price.cacheWrite ?? price.input) + t.outputTokens * price.output) / 1e6
}

/**
 * Spend over routes. A route without a price is not estimated: its tokens still count, the route is
 * listed in `unpriced`, and `cost` covers priced routes only.
 */
export function priceRoutes(byRoute: Record<string, UsageTotals>, priceOf: (route: string) => Price | undefined): { cost: number; perRoute: Record<string, number>; unpriced: string[] } {
  let cost = 0
  const perRoute: Record<string, number> = {}
  const unpriced: string[] = []
  for (const [route, t] of Object.entries(byRoute)) {
    const price = priceOf(route)
    if (!price) { unpriced.push(route); continue }
    perRoute[route] = spend(t, price)
    cost += perRoute[route]!
  }
  return { cost, perRoute, unpriced }
}

/** Rolling window of the last `cap` calls; the ratio is token-weighted (Σ cacheRead / Σ input-side tokens). */
export class HitWindow {
  private readonly items: Array<Pick<TokenCounts, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>> = []
  private sum = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  constructor(readonly cap: number) {}

  push(c: Pick<TokenCounts, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): void {
    if (this.cap <= 0) return
    const item = { inputTokens: c.inputTokens, cacheReadTokens: c.cacheReadTokens, cacheWriteTokens: c.cacheWriteTokens }
    this.items.push(item)
    this.sum.inputTokens += item.inputTokens; this.sum.cacheReadTokens += item.cacheReadTokens; this.sum.cacheWriteTokens += item.cacheWriteTokens
    while (this.items.length > this.cap) {
      const old = this.items.shift()!
      this.sum.inputTokens -= old.inputTokens; this.sum.cacheReadTokens -= old.cacheReadTokens; this.sum.cacheWriteTokens -= old.cacheWriteTokens
    }
  }

  get calls(): number { return this.items.length }
  ratio(): number | undefined { return hitRatio(this.sum) }
  totals(): Pick<TokenCounts, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'> { return { ...this.sum } }
}

export type HitSource = 'user-profile' | 'user-global' | 'session' | 'global' | 'default'
export interface HitChoice { ratio: number; source: HitSource; calls?: number }

/**
 * Cache hit ratio for cost folding, first match wins (hand-written values beat measurements):
 * 1. the profile's own `cacheHitRatio`; 2. the global `usage.cacheHitRatio` (written, 0 included);
 * 3. this root session's window for the profile with ≥ minCalls calls; 4. the global measured total with
 * ≥ minCalls calls; 5. 0 (`default`, the list-price result). Measured ratios need input tokens to exist.
 */
export function chooseHitRatio(input: {
  profile?: number
  global?: number
  session?: { calls: number; ratio?: number | undefined }
  measured?: { calls: number; ratio?: number | undefined }
  minCalls: number
}): HitChoice {
  if (typeof input.profile === 'number') return { ratio: clampHit(input.profile), source: 'user-profile' }
  if (typeof input.global === 'number') return { ratio: clampHit(input.global), source: 'user-global' }
  const min = Math.max(1, input.minCalls)
  const s = input.session
  if (s && s.calls >= min && s.ratio !== undefined) return { ratio: clampHit(s.ratio), source: 'session', calls: s.calls }
  const g = input.measured
  if (g && g.calls >= min && g.ratio !== undefined) return { ratio: clampHit(g.ratio), source: 'global', calls: g.calls }
  return { ratio: 0, source: 'default' }
}

// ── global store (persisted) ───────────────────────────────────────────────

export interface UsageFile { v: 1; updatedAt: string; profiles: Record<string, UsageTotals> }

function readTotals(v: unknown): UsageTotals | undefined {
  if (!v || typeof v !== 'object') return undefined
  const r = v as Record<string, unknown>
  const keys = ['calls', 'inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'reasoningTokens'] as const
  if (!keys.every(k => isCount(r[k]))) return undefined
  return Object.fromEntries(keys.map(k => [k, r[k]])) as unknown as UsageTotals
}

/**
 * Global per-profile totals. Loading is asynchronous; increments made before it finishes are kept and the
 * loaded totals are added to them. A missing file starts empty silently; an unreadable or corrupt one
 * starts empty with a warning (and is replaced on the next save). Never throws into a delegation.
 */
export class UsageStore {
  readonly totals = new Map<string, UsageTotals>()
  private readonly loading: Promise<void>
  private writing: Promise<void> = Promise.resolve()
  /** Number of saves that reached rename (tests, diagnostics). */
  saves = 0

  private readonly warn: (message: string) => void
  private readonly L: (zh: string, en: string) => string

  /** `language` picks the wording of the warnings; English by default. */
  constructor(readonly file: string, warn: (message: string) => void = () => {}, language: Lang = 'en') {
    this.L = tr(language)
    // A failing logger must not turn a usage problem into an unhandled rejection.
    this.warn = (message) => { try { warn(message) } catch { /* ignore */ } }
    this.loading = file ? this.load().catch(() => undefined) : Promise.resolve()
  }

  private async load(): Promise<void> {
    let text: string
    try { text = await readFile(this.file, 'utf8') } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') { const why = String((error as Error)?.message ?? error); this.warn(this.L(`dsh-swarm: 用量文件 ${this.file} 无法读取，从空数据开始：${why}`, `dsh-swarm: usage file ${this.file} unreadable, starting empty: ${why}`)) }
      return
    }
    let data: Partial<UsageFile>
    try { data = JSON.parse(text) as Partial<UsageFile> } catch (error) {
      const why = String((error as Error)?.message ?? error)
      this.warn(this.L(`dsh-swarm: 用量文件 ${this.file} 已损坏（${why}），从空数据开始`, `dsh-swarm: usage file ${this.file} is corrupt (${why}), starting empty`))
      return
    }
    if (!data || typeof data !== 'object' || data.v !== 1 || !data.profiles || typeof data.profiles !== 'object' || Array.isArray(data.profiles)) {
      this.warn(this.L(`dsh-swarm: 用量文件 ${this.file} 格式未知，从空数据开始`, `dsh-swarm: usage file ${this.file} has an unknown format, starting empty`))
      return
    }
    const bad: string[] = []
    for (const [key, raw] of Object.entries(data.profiles)) {
      const t = readTotals(raw)
      if (!t) { bad.push(key); continue }
      addTotals(this.totals.get(key) ?? this.set(key), t)
    }
    if (bad.length) this.warn(this.L(`dsh-swarm: 用量文件 ${this.file}：丢弃了格式错误的条目 ${bad.join(', ')}`, `dsh-swarm: usage file ${this.file}: dropped malformed entries ${bad.join(', ')}`))
  }

  private set(key: string): UsageTotals {
    const t = emptyTotals()
    this.totals.set(key, t)
    return t
  }

  ready(): Promise<void> { return this.loading }

  add(key: string, t: UsageTotals): void { addTotals(this.totals.get(key) ?? this.set(key), t) }

  get(key: string): UsageTotals | undefined { return this.totals.get(key) }

  /** Write the totals atomically: a unique temp file next to the target, then rename over it. Serialized. */
  persist(): Promise<void> {
    if (!this.file) return Promise.resolve()
    this.writing = this.writing.then(async () => {
      await this.loading
      const data: UsageFile = { v: 1, updatedAt: new Date().toISOString(), profiles: Object.fromEntries(this.totals) }
      await mkdir(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
      try {
        await writeFile(tmp, `${JSON.stringify(data, null, 1)}\n`, 'utf8')
        await rename(tmp, this.file)
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined)
        throw error
      }
      this.saves++
    }).catch((error: unknown) => { const why = String((error as Error)?.message ?? error); this.warn(this.L(`dsh-swarm: 用量文件写入失败：${why}`, `dsh-swarm: usage file write failed: ${why}`)) })
    return this.writing
  }
}

// ── per-root bookkeeping ───────────────────────────────────────────────────

/**
 * The part of a DSH Session the book reads: `readEvents` (the range is captured when the call starts) and
 * `isOwnSeq` to skip a fork-inherited prefix. The synchronous snapshot readers are deprecated by the Host.
 */
export interface SessionLike {
  readEvents(fromSeq?: number): Promise<readonly EventLike[]>
  isOwnSeq?(seq: number): boolean
}

/**
 * A complete child log read by id (the Host's `ctx.sessionQuery.readSession`, live first, else persisted).
 * Events below `inheritedEventCount` are a fork-inherited prefix.
 */
export interface SessionLog {
  inheritedEventCount: number
  events: readonly EventLike[]
}

export interface ChildUsage {
  id: string
  name: string
  profile?: string
  byRoute: Record<string, UsageTotals>
  skipped: number
  /** No local session could be read (external backend): usage unknown, not zero. */
  unknown: boolean
  ended: boolean
}

interface Cursor {
  root: string
  id: string
  profileId?: string
  defaultRoute?: string
  session?: SessionLike
  next: number
  lastRoute?: string
  /** Some read of this child succeeded (live or by id). */
  readable?: boolean
  /** A read failure was already reported for this child. */
  warned?: boolean
  /** Folds of one child run one after another: a read never starts before the previous one moved the cursor. */
  chain: Promise<boolean>
}

export interface UsageBookOptions {
  windowCalls: number
  /** Profile id serving a route (`provider/model`), when profiled. */
  profileOf(route: string): string | undefined
  store: UsageStore
  /** Child session lookup; undefined = not (yet) available. */
  sessionOf(childId: string): SessionLike | undefined
  /**
   * Fallback read of a child's complete log by id, used when the live Session is missing or fails. The Host
   * settles an activation only after the child Agent left the registry, so the final fold needs this path.
   */
  readLog?(childId: string): Promise<SessionLog | undefined>
  warn?(message: string): void
  /** Language of the warnings; English by default. */
  language?: Lang
}

export class UsageBook {
  private readonly cursors = new Map<string, Cursor>()
  private readonly roots = new Map<string, { children: Map<string, ChildUsage>; windows: Map<string, HitWindow> }>()

  constructor(private readonly options: UsageBookOptions) {}

  get store(): UsageStore { return this.options.store }

  private rootOf(root: string) {
    let r = this.roots.get(root)
    if (!r) { r = { children: new Map(), windows: new Map() }; this.roots.set(root, r) }
    return r
  }

  /**
   * Start following a child session (idempotent). An entry created earlier by markUnknown for the same id
   * is taken over: the host can report a child start before startActivation returns, and the caller of
   * track knows the real name and profile.
   */
  track(root: string, id: string, info: { name: string; profileId?: string; defaultRoute?: string }): void {
    const r = this.rootOf(root)
    const prev = r.children.get(id)
    r.children.set(id, { id, name: info.name, ...info.profileId ? { profile: info.profileId } : {}, byRoute: prev?.byRoute ?? {}, skipped: prev?.skipped ?? 0, unknown: false, ended: prev?.ended ?? false })
    const cursor = this.cursors.get(id)
    if (!cursor) this.cursors.set(id, { root, id, next: 0, chain: Promise.resolve(false), ...info.profileId ? { profileId: info.profileId } : {}, ...info.defaultRoute ? { defaultRoute: info.defaultRoute } : {} })
    else {
      // A repeated call may bring what the first one lacked (the host's start event can precede the activation).
      if (info.profileId) cursor.profileId = info.profileId
      if (info.defaultRoute) cursor.defaultRoute = info.defaultRoute
    }
  }

  /** A child whose session cannot be read (external backend): listed as unknown, never folded. */
  markUnknown(root: string, id: string, name: string): void {
    const r = this.rootOf(root)
    const c = r.children.get(id) ?? { id, name, byRoute: {}, skipped: 0, unknown: true, ended: false }
    c.unknown = true
    r.children.set(id, c)
    this.cursors.delete(id)
  }

  /**
   * Fold the events appended since the child's cursor. Returns whether anything was counted. Calls for one
   * child are serialized on its cursor, so concurrent refreshes read disjoint ranges and count each event once.
   */
  fold(id: string): Promise<boolean> {
    const c = this.cursors.get(id)
    if (!c) return Promise.resolve(false)
    const run = c.chain.then(() => this.foldOnce(c), () => this.foldOnce(c))
    c.chain = run.catch(() => false)
    return run
  }

  private async foldOnce(c: Cursor): Promise<boolean> {
    const id = c.id
    if (this.cursors.get(id) !== c) return false
    c.session ??= this.safeSession(id)
    const session = c.session
    let events: readonly EventLike[] | undefined
    let own: ((seq: number) => boolean) | undefined
    let liveError: unknown
    if (session) {
      try {
        events = await session.readEvents(c.next)
        if (typeof session.isOwnSeq === 'function') own = (seq: number) => session.isOwnSeq!(seq)
      } catch (error) {
        liveError = error
        // A released Agent's Session can stop serving reads; look it up again next time.
        if (c.session === session) c.session = undefined
      }
    }
    if (!events) {
      let log: SessionLog | undefined
      let logError: unknown
      try { log = await this.options.readLog?.(id) } catch (error) { logError = error }
      if (!log) {
        if ((liveError !== undefined || logError !== undefined) && !c.warned) {
          c.warned = true
          const L = tr(this.options.language ?? 'en')
          const why = [liveError !== undefined ? `${L('实时读取', 'live read')}: ${errorText(liveError)}` : '', logError !== undefined ? `${L('日志读取', 'log read')}: ${errorText(logError)}` : ''].filter(Boolean).join('; ')
          this.warn(L(`dsh-swarm: 无法读取子代理 ${id} 的用量（${why}）`, `dsh-swarm: usage of child ${id} could not be read (${why})`))
        }
        return false
      }
      const from = c.next
      // An event without `seq` is placed by its position, so a later read does not count it again.
      events = log.events.filter((e, i) => (typeof e.seq === 'number' ? e.seq : i) >= from)
      const inherited = log.inheritedEventCount
      own = (seq: number) => seq >= inherited
    }
    c.readable = true
    // Released (root forgotten) while the read was in flight: its rows and windows are gone, count nothing.
    if (this.cursors.get(id) !== c) return false
    if (!events.length) return false
    const res = foldUsage(events, { ...c.defaultRoute ? { defaultRoute: c.defaultRoute } : {}, ...c.lastRoute ? { lastRoute: c.lastRoute } : {}, ...own ? { isOwn: own } : {} })
    c.next = res.nextSeq ?? c.next + events.length
    if (res.lastRoute) c.lastRoute = res.lastRoute
    const r = this.rootOf(c.root)
    const child = r.children.get(id)
    if (child) {
      child.skipped += res.skipped
      for (const [route, t] of Object.entries(res.byRoute)) addTotals(child.byRoute[route] ??= emptyTotals(), t)
    }
    for (const call of res.calls) {
      const key = this.options.profileOf(call.route) ?? c.profileId
      if (key) {
        let win = r.windows.get(key)
        if (!win) { win = new HitWindow(this.options.windowCalls); r.windows.set(key, win) }
        win.push(call.counts)
      }
      this.options.store.add(key ?? call.route, callTotals(call.counts))
    }
    return res.calls.length > 0 || res.skipped > 0
  }

  private safeSession(id: string): SessionLike | undefined {
    try { return this.options.sessionOf(id) } catch { return undefined }
  }

  private warn(message: string): void {
    try { this.options.warn?.(message) } catch { /* a failing logger must not break accounting */ }
  }

  /** Fold every followed child of one root (awaited before routing). */
  async refresh(root: string): Promise<boolean> {
    const results = await Promise.all([...this.cursors.values()].filter(c => c.root === root).map(c => this.fold(c.id)))
    return results.some(Boolean)
  }

  /**
   * Child finished: fold the rest (after any fold in flight), then mark it ended and stop following it.
   * A child never readable is marked unknown.
   */
  async end(id: string): Promise<boolean> {
    const c = this.cursors.get(id)
    if (!c) return false
    const changed = await this.fold(id)
    // Followed again under a new cursor while the fold ran: that entry is not this call's to finish.
    const now = this.cursors.get(id)
    if (now && now !== c) return changed
    const child = this.roots.get(c.root)?.children.get(id)
    if (child) { child.ended = true; if (!c.readable) child.unknown = true }
    if (now === c) this.cursors.delete(id)
    return changed
  }

  /** Root of a followed child (undefined once it ended or was never followed). */
  rootOfChild(id: string): string | undefined { return this.cursors.get(id)?.root }

  window(root: string, profileId: string): HitWindow | undefined { return this.roots.get(root)?.windows.get(profileId) }

  children(root: string): ChildUsage[] { return [...this.roots.get(root)?.children.values() ?? []] }

  following(root?: string): number { return [...this.cursors.values()].filter(c => root === undefined || c.root === root).length }

  /**
   * Release one root's session-level data (children rows, windows, cursors). Called when the root agent
   * is disposed; global totals are kept. Ids that are not roots are a no-op.
   */
  forgetRoot(root: string): void {
    this.roots.delete(root)
    for (const [id, c] of this.cursors) if (c.root === root) this.cursors.delete(id)
  }
}
