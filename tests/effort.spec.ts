/** Reasoning-effort rules: mapping, cost factors, defaults, ceilings, and their effect on selection. */
import { describe, expect, it } from 'vitest'
import { accountingTier, depthCeiling, factorFor, factorsFromPrice, lowerEffort, mapEffort, offeredEfforts } from '../src/effort.ts'
import { Config, DEFAULT_TASK_TYPES, DEFAULT_TIERS, effectivePolicy } from '../src/config.ts'
import type { Config as ConfigT } from '../src/config.ts'
import { deriveEffortCosts, normalizeProfiles } from '../src/profiles.ts'
import { select } from '../src/select.ts'
import type { SelectContext } from '../src/select.ts'
import type { ProfileInput, SelectionPolicy } from '../src/types.ts'
import { rootPolicy, depthContext } from '../src/prompt.ts'

const policy: SelectionPolicy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade', defaultStrength: 2.5, tierThresholds: { standard: 2, strong: 6 } }
const cfg = (over: Record<string, unknown> = {}): ConfigT => (Config as unknown as (v: unknown) => ConfigT)({ effort: over })

// DeepSeek-native style (off/low/high/max), pi-ai Gemini-3-Pro style (low/medium/high), a fixed-effort legacy route.
const inputs: ProfileInput[] = [
  { id: 'ds', route: { provider: 'deepseek', model: 'flash' }, tier: 'cheap', efforts: ['off', 'low', 'high', 'max'], strengths: { coding: 3 } },
  { id: 'lite', route: { provider: 'g', model: 'lite' }, tier: 'cheap', efforts: ['minimal', 'low', 'medium', 'high'], strengths: { coding: 3 } },
  { id: 'mid', route: { provider: 'g', model: 'mid' }, tier: 'standard', efforts: ['minimal', 'low', 'medium', 'high'], strengths: { coding: 4, reasoning: 3 } },
  { id: 'pro', route: { provider: 'g', model: 'pro' }, tier: 'strong', efforts: ['low', 'medium', 'high'], strengths: { reasoning: 5, coding: 5 } },
  { id: 'fixed', route: { provider: 'x', model: 'y', reasoningEffort: 'high' }, tier: 'standard', enabled: false },
]
const { profiles } = normalizeProfiles(inputs, policy)
const by = (id: string) => profiles.find(p => p.id === id)!
const REASON20 = '要在三种一致性方案之间推理取舍，便宜档和低强度都容易漏掉边界条件'

function ctx(over: Partial<SelectContext> = {}, effortOver: Record<string, unknown> = {}, highLoad = 0, ceiling?: { id: string; why: string }): SelectContext {
  return {
    profiles, taskTypes: DEFAULT_TASK_TYPES, tiers: DEFAULT_TIERS, policy, healthy: () => true, tierLoad: () => 0, profileLoad: () => 0, treeFree: 8,
    effort: { policy: effectivePolicy(cfg(effortOver)), highLoad, ...ceiling ? { ceiling } : {} },
    ...over,
  }
}

describe('effort mapping', () => {
  it('maps to the nearest supported id, lower on a tie, and says so', () => {
    expect(mapEffort(by('ds'), 'high', { tieBreak: 'down' })).toMatchObject({ id: 'high', exact: true })
    const m = mapEffort(by('ds'), 'medium', { tieBreak: 'down' })
    expect(m).toMatchObject({ id: 'low', exact: false })
    expect(m.note).toContain('就近映射到 low')
    expect(mapEffort(by('ds'), 'medium', { tieBreak: 'up' }).id).toBe('high')
    expect(mapEffort(by('ds'), 'minimal', { tieBreak: 'down' }).id).toBe('low') // never `off` unless asked
    expect(mapEffort(by('pro'), 'max', { tieBreak: 'down' }).id).toBe('high')
    expect(mapEffort(by('pro'), 'minimal', { tieBreak: 'down' }).id).toBe('low')
  })

  it('respects a ceiling while mapping, and flags when nothing fits under it', () => {
    expect(mapEffort(by('ds'), 'max', { tieBreak: 'down', maxRank: 3 }).id).toBe('low')
    const only = mapEffort({ id: 'h', efforts: ['high', 'max'] }, 'medium', { tieBreak: 'down', maxRank: 2 })
    expect(only.id).toBe('high')
    expect(only.note).toContain('只能用最低档')
  })

  it('treats a legacy route.reasoningEffort as a pinned effort and unknown efforts as "pass nothing"', () => {
    const { profiles: legacy } = normalizeProfiles([{ id: 'fixed', route: { provider: 'x', model: 'y', reasoningEffort: 'high' }, tier: 'standard' }], policy)
    expect(mapEffort(legacy[0]!, 'low', { tieBreak: 'down' })).toMatchObject({ id: 'high', exact: false })
    expect(mapEffort({ id: 'u' }, 'high', { tieBreak: 'down' }).id).toBeUndefined()
    expect(lowerEffort(by('ds'), 4)).toEqual({ id: 'low', rank: 2 })
    expect(offeredEfforts(profiles)).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'max'])
  })
})

