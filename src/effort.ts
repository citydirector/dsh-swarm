/**
 * Reasoning effort ("思考强度"): a vendor-neutral ordinal scale, per-profile
 * supported ids, nearest mapping, cost factors and the effort rules used by
 * selection. Pure; no DSH imports.
 *
 * The canonical scale is the union of what DSH 0.3.0-rc.1 adapters advertise:
 * llm-pi-ai exposes pi-ai thinking levels `off < minimal < low < medium < high
 * < xhigh < max` (a per-model subset), llm-deepseek exposes `off/low/high/max`.
 * Effort ids are adapter-owned strings in DSH (`ReasoningEffortId`); ids
 * outside the scale are ranked by their position in the profile's list.
 */
import type { Difficulty, Profile, Tier } from './types.ts'
import { TIERS, tierIndex } from './types.ts'
import { effectiveInput } from './price-tier.ts'
import type { Lang } from './i18n.ts'
import { tr } from './i18n.ts'

export const EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = typeof EFFORT_LEVELS[number]

export const isEffortLevel = (id: string): id is EffortLevel => (EFFORT_LEVELS as readonly string[]).includes(id)

/** Canonical rank 0..6, or undefined for an adapter-specific id. */
export function canonicalRank(id: string | undefined): number | undefined {
  if (id === undefined) return undefined
  const i = (EFFORT_LEVELS as readonly string[]).indexOf(id.toLowerCase())
  return i < 0 ? undefined : i
}

/** Rank of each id in a profile's ascending effort list; unknown ids are spread over minimal..max by position. */
export function profileEffortRanks(efforts: readonly string[]): number[] {
  return efforts.map((id, i) => canonicalRank(id) ?? (efforts.length <= 1 ? 3 : 1 + (5 * i) / (efforts.length - 1)))
}

export function rankOf(profile: Pick<Profile, 'efforts'>, id: string | undefined): number | undefined {
  if (id === undefined) return undefined
  const c = canonicalRank(id)
  if (c !== undefined) return c
  const i = profile.efforts?.indexOf(id) ?? -1
  return i < 0 ? undefined : profileEffortRanks(profile.efforts!)[i]
}

/** Nearest canonical level for a rank (used in prompts and notes). */
export function levelAt(rank: number): EffortLevel {
  return EFFORT_LEVELS[Math.max(0, Math.min(EFFORT_LEVELS.length - 1, Math.round(rank)))]!
}

export interface EffortPolicy {
  /** Default effort per task type and difficulty. Missing entries use `fallback`. */
  byTask: Record<string, Partial<Record<Difficulty, string>>>
  fallback: Record<Difficulty, string>
  /** Global cost factor per canonical level, relative to medium = 1. */
  costFactors: Record<string, number>
  /** Thinking tokens per answer output token, by level; used to derive factors from a profile's price. */
  thinkingRatio: Record<string, number>
  /** Derive per-profile factors from price when the profile has a price and no `effortCost`. */
  deriveFromPrice: boolean
  /** Efforts at or above this level count as "high" (reason rule, concurrency cap). */
  highThreshold: string
  /** Minimum reason length for a strong-tier dispatch at or above `highThreshold`. */
  minStrongHighReasonChars: number
  /** Concurrent high-effort children per subagent tree (swarm_delegate + native). 0 = no cap. */
  highConcurrency: number
  /** Over the high cap: lower effort first, then another profile/tier that can run below it; or queue; or reject. */
  onHighFull: 'lower' | 'queue' | 'reject'
  /** Child depth → maximum effort. A ceiling applies to that depth and deeper. */
  ceilingByDepth: Record<string, string>
  /** A subagent's children may not exceed the subagent's own effort. */
  childNotAboveParent: boolean
  /** Also apply `childNotAboveParent` to the root agent's children. */
  parentCapAppliesToRoot: boolean
  /** Count an effort's cost band in tier accounting: a cheap model at high effort may occupy a standard slot. */
  costTierAccounting: boolean
  /** Relative-cost bands for tier accounting (same scale as profile cost). */
  costBands: { standard: number; strong: number }
  /** Tie between two supported ids equally near the request: take the lower (cheaper) or the higher. */
  tieBreak: 'down' | 'up'
  /** Native `subagent` that would inherit a high parent effort without naming one. */
  nativeInheritedHigh: 'allow' | 'deny' | 'deny-when-full'
}

export const DEFAULT_COST_FACTORS: Record<EffortLevel, number> = {
  off: 0.3, minimal: 0.4, low: 0.5, medium: 1, high: 2.5, xhigh: 3.5, max: 4.5,
}

