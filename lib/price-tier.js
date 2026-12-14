/** Blended price, 3 input tokens per output token (typical for agent work: long prompts, short answers). */
export const blendedPrice = (price) => (price.input * 3 + price.output) / 4;
/** Relative cost from a price: the blended price, one decimal, at least 0.1. */
export const costFromPrice = (price) => Math.max(0.1, Math.round(blendedPrice(price) * 10) / 10);
export function tierFromPrice(price, thresholds) {
    const blended = blendedPrice(price);
    if (blended >= thresholds.strong)
        return 'strong';
    if (blended >= thresholds.standard)
        return 'standard';
    return 'cheap';
}
export function tierFromCost(cost) {
    if (cost >= 6)
        return 'strong';
    if (cost >= 2)
        return 'standard';
    return 'cheap';
}
