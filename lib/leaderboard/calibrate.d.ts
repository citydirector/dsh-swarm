import type { Profile } from '../types.ts';
import type { AdapterContext, BoardRow, BoardSnapshot, LeaderboardAdapter } from './types.ts';
/** Lowercase, drop a `provider/` prefix, unify separators. No other rewriting: no guessing. */
export declare function normalizeName(name: string): string;
export interface MatchResult {
    matches: Map<string, BoardRow>;
    /** How each match was made: `exact`, `alias` or `segment`. */
    how: Map<string, 'exact' | 'alias' | 'segment'>;
    warnings: string[];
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
    /** Config path named in the newer-version warning, e.g. `leaderboards.livebench`. */
    configKey?: string;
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
}
/** Write leaderboard-derived strengths (and optionally price) into profiles; user-written fields are untouched. */
export declare function calibrate(profiles: Profile[], snapshot: BoardSnapshot, aliases: Record<string, string[]>, opts: {
    fillPrice: boolean;
    thresholds: {
        standard: number;
        strong: number;
    };
    segment?: boolean;
    pinned?: readonly string[];
    configKey?: string;
}): CalibrationReport;
/**
 * Order in which leaderboard sources calibrate: a later source overwrites the strengths an earlier one
 * wrote for the same key (never user-written ones), so the last listed wins.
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
export declare function readCache(file: string): Promise<CachedSnapshot | undefined>;
export declare function writeCache(file: string, snapshot: BoardSnapshot): Promise<void>;
export interface LoadSnapshotResult {
    snapshot?: BoardSnapshot;
    fromCache: boolean;
    warnings: string[];
    /** Cache age in days when it was found older than maxAgeDays (refresh = 'if-stale'). */
    staleDays?: number;
    /** A fetch was attempted and failed; any snapshot returned is the old cache. */
    refreshFailed?: boolean;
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
}): Promise<LoadSnapshotResult>;
/** Adapter registry. LiveBench and Epoch are implemented. */
export declare const ADAPTERS: Record<string, LeaderboardAdapter>;
