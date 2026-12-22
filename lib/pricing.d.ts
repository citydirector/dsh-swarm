/**
 * Time-of-use prices. A schedule is a base price plus optional periods (peak /
 * off-peak windows) that replace it while active. The price that counts is
 * always the one at the moment of the decision: `priceAt` is evaluated when a
 * delegation is selected and when the runtime context is assembled, so no
 * prompt has to remember a price from before a switch.
 *
 * Online source: the LiteLLM price table (MIT). Its `off_peak_pricing` field is
 * the only documented, structured encoding of off-peak windows among the
 * public catalogs checked; values are USD per token there and USD per million
 * here. A price the user wrote wins as a whole: a fixed user price ignores
 * online periods, and user periods ignore an online fixed price.
 */
import type { Price, Profile, SelectionPolicy, Tier } from './types.ts';
import type { BoardRow, BoardSnapshot, LeaderboardAdapter } from './leaderboard/types.ts';
import type { Lang } from './i18n.ts';
/** Default names the plugin gives to price periods; a label the user wrote is never replaced. */
export declare function defaultPriceLabels(language?: Lang): {
    flat: string;
    regular: string;
    peak: string;
    offPeak: string;
    period: (n: number) => string;
};
/** One recurring window. Days are ISO weekdays (1 = Monday) in `dayTimezone ?? timezone`; omitted = every day. */
export interface PriceWindow {
    /** `HH:MM`, inclusive. */
    from: string;
    /** `HH:MM`, exclusive; `24:00` = end of day. `to <= from` crosses midnight; `from == to` = the whole day. */
    to: string;
    days?: number[];
    /** IANA zone of `from`/`to`; default UTC. */
    timezone?: string;
    /** IANA zone that decides which weekday it is, when it differs from `timezone`. */
    dayTimezone?: string;
}
export interface PricePeriod {
    label: string;
    price: Price;
    windows: PriceWindow[];
}
export interface PriceSchedule {
    /** Price outside every period. */
    base: Price;
    baseLabel: string;
    /** First active period wins. */
    periods: PricePeriod[];
    source: 'user' | 'online';
    /** Where the online row came from (catalog key and its `source` URL). */
    origin?: string;
}
export interface PriceNow {
    price: Price;
    label: string;
    /** Next instant (ms) the price changes, within the search horizon. */
    nextChangeAt?: number;
    nextPrice?: Price;
    nextLabel?: string;
}
/** Weekday (1–7) and minute of day of an instant in a zone. */
export declare function zoned(at: number, tz?: string): {
    day: number;
    minute: number;
};
export declare function parseClock(s: string, language?: Lang): number;
/** Whether Intl knows the zone; malformed catalog or user zones must not break profile loading. */
export declare function validZone(tz: string): boolean;
export declare function windowActive(w: PriceWindow, at: number): boolean;
/**
 * Price at `at`, plus the next change within `horizonDays`. Real zone offsets
 * are multiples of 15 minutes, so a window edge in UTC falls on a minute
 * congruent (mod 15) to its local minute: only those minutes are probed.
 */
export declare function priceAt(schedule: PriceSchedule, at: number, horizonDays?: number): PriceNow;
/** Every distinct price a schedule can take (base first). */
export declare function schedulePrices(s: PriceSchedule): Array<{
    label: string;
    price: Price;
}>;
export interface PriceInput extends Price {
    label?: string;
    periods?: Array<{
        label?: string;
        input: number;
        output: number;
        cacheRead?: number;
        cacheWrite?: number;
        windows: Array<{
            from: string;
            to: string;
            days?: Array<number | string>;
            timezone?: string;
        }>;
    }>;
}
/** Price fields of a user or catalog entry; cache prices only when written (absent ≠ 0). */
export declare function priceOf(p: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
}): Price;
export declare function normalizeDays(days: ReadonlyArray<number | string> | undefined, language?: Lang): number[] | undefined;
/** Schedule from a user `price` (fixed when it has no periods). Throws on malformed windows. */
export declare function scheduleFromInput(price: PriceInput, language?: Lang): PriceSchedule;
export interface PriceChange {
    profile: string;
    from: {
        label: string;
        price: Price;
        tier: Tier;
        cost: number;
    };
    to: {
        label: string;
        price: Price;
        tier: Tier;
        cost: number;
    };
}
/**
 * Put the price at `at` into every scheduled profile: `price`, and `cost` /
 * `tier` where they are derived from price. Returns what changed.
 */
export declare function applyClock(profiles: Profile[], at: number, thresholds: SelectionPolicy['tierThresholds']): PriceChange[];
/** Earliest upcoming change over all scheduled profiles. */
export declare function nextChange(profiles: readonly Profile[]): number | undefined;
/** What `applyClock` would produce at `at`, without touching the profiles. */
export declare function previewAt(profiles: readonly Profile[], at: number, thresholds: SelectionPolicy['tierThresholds']): Map<string, {
    label: string;
    price: Price;
    tier: Tier;
    cost: number;
}>;
export declare const LITELLM_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
export declare const LITELLM_LICENSE = "MIT \u2014 BerriAI/litellm model_prices_and_context_window.json";
/**
 * Rows with a chat price; `off_peak_pricing` becomes one period with UTC windows.
 * Cache prices (`cache_read_input_token_cost`, `cache_creation_input_token_cost`) are read when present,
 * per period: an off-peak cache price applies only off-peak and is not copied to the base price.
 * A row whose windows cannot be read is dropped (and listed in `skipped`):
 * keeping it would price it at the peak rate all week without saying why.
 */
export declare function rowsFromLiteLlm(table: Record<string, unknown>, language?: Lang): {
    rows: BoardRow[];
    skipped: string[];
};
export declare const liteLlmAdapter: LeaderboardAdapter;
export interface OnlinePriceReport {
    applied: Array<{
        profile: string;
        model: string;
        how: string;
        periods: number;
    }>;
    warnings: string[];
}
/**
 * Attach online prices to profiles that have no user price. Catalogs list one
 * model under many keys (`claude-opus-5-5`, `anthropic.claude-opus-5-5`, …):
 * several hits count as one when their prices and periods are identical.
 * Sets the base price only: call `applyClock` afterwards to get the price of
 * the moment (and derived cost / tier).
 */
export declare function applyOnlinePrices(profiles: Profile[], snapshot: BoardSnapshot, aliases: Record<string, string[]>, opts: {
    segment: boolean;
    label?: string;
    language?: Lang;
    attention?: Set<string>;
}): OnlinePriceReport;
/**
 * Price profiles whose own name found nothing, by their identity (see identity.ts): the maker's row of the price table, which has its off-peak windows, else the list price models.dev
 * gives. A reseller row never stands in for the maker's.
 */
export declare function applyIdentityPrices(profiles: Profile[], identities: ReadonlyMap<string, BoardRow>, table: BoardSnapshot | undefined, opts?: {
    language?: Lang;
}): Array<OnlinePriceReport['applied'][number] & {
    source: 'litellm' | 'modelsdev';
}>;
