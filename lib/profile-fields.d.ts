/**
 * Model-profile settings shared by the Host half and the browser page: what the page shows for each
 * profile, where every value came from, and the path edits a save sends. The browser bundle includes
 * this file, so it imports no Node module.
 */
import type { ProfilePriceInput, Provenance, Route } from './types.ts';
import type { HitSource } from './usage.ts';
/** Profile id a route gets when a profile is generated from it (also the page's default for a new profile). */
export declare function profileIdOf(route: Pick<Route, 'model'>): string;
/** Exact Host routes of the settings page (below the Host's authenticated `/api` channel). */
export declare const SETTINGS_ROUTE = "/api/dsh-swarm/settings";
export declare const SETTINGS_SAVE_ROUTE = "/api/dsh-swarm/settings/save";
/** Score boards a strength can come from; each is its own source on the page. Order as LEADERBOARD_ORDER. */
export declare const BOARD_SOURCES: readonly ["epoch", "terminalbench", "arcprize", "lechmazur", "opencompass"];
export type BoardSourceId = typeof BOARD_SOURCES[number];
/** Where an effective value came from, as the page names it. */
export type SourceId = 'user' | 'user-global' | 'litellm' | 'modelsdev' | BoardSourceId | 'leaderboard' | 'catalog' | 'whitelist' | 'measured-session' | 'measured-global' | 'derived' | 'default';
export declare const SOURCE_LABELS: Record<SourceId, [zh: string, en: string]>;
/** The external row a field was filled from: source id (`litellm`, `modelsdev` or a board in BOARD_SOURCES) and the matched model name. */
export interface FieldOrigin {
    source: string;
    model: string;
}
/**
 * Source of a profile field. A key written in the config is `user` whatever else is known. Normalization
 * also records `user` for a tier or cost it computed from a hand-written price; that value is not in the
 * config, so it is `derived` here and the page offers to write it.
 */
export declare function fieldSource(input: {
    written: boolean;
    provenance?: Provenance | undefined;
    origin?: string | undefined;
}): SourceId;
/** Source of a cache hit ratio (see `chooseHitRatio`). */
export declare function hitSource(source: HitSource): SourceId;
export interface FieldState {
    /** Effective value; absent = nothing is in effect. */
    value?: unknown;
    source: SourceId;
    /** The key is in the plugin row's config: it can be edited in place and reset. */
    written: boolean;
    /** Matched row of an external source, or the config key a derived value comes from. */
    detail?: string;
    /** Sample size behind a measured value. */
    calls?: number;
    /**
     * Why a cache hit ratio is the default 0 although usage was recorded: fewer calls than `usage.minCalls`
     * (`min-calls`), or recorded calls without any input-side token (`no-input`).
     */
    unmeasured?: {
        reason: 'min-calls' | 'no-input';
        calls: number;
        min: number;
    };
}
/** A cache hit ratio as the page shows it: percent with one decimal (the stored value stays 0–1). */
export declare function formatPercent(ratio: number): string;
/** Relative cost routing uses once the cache hit ratio is folded in (the tier stays the list-price tier); given only when it differs from the list-price cost. */
export interface EffectiveRow {
    cost: number;
    hitRatio: number;
    hitSource: SourceId;
}
/** One time-of-use period, read only on the page. */
export interface PeriodRow {
    label: string;
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
    windows: string[];
}
export declare const PRICE_KEYS: readonly ["input", "output", "cacheRead", "cacheWrite"];
export type PriceKey = typeof PRICE_KEYS[number];
/**
 * One profile card. Field keys: `route`, `enabled`, `tier`, `cost`, `price.<PriceKey>`, `strengths.<key>`,
 * `cacheHitRatio`, `efforts`, `maxConcurrent`.
 */
