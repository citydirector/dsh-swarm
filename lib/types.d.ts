/**
 * Plain data types shared by the selection engine, the prompt builder and the
 * Host glue. Nothing here imports DSH, so the engine is testable on its own.
 */
/** Cost tiers. Analogy used in prompts and docs: strong ≈ Pro, standard ≈ Flash, cheap ≈ Flash-Lite. */
export type Tier = 'cheap' | 'standard' | 'strong';
export declare const TIERS: readonly Tier[];
export declare const tierIndex: (tier: Tier) => number;
export type Difficulty = 'low' | 'medium' | 'high';
export type Speed = 'fast' | 'medium' | 'slow';
/**
 * Strength keys a profile can score 0–5. Open-ended: a task type may name any
 * key; unknown keys fall back to the neutral default.
 */
export declare const KNOWN_STRENGTHS: readonly ["coding", "agentic", "toolUse", "reasoning", "math", "longContext", "vision", "chinese", "writing", "instruction", "dataAnalysis", "research", "knowledge"];
export type StrengthKey = typeof KNOWN_STRENGTHS[number] | (string & {});
/** Where a profile field came from. User-written values always win. */
export type Provenance = 'user' | 'catalog' | 'leaderboard' | 'online' | 'derived' | 'default';
export interface Route {
    provider: string;
    model: string;
    reasoningEffort?: string;
}
/** Price in USD per million tokens, when known. */
export interface Price {
    input: number;
    output: number;
    /** Cache-read input price; missing = billed as `input` (never assumed cheaper). */
    cacheRead?: number;
    /** Cache-write (creation) input price; missing = billed as `input`. */
    cacheWrite?: number;
}
/** User price: fixed, or with time-of-use periods (see pricing.ts). */
export interface ProfilePriceInput extends Price {
    /** Name of the price outside every period, e.g. 峰时. */
    label?: string;
    periods?: Array<{
        label?: string;
        input: number;
        output: number;
        cacheRead?: number;
        cacheWrite?: number;
        /** `from`/`to` are HH:MM in `timezone` (default UTC); `days` are ISO weekdays 1–7 or mon…sun. */
        windows: Array<{
            from: string;
            to: string;
            days?: Array<number | string>;
            timezone?: string;
        }>;
    }>;
}
/** A model capability profile as the user writes it in config. */
export interface ProfileInput {
    id: string;
    route: Route;
    label?: string;
    tier?: Tier;
    /** Relative cost; the cheapest model you use is about 1. */
    cost?: number;
    price?: ProfilePriceInput;
    speed?: Speed;
    contextWindow?: number;
    strengths?: Record<string, number>;
    weaknesses?: string[];
    notes?: string;
    /** Optional per-profile concurrency cap, on top of the tier cap. */
    maxConcurrent?: number;
    /** Supported reasoning-effort ids, least to greatest (as `list_subagent_models provider=… model=…` prints them). Catalog autofill fills it when omitted. */
    efforts?: string[];
    /** Model default effort when a request names none (informational; autofilled from the catalog). */
    defaultEffort?: string;
    /** Cost factor per effort id, relative to medium = 1. Overrides price derivation and the global table. */
    effortCost?: Record<string, number>;
    /** Hand-written cache hit ratio (0–1) for cost folding; wins over the global setting and measurements. */
    cacheHitRatio?: number;
    enabled?: boolean;
    /** Set by the plugin for profiles generated from the Host whitelist (not a config field). */
    origin?: 'host-whitelist';
}
/** A profile after defaults, derivation and autofill. */
export interface Profile {
    id: string;
    route: Route;
    label: string;
    /** Display name the DSH model catalog gives the route. */
    catalogName?: string;
    tier: Tier;
    cost: number;
    price?: Price;
    speed: Speed;
    contextWindow?: number;
    strengths: Record<string, number>;
    weaknesses: string[];
    notes?: string;
    maxConcurrent?: number;
    /** Supported effort ids, ascending; undefined = unknown (no effort is passed). */
    efforts?: string[];
    defaultEffort?: string;
    /** Legacy `route.reasoningEffort`: the profile always runs at this effort. */
    pinnedEffort?: string;
    /** Per-profile factors (user or derived from price); the global table covers the rest. */
    effortCost?: Record<string, number>;
    /** Hand-written cache hit ratio (provenance `cacheHitRatio: user`). */
    cacheHitRatio?: number;
    /** Cache hit ratio this view was folded with (set on per-decision copies only, see `withCacheHit`). */
    cacheHit?: {
        ratio: number;
        source: string;
        calls?: number;
    };
    /** Field-level provenance for tier, cost, contextWindow and each strength (`strengths.coding`). */
    provenance: Record<string, Provenance>;
    /** Price schedule (user or online); `price` holds the price at the last clock tick. */
    schedule?: import('./pricing.ts').PriceSchedule;
    /** Fields recomputed from the current price at every clock tick. */
    priceDriven?: {
        tier: boolean;
        cost: boolean;
    };
    /** Result of the last clock tick: current label, next change. */
    priceNow?: import('./pricing.ts').PriceNow;
    /** Tiers and cost range over all periods of the schedule (stable text for the policy section). */
    priceRange?: {
        tiers: Tier[];
        costs: [number, number];
    };
}
export interface TierSpec {
    maxConcurrent: number;
    /** One line the root model reads, e.g. "≈ Pro: hard design and debugging". */
    note: string;
}
export interface TaskType {
    id: string;
    /** Short description shown to the root model. */
    description: string;
    /** Strengths that matter, with weights (1 = normal). */
    needs: Record<string, number>;
    defaultTier: Tier;
    /** Profile ids tried first, in order. */
    preferred: string[];
    /** Profile ids tried next, in order. */
    fallback: string[];
}
export interface SelectionPolicy {
    /** Minimum reason length (characters) to allow the strong tier. */
    minStrongReasonChars: number;
    /** Minimum reason length to pin a profile explicitly. */
    minOverrideReasonChars: number;
    /** What to do when the wanted tier is full. */
    onTierFull: 'queue-then-downgrade' | 'downgrade' | 'queue' | 'reject';
    /** Neutral strength for a key a profile does not score. */
    defaultStrength: number;
    /** Price thresholds (USD per million, blended 3:1 input:output) used to derive tiers; also the relative-cost bands for effort tier accounting. */
    tierThresholds: {
        standard: number;
        strong: number;
    };
}
export interface Candidate {
    profile: Profile;
    tier: Tier;
    /** Why this profile is in the list: preferred, fallback, tier-mate, override, downgrade. */
    via: string;
}
