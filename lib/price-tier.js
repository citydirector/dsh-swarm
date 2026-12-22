/** Hit ratio clamped to [0, 1]; undefined, NaN and infinities count as 0 (no discount on bad data). */
export function clampHit(hit) {
    if (hit === undefined || !Number.isFinite(hit))
        return 0;
    return Math.min(1, Math.max(0, hit));
}
/**
 * Input price per million after cache hits. A missing `cacheRead` falls back to
 * `input`: missing data never makes a model look cheaper.
 */
export function effectiveInput(price, hit = 0) {
    const h = clampHit(hit);
    if (h === 0 || price.cacheRead === undefined)
        return price.input;
    return (1 - h) * price.input + h * price.cacheRead;
}
/** Blended price, 3 input tokens per output token (typical for agent work: long prompts, short answers). */
export const blendedPrice = (price, hit = 0) => (effectiveInput(price, hit) * 3 + price.output) / 4;
/** Relative cost from a price: the blended price, one decimal, at least 0.1. */
export const costFromPrice = (price, hit = 0) => Math.max(0.1, Math.round(blendedPrice(price, hit) * 10) / 10);
/**
 * Tier of a value on the cost scale. A relative cost is a blended price (see `costFromPrice`), so one pair of
 * thresholds classifies prices, hand-written costs and effort-scaled costs alike.
 */
export function tierFromCost(cost, thresholds) {
    if (cost >= thresholds.strong)
        return 'strong';
    if (cost >= thresholds.standard)
        return 'standard';
    return 'cheap';
}
/**
 * Tier from the list price. Cache hits change cost, not tier: the tier names a model's price class, and a
 * tier that moved with the measured hit ratio would make the prompt and the routing disagree.
 */
export const tierFromPrice = (price, thresholds) => tierFromCost(blendedPrice(price), thresholds);
