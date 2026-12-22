/**
 * Price → cost and tier. A leaf module (types only), so profiles, pricing and
 * leaderboard calibration can all use it without an import cycle.
 *
 * Cache pricing: a call's input splits into uncached input and cache reads. With
 * a cache hit ratio h (cache-read tokens over all input tokens), the effective
 * input price is (1-h)·input + h·cacheRead. h = 0, or a price without
 * `cacheRead`, gives exactly `input`, so results equal the list-price formulas.
 */
import type { Price, SelectionPolicy, Tier } from './types.ts'

/** Hit ratio clamped to [0, 1]; undefined, NaN and infinities count as 0 (no discount on bad data). */
export function clampHit(hit: number | undefined): number {
  if (hit === undefined || !Number.isFinite(hit)) return 0
  return Math.min(1, Math.max(0, hit))
}

/**
 * Input price per million after cache hits. A missing `cacheRead` falls back to
 * `input`: missing data never makes a model look cheaper.
 */
export function effectiveInput(price: Price, hit = 0): number {
  const h = clampHit(hit)
  if (h === 0 || price.cacheRead === undefined) return price.input
  return (1 - h) * price.input + h * price.cacheRead
}

/** Blended price, 3 input tokens per output token (typical for agent work: long prompts, short answers). */
export const blendedPrice = (price: Price, hit = 0): number => (effectiveInput(price, hit) * 3 + price.output) / 4

/** Relative cost from a price: the blended price, one decimal, at least 0.1. */
export const costFromPrice = (price: Price, hit = 0): number => Math.max(0.1, Math.round(blendedPrice(price, hit) * 10) / 10)

/**
 * Tier of a value on the cost scale. A relative cost is a blended price (see `costFromPrice`), so one pair of
 * thresholds classifies prices, hand-written costs and effort-scaled costs alike.
 */
export function tierFromCost(cost: number, thresholds: SelectionPolicy['tierThresholds']): Tier {
  if (cost >= thresholds.strong) return 'strong'
  if (cost >= thresholds.standard) return 'standard'
  return 'cheap'
}

/**
 * Tier from the list price. Cache hits change cost, not tier: the tier names a model's price class, and a
 * tier that moved with the measured hit ratio would make the prompt and the routing disagree.
 */
export const tierFromPrice = (price: Price, thresholds: SelectionPolicy['tierThresholds']): Tier => tierFromCost(blendedPrice(price), thresholds)
