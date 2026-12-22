import { mappingOption, requireMappedRows } from "./epoch.js";
export const ARC_URL = 'https://arcprize.org/leaderboard';
export const ARC_HOMEPAGE = 'https://arcprize.org/leaderboard';
export const ARC_LICENSE = 'not stated for the leaderboard data (arcprize.org); the benchmarking code arcprize/arc-agi-benchmarking is MIT';
/** `data-effort-column` of the score read here: ARC-AGI-3 · Standard. */
export const ARC_COLUMN = 'v3_Semi_Private';
/** Score category of the rows, and the key of the mapping. */
export const ARC_CATEGORY = 'ARC-AGI-3 Standard';
/** Board category → our strength keys. The mapping is ours, not the board's. */
export const ARC_MAPPING = {
    [ARC_CATEGORY]: { reasoning: 1 },
};
const ENTITIES = { quot: '"', amp: '&', lt: '<', gt: '>', apos: '\'', nbsp: ' ' };
/** Decode the HTML character references that occur in attribute values and cell text. Unknown names are kept. */
export function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref) => {
        if (ref[0] !== '#')
            return ENTITIES[ref.toLowerCase()] ?? whole;
        const code = ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
        return Number.isInteger(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : whole;
    });
}
/** `12.5%` → 12.5. Anything else ("—", empty, text, a value outside 0–100) is no score, never 0. */
export function parsePercent(text) {
    const m = /^(\d+(?:\.\d+)?)\s*%$/.exec(text.trim());
    if (!m)
        return undefined;
    const value = Number(m[1]);
    return Number.isFinite(value) && value <= 100 ? value : undefined;
}
/**
 * The cards of the leaderboard page with the score each one shows in `column`. Only the summary row of a
 * card is read, so per-effort rows (present once a card is expanded) are not taken for the best result.
 * Cards whose key is not a `[group, name, …]` array are left out.
 */
export function parseArcCards(html, column = ARC_COLUMN) {
    const starts = [...html.matchAll(/<div\b[^>]*\bdata-model-key="([^"]*)"/g)];
    const cards = [];
    starts.forEach((m, i) => {
        let key;
        try {
            key = JSON.parse(decodeEntities(m[1]));
        }
        catch {
            return;
        }
        if (!Array.isArray(key) || typeof key[0] !== 'string' || typeof key[1] !== 'string' || !key[1].trim())
            return;
        const chunk = html.slice(m.index, starts[i + 1]?.index ?? html.length);
        const date = typeof key[2] === 'string' && /^\d{4}-\d{2}-\d{2}/.test(key[2]) ? key[2].slice(0, 10) : undefined;
        const card = { group: key[0], name: key[1].trim(), hasColumn: false, ...date ? { date } : {} };
        const at = chunk.search(/<tr\b[^>]*\bdata-summary="true"/);
        if (at >= 0) {
            const end = chunk.indexOf('</tr>', at);
            const row = chunk.slice(at, end < 0 ? chunk.length : end);
            for (const cell of row.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)) {
                if (/\bdata-effort-column="([^"]*)"/.exec(cell[1])?.[1] !== column)
                    continue;
                card.hasColumn = true;
                const text = /\bdata-result-text="true"[^>]*>([^<]*)</.exec(cell[2])?.[1];
                const score = text === undefined ? undefined : parsePercent(decodeEntities(text));
                if (score !== undefined)
                    card.score = score;
                const href = /<a\b[^>]*\bhref="([^"]*)"/.exec(cell[2])?.[1];
                if (href !== undefined)
                    card.href = decodeEntities(href);
                break;
            }
        }
        cards.push(card);
    });
    return cards;
}
/**
 * Card groups whose number in the column is not a model run under the Standard harness: competition entries
 * (`ARC Prize 2026`) and human baselines (`Human`). They are kept out of the rows, and so out of the percentile
 * ranking the model scores are scaled by.
 */
export function isExcludedGroup(group) {
    return /^ARC Prize \d{4}$/.test(group.trim()) || group.trim() === 'Human';
}
/** Absolute URL of a card's result page on arcprize.org, when its link is one. */
export function resultPage(href) {
    if (href === undefined || !/^(?:https:\/\/(?:www\.)?arcprize\.org)?\/results\/[^/]/.test(href))
        return undefined;
    return href.startsWith('/') ? `https://arcprize.org${href}` : href;
}
/**
 * Board model name of a card: the display name, with a trailing ISO date written as one 8-digit token
 * (`GPT-5.6 Luna 2026-07-30` → `GPT-5.6 Luna 20260730`) so the date-version guard reads it as a dated
 * release of `GPT-5.6 Luna`. Names with a 4-digit suffix (`DeepSeek V4.1 Flash 1017`) already are.
 */
