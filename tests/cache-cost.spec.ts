/**
 * Cache prices in cost: the effective input price at hit ratio h is
 * (1-h)·input + h·cacheRead. h = 0 or no cacheRead must reproduce the list-price
 * results exactly; missing cache data must never make a model cheaper.
 */
import { describe, expect, it } from 'vitest'
import { blendedPrice, clampHit, costFromPrice, effectiveInput, tierFromPrice } from '../src/price-tier.ts'
import { DEFAULT_THINKING_RATIO, EFFORT_LEVELS, factorsFromPrice } from '../src/effort.ts'
import { normalizeProfiles, userWrittenCost, withCacheHit } from '../src/profiles.ts'
import { rowsFromLiteLlm, scheduleFromInput } from '../src/pricing.ts'
import { Config, plainConfig } from '../src/config.ts'
import type { Price } from '../src/types.ts'

const thresholds = { standard: 1, strong: 6 }
const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: thresholds }
const effortPolicy = { deriveFromPrice: true, thinkingRatio: DEFAULT_THINKING_RATIO as Record<string, number> }
// Formulas as they were before cache prices existed.
const oldBlended = (p: Price) => (p.input * 3 + p.output) / 4
const oldCost = (p: Price) => Math.max(0.1, Math.round(oldBlended(p) * 10) / 10)
const oldTier = (p: Price) => (oldBlended(p) >= 6 ? 'strong' : oldBlended(p) >= 1 ? 'standard' : 'cheap')
const oldFactors = (p: Price, ids: readonly string[]) => {
  const r = DEFAULT_THINKING_RATIO as Record<string, number>
  const base = 3 * p.input + p.output * (1 + r.medium!)
  return Object.fromEntries(ids.map(id => [id, Math.round(((3 * p.input + p.output * (1 + r[id]!)) / base) * 100) / 100]))
}
const PRICES: Price[] = [
  { input: 0.3, output: 1.2 }, { input: 4, output: 20 }, { input: 0.15, output: 0.6 }, { input: 1, output: 5 }, { input: 0.07, output: 0.28 },
  { input: 0.3, output: 1.2, cacheRead: 0.03 }, { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 }, { input: 2, output: 8, cacheWrite: 2.5 },
]

describe('cache-aware price → cost', () => {
  it('h = 0 (and the default argument) gives exactly the pre-change cost, tier and effort factors, with or without cache prices', () => {
    for (const p of PRICES) {
      expect([p, blendedPrice(p), blendedPrice(p, 0)]).toEqual([p, oldBlended(p), oldBlended(p)])
      expect([p, costFromPrice(p), costFromPrice(p, 0)]).toEqual([p, oldCost(p), oldCost(p)])
      expect([p, tierFromPrice(p, thresholds), tierFromPrice(p, thresholds, 0)]).toEqual([p, oldTier(p), oldTier(p)])
      expect(factorsFromPrice(p, DEFAULT_THINKING_RATIO, EFFORT_LEVELS)).toEqual(oldFactors(p, EFFORT_LEVELS))
      expect(factorsFromPrice(p, DEFAULT_THINKING_RATIO, EFFORT_LEVELS, 0)).toEqual(oldFactors(p, EFFORT_LEVELS))
    }
  })

  it('with a cache-read price and h > 0 the model gets cheaper, monotonically in h', () => {
    const p: Price = { input: 4, output: 20, cacheRead: 0.4 }
    expect(effectiveInput(p, 0.5)).toBeCloseTo(2.2, 10)
    expect(blendedPrice(p, 0.5)).toBeLessThan(blendedPrice(p))
    expect(blendedPrice(p, 0.9)).toBeLessThan(blendedPrice(p, 0.5))
    expect(costFromPrice(p, 0.9)).toBeLessThan(costFromPrice(p))
    // 3·4+20 = 32 → blended 8 (strong); h=0.9: input 0.76 → (2.28+20)/4 = 5.57 (standard).
    expect([tierFromPrice(p, thresholds), tierFromPrice(p, thresholds, 0.9)]).toEqual(['strong', 'standard'])
    // Thinking is output: a cheaper input makes thinking a larger share, so high-effort factors rise.
    expect(factorsFromPrice(p, DEFAULT_THINKING_RATIO, ['high'], 0.9).high!).toBeGreaterThan(factorsFromPrice(p, DEFAULT_THINKING_RATIO, ['high']).high!)
  })

  it('a missing cacheRead falls back to the input price: no discount at any h (counter-example: cacheWrite alone)', () => {
    const p: Price = { input: 2, output: 8, cacheWrite: 2.5 }
    for (const h of [0.1, 0.5, 1]) {
      expect(effectiveInput(p, h)).toBe(2)
      expect(costFromPrice(p, h)).toBe(oldCost(p))
      expect(tierFromPrice(p, thresholds, h)).toBe(oldTier(p))
    }
  })

  it('clamps h into [0, 1]; NaN, ±Infinity and undefined count as 0', () => {
    expect([clampHit(1.5), clampHit(-0.2), clampHit(Number.NaN), clampHit(Infinity), clampHit(undefined), clampHit(0.25)]).toEqual([1, 0, 0, 0, 0, 0.25])
    const p: Price = { input: 1, output: 4, cacheRead: 0.1 }
    expect(costFromPrice(p, 7)).toBe(costFromPrice(p, 1))
    expect(costFromPrice(p, -3)).toBe(costFromPrice(p, 0))
    expect(effectiveInput(p, Number.NaN)).toBe(1)
  })
})

