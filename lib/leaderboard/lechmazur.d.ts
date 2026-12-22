/**
 * lechmazur adapter: the LLM Creative Story-Writing Benchmark, read from the Markdown leaderboard table in the
 * README of github.com/lechmazur/writing.
 *
 * Data source (verified 2026-12-15 by fetching it):
 *   https://raw.githubusercontent.com/lechmazur/writing/main/README.md   text/plain, about 23 KB.
 *   Section "### Leaderboard", one Markdown table, one row per rated writer model and reasoning setting:
 *     | Rank | Model | Comparison score | Estimated win chance | 95% bootstrap interval |
 *     Model                 "**GPT-6.3 Astra (high)**" (the first row is bold), "Claude Opus 5 (xhigh)", "Kimi K3".
 *                           A trailing parenthesis is the reasoning setting; a trailing footnote mark (†‡§¶※⁂^) points
 *                           at the "Coverage Note" list. Names carry no release date.
 *     Comparison score      Thurstone rating from pairwise story judgments, centered at 0 over all writer models of the
 *                           snapshot: negative values are normal (68 rows, from about -5.4 to +4.3).
 *   "## Recent Updates" lists "- December 11, 2026: Added ...": the newest date is taken as the release.
 * License: none. The repository has no license file (the GitHub API reports license null), and the board is
 * maintained by an individual researcher, Lech Mazur.
 *
 * Scores stay on the board's own scale here. Like every other source they become 0–5 strengths in calibrate.ts:
 * percentile rank among the rows of this snapshot, times 5, one decimal. Only the order matters, not the scale.
 */
import type { BoardRow, LeaderboardAdapter } from './types.ts';
export declare const LM_URL = "https://raw.githubusercontent.com/lechmazur/writing/main/README.md";
export declare const LM_HOMEPAGE = "https://github.com/lechmazur/writing";
export declare const LM_LICENSE = "\u672A\u58F0\u660E (not declared): the repository lechmazur/writing has no license file; the board is maintained by an individual researcher, Lech Mazur";
/** Score category of the rows, and the key of the mapping. */
export declare const LM_CATEGORY = "Creative Writing";
/** Board category → our strength keys. The mapping is ours, not the board's. */
export declare const LM_MAPPING: Record<string, Record<string, number>>;
/**
 * Largest absolute score taken as a score. The board's own range is about ±5.5; a value beyond ±50 means the
 * column is no longer this rating (a percentage, an Elo), so it is dropped instead of mixed into the ranking.
 */
export declare const LM_SCORE_LIMIT = 50;
/**
 * Model name of a board cell without markdown, footnote marks and the reasoning setting:
 * "**Claude Opus 4.7 (high)†**" → { name: "Claude Opus 4.7", effort: "high" }. OpenCompass names go through it too.
 */
export declare function stripEffort(cell: string): {
    name: string;
    effort?: string;
};
/**
 * "3.259" → 3.259, "-0.019" → -0.019, "**4.254**" → 4.254. Anything else ("—", empty, "n/a", text, a value beyond
 * LM_SCORE_LIMIT) is no score, never 0: 0 is a real rating here, the middle of the board.
 */
export declare function parseScore(cell: string): number | undefined;
/** Cells of a Markdown table line, or undefined when the line is not one. An escaped pipe stays in its cell. */
export declare function splitRow(line: string): string[] | undefined;
export interface WritingEntry {
    /** Text of the model cell, as published. */
    cell: string;
    /** Text of the score cell. */
    score: string;
    /** 1-based line of the README. */
    line: number;
}
/**
 * Rows of the first table whose header has a "Model" column and a score ("score" or "rating") column, found by
 * header text so a reordered column does not shift the reading. Throws when there is no such table. A row with
 * fewer cells than the header needs comes back with an empty score, so it is reported instead of lost.
 */
export declare function parseWritingTable(markdown: string): WritingEntry[];
/** Newest "Month D, YYYY" at the start of a bullet in the README (the "Recent Updates" list), as YYYY-MM-DD. A day the month does not have is no date. */
export declare function newestUpdate(markdown: string): string | undefined;
export interface WritingRows {
    rows: BoardRow[];
    /** Table rows that were not used, with the reason. */
    skipped: string[];
    /** Newest date of the update list, when the README has one. */
    release?: string;
}
/**
 * One board row per model: the best score over the model's reasoning settings. A table row is left out, with the
 * reason in `skipped`, when it names no model or has no numeric score within LM_SCORE_LIMIT (a missing score is
 * never read as 0). Throws when the table is missing or no row is usable.
 */
export declare function rowsFromLechmazur(markdown: string): WritingRows;
export declare const lechmazurAdapter: LeaderboardAdapter;