export function arcModelName(name) {
    return name.trim().replace(/\s+(\d{4})-(\d{2})-(\d{2})$/, ' $1$2$3');
}
/**
 * One board row per system that has a score in `column`. Cards of one group that share a name (the board
 * lists some models twice, under different dates) are merged, best score kept. A name scored under several
 * groups is two systems that matching could not tell apart, so none of them becomes a row. Those, and the
 * scores of excluded groups (see isExcludedGroup), are reported in `skipped`. Throws when the page has no
 * cards, no card has the column, or no usable score is found: each means the page layout changed.
 */
export function rowsFromArc(html, column = ARC_COLUMN) {
    const cards = parseArcCards(html, column);
    if (cards.length === 0)
        throw new Error('ARC Prize leaderboard page has no data-model-key cards (page layout changed?)');
    if (!cards.some(c => c.hasColumn))
        throw new Error(`ARC Prize leaderboard page has no "${column}" column in any summary row (page layout changed?)`);
    const skipped = [];
    const best = new Map();
    // Release dates of every card of a (group, name) key, merged duplicates included.
    const datesOf = new Map();
    const keyOf = (card) => `${card.group}\u0000${arcModelName(card.name).toLowerCase()}`;
    for (const card of cards) {
        if (card.score === undefined)
            continue;
        if (isExcludedGroup(card.group)) {
            skipped.push(`${card.name} (${card.group}): competition entry or human baseline, not a model run under the Standard harness`);
            continue;
        }
        const key = keyOf(card);
        const prev = best.get(key);
        if (prev === undefined || card.score > prev.score)
            best.set(key, { card, score: card.score });
        if (card.date)
            datesOf.set(key, [...datesOf.get(key) ?? [], card.date]);
    }
    if (best.size === 0)
        throw new Error(`ARC Prize leaderboard page has no usable score in "${column}" among ${cards.length} cards (page layout changed?)`);
    const groupsOf = new Map();
    for (const { card } of best.values()) {
        const name = arcModelName(card.name).toLowerCase();
        groupsOf.set(name, [...groupsOf.get(name) ?? [], card.group]);
    }
    const unique = [...best.values()].filter(({ card }) => {
        const groups = groupsOf.get(arcModelName(card.name).toLowerCase());
        if (groups.length === 1)
            return true;
        if (groups[0] === card.group)
            skipped.push(`${card.name}: scored under several groups (${groups.join(', ')}); none is used`);
        return false;
    });
    if (unique.length === 0)
        throw new Error(`ARC Prize leaderboard page has no usable score in "${column}": ${skipped.slice(0, 3).join('; ')}`);
    const rows = unique.map(({ card, score }) => {
        const source = resultPage(card.href);
        return { model: arcModelName(card.name), scores: { [ARC_CATEGORY]: score }, ...source ? { source } : {} };
    });
    // Only cards that became rows count: a card dropped for a name conflict was not used for calibration.
    const release = unique.flatMap(({ card }) => datesOf.get(keyOf(card)) ?? []).sort().at(-1);
    return { rows, skipped, ...release ? { release } : {} };
}
async function getText(ctx, url) {
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.timeoutMs)]) : AbortSignal.timeout(ctx.timeoutMs);
    const res = await ctx.fetch(url, { signal });
    if (!res.ok)
        throw new Error(`GET ${url} → ${res.status}`);
    return res.text();
}
export const arcPrizeAdapter = {
    id: 'arcprize',
    title: 'ARC Prize',
    homepage: ARC_HOMEPAGE,
    license: ARC_LICENSE,
    implemented: true,
    async fetchSnapshot(ctx, options) {
        const mapping = mappingOption(options.mapping) ?? ARC_MAPPING;
        const fetchedAt = new Date().toISOString();
        const { rows, skipped, release } = rowsFromArc(await getText(ctx, ARC_URL));
        requireMappedRows('ARC Prize', mapping, rows);
        return {
            source: 'arcprize', release: release ?? fetchedAt.slice(0, 10), fetchedAt, urls: [ARC_URL], license: ARC_LICENSE,
            rows, mapping, ...skipped.length ? { skipped } : {},
        };
    },
};
