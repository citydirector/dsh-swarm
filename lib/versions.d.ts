import type { ServedVersion, VersionDates } from './leaderboard/calibrate.ts';
import type { AdapterContext } from './leaderboard/types.ts';
import type { Lang } from './i18n.ts';
export type VersionSourceId = 'models.dev' | 'openrouter' | 'huggingface';
export declare const VERSION_SOURCES: readonly VersionSourceId[];
export declare const MODELS_DEV_URL = "https://models.dev/api.json";
export declare const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
export declare const huggingFaceUrl: (query: {
    author: string;
    search: string;
}) => string;
/** Display name of a source, as used in messages and in ServedVersion.source. */
export declare const sourceTitle: (id: VersionSourceId) => string;
/** One dated release of a model, in the shape every source is reduced to. */
export interface Release {
    /** Base key of the model name (provider prefix and date suffix dropped, separators unified). */
    base: string;
    /** Date-suffix token of the name; undefined for the release that carries none. */
    version?: string;
    /** Release date, YYYY-MM-DD. */
    date: string;
    source: VersionSourceId;
    /** The id the source lists it under. */
    id: string;
}
/** What models.dev says about one provider API name. */
export interface CatalogEntry {
    name: string;
    date?: string;
}
export interface ModelsDevCatalog {
    releases: Release[];
    /** `providerId/modelId` → entry. */
    entries: Map<string, CatalogEntry>;
}
/** models.dev: { providerId: { models: { modelId: { name, release_date } } } }. */
export declare function parseModelsDev(json: unknown, language?: Lang): ModelsDevCatalog;
/**
 * OpenRouter: { data: [{ id, canonical_slug, created }] }. The date is the 8 digits that end
 * canonical_slug (else the `created` day). Variants (`id:batch`) share the slug of the plain id and
 * count as the same release; ids starting with `~` are floating aliases, not releases.
 */
export declare function parseOpenRouter(json: unknown, language?: Lang): Release[];
/** Hugging Face: [{ id: 'author/Repo-Name-1214', createdAt }]. */
export declare function parseHuggingFace(json: unknown, language?: Lang): Release[];
/** How one profile is watched. */
export interface WatchSpec {
    /** `providerId/modelId` on models.dev: the API name the profile's route really calls. */
    modelsDev?: string;
    /** Model family whose dated releases are the candidates, e.g. the board name without its date suffix. */
    family: string;
    /** Hugging Face listing to read when that source is enabled. */
    huggingface?: {
        author?: string;
        search?: string;
    };
}
/** What one source returned in a refresh. */
export type SourceData = {
    id: VersionSourceId;
    ok: true;
    releases: Release[];
    entries?: Map<string, CatalogEntry>; /** Hugging Face queries that failed: query key → reason. */
    failed?: Record<string, string>;
} | {
    id: VersionSourceId;
    ok: false;
    reason: string;
};
export interface SourceFailure {
    source: VersionSourceId;
    reason: string;
    /** The source itself could not be read (network, HTTP status, parsing), as opposed to lacking this profile. */
    unavailable: boolean;
}
export interface Resolution {
    served?: ServedVersion;
    /** Sources tried before the answer (or all of them when there is none), in order. */
    failures: SourceFailure[];
    /** Cross-source observations about the answer. */
    notes: string[];
}
/**
 * The release a watched profile's API name serves now. Sources are tried in the given order: models.dev
 * states it (inferred = false); OpenRouter and Hugging Face only list releases, so the newest of the
 * family is taken (inferred = true). A source that is unavailable or lacks the profile is recorded in
 * `failures` and the next one is tried; with none left there is no `served`.
 */
export declare function resolveServed(watch: WatchSpec, sources: readonly SourceData[], language?: Lang): Resolution;
/** Release dates of the given bases. Where sources disagree, the first in the list wins. */
export declare function releaseDates(sources: readonly SourceData[], bases: Iterable<string>): VersionDates;
/**
 * Read every listed source once, all at the same time (each is bounded by ctx.timeoutMs, so the total
 * is one timeout, not their sum). A source no watched profile can use is not requested. Nothing is
 * retried: the caller falls back to the next source and then to the cache.
 */
export declare function fetchSources(ctx: AdapterContext, sources: readonly VersionSourceId[], watches: readonly WatchSpec[]): Promise<SourceData[]>;
export interface VersionCacheEntry {
    /** The watch settings the answer was resolved for; other settings do not reuse it. */
    spec: string;
    served: ServedVersion;
    /** ISO time the answer was resolved. */
    at: string;
}
export interface VersionCache {
    savedAt: string;
    entries: Record<string, VersionCacheEntry>;
    dates: VersionDates;
}
export declare function readVersionCache(file: string): Promise<VersionCache | undefined>;
/** Atomic: a unique temporary file next to the target, then a rename over it. */
export declare function writeVersionCache(file: string, cache: VersionCache): Promise<void>;
export interface VersionsOptions {
    /** Sources in fallback order. */
    sources: readonly VersionSourceId[];
    /** Profile id → how it is watched. */
    watch: Record<string, WatchSpec>;
    cacheFile: string;
    /** A cached answer older than this many days is resolved again; 0 = never expires. */
    maxAgeDays: number;
    /** Collects the notices that ask for a look (unavailable source, unverified profile, ignored entry); a subset of `notices`. */
    attention?: Set<string>;
}
export interface VersionsResult {
    /** Profile id → the release it serves now (fresh, or cached with `cachedAt` when no source answered). */
    served: Record<string, ServedVersion>;
    /** Release dates of the watched families. */
    dates: VersionDates;
    /** Profile id → why nothing is known about it. These profiles are left to the ordinary version guard. */
    unverified: Record<string, string>;
    /** Messages for the user, each reason once: fallbacks, cache use, unverified profiles, disagreements. */
    notices: string[];
    /** Routine lines (answers taken from a cache that is still fresh). */
    info: string[];
    /** Whether the sources were requested. */
    fetched: boolean;
}
/**
 * Resolve every watched profile. `refresh` follows loadSnapshot in calibrate.ts:
 * - true: request the sources;
 * - false: read the cache only;
 * - 'if-stale': request them when a watched profile has no cached answer for its current settings, or
 *   that answer is older than maxAgeDays (> 0).
 * A profile no source can answer keeps its cached answer, however old, and says so; without one it is
 * reported as unverified. Only answers resolved now are written, so a failed refresh leaves the cache as it was.
 */
export declare function loadVersions(ctx: AdapterContext, options: VersionsOptions, refresh: boolean | 'if-stale', now?: number): Promise<VersionsResult>;
