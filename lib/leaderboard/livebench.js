export const LIVEBENCH_LICENSE = 'CC BY 4.0 — credit LiveBench, link https://livebench.ai';
export const KNOWN_V2_RELEASES = ['20261014', '20261025', '20261106'];
export const LATEST_V1_RELEASE = '2026_06_25';
/** LiveBench category → our strength keys. Mapping is ours, not LiveBench's; see REPORT.md. */
export const V2_MAPPING = {
    'Long Agentic': { agentic: 1, toolUse: 1 },
    'Reasoning': { reasoning: 1 },
    'Coding': { coding: 1 },
    'Browser': { toolUse: 0.5, research: 0.5 },
    'Data Analysis': { dataAnalysis: 1 },
    'Research': { research: 1 },
    'Design': { design: 1 },
};
export const V1_MAPPING = {
    'Coding': { coding: 1 },
    'Agentic Coding': { agentic: 1, coding: 0.5, toolUse: 0.5 },
    'Reasoning': { reasoning: 1 },
    'Mathematics': { math: 1 },
    'Data Analysis': { dataAnalysis: 1 },
    'Language': { writing: 1 },
    'IF': { instruction: 1 },
};
export function parseCsv(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim() !== '');
    if (lines.length === 0)
        return [];
    const split = (line) => {
        const out = [];
        let cur = '';
        let quoted = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (quoted) {
                if (ch === '"' && line[i + 1] === '"') {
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
                out.push(cur);
                cur = '';
            }
            else
                cur += ch;
        }
        out.push(cur);
        return out;
    };
    const header = split(lines[0]);
    return lines.slice(1).map(line => {
        const cells = split(line);
        return Object.fromEntries(header.map((h, i) => [h.trim(), (cells[i] ?? '').trim()]));
    });
}
const num = (s) => {
    if (s === undefined || s === '')
        return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
};
/** Category scores = mean of the category's task columns that the row has. */
export function rowsFromTable(table, categories) {
    const cats = Object.entries(categories).filter(([k, v]) => !k.startsWith('_') && Array.isArray(v));
    return table.filter(r => r.model).map(r => {
        const scores = {};
        for (const [cat, cols] of cats) {
            const values = cols.map(c => num(r[c])).filter((v) => v !== undefined);
            if (values.length > 0)
                scores[cat] = Math.round(values.reduce((a, b) => a + b, 0) / values.length * 100) / 100;
        }
        return { model: r.model, scores };
    });
}
export function attachPrices(rows, cost) {
    const byModel = new Map(cost.map(r => [r.model, r]));
    for (const row of rows) {
        const c = byModel.get(row.model);
        const input = num(c?.input_price_per_million);
        const output = num(c?.output_price_per_million);
        if (input !== undefined && output !== undefined)
            row.price = { input, output };
    }
}
/** Pick the newest 8-digit release id from arrays of quoted dates in the site bundle. */
export function discoverV2Releases(bundle) {
    const arrays = bundle.match(/\[\s*"\d{8}"(?:\s*,\s*"\d{8}")*\s*\]/g) ?? [];
    const all = new Set();
    for (const a of arrays)
        for (const id of a.match(/\d{8}/g) ?? [])
            if (id >= '20260101')
                all.add(id);
    return [...all].sort();
}
async function getText(ctx, url) {
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.timeoutMs)]) : AbortSignal.timeout(ctx.timeoutMs);
    const res = await ctx.fetch(url, { signal });
    if (!res.ok)
        throw new Error(`GET ${url} → ${res.status}`);
    return res.text();
}
async function latestV2(ctx) {
    try {
        const html = await getText(ctx, 'https://livebench.ai/');
        const js = html.match(/src="\.?\/?(static\/js\/main\.[\w]+\.js)"/)?.[1];
        if (js) {
            const ids = discoverV2Releases(await getText(ctx, `https://livebench.ai/${js}`));
            if (ids.length > 0)
                return ids[ids.length - 1];
        }
    }
    catch { /* fall back to the newest known release */ }
    return KNOWN_V2_RELEASES[KNOWN_V2_RELEASES.length - 1];
}
export const liveBenchAdapter = {
    id: 'livebench',
    title: 'LiveBench',
    homepage: 'https://livebench.ai',
    license: LIVEBENCH_LICENSE,
    implemented: true,
    async fetchSnapshot(ctx, options) {
        const generation = options.generation === 'v1' ? 'v1' : 'v2';
        const wanted = typeof options.release === 'string' ? options.release : 'latest';
        if (generation === 'v1') {
            const release = wanted === 'latest' ? LATEST_V1_RELEASE : wanted;
            const base = 'https://raw.githubusercontent.com/LiveBench/livebench.github.io/main/public';
            const urls = [`${base}/table_${release}.csv`, `${base}/categories_${release}.json`];
            const [table, categories] = await Promise.all(urls.map(u => getText(ctx, u)));
            return {
                source: 'livebench', release: `v1-${release}`, fetchedAt: new Date().toISOString(), urls, license: LIVEBENCH_LICENSE,
                rows: rowsFromTable(parseCsv(table), JSON.parse(categories)), mapping: V1_MAPPING,
            };
        }
        const release = wanted === 'latest' ? await latestV2(ctx) : wanted;
        const base = `https://livebench.ai/data/${release}`;
        const urls = [`${base}/table.csv`, `${base}/categories.json`, `${base}/cost.csv`];
        const [table, categories] = await Promise.all(urls.slice(0, 2).map(u => getText(ctx, u)));
        const rows = rowsFromTable(parseCsv(table), JSON.parse(categories));
        try {
            attachPrices(rows, parseCsv(await getText(ctx, urls[2])));
        }
        catch { /* cost.csv is optional */ }
        return { source: 'livebench', release: `v2-${release}`, fetchedAt: new Date().toISOString(), urls, license: LIVEBENCH_LICENSE, rows, mapping: V2_MAPPING };
    },
};