export interface ProfileRow {
    id: string;
    label: string;
    /** false = generated from the Host whitelist: the config has no entry yet. */
    configured: boolean;
    /** A written profile whose route the Host allowlist does not list (only reported while the allowlist is a route list): not used for dispatch. */
    offline?: boolean;
    /** A written profile that repeats the route of an earlier one; ignored while profiles follow the allowlist. */
    duplicate?: boolean;
    fields: Record<string, FieldState>;
    periods: PeriodRow[];
    /** Name of the price outside every period. */
    baseLabel?: string;
    /** The period in effect when the data was read, when the schedule has periods. */
    now?: {
        label: string;
        input: number;
        output: number;
    };
    /** Tier and cost after the cache hit ratio is folded in (what routing uses); absent when folding changes neither. */
    effective?: EffectiveRow;
    /** The effective price schedule in the shape a hand-written `price:` takes. */
    priceInput?: ProfilePriceInput;
    /** A schedule exists but a hand-written `price:` cannot express it, so adopting it would drop the periods. */
    priceBlocked?: boolean;
    /** `leaderboards.versions.watch[id]`, when written. */
    watch?: {
        modelsDev?: string;
        family?: string;
    };
}
export type FileId = 'home' | 'patch' | 'usage' | 'ledger' | 'log' | 'litellm' | 'modelsdev' | BoardSourceId | 'versions';
export interface FileRow {
    id: FileId;
    /** The path as the config has it (`$DSH_HOME/…`, `~/…`, relative); empty when the config names none. */
    configured: string;
    /** Absolute path after expansion; absent when it cannot be known here (see `note`). */
    path?: string;
    exists?: boolean;
    /** `memory`: no file is written; `relative`: resolved per session against the root agent's directory; `unknown`: the Host did not report it; `off`: the file is switched off by an empty path. */
    note?: 'memory' | 'relative' | 'unknown' | 'off';
}
export type LogLevel = 'info' | 'warn';
/** The page's filter over the log: every entry, or warnings only. */
export type LogFilter = 'all' | 'warn';
/** One line of the plugin log file. */
export interface LogEntry {
    /** ISO 8601 time. */
    at: string;
    level: LogLevel;
    text: string;
}
/** Entries the page data carries at most (newest ones). */
export declare const LOG_LIMIT = 200;
/** The badge beside the log heading counts warnings this recent. */
export declare const LOG_RECENT_MS: number;
/** The plugin log as the page shows it. */
export interface LogView {
    /** The path as the config has it; empty = the file is switched off. */
    file: string;
    /** Absolute path after expansion; absent when the file is off. */
    path?: string;
    /** Size at which the file is rolled over to `<file>.1`. */
    maxBytes: number;
    /** Newest first, at most LOG_LIMIT, read from `<file>.1` and `<file>` together. */
    entries: LogEntry[];
    /** Warnings from the last 24 hours among every line read (not only the entries above). */
    recentWarnings: number;
}
/**
 * A profile whose route cannot be used. The page words it in its own language from these codes and parameters.
 * - `allowlist`: the route is not in the Host subagent model allowlist (a config problem; no retry). A profile
 *   generated from the allowlist is never in this state, so the profile was written in the dsh-swarm config.
 *   `suggest`: an allowlist entry with the same model under another provider.
 * - `allowlist-invalid`: the Host allowlist setting is on but unusable (`error` is the Host's message), so no
 *   dispatch can name a model; it stands for the whole setup, not for one profile.
 * - `catalog`: the model catalog could not resolve the route (may be transient). `attempt` retries are done of
 *   `max`; `nextAt` (ms since epoch) is the next one, absent while one is running; `gaveUp` = all `max` used.
 */
export type RouteNotice = {
    kind: 'allowlist';
    profile: string;
    route: Pick<Route, 'provider' | 'model'>;
    suggest?: Pick<Route, 'provider' | 'model'>;
} | {
    kind: 'allowlist-invalid';
    error: string;
} | {
    kind: 'catalog';
    profile: string;
    route: Pick<Route, 'provider' | 'model'>;
    error: string;
    attempt: number;
    max: number;
    nextAt?: number;
    gaveUp: boolean;
};
export interface ProfileSettingsData {
    v: 1;
    /** Profiles follow the Host allowlist (`followHost`). Rows: loaded profiles, then offline ones last. */
    followHost?: boolean;
    profiles: ProfileRow[];
    /** Profiles with an unusable route; absent when there are none or the plugin predates it. */
    routeNotices?: RouteNotice[];
    /** Host subagent model whitelist; null = the Host reports none (routes are then read only). */
    routes: Route[] | null;
    files: FileRow[];
    /** The plugin log; absent from a Host that predates it, which the page then leaves out. */
    log?: LogView;
    /** Strength keys offered when adding a score. */
    strengthKeys: string[];
}
export type ProfileFieldKind = 'tier' | 'number' | 'ratio' | 'natural' | 'score' | 'list' | 'boolean' | 'route' | 'text';
export declare function fieldKind(key: string): ProfileFieldKind | undefined;
/** Draft text of a value. Routes are chosen from a list and have no text form. */
export declare function formatField(kind: ProfileFieldKind, value: unknown): string;
/**
 * Parse draft text. `clear` = empty (the key is not written); `undefined` = not acceptable, which blocks
 * a save. The bounds mirror the profile schema in config.ts, which the Host checks again on save.
 */
export declare function parseField(kind: ProfileFieldKind, text: string): {
    value: unknown;
} | 'clear' | undefined;
/**
 * One edit of the plugin row's raw config. Paths start with `profiles`, followed by the profile **id**
 * (not its index, so a list that changed meanwhile is still addressed correctly), or with
 * `leaderboards.versions.watch.<profile id>`.
 */
export type ProfileOp = {
    op: 'set';
    path: readonly string[];
    value: unknown;
} | {
    op: 'unset';
    path: readonly string[];
};
/**
 * A refusal of the settings page's edits. `code` and `params` let the page word the reason in its own
 * language; `message` stays the Chinese text for hosts and logs that only show a string.
 */
export declare class ProfileOpError extends Error {
    readonly code: string;
    readonly params: Record<string, string | number>;
    constructor(code: string, params: Record<string, string | number>, message: string);
}
export declare const WATCH_PATH: readonly ["leaderboards", "versions", "watch"];
/** Profile keys the page may write. Everything else in a profile stays in the config file. */
export declare const PROFILE_KEYS: readonly string[];
export declare const WATCH_KEYS: readonly string[];
/**
 * Apply the page's edits to the row's raw config and return the next raw config. Only the addressed keys
 * change: nothing is resolved against the schema, so defaults and values filled by price sources or boards
 * are never copied in. Throws a ProfileOpError (message in Chinese, plus a code and params for the page) on any path outside the profile
 * keys and the version watch; value ranges are left to the Host, which validates the result against Config.
 */
export declare function applyProfileOps(config: Record<string, unknown>, ops: readonly ProfileOp[]): Record<string, unknown>;
