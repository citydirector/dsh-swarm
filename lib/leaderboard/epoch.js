/**
 * Epoch AI adapter: per-benchmark scores from the public Benchmarking Hub data package.
 *
 * Data source (verified 2026-12-15 by fetching it):
 *   https://epoch.ai/data/benchmark_data.zip  (application/zip, ~2.4 MB)
 *   benchmark_metadata.csv  benchmark,in_eci,source_file,score_column,scale,random_baseline,score_ceiling,release_date,superseded_by
 *   <source_file>.csv       one row per `Model version` (`<model>_<effort>`), score in `score_column` on 0..scale
 * License (README.md in the package): CC BY 4.0, credit
 * "Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks".
 *
 * The archive is read with node:zlib only (stored and deflate entries, central directory), so the
 * adapter adds no dependency. Benchmark CSVs carry quoted fields with commas and line breaks, hence
 * a record-level CSV parser rather than a line-based splitter.
 */
import { inflateRawSync } from 'node:zlib';
export const EPOCH_DATA_URL = 'https://epoch.ai/data/benchmark_data.zip';
export const EPOCH_HOMEPAGE = 'https://epoch.ai/benchmarks';
export const EPOCH_LICENSE = 'CC BY 4.0 — credit "Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks"';
/**
 * Epoch benchmark (name in benchmark_metadata.csv) → our strength keys. The mapping is ours, not
 * Epoch's. Keys without a benchmark here (toolUse, longContext, chinese, writing, instruction,
 * dataAnalysis, research) get no Epoch data.
 */
export const EPOCH_MAPPING = {
    'MirrorCode': { coding: 1, agentic: 1 },
    'FrontierMath-Tiers-1-3-v2-Private': { math: 1 },
    'ARC-AGI-2': { reasoning: 1 },
    'Furniture Assembly': { vision: 1 },
    'SimpleQA Verified': { knowledge: 1 },
};
// ── ZIP ────────────────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
            c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();
