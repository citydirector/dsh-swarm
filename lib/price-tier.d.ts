/**
 * Price → cost and tier. A leaf module (types only), so profiles, pricing and
 * leaderboard calibration can all use it without an import cycle.
 */
import type { Price, SelectionPolicy, Tier } from './types.ts';
/** Blended price, 3 input tokens per output token (typical for agent work: long prompts, short answers). */
export declare const blendedPrice: (price: Price) => number;
/** Relative cost from a price: the blended price, one decimal, at least 0.1. */
export declare const costFromPrice: (price: Price) => number;
export declare function tierFromPrice(price: Price, thresholds: SelectionPolicy['tierThresholds']): Tier;
export declare function tierFromCost(cost: number): Tier;
