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
import type { Difficulty, Profile, Tier } from './types.ts';
import type { Lang } from './i18n.ts';
export declare const EFFORT_LEVELS: readonly ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export type EffortLevel = typeof EFFORT_LEVELS[number];
export declare const isEffortLevel: (id: string) => id is EffortLevel;
/** Canonical rank 0..6, or undefined for an adapter-specific id. */
export declare function canonicalRank(id: string | undefined): number | undefined;
/** Rank of each id in a profile's ascending effort list; unknown ids are spread over minimal..max by position. */
export declare function profileEffortRanks(efforts: readonly string[]): number[];
export declare function rankOf(profile: Pick<Profile, 'efforts'>, id: string | undefined): number | undefined;
/** Nearest canonical level for a rank (used in prompts and notes). */
export declare function levelAt(rank: number): EffortLevel;
export interface EffortPolicy {
    /** Default effort per task type and difficulty. Missing entries use `fallback`. */
    byTask: Record<string, Partial<Record<Difficulty, string>>>;
    fallback: Record<Difficulty, string>;
    /** Global cost factor per canonical level, relative to medium = 1. */
    costFactors: Record<string, number>;
    /** Thinking tokens per answer output token, by level; used to derive factors from a profile's price. */
    thinkingRatio: Record<string, number>;
    /** Derive per-profile factors from price when the profile has a price and no `effortCost`. */
    deriveFromPrice: boolean;
    /** Efforts at or above this level count as "high" (reason rule, concurrency cap). */
    highThreshold: string;
    /** Minimum reason length for a strong-tier dispatch at or above `highThreshold`. */
    minStrongHighReasonChars: number;
    /** Concurrent high-effort children per subagent tree (swarm_delegate + native). 0 = no cap. */
    highConcurrency: number;
    /** Over the high cap: lower effort first, then another profile/tier that can run below it; or queue; or reject. */
    onHighFull: 'lower' | 'queue' | 'reject';
    /** Child depth → maximum effort. A ceiling applies to that depth and deeper. */
    ceilingByDepth: Record<string, string>;
    /** A subagent's children may not exceed the subagent's own effort. */
    childNotAboveParent: boolean;
    /** Also apply `childNotAboveParent` to the root agent's children. */
    parentCapAppliesToRoot: boolean;
    /** Count an effort's cost band in tier accounting: a cheap model at high effort may occupy a standard slot. */
    costTierAccounting: boolean;
    /** Relative-cost bands for tier accounting (same scale as profile cost). */
    costBands: {
        standard: number;
        strong: number;
    };
    /** Tie between two supported ids equally near the request: take the lower (cheaper) or the higher. */
    tieBreak: 'down' | 'up';
    /** Native `subagent` that would inherit a high parent effort without naming one. */
    nativeInheritedHigh: 'allow' | 'deny' | 'deny-when-full';
}
export declare const DEFAULT_COST_FACTORS: Record<EffortLevel, number>;
/** Estimates, not measurements: thinking tokens per answer token. Tuned so a typical price gives low≈0.5, high≈2–2.5, max≈4. */
export declare const DEFAULT_THINKING_RATIO: Record<EffortLevel, number>;
export declare const DEFAULT_EFFORT_BY_TASK: Record<string, Partial<Record<Difficulty, string>>>;
export declare function defaultEffort(policy: Pick<EffortPolicy, 'byTask' | 'fallback'>, taskType: string, difficulty: Difficulty): string;
/** Effective ceiling for a child at `childDepth`: the lowest ceiling among entries whose depth ≤ childDepth. */
export declare function depthCeiling(ceilings: Record<string, string>, childDepth: number): string | undefined;
export interface MappedEffort {
    /** Id passed to DSH, or undefined = model default (profile declares no efforts). */
    id?: string;
    rank?: number;
    exact: boolean;
    note?: string;
}
/**
 * Map a requested effort onto what a profile supports. A pinned effort
 * (legacy `route.reasoningEffort`) always wins. `off` is never chosen unless
 * requested. `maxRank` caps the result (ceilings); when nothing fits under the
 * cap, the lowest supported id is used and flagged.
 */
export declare function mapEffort(profile: Pick<Profile, 'id' | 'efforts' | 'pinnedEffort'>, requested: string, opts: {
    tieBreak: 'down' | 'up';
    maxRank?: number;
    language?: Lang;
}): MappedEffort;
/** Highest supported id strictly below `belowRank` (never `off` unless it is the only one). */
export declare function lowerEffort(profile: Pick<Profile, 'efforts' | 'pinnedEffort'>, belowRank: number): {
    id: string;
    rank: number;
} | undefined;
/** Cost factor of one effort id on one profile (relative to medium = 1). Unknown effort → 1. */
export declare function factorFor(profile: Pick<Profile, 'efforts' | 'effortCost'>, id: string | undefined, global: Record<string, number>): number;
/**
 * Factors derived from price: thinking is billed as output, so with a 3:1
 * input:output blend, factor(e) = (3·in + out·(1+ratio_e)) / (3·in + out·(1+ratio_medium)).
 * `in` is the effective input price at cache hit ratio `hit` (list input price when hit = 0).
 */
export declare function factorsFromPrice(price: {
    input: number;
    output: number;
    cacheRead?: number;
}, ratio: Record<string, number>, ids: readonly string[], hit?: number): Record<string, number>;
export declare function costBand(cost: number, bands: {
    standard: number;
    strong: number;
}): Tier;
/**
 * Tier a dispatch occupies: the model tier, raised by as many cost bands as
 * the effort moves the profile's cost (so a profile whose configured tier and
 * cost disagree is not reclassified at medium).
 */
export declare function accountingTier(tier: Tier, cost: number, factor: number, bands: {
    standard: number;
    strong: number;
}): Tier;
/** Levels any profile supports, in canonical order (for the tool schema). */
export declare function offeredEfforts(profiles: readonly Pick<Profile, 'efforts' | 'pinnedEffort'>[]): string[];