/** CRC-32 (IEEE 802.3), as stored in ZIP headers. */
export function crc32(data) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < data.length; i++)
        c = CRC_TABLE[(c ^ data[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}
/** Upper bound of all decompressed entries of one archive, so a damaged or hostile one cannot fill memory. */
export const ZIP_MAX_BYTES = 256 * 1024 * 1024;
const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
/**
 * Read every file of a ZIP archive as UTF-8 text, keyed by its name. Walks the central directory
 * (not the local headers, whose sizes may be deferred to a data descriptor). Only stored (0) and
 * deflate (8) entries are supported; encryption, ZIP64, other methods, a size or CRC mismatch, entries
 * declaring more than ZIP_MAX_BYTES in total, a deflate stream longer than its declared size, or any
 * offset outside the buffer throws an error naming the entry.
 */
export function readZip(buf) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 0xFFFF; i--) {
        if (view.getUint32(i, true) === EOCD_SIG) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0)
        throw new Error('ZIP: end of central directory not found (truncated or not a ZIP archive)');
    const total = view.getUint16(eocd + 10, true);
    const cdSize = view.getUint32(eocd + 12, true);
    const cdOffset = view.getUint32(eocd + 16, true);
    if (total === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF)
        throw new Error('ZIP: ZIP64 archives are not supported');
    if (cdOffset + cdSize > eocd)
        throw new Error('ZIP: central directory lies outside the archive (truncated)');
    const decoder = new TextDecoder('utf-8');
    const out = new Map();
    let unpacked = 0;
    let p = cdOffset;
    for (let n = 0; n < total; n++) {
        if (p + 46 > eocd || view.getUint32(p, true) !== CENTRAL_SIG)
            throw new Error(`ZIP: central directory entry ${n} is damaged`);
        const flags = view.getUint16(p + 8, true);
        const method = view.getUint16(p + 10, true);
        const crc = view.getUint32(p + 16, true);
        const compSize = view.getUint32(p + 20, true);
        const size = view.getUint32(p + 24, true);
        const nameLen = view.getUint16(p + 28, true);
        const extraLen = view.getUint16(p + 30, true);
        const commentLen = view.getUint16(p + 32, true);
        const local = view.getUint32(p + 42, true);
        if (p + 46 + nameLen > eocd)
            throw new Error(`ZIP: central directory entry ${n} is damaged`);
        const name = decoder.decode(buf.subarray(p + 46, p + 46 + nameLen));
        p += 46 + nameLen + extraLen + commentLen;
        if (name.endsWith('/'))
            continue;
        if (flags & 1)
            throw new Error(`ZIP: ${name}: encrypted entries are not supported`);
        if (compSize === 0xFFFFFFFF || size === 0xFFFFFFFF || local === 0xFFFFFFFF)
            throw new Error(`ZIP: ${name}: ZIP64 entries are not supported`);
        if (local + 30 > buf.length || view.getUint32(local, true) !== LOCAL_SIG)
            throw new Error(`ZIP: ${name}: local header missing or damaged`);
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        if (start + compSize > buf.length)
            throw new Error(`ZIP: ${name}: data runs past the end of the archive (truncated)`);
        if (size > ZIP_MAX_BYTES - unpacked)
            throw new Error(`ZIP: ${name}: declared size ${size} exceeds the ${ZIP_MAX_BYTES}-byte limit for the archive`);
        unpacked += size;
        const raw = buf.subarray(start, start + compSize);
        let data;
        if (method === 0)
            data = raw;
        else if (method === 8) {
            try {
                data = inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
            }
            catch (error) {
                throw new Error(`ZIP: ${name}: deflate data is damaged (${error.message})`);
            }
        }
        else
            throw new Error(`ZIP: ${name}: unsupported compression method ${method}`);
        if (data.length !== size)
            throw new Error(`ZIP: ${name}: size ${data.length} does not match the directory (${size})`);
        if (crc32(data) !== crc)
            throw new Error(`ZIP: ${name}: CRC mismatch (damaged data)`);
        out.set(name, decoder.decode(data));
    }
    return out;
}
// ── CSV ────────────────────────────────────────────────────────────────────
/** RFC 4180 records: quoted fields may hold commas, doubled quotes and line breaks. Blank records are dropped. */
export function parseCsvRecords(text) {
    const records = [];
    let row = [];
    let cur = '';
    let quoted = false;
    const s = text.replace(/^\uFEFF/, '');
    const endRow = () => { row.push(cur); cur = ''; if (row.length > 1 || row[0].trim() !== '')
        records.push(row); row = []; };
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quoted) {
            if (ch === '"' && s[i + 1] === '"') {
                cur += '"';
                i++;
            }
            else if (ch === '"')
                quoted = false;
            else
                cur += ch;
        }
        else if (ch === '"')
            quoted = true;
        else if (ch === ',') {
            row.push(cur);
            cur = '';
        }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && s[i + 1] === '\n')
                i++;
            endRow();
        }
        else
            cur += ch;
    }
    if (cur !== '' || row.length > 0)
        endRow();
    const header = (records.shift() ?? []).map(h => h.trim());
    return records.map(cells => Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()])));
}
// ── rows ───────────────────────────────────────────────────────────────────
/** `claude-opus-5-5_max` → model `claude-opus-5-5`, effort `max`; a name without `_<effort>` is kept whole. */
export function splitModelVersion(version) {
    const v = version.trim();
    const i = v.lastIndexOf('_');
    if (i <= 0 || i === v.length - 1)
        return { model: v };
    return { model: v.slice(0, i), effort: v.slice(i + 1) };
}
export const METADATA_FILE = 'benchmark_metadata.csv';
/**
 * One board row per model (effort suffix stripped), one score per mapped benchmark: the best score over
 * the model's effort variants, rescaled to 0–100 by the benchmark's `scale` (1 when missing). Empty or
 * non-numeric scores are dropped, never read as 0. A benchmark missing from the metadata or the
 * archive is reported in `skipped`; only when none is usable does it throw.
 */
