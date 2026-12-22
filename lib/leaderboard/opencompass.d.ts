import type { BoardRow, LeaderboardAdapter } from './types.ts';
export declare const OC_URL = "https://cdn.opencompass.org.cn/assets/lm/data-lm-ability_official.json";
export declare const OC_HOMEPAGE = "https://rank.opencompass.org.cn/leaderboard/lm";
export declare const OC_LICENSE = "not stated for the leaderboard data (opencompass.org.cn), unconfirmed; the evaluation framework open-compass/opencompass is reported to be Apache-2.0";
/** Upper bound of a decompressed body, so a damaged or hostile file cannot fill memory. */
export declare const OC_MAX_BYTES: number;
/** The score read from the file, and the category name rows and mapping use for it. */
export declare const OC_TABLE = "OverallTable";
export declare const OC_FIELD = "Average";
export declare const OC_OVERALL = "Overall";
/** Board category → our strength keys. The mapping is ours, not the board's. */
export declare const OC_MAPPING: Record<string, Record<string, number>>;
/** Response body as text: gzip bytes are inflated (at most OC_MAX_BYTES), anything else is read as UTF-8 (also at most OC_MAX_BYTES). */
export declare function decodeBody(bytes: Uint8Array): string;
/** A score cell: a finite number within 0–100, or a numeric string of one. Null, "—", "n/a", empty, text and out-of-range values are no score, never 0. */
export declare function parseOcScore(value: unknown): number | undefined;
export interface OpenCompassRows {
    rows: BoardRow[];
    /** Models or table rows that were not used, with the reason. */
    skipped: string[];
    /** Update date of the board (YYYY-MM-DD), when the file states one. */
    release?: string;
}
/**
 * One board row per model name (reasoning setting dropped from the display name), with its overall score
 * under OC_OVERALL. Two keys with the same name keep the higher score.
 * A model with no score at all, a table row whose key is not in modelBase and a model without a name are left out,
 * with the reason in `skipped`. Throws when the file is not the expected JSON or no model has a score.
 */
export declare function rowsFromOpenCompass(text: string): OpenCompassRows;
export declare const openCompassAdapter: LeaderboardAdapter;
