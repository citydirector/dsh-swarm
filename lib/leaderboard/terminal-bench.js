import { mappingOption, requireMappedRows } from "./epoch.js";
import { fetchErrorText, textFetcher } from "../fetch-text.js";
export const TB_LIST_URL = 'https://api.github.com/repos/harbor-framework/terminal-bench/contents/leaderboard/submissions';
export const TB_RAW_BASE = 'https://raw.githubusercontent.com/harbor-framework/terminal-bench/main/leaderboard/submissions/';
export const TB_HOMEPAGE = 'https://www.tbench.ai';
export const TB_LICENSE = 'Apache-2.0 (repository harbor-framework/terminal-bench); no separate license stated for the leaderboard data';
/** Value of a submission's `leaderboard` field for the board read here. */
export const TB_BOARD = '4-1-0';
/** Score category of the rows, and the key of the mapping. */
export const TB_CATEGORY = 'Terminal-Bench 4.1';
/** Board category → our strength keys. The mapping is ours, not the board's. */
export const TB_MAPPING = {
    [TB_CATEGORY]: { agentic: 1 },
};
/**
 * Disqualification reasons that drop the whole submission. A `reward_hacking` trial is one trial the board
 * already scores as 0, so the accuracy stays usable. `harness_cheating` is a finding about the agent harness
 * that produced every trial of the submission, so its other trials are not taken as a measurement either.
 */
export const TB_DROP_REASONS = ['harness_cheating'];
/** Submission files fetched at the same time. */
const TB_CONCURRENCY = 8;
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/**
 * Submission file names from the GitHub contents listing, sorted. Only plain `*.json` file names are kept, so
 * a name can be appended to TB_RAW_BASE without leaving that directory. Anything but a non-empty listing throws.
 */
export function listSubmissionFiles(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        throw new Error('Terminal-Bench submission listing is not JSON');
    }
    if (!Array.isArray(parsed)) {
        const message = isRecord(parsed) && typeof parsed.message === 'string' ? `: ${parsed.message}` : '';
        throw new Error(`Terminal-Bench submission listing is not an array${message}`);
    }
    const names = parsed
        .filter((e) => isRecord(e) && e.type === 'file' && typeof e.name === 'string')
        .map(e => e.name)
        .filter(name => /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(name));
    if (names.length === 0)
        throw new Error('Terminal-Bench submission listing has no .json files');
    return [...new Set(names)].sort();
}
/**
 * Model name of a submission, in the form the date-version guard reads: the API id without its provider
 * prefixes (`openrouter/deepseek/deepseek-v4-pro-0813` → `deepseek-v4-pro-0813`), else the display name in
 * lower case with hyphens (`DeepSeek V4.1 Flash 1017` → `deepseek-v4.1-flash-1017`). A date-version suffix is
 * part of the name, so dated releases of one model are different rows.
 */
export function submissionModel(submission) {
    const filter = submission.source_filter;
    const id = isRecord(filter) ? filter.model_name : undefined;
    if (typeof id === 'string') {
        const last = id.trim().split('/').filter(Boolean).at(-1);
        if (last)
            return last;
    }
    const metadata = submission.metadata;
    const display = isRecord(metadata) ? metadata.model_display : undefined;
    const label = isRecord(display) ? display.label : undefined;
    return typeof label === 'string' && label.trim() ? label.trim().toLowerCase().replace(/\s+/g, '-') : undefined;
}
/**
 * One board row per model: the best accuracy over the model's submissions on `board` (different agents and
 * reasoning efforts). A submission is left out, with the reason in `skipped`, when it is not a JSON object,
 * has no numeric accuracy within 0–100 (a missing score is never read as 0), reports no trials, has a trial
 * disqualified for a reason in TB_DROP_REASONS, or names no model. Throws when no submission is usable.
 */
export function rowsFromSubmissions(files, board = TB_BOARD) {
    const skipped = [];
    // Keyed by lower-case name: submissions of one model that differ only in case are one row.
    const best = new Map();
    let otherBoards = 0;
    for (const [file, text] of files) {
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            skipped.push(`${file}: not valid JSON`);
            continue;
        }
        if (!isRecord(parsed)) {
            skipped.push(`${file}: not a JSON object`);
            continue;
        }
        if (parsed.leaderboard !== board) {
            otherBoards++;
            continue;
        }
        const metrics = isRecord(parsed.metrics) ? parsed.metrics : {};
        const accuracy = metrics.accuracy;
        if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) {
            skipped.push(`${file}: no numeric metrics.accuracy within 0–100`);
            continue;
        }
        const trials = metrics.n_trials;
        if (typeof trials === 'number' && trials <= 0) {
            skipped.push(`${file}: metrics.n_trials is ${trials}`);
            continue;
        }
        const disqualified = Array.isArray(parsed.disqualified_trials) ? parsed.disqualified_trials : [];
        const dropping = disqualified.filter(d => isRecord(d) && typeof d.reason === 'string' && TB_DROP_REASONS.includes(d.reason));
        if (dropping.length > 0) {
            const reasons = [...new Set(dropping.map(d => d.reason))].join(', ');
            skipped.push(`${file}: ${dropping.length} trial(s) disqualified for ${reasons}; the submission is not used`);
            continue;
        }
        const model = submissionModel(parsed);
        if (!model) {
            skipped.push(`${file}: no source_filter.model_name or metadata.model_display.label`);
            continue;
        }
        const key = model.toLowerCase();
        const prev = best.get(key);
        if (prev === undefined || accuracy > prev.accuracy)
            best.set(key, { model, accuracy, file });
    }
    if (best.size === 0) {
        throw new Error(`no usable Terminal-Bench ${board} submission among ${files.size} file(s)${skipped.length ? `: ${skipped.slice(0, 3).join('; ')}` : ''}`);
    }
    const rows = [...best.values()].map((b) => ({ model: b.model, scores: { [TB_CATEGORY]: b.accuracy }, source: b.file }));
    return { rows, skipped, otherBoards };
}
/** The JSON object that starts at `from`; undefined when it is cut off or malformed. */
function objectAt(text, from) {
    let depth = 0;
    let quoted = false;
    for (let i = from; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '\\')
                i++;
            else if (c === '"')
                quoted = false;
            continue;
        }
        if (c === '"')
            quoted = true;
        else if (c === '{')
            depth++;
        else if (c === '}' && --depth === 0) {
            try {
                return JSON.parse(text.slice(from, i + 1));
            }
            catch {
                return undefined;
            }
        }
    }
    return undefined;
}
/**
 * Board rows embedded in the tbench.ai home page (the string chunks of its `__next_f.push` calls): the best accuracy
 * per model. Names are display names in lower case with hyphens; the site drops the brand of Anthropic models, which
 * is put back. Throws when the page shows another board or has no row.
 */
