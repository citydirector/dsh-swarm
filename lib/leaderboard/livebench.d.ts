/**
 * LiveBench adapter.
 *
 * Data sources (verified 2026-12-14 UTC by fetching them):
 * - LiveBench 2.0 (current board on livebench.ai):
 *   https://livebench.ai/data/<YYYYMMDD>/table.csv       model × suite (long_agentic, reasoning, coding, browser, data_analysis, research, design)
 *   https://livebench.ai/data/<YYYYMMDD>/categories.json  suite name → columns, plus `_overall_weights`
 *   https://livebench.ai/data/<YYYYMMDD>/cost.csv         includes input_price_per_million / output_price_per_million
 *   Release ids are hard-coded in the site bundle (static/js/main.*.js); `latest` reads them from there.
 * - LiveBench 1.0 (frozen, last release 2026-06-25), in the site repository:
 *   https://raw.githubusercontent.com/LiveBench/livebench.github.io/main/public/table_<YYYY_MM_DD>.csv  (task columns)
 *   https://raw.githubusercontent.com/LiveBench/livebench.github.io/main/public/categories_<YYYY_MM_DD>.json
 *   Categories: Reasoning, Coding, Agentic Coding, Mathematics, Data Analysis, Language, IF.
 * License of published results: CC BY 4.0, credit LiveBench and link livebench.ai
 * (github.com/LiveBench/LiveBench README, "License").
 */
import type { BoardRow, LeaderboardAdapter } from './types.ts';
export declare const LIVEBENCH_LICENSE = "CC BY 4.0 \u2014 credit LiveBench, link https://livebench.ai";
export declare const KNOWN_V2_RELEASES: string[];
export declare const LATEST_V1_RELEASE = "2026_06_25";
/** LiveBench category → our strength keys. Mapping is ours, not LiveBench's; see REPORT.md. */
export declare const V2_MAPPING: Record<string, Record<string, number>>;
export declare const V1_MAPPING: Record<string, Record<string, number>>;
export declare function parseCsv(text: string): Array<Record<string, string>>;
/** Category scores = mean of the category's task columns that the row has. */
export declare function rowsFromTable(table: Array<Record<string, string>>, categories: Record<string, unknown>): BoardRow[];
export declare function attachPrices(rows: BoardRow[], cost: Array<Record<string, string>>): void;
/** Pick the newest 8-digit release id from arrays of quoted dates in the site bundle. */
export declare function discoverV2Releases(bundle: string): string[];
export declare const liveBenchAdapter: LeaderboardAdapter;
