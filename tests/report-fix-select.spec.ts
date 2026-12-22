/**
 * Regression tests for the select / pricing / naming review items: one tier-threshold source, strict
 * onTierFull modes that still try the rest of the requested tier, DST-safe weekday windows, and the
 * smaller fixes around catalog autofill, routing overrides, price-change detection and agent names.
 */
import { describe, expect, it } from 'vitest'
import { Config, DEFAULT_TASK_TYPES, DEFAULT_TIERS, effectivePolicy } from '../src/config.ts'
import type { Config as ConfigT } from '../src/config.ts'
import { accountingTier } from '../src/effort.ts'
import { composeName, MAX_NAME_LENGTH } from '../src/naming.ts'
import { tierFromCost, tierFromPrice } from '../src/price-tier.ts'
import { applyClock, windowActive } from '../src/pricing.ts'
import { autofillFromCatalog, normalizeProfiles } from '../src/profiles.ts'
import { select } from '../src/select.ts'
import type { SelectContext } from '../src/select.ts'
import type { ProfileInput, SelectionPolicy } from '../src/types.ts'

const makeConfig = (v: Record<string, unknown> = {}): ConfigT => (Config as unknown as (v: unknown) => ConfigT)(v)
const CJK = /[\u4e00-\u9fff]/
const route = (model: string) => ({ provider: 'p', model })
const policy: SelectionPolicy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade', defaultStrength: 2.5, tierThresholds: { standard: 2, strong: 6 } }

describe('tier thresholds have one source', () => {
  const cfg = makeConfig()
  const thresholds = cfg.selection.tierThresholds
  const tierOf = (input: Partial<ProfileInput>, p: SelectionPolicy = cfg.selection) =>
    normalizeProfiles([{ id: 'p', route: route('m'), ...input }], p, { deferCoverage: true }).profiles[0]!.tier

  it('a blended price and the same number written as a cost land in the same tier', () => {
    // input = output = b blends to exactly b, so the price and the cost are the same number.
    for (const b of [0.5, 1.5, 1.9, 2, 2.5, 5.9, 6, 8]) {
      expect(tierOf({ cost: b }), `cost ${b}`).toBe(tierOf({ price: { input: b, output: b } }))
      expect(tierFromCost(b, thresholds), `tierFromCost ${b}`).toBe(tierFromPrice({ input: b, output: b }, thresholds))
    }
  })

  it('a hand-written cost follows the configured thresholds, on both sides of each edge', () => {
    const custom: SelectionPolicy = { ...policy, tierThresholds: { standard: 4, strong: 9 } }
    expect([3.9, 4, 8.9, 9].map(cost => tierOf({ cost }, custom))).toEqual(['cheap', 'standard', 'standard', 'strong'])
    // The built-in edge (2) must not leak back in: 3 is cheap under a standard threshold of 4.
    expect(tierOf({ cost: 3 }, custom)).toBe('cheap')
  })

  it('effort accounting bands are the same thresholds', () => {
    // cost 1.5 × 1.2 = 1.8 stays under 2; × 1.4 = 2.1 crosses it.
    expect(accountingTier('cheap', 1.5, 1.2, thresholds)).toBe('cheap')
    expect(accountingTier('cheap', 1.5, 1.4, thresholds)).toBe('standard')
    // Moving the threshold moves the band: with standard at 3, 2.1 no longer crosses.
    expect(accountingTier('cheap', 1.5, 1.4, { standard: 3, strong: 6 })).toBe('cheap')
  })

  it('a price-derived profile is not lifted past the band of its effective cost', () => {
    // Blended price 1.5: below the standard threshold, so cheap. At high effort (factor 2.5) the cost is 3.75, a standard cost.
    const profiles = normalizeProfiles([{ id: 'mid', route: route('mid'), price: { input: 1.5, output: 1.5 }, efforts: ['low', 'medium', 'high'], strengths: { coding: 3 } }], cfg.selection, { deferCoverage: true }).profiles
    const ctx: SelectContext = {
      profiles, taskTypes: DEFAULT_TASK_TYPES, tiers: DEFAULT_TIERS, policy: cfg.selection, healthy: () => true, tierLoad: () => 0, profileLoad: () => 0, treeFree: 8,
      effort: { policy: effectivePolicy(cfg), highLoad: 0 },
    }
    const d = select({ taskType: 'search', difficulty: 'medium', reason: 'x', effort: 'high' }, ctx)
    expect(d.kind).toBe('start')
    if (d.kind !== 'start') return
    expect(d.effort?.effectiveCost).toBe(3.75)
    expect(d.effort?.accountingTier).toBe(tierFromCost(3.75, thresholds))
    expect(d.effort?.accountingTier).toBe('standard')
  })

  it('the schema fills the thresholds from one default, also when only one edge is written', () => {
    const defaults = makeConfig({ selection: {} }).selection.tierThresholds
    expect(defaults.standard).toBeLessThan(defaults.strong)
    expect(makeConfig({ selection: { tierThresholds: { standard: 3 } } }).selection.tierThresholds).toEqual({ standard: 3, strong: defaults.strong })
  })
})

