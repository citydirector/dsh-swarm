import type { Profile } from '../types.ts';
import type { AdapterContext, BoardRow, BoardSnapshot, LeaderboardAdapter } from './types.ts';
import type { Lang } from '../i18n.ts';
/** Adapter title for messages in `language` (falls back to the base title). */
export declare const adapterTitle: (adapter: Pick<LeaderboardAdapter, "title" | "titleEn">, language?: Lang) => string;
/** Lowercase, drop every `provider/` prefix (`openrouter/deepseek/x` → `x`), unify separators. No other rewriting: no guessing. */
export declare function normalizeName(name: string): string;
export interface MatchResult {
    matches: Map<string, BoardRow>;
    /** How each match was made: `exact`, `alias` or `segment`. */
    how: Map<string, 'exact' | 'alias' | 'segment'>;
    warnings: string[];
    /** The subset of `warnings` that comes from version watch (`served`): bindings, missing rows, alias conflicts. */
    notices: string[];
}
/** Name split into tokens on `-`, `.`, `_`, `:`, `/` (so `opus-5.5` and `claude-opus-5-5` share `opus 5 5`). */
export declare function nameTokens(name: string): string[];
export interface MatchOptions {
    /**
     * Without an alias and without an exact hit, accept a row whose tokens contain
     * the profile model's tokens as one contiguous run, when exactly one row does.
     */
    segment?: boolean;
    /** Several hits that are equivalent (e.g. identical prices) count as one; the shortest name is reported. */
    equivalent?: (a: BoardRow, b: BoardRow) => boolean;
    /**
     * Date-version guard (default on). Without an alias, a profile name with no version suffix never
     * takes a row whose base name has several versions on the board, and segment matching never lets
     * it reach a row that carries a version token. Dated releases of one model are different models.
     */
    versionGuard?: boolean;
    /**
     * With the guard on: profile ids whose matched dated row is kept even when the board lists a newer
     * date version of the same base (a notice is still given). Others are not calibrated from that row.
     */
    pinned?: readonly string[];
    /** Config path named in the newer-version warning, e.g. `leaderboards.epoch`. */
    configKey?: string;
    /**
     * Release dates of date versions. Where both versions have a date they are ordered by it, so an MMDD
     * token is not misread across a year boundary; tokens are compared only when a date is missing.
     */
    versionDates?: VersionDates;
    /**
     * Profile id → the release its API name serves now (version watch). Such a profile takes the board row
     * of exactly that release and no other; a user alias still decides the row, but is applied only when it
     * is that release or the profile is pinned.
     */
    served?: Readonly<Record<string, ServedVersion>>;
    /** Language of the warnings; default zh. */
    language?: Lang;
    /** Collects the warnings that ask for a look (a failed source, an unapplied binding, a missing row); a subset of `warnings`. */
    attention?: Set<string>;
}
/** Release dates known for date versions: base key → version token (`''` = the unsuffixed release) → `YYYY-MM-DD`. */
export type VersionDates = Record<string, Record<string, string>>;
/** The release an API name currently serves, as resolved by version watch (see versions.ts). */
export interface ServedVersion {
    /** Base key (see `baseKey`) of the served model. */
    base: string;
    /** Date-version token; undefined = the first release, which carries no suffix. */
    version?: string;
    /** Release date, `YYYY-MM-DD`. */
    date?: string;
    /** Display name of the source that gave it. */
    source: string;
    /** True when it is the newest listed release, taken as what the API name points at; false when a source states it. */
    inferred: boolean;
    /** Day the value was cached, when no source could be read this time. */
    cachedAt?: string;
    /** Found without a watch entry: a match is routine and is reported as an ordinary line, not as a notice. */
    automatic?: true;
}
/**
 * Split a trailing date-version token off a model name (after dropping the provider prefix):
 * `deepseek-v4.1-flash-1017` → base `deepseek-v4.1-flash`, version `1017`. Names without one are
 * returned whole as `base`.
 */
export declare function versionBase(name: string): {
    base: string;
    version?: string;
};
/** Grouping key of a base name, so `deepseek-v4.1-flash` and `deepseek-v4-1-flash` fall together. */
export declare const baseKey: (name: string) => string;
/** An 8-digit token states its own date. Shorter ones (MMDD, 6 digits) do not name the year reliably. */
export declare function tokenDate(token: string | undefined): string | undefined;
/** Release date of one version of a base: the table first, else the date an 8-digit token states. */
export declare function versionDate(dates: VersionDates | undefined, base: string, version: string | undefined): string | undefined;
/**
 * Order two versions of one base: negative when `a` is older, positive when newer, 0 when the same.
 * Dates decide when both are known; otherwise tokens of equal length are compared as text. `undefined`
 * means the two cannot be ordered.
 */