describe('effort cost', () => {
  it('uses the global table, per-profile overrides, and price derivation (thinking billed as output)', () => {
    const table = effectivePolicy(cfg()).costFactors
    expect(factorFor(by('pro'), 'low', table)).toBe(0.5)
    expect(factorFor(by('pro'), 'high', table)).toBe(2.5)
    expect(factorFor({ efforts: ['high'], effortCost: { high: 3 } }, 'high', table)).toBe(3)
    const f = factorsFromPrice({ input: 1.25, output: 10 }, effectivePolicy(cfg()).thinkingRatio, ['low', 'medium', 'high', 'max'])
    expect(f.medium).toBe(1)
    expect(f.low).toBeLessThan(0.7)
    expect(f.high).toBeGreaterThan(2)
    expect(f.high).toBeLessThan(3)
    expect(f.max).toBeGreaterThan(3.5)
    const { profiles: priced } = normalizeProfiles([{ id: 'p', route: { provider: 'a', model: 'b' }, price: { input: 1.25, output: 10 }, effortCost: { max: 6 } }], policy)
    deriveEffortCosts(priced, effectivePolicy(cfg()))
    expect(priced[0]!.effortCost!.max).toBe(6) // user value wins
    expect(priced[0]!.effortCost!.high).toBe(f.high)
    expect(priced[0]!.provenance.effortCost).toBe('user')
  })

  it('raises the accounting tier by the cost bands the effort crosses', () => {
    const thresholds = { standard: 2, strong: 6 }
    expect(accountingTier('cheap', 1, 2.5, thresholds)).toBe('standard')
    expect(accountingTier('cheap', 1, 0.5, thresholds)).toBe('cheap')
    expect(accountingTier('standard', 3, 2.5, thresholds)).toBe('strong')
    expect(accountingTier('strong', 10, 0.5, thresholds)).toBe('strong') // never lowered below the model tier
    // A profile whose configured tier and cost disagree is not reclassified at medium.
    expect(accountingTier('standard', 7, 1, thresholds)).toBe('standard')
  })

  it('computes depth ceilings that cascade to deeper levels', () => {
    expect(depthCeiling({ 2: 'medium' }, 1)).toBeUndefined()
    expect(depthCeiling({ 2: 'medium' }, 2)).toBe('medium')
    expect(depthCeiling({ 2: 'medium', 3: 'low' }, 4)).toBe('low')
    expect(depthCeiling({ 1: 'high', 2: 'max' }, 2)).toBe('high')
  })

  it('merges effort.byTask over the built-in defaults', () => {
    const p = effectivePolicy(cfg({ byTask: { search: { medium: 'minimal' } } }))
    expect(p.byTask.search).toEqual({ low: 'low', medium: 'minimal', high: 'medium' })
    expect(p.byTask['debug-hard']!.medium).toBe('high')
  })
})

