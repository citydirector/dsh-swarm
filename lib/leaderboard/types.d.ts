/**
 * Leaderboard adapters turn a public board into per-model scores keyed by our
 * strength names. They are optional, off by default, cached on disk, and never
 * overwrite a value the user wrote.
 */
import type { Price } from '../types.ts';
import type { Lang } from '../i18n.ts';
/** One model row as the board publishes it: one score per board category, on that board's own scale (mostly 0–100; lechmazur keeps its Thurstone rating centered at 0, negative values included). */
export interface BoardRow {
    model: string;
    scores: Record<string, number>;
    price?: Price;
    /** Time-of-use periods (price catalogs only). */
    periods?: import('../pricing.ts').PricePeriod[];
    /** Upstream reference the catalog gives for this row. */
    source?: string;
    /** Name keys that mean this model (models.dev identities only, see identity.ts). */
    names?: string[];
    /** Release date, YYYY-MM-DD (models.dev identities only). */
    date?: string;
}
export interface BoardSnapshot {
    source: string;
    /** Board release or version id. */
    release: string;
    /** ISO time of the fetch that produced this snapshot. */
    fetchedAt: string;
    urls: string[];
    license: string;
    rows: BoardRow[];
    /** Board category → our strength keys with weights. */
    mapping: Record<string, Record<string, number>>;
    /** Rows the adapter dropped, with the reason (price catalogs: unreadable off-peak windows). */
    skipped?: string[];
}
export interface FetchLike {
    (url: string, init?: {
        signal?: AbortSignal;
    }): Promise<{
        ok: boolean;
        status: number;
        text(): Promise<string>;
        arrayBuffer?(): Promise<ArrayBuffer>;
    }>;
}
export interface AdapterContext {
    fetch: FetchLike;
    timeoutMs: number;
    signal?: AbortSignal;
    /** Language of text the adapter itself writes (default period names, skipped reasons). */
    language?: Lang;
}
/**
 * Extension point. Implement `fetchSnapshot` for a new board and register it
 * in `ADAPTERS`; matching, normalization, caching and calibration are shared.
 */
export interface LeaderboardAdapter {
    readonly id: string;
    readonly title: string;
    /** English title for warnings; falls back to `title`. */
    readonly titleEn?: string;
    readonly homepage: string;
    readonly license: string;
    /** Whether the adapter is implemented; stubs report false and throw. */
    readonly implemented: boolean;
    fetchSnapshot(ctx: AdapterContext, options: Record<string, unknown>): Promise<BoardSnapshot>;
}
export declare class NotImplementedAdapterError extends Error {
    constructor(id: string);
}