/** Estimates, not measurements: thinking tokens per answer token. Tuned so a typical price gives low≈0.5, high≈2–2.5, max≈4. */
export const DEFAULT_THINKING_RATIO: Record<EffortLevel, number> = {
  off: 0, minimal: 0.25, low: 0.5, medium: 2, high: 6, xhigh: 9, max: 12,
}

export const DEFAULT_EFFORT_BY_TASK: Record<string, Partial<Record<Difficulty, string>>> = {
  'search': { low: 'low', medium: 'low', high: 'medium' },
  'mechanical-edit': { low: 'low', medium: 'low', high: 'medium' },
  'summarize': { low: 'low', medium: 'low', high: 'medium' },
  'code-edit': { low: 'low', medium: 'medium', high: 'high' },
  'test': { low: 'low', medium: 'medium', high: 'medium' },
  'web-research': { low: 'low', medium: 'medium', high: 'high' },
  'long-read': { low: 'low', medium: 'medium', high: 'medium' },
  'vision': { low: 'low', medium: 'medium', high: 'high' },
  'chinese-writing': { low: 'low', medium: 'medium', high: 'medium' },
  'review': { low: 'medium', medium: 'medium', high: 'high' },
  'refactor': { low: 'medium', medium: 'high', high: 'high' },
  'debug-hard': { low: 'high', medium: 'high', high: 'high' },
  'design': { low: 'high', medium: 'high', high: 'high' },
  'math': { low: 'medium', medium: 'high', high: 'high' },
}

export function defaultEffort(policy: Pick<EffortPolicy, 'byTask' | 'fallback'>, taskType: string, difficulty: Difficulty): string {
  return policy.byTask[taskType]?.[difficulty] ?? policy.fallback[difficulty]
}

/** Effective ceiling for a child at `childDepth`: the lowest ceiling among entries whose depth ≤ childDepth. */
export function depthCeiling(ceilings: Record<string, string>, childDepth: number): string | undefined {
  let best: { id: string; rank: number } | undefined
  for (const [k, id] of Object.entries(ceilings ?? {})) {
    const d = Number(k)
    const r = canonicalRank(id)
    if (!Number.isFinite(d) || r === undefined || d > childDepth) continue
    if (!best || r < best.rank) best = { id, rank: r }
  }
  return best?.id
}

export interface MappedEffort {
  /** Id passed to DSH, or undefined = model default (profile declares no efforts). */
  id?: string
  rank?: number
  exact: boolean
  note?: string
}

/**
 * Map a requested effort onto what a profile supports. A pinned effort
 * (legacy `route.reasoningEffort`) always wins. `off` is never chosen unless
 * requested. `maxRank` caps the result (ceilings); when nothing fits under the
 * cap, the lowest supported id is used and flagged.
 */
export function mapEffort(profile: Pick<Profile, 'id' | 'efforts' | 'pinnedEffort'>, requested: string, opts: { tieBreak: 'down' | 'up'; maxRank?: number; language?: Lang }): MappedEffort {
  const L = tr(opts.language ?? 'zh')
  if (profile.pinnedEffort) {
    const exact = profile.pinnedEffort === requested
    return { id: profile.pinnedEffort, rank: rankOf(profile, profile.pinnedEffort), exact, ...exact ? {} : { note: L(`${profile.id} 固定思考强度 ${profile.pinnedEffort}（route.reasoningEffort），没有用 ${requested}。`, `${profile.id} pins reasoning effort ${profile.pinnedEffort} (route.reasoningEffort); ${requested} was not used.`) } }
  }
  const efforts = profile.efforts
  if (!efforts) return { exact: false, note: L(`${profile.id} 没有声明支持的思考强度，未传 effort，用模型默认。`, `${profile.id} declares no supported reasoning efforts; no effort was passed, so the model default applies.`) }
  if (efforts.length === 0) return { exact: false, note: L(`${profile.id} 的模型不支持选择思考强度，未传 effort。`, `The model of ${profile.id} does not support choosing a reasoning effort; no effort was passed.`) }
  const ranks = profileEffortRanks(efforts)
  if (efforts.includes(requested) && (opts.maxRank === undefined || ranks[efforts.indexOf(requested)]! <= opts.maxRank)) {
    return { id: requested, rank: ranks[efforts.indexOf(requested)]!, exact: true }
  }
  const want = canonicalRank(requested) ?? rankOf(profile, requested) ?? 3
  const target = opts.maxRank === undefined ? want : Math.min(want, opts.maxRank)
  let pool = efforts.map((id, i) => ({ id, rank: ranks[i]! }))
  if (requested !== 'off' && pool.some(e => e.id !== 'off')) pool = pool.filter(e => e.id !== 'off')
  const capped = opts.maxRank === undefined ? pool : pool.filter(e => e.rank <= opts.maxRank!)
  const usable = capped.length > 0 ? capped : [pool.reduce((a, b) => (b.rank < a.rank ? b : a))]
  usable.sort((a, b) => Math.abs(a.rank - target) - Math.abs(b.rank - target) || (opts.tieBreak === 'down' ? a.rank - b.rank : b.rank - a.rank))
  const pick = usable[0]!
  const why = capped.length === 0 ? L(`（低于上限的强度都不支持，只能用最低档）`, ` (no effort below the ceiling is supported; using the lowest one)`) : ''
  return { id: pick.id, rank: pick.rank, exact: false, note: L(`${profile.id} 不支持 ${requested}，就近映射到 ${pick.id}${why}。支持：${efforts.join('/')}。`, `${profile.id} does not support ${requested}; mapped to the nearest, ${pick.id}${why}. Supported: ${efforts.join('/')}.`) }
}