describe('select with effort', () => {
  it('defaults effort by task type × difficulty: search low, debug-hard high', () => {
    const s = select({ taskType: 'search', difficulty: 'medium', reason: 'x' }, ctx())
    expect(s).toMatchObject({ kind: 'start', effort: { id: 'low', requested: 'low', source: 'default' } })
    const d = select({ taskType: 'debug-hard', difficulty: 'medium', reason: REASON20 }, ctx())
    expect(d).toMatchObject({ kind: 'start', profile: { id: 'pro' }, effort: { id: 'high', source: 'default', high: true } })
  })

  it('maps an explicit unsupported effort and reports it', () => {
    const d = select({ taskType: 'search', difficulty: 'medium', reason: 'x', effort: 'medium', profile: 'ds' }, ctx())
    // `profile` needs a reason; without one the pin is ignored, so pin with a long reason instead.
    const pinned = select({ taskType: 'search', difficulty: 'medium', reason: '需要中文能力强的便宜模型来检索', effort: 'medium', profile: 'ds' }, ctx())
    expect(d.kind).toBe('start')
    expect(pinned).toMatchObject({ kind: 'start', profile: { id: 'ds' }, effort: { id: 'low', requested: 'medium', source: 'explicit' } })
    expect(pinned.kind === 'start' && pinned.notes.join()).toContain('就近映射到 low')
  })

  it('strong at high effort needs a longer reason; a short one lowers the effort, not the tier', () => {
    const short = select({ taskType: 'design', difficulty: 'medium', reason: '方案取舍很难，便宜档不行' }, ctx()) // 12–19 chars
    expect(short).toMatchObject({ kind: 'start', profile: { id: 'pro' }, effort: { id: 'medium' } })
    expect(short.kind === 'start' && short.notes.join()).toContain('至少 20 字理由')
    const ok = select({ taskType: 'design', difficulty: 'medium', reason: REASON20 }, ctx())
    expect(ok).toMatchObject({ kind: 'start', profile: { id: 'pro' }, effort: { id: 'high' } })
  })

  it('over the high-effort cap lowers effort first, with explicit feedback', () => {
    const d = select({ taskType: 'debug-hard', difficulty: 'medium', reason: REASON20 }, ctx({}, { highConcurrency: 2 }, 2))
    expect(d).toMatchObject({ kind: 'start', profile: { id: 'pro' }, effort: { id: 'medium', high: false } })
    expect(d.kind === 'start' && d.notes.join()).toContain('高强度子代理（≥high）已满（上限 2），思考强度从 high 降到 medium')
    expect(select({ taskType: 'debug-hard', difficulty: 'medium', reason: REASON20 }, ctx({}, { highConcurrency: 2, onHighFull: 'queue' }, 2)).kind).toBe('queue')
    expect(select({ taskType: 'debug-hard', difficulty: 'medium', reason: REASON20 }, ctx({}, { highConcurrency: 2, onHighFull: 'reject' }, 2)).kind).toBe('reject')
  })

  it('switches profile (降档) when the profile cannot run below the high threshold', () => {
    const { profiles: ps } = normalizeProfiles([
      { id: 'deep', route: { provider: 'a', model: 'deep' }, tier: 'strong', efforts: ['high', 'max'], strengths: { reasoning: 5 } },
      { id: 'mid', route: { provider: 'a', model: 'mid' }, tier: 'standard', efforts: ['low', 'medium', 'high'], strengths: { reasoning: 3 } },
    ], policy)
    const d = select({ taskType: 'design', difficulty: 'medium', reason: REASON20 }, ctx({ profiles: ps }, { highConcurrency: 1 }, 1))
    expect(d).toMatchObject({ kind: 'start', profile: { id: 'mid' }, effort: { id: 'medium' } })
    expect(d.kind === 'start' && d.notes.join()).toContain('deep 不支持更低的强度')
  })

  it('accounts a cheap model at high effort in the standard slot and lowers effort when that slot is full', () => {
    const free = select({ taskType: 'search', difficulty: 'medium', reason: 'x', effort: 'high' }, ctx())
    expect(free).toMatchObject({ kind: 'start', tier: 'cheap', effort: { id: 'high', accountingTier: 'standard', effectiveCost: 2.5 } })
    const full = select({ taskType: 'search', difficulty: 'medium', reason: 'x', effort: 'high' }, ctx({ tierLoad: t => (t === 'standard' ? 4 : 0) }))
    expect(full).toMatchObject({ kind: 'start', tier: 'cheap', effort: { id: 'low', accountingTier: 'cheap' } })
    expect(full.kind === 'start' && full.notes.join()).toContain('有效成本落在更高档')
  })

  it('ranks tier mates by effective cost (cost × effort factor) when scores tie', () => {
    const { profiles: ps } = normalizeProfiles([
      { id: 'a', route: { provider: 'a', model: 'a' }, tier: 'cheap', cost: 1, efforts: ['low', 'high'], effortCost: { high: 5 } },
      { id: 'b', route: { provider: 'b', model: 'b' }, tier: 'cheap', cost: 1.5, efforts: ['low', 'high'] },
    ], policy)
    const hi = select({ taskType: 'search', difficulty: 'medium', reason: 'x', effort: 'high' }, ctx({ profiles: ps }, { costTierAccounting: false }))
    expect(hi).toMatchObject({ kind: 'start', profile: { id: 'b' } })
    const lo = select({ taskType: 'search', difficulty: 'medium', reason: 'x', effort: 'low' }, ctx({ profiles: ps }, { costTierAccounting: false }))
    expect(lo).toMatchObject({ kind: 'start', profile: { id: 'a' } })
  })

  it('applies the ceiling (depth or parent) before mapping', () => {
    const d = select({ taskType: 'debug-hard', difficulty: 'medium', reason: REASON20, effort: 'max' }, ctx({}, {}, 0, { id: 'medium', why: '深度 2 上限' }))
    expect(d).toMatchObject({ kind: 'start', effort: { id: 'medium', requested: 'medium', source: 'explicit' } })
    expect(d.kind === 'start' && d.notes.join()).toContain('超过上限 medium（深度 2 上限）')
  })

  it('without an effort context behaves exactly as before (no effort chosen)', () => {
    const d = select({ taskType: 'debug-hard', difficulty: 'medium', reason: REASON20 }, { ...ctx(), effort: undefined })
    expect(d.kind === 'start' && d.effort).toBeUndefined()
  })
})

