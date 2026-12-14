/**
 * Capability profiles: normalization, tier derivation, catalog autofill and
 * warnings. Pure functions except `autofillFromCatalog`, which takes the LLM
 * service through a narrow structural interface.
 */
import type { Price, Profile, ProfileInput, Route, SelectionPolicy, Tier } from './types.ts';
import type { EffortPolicy } from './effort.ts';
export declare const routeKey: (route: Pick<Route, "provider" | "model">) => string;
/** Blended price, 3 input tokens per output token (typical for agent work: long prompts, short answers). */
export declare const blendedPrice: (price: Price) => number;
export declare function tierFromPrice(price: Price, thresholds: SelectionPolicy['tierThresholds']): Tier;
export declare function tierFromCost(cost: number): Tier;
export interface NormalizeResult {
    profiles: Profile[];
    warnings: string[];
}
/** Apply defaults and derive tier/cost. Never invents strengths: missing keys stay missing and score as neutral. */
export declare function normalizeProfiles(inputs: readonly ProfileInput[], policy: SelectionPolicy): NormalizeResult;
/** Neutral profiles from the Host whitelist when the user wrote none. Tier is unknown, so all are standard. */
export declare function profilesFromRoutes(routes: readonly Route[]): ProfileInput[];
/** The part of the DSH LLM service autofill reads. */
export interface CatalogReader {
    resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<{
        name: string;
        context?: {
            contextWindow: number;
        };
        inputModalities?: readonly string[];
        /** `LlmResolvedModelInfo.reasoning` (dsh-llm types.ts): efforts least→greatest, optional default. */
        reasoning?: {
            efforts: readonly {
                id: string;
                name?: string;
            }[];
            defaultEffort?: string;
        };
    }>;
}
/**
 * Fill context window and vision from the DSH model catalog. The catalog has
 * no prices (llm-pi-ai zeroes pi-ai cost metadata), so price is left to the
 * user or to a leaderboard adapter. User values are never overwritten.
 */
export declare function autofillFromCatalog(profiles: Profile[], llm: CatalogReader | undefined, signal?: AbortSignal): Promise<string[]>;
/**
 * Per-profile effort cost factors. User `effortCost` keys win; with a price and
 * `deriveFromPrice`, the remaining keys are derived from the price (thinking is
 * billed as output); the global table covers whatever is left at lookup time.
 */
export declare function deriveEffortCosts(profiles: Profile[], policy: Pick<EffortPolicy, 'deriveFromPrice' | 'thinkingRatio'>): void;