/** Highest supported id strictly below `belowRank` (never `off` unless it is the only one). */
export function lowerEffort(profile: Pick<Profile, 'efforts' | 'pinnedEffort'>, belowRank: number): { id: string; rank: number } | undefined {
  if (profile.pinnedEffort || !profile.efforts?.length) return undefined
  const ranks = profileEffortRanks(profile.efforts)
  const pool = profile.efforts.map((id, i) => ({ id, rank: ranks[i]! })).filter(e => e.rank < belowRank)
  const nonOff = pool.filter(e => e.id !== 'off')
  const use = nonOff.length > 0 ? nonOff : pool
  return use.sort((a, b) => b.rank - a.rank)[0]
}

/** Cost factor of one effort id on one profile (relative to medium = 1). Unknown effort → 1. */
export function factorFor(profile: Pick<Profile, 'efforts' | 'effortCost'>, id: string | undefined, global: Record<string, number>): number {
  if (id === undefined) return 1
  const own = profile.effortCost?.[id]
  if (own !== undefined) return own
  const g = global[id] ?? global[id.toLowerCase()]
  if (g !== undefined) return g
  const r = rankOf(profile as Profile, id)
  if (r === undefined) return 1
  // Interpolate between the two nearest canonical levels.
  const lo = Math.floor(r); const hi = Math.ceil(r)
  const a = global[EFFORT_LEVELS[lo]!] ?? DEFAULT_COST_FACTORS[EFFORT_LEVELS[lo]!]
  const b = global[EFFORT_LEVELS[hi]!] ?? DEFAULT_COST_FACTORS[EFFORT_LEVELS[hi]!]
  return Math.round((a + (b - a) * (r - lo)) * 100) / 100
}

/**
 * Factors derived from price: thinking is billed as output, so with a 3:1
 * input:output blend, factor(e) = (3·in + out·(1+ratio_e)) / (3·in + out·(1+ratio_medium)).
 * `in` is the effective input price at cache hit ratio `hit` (list input price when hit = 0).
 */
export function factorsFromPrice(price: { input: number; output: number; cacheRead?: number }, ratio: Record<string, number>, ids: readonly string[], hit = 0): Record<string, number> {
  const input = effectiveInput(price, hit)
  const base = 3 * input + price.output * (1 + (ratio.medium ?? 2))
  const out: Record<string, number> = {}
  if (base <= 0) return out
  for (const id of ids) {
    const r = ratio[id] ?? ratio[id.toLowerCase()]
    if (r === undefined) continue
    out[id] = Math.round(((3 * input + price.output * (1 + r)) / base) * 100) / 100
  }
  return out
}

export function costBand(cost: number, bands: { standard: number; strong: number }): Tier {
  if (cost >= bands.strong) return 'strong'
  if (cost >= bands.standard) return 'standard'
  return 'cheap'
}

/**
 * Tier a dispatch occupies: the model tier, raised by as many cost bands as
 * the effort moves the profile's cost (so a profile whose configured tier and
 * cost disagree is not reclassified at medium).
 */
export function accountingTier(tier: Tier, cost: number, factor: number, bands: { standard: number; strong: number }): Tier {
  const shift = Math.max(0, tierIndex(costBand(cost * factor, bands)) - tierIndex(costBand(cost, bands)))
  return TIERS[Math.min(2, tierIndex(tier) + shift)]!
}

/** Levels any profile supports, in canonical order (for the tool schema). */
export function offeredEfforts(profiles: readonly Pick<Profile, 'efforts' | 'pinnedEffort'>[]): string[] {
  const set = new Set<string>()
  for (const p of profiles) for (const id of p.efforts ?? (p.pinnedEffort ? [p.pinnedEffort] : [])) set.add(id)
  const canonical = EFFORT_LEVELS.filter(l => set.has(l))
  const other = [...set].filter(id => !isEffortLevel(id)).sort()
  return [...canonical, ...other]
}
