/**
 * Terminal-Bench adapter: accuracy per model from the leaderboard submissions kept in the benchmark's repository.
 *
 * Data source (verified 2026-12-15 by fetching it):
 *   https://api.github.com/repos/harbor-framework/terminal-bench/contents/leaderboard/submissions
 *     JSON array, one entry per file; `name` and `type` ("file") are read. Unauthenticated calls to this API
 *     are limited to 60 per hour and address; a refresh makes one.
 *   https://raw.githubusercontent.com/harbor-framework/terminal-bench/main/leaderboard/submissions/<name>
 *     one submission = one (agent, agent version, model, reasoning effort):
 *     leaderboard                    board the row is published on; "4-1-0" = Terminal-Bench 4.1. Files that predate
 *                                    the field (Terminal-Bench 4.0) have none. The file name does not always carry it.
 *     source_filter.model_name       API id with provider prefixes ("openrouter/deepseek/deepseek-v4-pro-0813"); may be null
 *     metadata.model_display.label   display name ("DeepSeek V4.1 Flash 1017")
 *     metrics.accuracy               0–100, share of trials with reward 1. Disqualified trials are already counted
 *                                    as reward 0 by the board.
 *     metrics.n_trials               number of trials behind the accuracy
 *     disqualified_trials[]          { trial_id, reason, judge_trial }; reason is "reward_hacking" or "harness_cheating"
 *   Field meaning: leaderboard/SUBMIT.md, leaderboard/SETUP.md and leaderboard/leaderboard.yaml in the repository.
 *   https://www.tbench.ai (verified 2026-12-21), only when GitHub cannot be read: the home page embeds the published
 *     table of the current board. Scores equal those of the submissions, but the names are display names and
 *     disqualified trials are not listed, so the repository stays the first choice.
 * License: the repository is Apache-2.0; no separate license is stated for the leaderboard data.
 *
 * Scores stay on the board's own 0–100 scale here. Like every other source they become 0–5 strengths in
 * calibrate.ts: percentile rank among the rows of this snapshot, times 5, one decimal.
 */
import type { BoardRow, LeaderboardAdapter } from './types.ts';
export declare const TB_LIST_URL = "https://api.github.com/repos/harbor-framework/terminal-bench/contents/leaderboard/submissions";
export declare const TB_RAW_BASE = "https://raw.githubusercontent.com/harbor-framework/terminal-bench/main/leaderboard/submissions/";
export declare const TB_HOMEPAGE = "https://www.tbench.ai";
export declare const TB_LICENSE = "Apache-2.0 (repository harbor-framework/terminal-bench); no separate license stated for the leaderboard data";
/** Value of a submission's `leaderboard` field for the board read here. */
export declare const TB_BOARD = "4-1-0";
/** Score category of the rows, and the key of the mapping. */
export declare const TB_CATEGORY = "Terminal-Bench 4.1";
/** Board category → our strength keys. The mapping is ours, not the board's. */
export declare const TB_MAPPING: Record<string, Record<string, number>>;
/**
 * Disqualification reasons that drop the whole submission. A `reward_hacking` trial is one trial the board
 * already scores as 0, so the accuracy stays usable. `harness_cheating` is a finding about the agent harness
 * that produced every trial of the submission, so its other trials are not taken as a measurement either.
 */
export declare const TB_DROP_REASONS: readonly string[];
/**
 * Submission file names from the GitHub contents listing, sorted. Only plain `*.json` file names are kept, so
 * a name can be appended to TB_RAW_BASE without leaving that directory. Anything but a non-empty listing throws.
 */
export declare function listSubmissionFiles(text: string): string[];
/**
 * Model name of a submission, in the form the date-version guard reads: the API id without its provider
 * prefixes (`openrouter/deepseek/deepseek-v4-pro-0813` → `deepseek-v4-pro-0813`), else the display name in
 * lower case with hyphens (`DeepSeek V4.1 Flash 1017` → `deepseek-v4.1-flash-1017`). A date-version suffix is
 * part of the name, so dated releases of one model are different rows.
 */
export declare function submissionModel(submission: Record<string, unknown>): string | undefined;
export interface TerminalBenchRows {
    rows: BoardRow[];
    /** Submissions of this board that were not used, with the reason. */
    skipped: string[];
    /** Submissions published on another board (not an error, not listed in `skipped`). */
    otherBoards: number;
}
/**
 * One board row per model: the best accuracy over the model's submissions on `board` (different agents and
 * reasoning efforts). A submission is left out, with the reason in `skipped`, when it is not a JSON object,
 * has no numeric accuracy within 0–100 (a missing score is never read as 0), reports no trials, has a trial
 * disqualified for a reason in TB_DROP_REASONS, or names no model. Throws when no submission is usable.
 */
export declare function rowsFromSubmissions(files: ReadonlyMap<string, string>, board?: string): TerminalBenchRows;
/**
 * Board rows embedded in the tbench.ai home page (the string chunks of its `__next_f.push` calls): the best accuracy
 * per model. Names are display names in lower case with hyphens; the site drops the brand of Anthropic models, which
 * is put back. Throws when the page shows another board or has no row.
 */
export declare function rowsFromSite(html: string): BoardRow[];
export declare const terminalBenchAdapter: LeaderboardAdapter;
