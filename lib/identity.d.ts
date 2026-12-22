import type { BoardRow, LeaderboardAdapter } from './leaderboard/types.ts';
import type { ServedVersion } from './leaderboard/calibrate.ts';
/** Comparison key: no provider prefix, no note after `·`, `|` or a bracket, one separator. */
export declare function nameKey(name: string): string;
/**
 * One row per canonical model: `model` = canonical id, `names` = the name keys that mean it, `source` = the maker's API
 * entry (`deepseek/deepseek-flash`), `price` = its list price, `date` = the release date.
 */
export declare function rowsFromModelsDev(json: unknown): BoardRow[];
export declare const modelsDevAdapter: LeaderboardAdapter;
/**
 * Look names up in the rows of `rowsFromModelsDev`, most telling name first. A name that is not listed may still be a
 * canonical name without its leading brand (`opus-5.5` → `claude-opus-5-5`). Anything missing at the end is refused:
 * `-mini`, `-pro` or a date there is another model.
 */
export declare function identifier(rows: readonly BoardRow[]): (names: readonly (string | undefined)[]) => BoardRow | undefined;
/** The dated release an identified model is, in the form version matching reads; undefined when its name carries no date. */
export declare function servedOf(row: BoardRow): ServedVersion | undefined;