export function rowsFromSite(html) {
    let text = '';
    for (const m of html.matchAll(/self\.__next_f\.push\((\[1,[\s\S]*?\])\)<\/script>/g)) {
        try {
            text += JSON.parse(m[1])[1];
        }
        catch { /* another kind of chunk */ }
    }
    if (!html.includes(TB_CATEGORY))
        throw new Error(`tbench.ai does not show ${TB_CATEGORY}`);
    const best = new Map();
    for (const m of text.matchAll(/\{"id":"[^"]*","leaderboard_id":/g)) {
        const row = objectAt(text, m.index);
        if (!isRecord(row) || !isRecord(row.metadata) || !isRecord(row.metrics))
            continue;
        const { accuracy, n_trials: trials } = row.metrics;
        const name = submissionModel(row);
        if (!name || typeof accuracy !== 'number' || !(accuracy >= 0 && accuracy <= 100) || trials === 0)
            continue;
        const org = row.metadata.model_org;
        const model = isRecord(org) && org.label === 'Anthropic' && !name.startsWith('claude') ? `claude-${name}` : name;
        if (accuracy > (best.get(model)?.scores[TB_CATEGORY] ?? -1))
            best.set(model, { model, scores: { [TB_CATEGORY]: accuracy } });
    }
    if (best.size === 0)
        throw new Error('tbench.ai has no leaderboard row (page layout changed?)');
    return [...best.values()];
}
/** Run `task` over `items` with at most `limit` in flight; results keep the order of `items`. The first failure stops new starts. */
async function mapPool(items, limit, task) {
    const out = new Array(items.length);
    let next = 0;
    let failed = false;
    const worker = async () => {
        while (!failed && next < items.length) {
            const i = next++;
            try {
                out[i] = await task(items[i]);
            }
            catch (error) {
                failed = true;
                throw error;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}
/**
 * Rows from the submission files. Every file is read: only its `leaderboard` field says which board it belongs to. A
 * file that cannot be fetched fails the whole read, since a partial board would shift every percentile.
 */
async function fromGitHub(ctx, deadline) {
    // Aborted when one file fails, so the requests still in flight do not run on after the read is lost.
    const failure = new AbortController();
    const getText = textFetcher(ctx, AbortSignal.any([deadline, failure.signal]), false);
    const names = listSubmissionFiles(await getText(TB_LIST_URL));
    const texts = await mapPool(names, TB_CONCURRENCY, name => getText(TB_RAW_BASE + name)).catch((error) => { failure.abort(); throw error; });
    const { rows, skipped } = rowsFromSubmissions(new Map(names.map((name, i) => [name, texts[i]])));
    return { rows, skipped, urls: [TB_LIST_URL, TB_RAW_BASE] };
}
export const terminalBenchAdapter = {
    id: 'terminalbench',
    title: 'Terminal-Bench',
    homepage: TB_HOMEPAGE,
    license: TB_LICENSE,
    implemented: true,
    async fetchSnapshot(ctx, options) {
        const mapping = mappingOption(options.mapping) ?? TB_MAPPING;
        const fetchedAt = new Date().toISOString();
        // One deadline covers every request of a refresh. GitHub gets half of it, so the site still has a turn after a hang.
        const deadline = AbortSignal.timeout(ctx.timeoutMs);
        const { rows, skipped, urls } = await fromGitHub(ctx, AbortSignal.any([deadline, AbortSignal.timeout(Math.ceil(ctx.timeoutMs / 2))])).catch(async (error) => {
            if (ctx.signal?.aborted || deadline.aborted)
                throw error;
            try {
                return { rows: rowsFromSite(await textFetcher(ctx, deadline)(TB_HOMEPAGE)), skipped: [], urls: [TB_HOMEPAGE] };
            }
            catch (second) {
                throw new Error(`${fetchErrorText(error)}; tbench.ai: ${fetchErrorText(second)}`);
            }
        });
        requireMappedRows('Terminal-Bench', mapping, rows);
        return {
            source: 'terminalbench', release: TB_BOARD, fetchedAt, urls, license: TB_LICENSE,
            rows, mapping, ...skipped.length ? { skipped } : {},
        };
    },
};