export declare function compareVersions(a: {
    version?: string;
    date?: string;
}, b: {
    version?: string;
    date?: string;
}): number | undefined;
/** Short name of a release in messages: its version token, or a phrase for the unsuffixed first release. */
export declare function servedName(served: {
    version?: string;
}, language?: Lang): string;
/** A release with its date: `1214（2026-12-14 发布）`. */
export declare function servedLabel(served: {
    version?: string;
    date?: string;
}, language?: Lang): string;
/** A served release with its date and where the answer came from: `1214（2026-12-14 发布，来源 models.dev）`. */
export declare function servedText(served: ServedVersion, language?: Lang): string;
export declare function matchProfiles(profiles: readonly Profile[], rows: readonly BoardRow[], aliases: Record<string, string[]>, source: string, opts?: MatchOptions): MatchResult;
/** Percentile rank within the board, scaled to 0–5 (one decimal). */
export declare function percentileScale(rows: readonly BoardRow[]): Map<string, Record<string, number>>;
export interface CalibrationReport {
    applied: Array<{
        profile: string;
        model: string;
        keys: string[];
        how: 'exact' | 'alias' | 'segment';
    }>;
    warnings: string[];
    /** The warnings that come from version watch (also listed in `warnings`). */
    versionNotices: string[];
}
/** Write leaderboard-derived strengths into profiles; user-written fields are untouched. */
export declare function calibrate(profiles: Profile[], snapshot: BoardSnapshot, aliases: Record<string, string[]>, opts: {
    segment?: boolean;
    pinned?: readonly string[];
    configKey?: string;
    served?: MatchOptions['served'];
    versionDates?: VersionDates;
    language?: Lang;
    attention?: Set<string>;
}): CalibrationReport;
/**
 * Order in which leaderboard sources calibrate: a later source overwrites the strengths an earlier one
 * wrote for the same key (never user-written ones), so the last listed wins. Terminal-Bench, ARC Prize, lechmazur
 * and OpenCompass come after Epoch: each is the dedicated board for one key (agentic, reasoning, writing, chinese)
 * that Epoch may also fill.
 */
export declare const LEADERBOARD_ORDER: readonly string[];
export interface CalibrationSource {
    id: string;
    snapshot: BoardSnapshot;
    aliases: Record<string, string[]>;
    opts: Parameters<typeof calibrate>[3];
}
/** Calibrate from several sources in LEADERBOARD_ORDER (unknown ids last, in the given order). */
export declare function calibrateInOrder(profiles: Profile[], sources: readonly CalibrationSource[]): Array<{
    source: CalibrationSource;
    report: CalibrationReport;
}>;
export interface CachedSnapshot {
    savedAt: string;
    snapshot: BoardSnapshot;
}
/** The cached snapshot, or undefined when the file is missing, not JSON or not shaped like a snapshot. */
export declare function readCache(file: string): Promise<CachedSnapshot | undefined>;
/**
 * Atomic: a unique temporary file next to the target, then a rename over it, so a reader (another DSH
 * process sharing the data directory) never sees a half-written cache. A failed write leaves the old cache.
 */
export declare function writeCache(file: string, snapshot: BoardSnapshot): Promise<void>;
export interface LoadSnapshotResult {
    snapshot?: BoardSnapshot;
    fromCache: boolean;
    warnings: string[];
    /** Cache age in days when it was found older than maxAgeDays (refresh = 'if-stale'). */
    staleDays?: number;
    /** A fetch was attempted and failed; any snapshot returned is the old cache. */
    refreshFailed?: boolean;
    /** The warning written for that failure (language of the context), for the Host log. */
    refreshWarning?: string;
}
/** Age of a cache entry in days (savedAt, else snapshot.fetchedAt); undefined when neither parses. */
export declare function cacheAgeDays(cached: CachedSnapshot, now?: number): number | undefined;
/**
 * `refresh`:
 * - `true`: fetch, fall back to the cache on any failure;
 * - `false`: read the cache only;
 * - `'if-stale'`: read the cache; when there is none yet, or it is older than `maxAgeDays` (> 0), fetch once
 *   and fall back to the old cache on failure. Callers pass it only for an enabled source, which is the
 *   consent to fetch, so a first start does not wait for a manual refresh.
 */
export declare function loadSnapshot(adapter: LeaderboardAdapter, ctx: AdapterContext, options: Record<string, unknown>, cacheFile: string, refresh: boolean | 'if-stale', staleness?: {
    maxAgeDays?: number;
    now?: number;
    attention?: Set<string>;
}): Promise<LoadSnapshotResult>;
/** Adapter registry. Epoch, Terminal-Bench, ARC Prize, lechmazur and OpenCompass are implemented. */
export declare const ADAPTERS: Record<string, LeaderboardAdapter>;