describe('effort prompt text', () => {
  const ep = effectivePolicy(cfg())
  const text = rootPolicy({ toolName: 'swarm_delegate', tiers: DEFAULT_TIERS, taskTypes: DEFAULT_TASK_TYPES, profiles, minStrongReasonChars: 12, isolation: false, language: 'zh', effort: ep })

  it('explains effort values, defaults, effective cost and the cheap+high vs pricey+low trade-off', () => {
    expect(text).toContain('reasoning_effort（off / minimal / low / medium / high / max）')
    expect(text).toContain('search low/low/medium')
    expect(text).toContain('debug-hard high')
    expect(text).toContain('有效成本 = 档案相对成本 × 强度系数')
    expect(text).toContain('便宜模型 + 高强度')
    expect(text).toContain('贵模型 + 低强度')
    expect(text).toMatch(/ds@high 有效成本 2\.5，pro@low 有效成本 5/)
    expect(text).toContain('至少 20 字')
    expect(text).toContain('- ds：cheap，相对成本 1，强度 off/low/high/max')
    expect(text.length).toBeLessThan(4200)
  })

  it('tells a child the effort range it may use for its own children', () => {
    const t = depthContext({
      depth: 1, maxDepth: 2, toolName: 'swarm_delegate', running: 1, limit: 8, load: { cheap: 0, standard: 0, strong: 1 }, tiers: DEFAULT_TIERS, language: 'zh',
      effort: { own: 'high', offered: ['off', 'minimal', 'low', 'medium'], ceiling: { id: 'medium', why: '深度 2 上限' }, highLoad: 1, highCap: 3, highThreshold: 'high' },
    })
    expect(t).toContain('你自己的思考强度 high')
    expect(t).toContain('reasoning_effort 可用 off/minimal/low/medium，最高 medium（深度 2 上限）')
    expect(t).toContain('高强度（≥high）并发 1/3')
  })
})
