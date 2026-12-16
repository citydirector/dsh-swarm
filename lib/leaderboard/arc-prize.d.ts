/**
 * ARC Prize adapter: ARC-AGI-3 scores under the Standard harness, read from the ARC Prize leaderboard page.
 *
 * Data source (verified 2026-12-15 by fetching it):
 *   https://arcprize.org/leaderboard   text/html, about 2 MB, rendered on the server. The site has no JSON or CSV
 *   endpoint for the table; its "Download Table (CSV)" button builds the file in the browser.
 *   One card per system:
 *     <div data-model-key='["<group>","<display name>","<release date, ISO>" or null]'>
 *       <tr data-summary="true">                      best result per benchmark over the system's effort settings
 *         <td data-effort-column="v3_Semi_Private">   ARC-AGI-3 · Standard, semi-private set
 *           <span data-result-text="true">0.2%</span>   "—" = no result
 *           <a href="/results/<slug>">               result page, on newer cards only; older ones have no link
 *     Other columns: release-date, v1_Semi_Private (ARC-AGI-1), v2_Semi_Private (ARC-AGI-2), adapter
 *     (ARC-AGI-3 · Provider adapter, a different harness whose scores are not comparable with Standard).
 *     Groups `ARC Prize <year>` are competition entries: their number in this column is a Kaggle score on the
 *     private set with the entrant's own harness. Group `Human` holds human baselines.
 * License: none is stated for the leaderboard data. The benchmarking code (arcprize/arc-agi-benchmarking) is MIT.
 *
 * Scores stay on the board's own 0–100 scale here. Like every other source they become 0–5 strengths in
 * calibrate.ts: percentile rank among the rows of this snapshot, times 5, one decimal.
 */
import type { BoardRow, LeaderboardAdapter } from './types.ts';
export declare const ARC_URL = "https://arcprize.org/leaderboard";
export declare const ARC_HOMEPAGE = "https://arcprize.org/leaderboard";
export declare const ARC_LICENSE = "not stated for the leaderboard data (arcprize.org); the benchmarking code arcprize/arc-agi-benchmarking is MIT";
/** `data-effort-column` of the score read here: ARC-AGI-3 · Standard. */
export declare const ARC_COLUMN = "v3_Semi_Private";
/** Score category of the rows, and the key of the mapping. */
export declare const ARC_CATEGORY = "ARC-AGI-3 Standard";
/** Board category → our strength keys. The mapping is ours, not the board's. */
export declare const ARC_MAPPING: Record<string, Record<string, number>>;
/** Decode the HTML character references that occur in attribute values and cell text. Unknown names are kept. */
export declare function decodeEntities(text: string): string;
export interface ArcCard {
    /** First element of the card key: the provider, or a competition or author name. */
    group: string;
    /** Display name as published. */
    name: string;
    /** Release date, `YYYY-MM-DD`, when the key has one. */
    date?: string;
    /** Whether the summary row has the column at all. */
    hasColumn: boolean;
    /** Score in the column, 0–100; undefined when the cell holds no percentage. */
    score?: number;
    /** Link target of the cell, when it has one. */
    href?: string;
}
/** `12.5%` → 12.5. Anything else ("—", empty, text, a value outside 0–100) is no score, never 0. */
export declare function parsePercent(text: string): number | undefined;
/**
 * The cards of the leaderboard page with the score each one shows in `column`. Only the summary row of a
 * card is read, so per-effort rows (present once a card is expanded) are not taken for the best result.
 * Cards whose key is not a `[group, name, …]` array are left out.
 */
export declare function parseArcCards(html: string, column?: string): ArcCard[];
/**
 * Card groups whose number in the column is not a model run under the Standard harness: competition entries
 * (`ARC Prize 2026`) and human baselines (`Human`). They are kept out of the rows, and so out of the percentile
 * ranking the model scores are scaled by.
 */
export declare function isExcludedGroup(group: string): boolean;
/** Absolute URL of a card's result page on arcprize.org, when its link is one. */
export declare function resultPage(href: string | undefined): string | undefined;
/**
 * Board model name of a card: the display name, with a trailing ISO date written as one 8-digit token
 * (`GPT-5.6 Luna 2026-07-30` → `GPT-5.6 Luna 20260730`) so the date-version guard reads it as a dated
 * release of `GPT-5.6 Luna`. Names with a 4-digit suffix (`DeepSeek V4.1 Flash 1017`) already are.
 */
export declare function arcModelName(name: string): string;
export interface ArcRows {
    rows: BoardRow[];
    /** Cards that show a score but were not used, with the reason. */
    skipped: string[];
    /** Newest release date among the cards used (YYYY-MM-DD), when any has one. */
    release?: string;
}
/**
 * One board row per system that has a score in `column`. Cards of one group that share a name (the board
 * lists some models twice, under different dates) are merged, best score kept. A name scored under several
 * groups is two systems that matching could not tell apart, so none of them becomes a row. Those, and the
 * scores of excluded groups (see isExcludedGroup), are reported in `skipped`. Throws when the page has no
 * cards, no card has the column, or no usable score is found: each means the page layout changed.
 */
export declare function rowsFromArc(html: string, column?: string): ArcRows;
export declare const arcPrizeAdapter: LeaderboardAdapter;
