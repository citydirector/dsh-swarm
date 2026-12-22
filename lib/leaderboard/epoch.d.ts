import type { BoardRow, LeaderboardAdapter } from './types.ts';
export declare const EPOCH_DATA_URL = "https://epoch.ai/data/benchmark_data.zip";
export declare const EPOCH_HOMEPAGE = "https://epoch.ai/benchmarks";
export declare const EPOCH_LICENSE = "CC BY 4.0 \u2014 credit \"Epoch AI, \u2018Capabilities & benchmarking\u2019, https://epoch.ai/benchmarks\"";
/**
 * Epoch benchmark (name in benchmark_metadata.csv) → our strength keys. The mapping is ours, not
 * Epoch's. Keys without a benchmark here (toolUse, longContext, chinese, writing, instruction,
 * dataAnalysis, research) get no Epoch data.
 */
export declare const EPOCH_MAPPING: Record<string, Record<string, number>>;
/** CRC-32 (IEEE 802.3), as stored in ZIP headers. */
export declare function crc32(data: Uint8Array): number;
/** Upper bound of all decompressed entries of one archive, so a damaged or hostile one cannot fill memory. */
export declare const ZIP_MAX_BYTES: number;
/**
 * Read every file of a ZIP archive as UTF-8 text, keyed by its name. Walks the central directory
 * (not the local headers, whose sizes may be deferred to a data descriptor). Only stored (0) and
 * deflate (8) entries are supported; encryption, ZIP64, other methods, a size or CRC mismatch, entries
 * declaring more than ZIP_MAX_BYTES in total, a deflate stream longer than its declared size, or any
 * offset outside the buffer throws an error naming the entry.
 */
export declare function readZip(buf: Uint8Array): Map<string, string>;
/** RFC 4180 records: quoted fields may hold commas, doubled quotes and line breaks. Blank records are dropped. */
export declare function parseCsvRecords(text: string): Array<Record<string, string>>;
/** `claude-opus-5-5_max` → model `claude-opus-5-5`, effort `max`; a name without `_<effort>` is kept whole. */
export declare function splitModelVersion(version: string): {
    model: string;
    effort?: string;
};
export interface EpochRows {
    rows: BoardRow[];
    /** Mapped benchmarks that could not be used, with the reason. */
    skipped: string[];
    /** Newest `release_date` among the benchmarks used (YYYY-MM-DD), when any parses. */
    release?: string;
}
export declare const METADATA_FILE = "benchmark_metadata.csv";
/**
 * One board row per model (effort suffix stripped), one score per mapped benchmark: the best score over
 * the model's effort variants, rescaled to 0–100 by the benchmark's `scale` (1 when missing). Empty or
 * non-numeric scores are dropped, never read as 0. A benchmark missing from the metadata or the
 * archive is reported in `skipped`; only when none is usable does it throw.
 */
export declare function rowsFromEpoch(files: ReadonlyMap<string, string>, mapping: Record<string, Record<string, number>>): EpochRows;
/**
 * A user mapping replaces the default only when it is a non-empty object whose categories each hold numeric
 * weights (finite, not negative) with at least one above 0: an empty or all-zero category calibrates nothing.
 */
export declare function mappingOption(value: unknown): Record<string, Record<string, number>> | undefined;
/** Throws when no row carries a category the mapping names: calibrating from such a snapshot would silently do nothing. */
export declare function requireMappedRows(source: string, mapping: Record<string, Record<string, number>>, rows: readonly BoardRow[]): void;
export declare const epochAdapter: LeaderboardAdapter;