export function rowsFromEpoch(files, mapping) {
    const metaText = files.get(METADATA_FILE);
    if (metaText === undefined)
        throw new Error(`Epoch archive has no ${METADATA_FILE}`);
    const meta = new Map(parseCsvRecords(metaText).map(r => [r.benchmark ?? '', r]));
    const skipped = [];
    const byModel = new Map();
    const dates = [];
    for (const bench of Object.keys(mapping)) {
        const m = meta.get(bench);
        if (!m) {
            skipped.push(`${bench}: not in ${METADATA_FILE}`);
            continue;
        }
        const file = m.source_file ?? '';
        const column = m.score_column ?? '';
        if (!file || !column) {
            skipped.push(`${bench}: no source_file or score_column in ${METADATA_FILE}`);
            continue;
        }
        const text = files.get(file);
        if (text === undefined) {
            skipped.push(`${bench}: ${file} is not in the archive`);
            continue;
        }
        const records = parseCsvRecords(text);
        if (records.length === 0 || !('Model version' in records[0]) || !(column in records[0])) {
            skipped.push(`${bench}: ${file} has no rows or lacks the "Model version" / "${column}" column`);
            continue;
        }
        const scaleValue = Number(m.scale);
        const scale = Number.isFinite(scaleValue) && scaleValue > 0 ? scaleValue : 1;
        const best = new Map();
        for (const r of records) {
            const version = r['Model version'] ?? '';
            const cell = r[column];
            if (!version || cell === undefined || cell.trim() === '')
                continue;
            const value = Number(cell);
            if (!Number.isFinite(value))
                continue;
            const { model } = splitModelVersion(version);
            const prev = best.get(model);
            if (prev === undefined || value > prev)
                best.set(model, value);
        }
        if (best.size === 0) {
            skipped.push(`${bench}: ${file} has no numeric "${column}" values`);
            continue;
        }
        for (const [model, value] of best) {
            const row = byModel.get(model) ?? { model, scores: {} };
            row.scores[bench] = Math.round(value / scale * 100 * 100) / 100;
            byModel.set(model, row);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(m.release_date ?? ''))
            dates.push(m.release_date);
    }
    if (byModel.size === 0)
        throw new Error(`none of the mapped Epoch benchmarks is usable: ${skipped.join('; ')}`);
    const release = dates.sort().at(-1);
    return { rows: [...byModel.values()], skipped, ...release ? { release } : {} };
}
/**
 * A user mapping replaces the default only when it is a non-empty object whose categories each hold numeric
 * weights (finite, not negative) with at least one above 0: an empty or all-zero category calibrates nothing.
 */
export function mappingOption(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return undefined;
    const entries = Object.entries(value);
    if (entries.length === 0)
        return undefined;
    const ok = entries.every(([, keys]) => {
        if (!keys || typeof keys !== 'object' || Array.isArray(keys))
            return false;
        const weights = Object.values(keys);
        return weights.every(w => typeof w === 'number' && Number.isFinite(w) && w >= 0) && weights.some(w => w > 0);
    });
    return ok ? value : undefined;
}
/** Throws when no row carries a category the mapping names: calibrating from such a snapshot would silently do nothing. */
export function requireMappedRows(source, mapping, rows) {
    const wanted = Object.keys(mapping);
    if (!rows.some(r => wanted.some(c => r.scores[c] !== undefined)))
        throw new Error(`${source} rows have none of the mapped categories (${wanted.join(', ')}); the board's categories changed?`);
}
async function getBytes(ctx, url) {
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.timeoutMs)]) : AbortSignal.timeout(ctx.timeoutMs);
    const res = await ctx.fetch(url, { signal });
    if (!res.ok)
        throw new Error(`GET ${url} → ${res.status}`);
    if (typeof res.arrayBuffer !== 'function')
        throw new Error(`GET ${url}: the fetch implementation has no arrayBuffer(); the Epoch data package is a binary ZIP`);
    return new Uint8Array(await res.arrayBuffer());
}
export const epochAdapter = {
    id: 'epoch',
    title: 'Epoch AI',
    homepage: EPOCH_HOMEPAGE,
    license: EPOCH_LICENSE,
    implemented: true,
    async fetchSnapshot(ctx, options) {
        const mapping = mappingOption(options.mapping) ?? EPOCH_MAPPING;
        const fetchedAt = new Date().toISOString();
        const { rows, skipped, release } = rowsFromEpoch(readZip(await getBytes(ctx, EPOCH_DATA_URL)), mapping);
        return {
            source: 'epoch', release: release ?? fetchedAt.slice(0, 10), fetchedAt, urls: [EPOCH_DATA_URL], license: EPOCH_LICENSE,
            rows, mapping, ...skipped.length ? { skipped } : {},
        };
    },
};