describe('profiles with cache prices', () => {
  it('withCacheHit folds price-derived cost and tier into a copy; the shared profile is untouched', () => {
    const { profiles } = normalizeProfiles([{ id: 'p', route: { provider: 'v', model: 'm' }, price: { input: 4, output: 20, cacheRead: 0.4 }, strengths: { coding: 3 } }], policy)
    const p = profiles[0]!
    expect(p.price).toEqual({ input: 4, output: 20, cacheRead: 0.4 })
    expect([p.cost, p.tier]).toEqual([8, 'strong'])
    const q = withCacheHit(p, { ratio: 0.9, source: 'session', calls: 30 }, thresholds, effortPolicy)
    expect(q).not.toBe(p)
    expect([q.cost, q.tier, q.cacheHit]).toEqual([5.6, 'standard', { ratio: 0.9, source: 'session', calls: 30 }])
    expect([p.cost, p.tier, p.cacheHit]).toEqual([8, 'strong', undefined])
    expect(q.provenance).not.toBe(p.provenance)
    // Ratio 0 is the identity (same reference).
    expect(withCacheHit(p, { ratio: 0, source: 'user-global' }, thresholds, effortPolicy)).toBe(p)
  })

  it('a hand-written cost is never folded; a cost derived from a hand-written price is', () => {
    const { profiles } = normalizeProfiles([
      { id: 'written', route: { provider: 'v', model: 'a' }, cost: 3, tier: 'standard', price: { input: 4, output: 20, cacheRead: 0.4 } },
      { id: 'derived', route: { provider: 'v', model: 'b' }, price: { input: 4, output: 20, cacheRead: 0.4 } },
    ], policy)
    const [written, derived] = profiles as [typeof profiles[0], typeof profiles[0]]
    expect([userWrittenCost(written), userWrittenCost(derived)]).toEqual([true, false])
    expect(withCacheHit(written, { ratio: 0.9, source: 'user-profile' }, thresholds, effortPolicy)).toBe(written)
    expect(withCacheHit(derived, { ratio: 0.9, source: 'user-profile' }, thresholds, effortPolicy).cost).toBeLessThan(derived.cost)
  })

  it('keeps the hand-written per-profile cacheHitRatio with user provenance', () => {
    const { profiles } = normalizeProfiles([{ id: 'p', route: { provider: 'v', model: 'm' }, tier: 'cheap', cacheHitRatio: 0.4 }], policy)
    expect([profiles[0]!.cacheHitRatio, profiles[0]!.provenance.cacheHitRatio]).toEqual([0.4, 'user'])
  })

  it('user price periods carry their own cache prices', () => {
    const s = scheduleFromInput({ input: 1, output: 4, cacheRead: 0.1, periods: [{ label: '低谷', input: 0.5, output: 2, cacheRead: 0.05, cacheWrite: 0.6, windows: [{ from: '00:00', to: '08:00' }] }] })
    expect(s.base).toEqual({ input: 1, output: 4, cacheRead: 0.1 })
    expect(s.periods[0]!.price).toEqual({ input: 0.5, output: 2, cacheRead: 0.05, cacheWrite: 0.6 })
  })
})

describe('LiteLLM cache prices', () => {
  it('reads cache_read / cache_creation per entry and per off-peak period; absent or invalid stays absent', () => {
    const { rows } = rowsFromLiteLlm({
      'a/full': { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5, cache_read_input_token_cost: 3e-7, cache_creation_input_token_cost: 3.75e-6, mode: 'chat' },
      'a/none': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, mode: 'chat' },
      'a/bad': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, cache_read_input_token_cost: -1, mode: 'chat' },
      'a/peak': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, cache_read_input_token_cost: 1e-7, off_peak_pricing: { input_cost_per_token: 5e-7, output_cost_per_token: 1e-6, hours_utc: '16:00-00:00' } },
    })
    const by = Object.fromEntries(rows.map(r => [r.model, r]))
    expect(by['a/full']!.price).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 })
    expect(by['a/none']!.price).toEqual({ input: 1, output: 2 })
    expect(by['a/bad']!.price).toEqual({ input: 1, output: 2 })
    // The base cache price is not copied into a period that does not list one.
    expect(by['a/peak']!.price).toEqual({ input: 1, output: 2, cacheRead: 0.1 })
    expect(by['a/peak']!.periods![0]!.price).toEqual({ input: 0.5, output: 1 })
  })
})

describe('config', () => {
  it('accepts cache prices and a per-profile ratio; usage.cacheHitRatio has no default (unset ≠ 0)', () => {
    const c = plainConfig(Config({ profiles: [{ id: 'p', route: { provider: 'v', model: 'm' }, cacheHitRatio: 0.3, price: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 } }] } as never)) as unknown as {
      profiles: Array<{ cacheHitRatio?: number; price: Price }>; usage: { cacheHitRatio?: number; minCalls: number; windowCalls: number; file: string }; result: { structured: boolean }
    }
    expect(c.profiles[0]!.price).toMatchObject({ input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 })
    expect(c.profiles[0]!.cacheHitRatio).toBe(0.3)
    expect(c.usage.cacheHitRatio).toBeUndefined()
    expect([c.usage.minCalls, c.usage.windowCalls, c.usage.file, c.result.structured]).toEqual([20, 50, '$DSH_HOME/.dsh-swarm/usage.json', false])
    const zero = plainConfig(Config({ usage: { cacheHitRatio: 0 } } as never)) as unknown as { usage: { cacheHitRatio?: number }; pricing?: unknown }
    expect(zero.usage.cacheHitRatio).toBe(0)
    // The old section name is gone (no compatibility alias).
    expect(zero.pricing).toBeUndefined()
  })
})