describe('select with queue / reject', () => {
  const profiles = normalizeProfiles([
    { id: 'a', route: route('a'), tier: 'cheap', strengths: { coding: 5 }, maxConcurrent: 1 },
    { id: 'b', route: route('b'), tier: 'cheap', strengths: { coding: 1 }, maxConcurrent: 1 },
    { id: 's', route: route('s'), tier: 'standard', strengths: { coding: 5 } },
  ], policy, { deferCoverage: true }).profiles
  const ctx = (mode: 'queue' | 'reject', over: Partial<SelectContext> = {}): SelectContext => ({
    profiles, taskTypes: DEFAULT_TASK_TYPES, tiers: DEFAULT_TIERS, policy: { ...policy, onTierFull: mode }, healthy: () => true, tierLoad: () => 0, profileLoad: () => 0, treeFree: 8, ...over,
  })
  const req = { taskType: 'mechanical-edit', difficulty: 'medium' as const, reason: 'x' }

  it.each(['queue', 'reject'] as const)('%s: a full profile does not hide an idle tier mate', (mode) => {
    const d = select(req, ctx(mode, { profileLoad: id => (id === 'a' ? 1 : 0) }))
    expect(d.kind === 'start' && d.profile.id).toBe('b')
  })

  it.each([['queue', 'queue'], ['reject', 'reject']] as const)('%s: when every profile of the tier is full the answer is still %s, not another tier', (mode, kind) => {
    const d = select(req, ctx(mode, { profileLoad: () => 1, language: 'en' }))
    expect(d.kind).toBe(kind)
    expect(d.notes.join()).toMatch(/\bfull\b/)
  })

  it.each(['queue', 'reject'] as const)('%s: a profile whose effort lands in a full higher tier does not hide a free tier mate', (mode) => {
    const efforts = normalizeProfiles([
      { id: 'hi', route: route('hi'), tier: 'cheap', cost: 1, efforts: ['high'], strengths: { coding: 5 } },
      { id: 'plain', route: route('plain'), tier: 'cheap', cost: 1, strengths: { coding: 1 } },
    ], policy, { deferCoverage: true }).profiles
    const d = select(req, ctx(mode, { profiles: efforts, tierLoad: t => (t === 'standard' ? DEFAULT_TIERS.standard.maxConcurrent : 0), effort: { policy: effectivePolicy(makeConfig()), highLoad: 0 } }))
    expect(d.kind === 'start' && d.profile.id).toBe('plain')
    // Closest wrong answer: with the higher tier free, the high-effort profile is the better scorer and wins.
    const free = select(req, ctx(mode, { profiles: efforts, effort: { policy: effectivePolicy(makeConfig()), highLoad: 0 } }))
    expect(free.kind === 'start' && free.profile.id).toBe('hi')
  })
})

describe('select error text', () => {
  const solo = normalizeProfiles([{ id: 'deep', route: route('deep'), tier: 'strong', efforts: ['high', 'max'], strengths: { reasoning: 5 } }], policy, { deferCoverage: true }).profiles
  const ctx = (over: Partial<SelectContext> = {}): SelectContext => ({
    profiles: solo, taskTypes: DEFAULT_TASK_TYPES, tiers: DEFAULT_TIERS, policy, healthy: () => true, tierLoad: () => 0, profileLoad: () => 0, treeFree: 8, language: 'en',
    effort: { policy: effectivePolicy(makeConfig()), highLoad: 0 }, ...over,
  })
  const SHORT = 'hard design call' // 16 characters: enough for strong, short of the 20 that high effort needs
  const POOL_ERROR = /allowlist|cooling/

  it('a sole strong candidate skipped for a short reason is reported as such', () => {
    const d = select({ taskType: 'design', difficulty: 'medium', reason: SHORT }, ctx())
    expect(d.kind).toBe('reject')
    const last = d.notes.at(-1)!
    expect(last).not.toMatch(POOL_ERROR)
    expect(last).toContain('20')
  })

  it('keeps the allowlist / cooldown wording when that is what happened, and starts with a long enough reason', () => {
    const down = select({ taskType: 'design', difficulty: 'medium', reason: SHORT }, ctx({ healthy: () => false }))
    expect(down.kind).toBe('reject')
    expect(down.notes.at(-1)!).toMatch(POOL_ERROR)
    expect(select({ taskType: 'design', difficulty: 'medium', reason: 'a reason of well over twenty characters' }, ctx()).kind).toBe('start')
  })
})

