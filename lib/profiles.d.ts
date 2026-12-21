/**
 * Capability profiles: normalization, tier derivation, catalog autofill and
 * warnings. Pure functions except `autofillFromCatalog`, which takes the LLM
 * service through a narrow structural interface.
 */
import type { Profile, ProfileInput, Route, SelectionPolicy } from './types.ts';
import type { EffortPolicy } from './effort.ts';
import type { Lang } from './i18n.ts';
import type { RouteNotice } from './profile-fields.ts';
export declare const routeKey: (route: Pick<Route, "provider" | "model">) => string;
export { blendedPrice, clampHit, costFromPrice, effectiveInput, tierFromCost, tierFromPrice } from './price-tier.ts';
export interface NormalizeResult {
    profiles: Profile[];
    warnings: string[];
}
/** Apply defaults and derive tier/cost. Never invents strengths: missing keys stay missing and score as neutral. */
/**
* `deferCoverage`: leave the "no strengths" and "no profile in tier X" warnings to
 * `coverageWarnings`, and the "no tier" warning to `defaultTierWarnings`, for callers
 * that fill strengths and tiers afterwards.
*/
export declare function normalizeProfiles(inputs: readonly ProfileInput[], policy: SelectionPolicy, opts?: {
    deferCoverage?: boolean;
    language?: Lang;
}): NormalizeResult;
/**
 * Profiles whose tier is still the standard fallback. Run after price sources:
 * a price found online sets the tier, so checking earlier reports a gap that
 * is filled moments later. `skip` holds ids the caller reported together.
 */
export declare function defaultTierWarnings(profiles: readonly Pick<Profile, 'id' | 'provenance'>[], skip?: ReadonlySet<string>, language?: Lang): string[];
/** Profiles still without any strength, and tiers without a profile (time-of-use tiers count in every period). */
export declare function coverageWarnings(profiles: readonly Profile[], policy: Pick<SelectionPolicy, 'defaultStrength'>, opts?: {
    strengths?: boolean;
    prices?: boolean;
    language?: Lang;
}): string[];
/**
 * Neutral profiles from the Host whitelist when the user wrote none. The tier
 * is left unset (provenance `default`, standard for now) so that a price
 * source can set it.
 */
export declare function profilesFromRoutes(routes: readonly Route[]): ProfileInput[];
type RouteRef = Pick<Route, 'provider' | 'model'>;
/** A written profile whose route the Host allowlist does not list. `suggest`: an allowlist entry with the same model under another provider. */
export interface FollowOffline {
    id: string;
    route: RouteRef;
    suggest?: RouteRef;
}
/** A written profile that repeats the route of an earlier one (`of`). */
export interface FollowDuplicate {
    id: string;
    route: RouteRef;
    of: string;
}
export interface FollowResult {
    /** Written profiles whose route is listed (config order, disabled ones included), then generated ones (allowlist order). */
    inputs: ProfileInput[];
    /** Ids of the generated inputs. */
    generated: string[];
    offline: FollowOffline[];
    duplicates: FollowDuplicate[];
}
/**
 * Profiles that follow the Host allowlist. A written profile is matched to the allowlist by route (provider and
 * model both equal) and then overrides the generated one; the first written profile of a route wins, a disabled
 * one still holds its route. Written profiles outside the allowlist are offline: not loaded, config untouched.
 * Allowlist routes without a written profile get a neutral generated one whose id never equals a written id.
 */