describe('windowActive across a DST change', () => {
  const ny = (days: number[]) => ({ from: '00:00', to: '06:00', days, timezone: 'America/New_York' })
  const overnight = (days: number[]) => ({ from: '23:30', to: '06:00', days, timezone: 'America/New_York' })

  it('spring forward: 03:30 on Sunday is still Sunday\'s window, not Saturday\'s', () => {
    const at = Date.UTC(2026, 2, 8, 7, 30) // 03:30 EDT; the clock jumped 02:00 -> 03:00 at 07:00 UTC
    expect(windowActive(ny([7]), at)).toBe(true)
    expect(windowActive(ny([6]), at)).toBe(false)
    // Past the end of the window the day does not matter.
    expect(windowActive(ny([7]), Date.UTC(2026, 2, 8, 10, 30))).toBe(false)
  })

  it('fall back: an overnight window opened on Saturday is still Saturday\'s after the repeated hour', () => {
    const at = Date.UTC(2026, 10, 1, 9, 0) // 04:00 EST on Sunday 1 November; opened 23:30 EDT on Saturday
    expect(windowActive(overnight([6]), at)).toBe(true)
    expect(windowActive(overnight([7]), at)).toBe(false)
  })

  it('an ordinary day is unchanged', () => {
    const at = Date.UTC(2026, 11, 14, 8, 30) // Monday 03:30 EST
    expect(windowActive(ny([1]), at)).toBe(true)
    expect(windowActive(ny([7]), at)).toBe(false)
  })
})

describe('applyClock', () => {
  const T = (d: number, h: number) => Date.UTC(2026, 11, d, h)
  const profiles = () => normalizeProfiles([{
    id: 'x', route: route('x'), tier: 'cheap',
    price: { input: 1, output: 2, cacheRead: 0.1, label: 'same', periods: [{ label: 'same', input: 1, output: 2, cacheRead: 0.5, windows: [{ from: '00:00', to: '06:00' }] }] },
  }], policy, { deferCoverage: true }).profiles

  it('records a switch that only changes the cache price', () => {
    const ps = profiles()
    applyClock(ps, T(14, 7), policy.tierThresholds)
    expect(applyClock(ps, T(14, 8), policy.tierThresholds)).toEqual([]) // same period: nothing moved
    const changes = applyClock(ps, T(15, 1), policy.tierThresholds)
    expect(changes).toHaveLength(1)
    expect(changes[0]!.to.price.cacheRead).toBe(0.5)
  })
})

describe('profile loading', () => {
  const catalogOf = (infos: Record<string, object>) => ({ resolveModelInfo: async (_p: string, model: string) => infos[model] as never })
  const fresh = (id: string, extra: Partial<ProfileInput> = {}) => normalizeProfiles([{ id, route: route(id), tier: 'cheap', ...extra }], policy, { deferCoverage: true }).profiles[0]!

  it('autofill marks an adapter that lists no efforts as not supporting effort, however it says so', async () => {
    const catalog = catalogOf({
      absent: { name: 'n' },
      empty: { name: 'n', reasoning: { efforts: [] } },
      some: { name: 'n', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } },
    })
    const [absent, empty, some] = [fresh('absent'), fresh('empty'), fresh('some')]
    await autofillFromCatalog([absent, empty, some], catalog, undefined, { priceWarning: false })
    expect([absent.efforts, empty.efforts, some.efforts]).toEqual([[], [], ['low', 'high']])
    expect([absent, empty, some].map(p => p.provenance.efforts)).toEqual(['catalog', 'catalog', 'catalog'])
    // A hand-written list is never replaced.
    const written = fresh('empty', { efforts: ['low'] })
    await autofillFromCatalog([written], catalog, undefined, { priceWarning: false })
    expect(written).toMatchObject({ efforts: ['low'], provenance: { efforts: 'user' } })
  })

  it('an invalid price.periods warning is in the configured language', () => {
    const bad: ProfileInput = { id: 'p', route: route('p'), price: { input: 1, output: 2, periods: [{ input: 1, output: 2, windows: [{ from: '9am', to: '06:00' }] }] } }
    const en = normalizeProfiles([bad], policy, { deferCoverage: true, language: 'en' }).warnings.filter(w => w.includes('price.periods'))
    const zh = normalizeProfiles([bad], policy, { deferCoverage: true }).warnings.filter(w => w.includes('price.periods'))
    expect([en.length, zh.length]).toEqual([1, 1])
    expect(en[0]).not.toMatch(CJK)
    expect(zh[0]).toMatch(CJK)
  })
})

describe('composeName with a long model', () => {
  const base = { taskType: 'search', name: 'scan' }

  it('cuts the model, not the effort suffix, when the tail alone is over the budget', () => {
    const id = 'm'.repeat(40) // profile ids may be 40 characters
    const out = composeName({ ...base, profileId: id, allProfileIds: [id], effort: 'high' })
    expect(out).toHaveLength(MAX_NAME_LENGTH)
    expect(out).toMatch(/^s-m+-hi$/)
    const retry = composeName({ ...base, profileId: id, allProfileIds: [id], effort: 'high', attempt: 3 })
    expect(retry).toHaveLength(MAX_NAME_LENGTH)
    expect(retry).toMatch(/^s-r3-m+-hi$/)
  })

  it('leaves a model that fits whole', () => {
    const id = 'abcdefghij'.repeat(2)
    expect(composeName({ ...base, profileId: id, allProfileIds: [id], effort: 'high' })).toBe(`scan-${id}-hi`)
  })
})