export declare function followAllowlist(written: readonly ProfileInput[], routes: readonly Route[]): FollowResult;
/** Host-log text of an offline profile, with the fix. */
export declare function offlineText(o: FollowOffline, language?: Lang): string;
/** Host-log text of a written profile that repeats an earlier profile's route. */
export declare function duplicateRouteText(d: FollowDuplicate, language?: Lang): string;
/** Host-log text when followHost is on but the allowlist is off or invalid, so there is nothing to follow. */
export declare function noFollowText(allowlist: Exclude<AllowlistState, {
    kind: 'routes';
}>, language?: Lang): string;
/** Host-log text when followHost generated profiles next to written ones. */
export declare function followGeneratedText(ids: readonly string[], language?: Lang): string;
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
/** A profile the model catalog could not resolve; collected through `autofillFromCatalog`'s `failures` option. */
export interface CatalogFailure {
    id: string;
    route: Pick<Route, 'provider' | 'model'>;
    message: string;
}
/**
 * The Host subagent model allowlist as one state. `off`: the setting is off (or the Host has no such service), so
 * any model may be named. `invalid`: the setting is on but the Host cannot produce a list (it throws, or the list is
 * empty); the Host then rejects every dispatch that names a model.
 */
export type AllowlistState = {
    kind: 'off';
} | {
    kind: 'routes';
    routes: Route[];
} | {
    kind: 'invalid';
    error: string;
};
/** Identity of an allowlist state: the sorted routes, or the kind. Two states with the same key build the same followed profiles. */
export declare function allowlistKey(allowlist: AllowlistState): string;
/**
 * Profiles whose route is not in the Host allowlist; dispatch skips them. Needs only the allowlist, so it holds
 * on every load. Only a `routes` allowlist reports anything. The suggestion is an allowlist entry with
 * the same model under another provider.
 */
export declare function allowlistNotices(profiles: readonly Pick<Profile, 'id' | 'route'>[], allowlist: AllowlistState): Extract<RouteNotice, {
    kind: 'allowlist';
}>[];
/** Host-log text of an `allowlist` notice, with the fix. */
export declare function allowlistText(n: Extract<RouteNotice, {
    kind: 'allowlist';
}>, language?: Lang): string;
/** What dispatch tells the caller, and the Host log, when the allowlist is `invalid`. */
export declare function allowlistInvalidText(error: string, language?: Lang): string;
/**
 * Fill context window and vision from the DSH model catalog. The catalog has
 * no prices (llm-pi-ai zeroes pi-ai cost metadata), so price is left to the
 * user or to a leaderboard adapter. User values are never overwritten.
 */
/**
 * `priceWarning: false` leaves the "no price" warning to `coverageWarnings` (callers that price profiles afterwards).
 * `failures` collects the profiles that could not be resolved, for callers that retry them.
 */
export declare function autofillFromCatalog(profiles: Profile[], llm: CatalogReader | undefined, signal?: AbortSignal, opts?: {
    priceWarning?: boolean;
    language?: Lang;
    attention?: Set<string>;
    failures?: CatalogFailure[];
}): Promise<string[]>;
/**
 * Per-profile effort cost factors. User `effortCost` keys win; with a price and
 * `deriveFromPrice`, the remaining keys are derived from the price (thinking is
 * billed as output); the global table covers whatever is left at lookup time.
 */
export declare function deriveEffortCosts(profiles: Profile[], policy: Pick<EffortPolicy, 'deriveFromPrice' | 'thinkingRatio'>, hit?: number): void;
/** Whether the profile's relative cost was written by hand (`cost:`), not derived from a price. */
export declare function userWrittenCost(p: Pick<Profile, 'provenance' | 'priceDriven'>): boolean;
/**
 * A copy of the profile priced at cache hit ratio `hit`: cost and tier where they are derived from the
 * price, and price-derived effort factors. Returns the profile itself (same reference) when nothing would
 * change: hit 0, no price, no cache-read price, or a hand-written cost (written values are never folded).
 * The copy owns its provenance object, so deriving factors on it never touches the shared profile.
 */
export declare function withCacheHit(p: Profile, hit: {
    ratio: number;
    source: string;
    calls?: number;
}, thresholds: SelectionPolicy['tierThresholds'], policy: Pick<EffortPolicy, 'deriveFromPrice' | 'thinkingRatio'>): Profile;
