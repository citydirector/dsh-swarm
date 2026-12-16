import { TIERS, tierIndex } from "./types.js";
import { effectiveInput } from "./price-tier.js";
import { tr } from "./i18n.js";
export const EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const isEffortLevel = (id) => EFFORT_LEVELS.includes(id);
/** Canonical rank 0..6, or undefined for an adapter-specific id. */
export function canonicalRank(id) {
    if (id === undefined)
        return undefined;
    const i = EFFORT_LEVELS.indexOf(id.toLowerCase());
    return i < 0 ? undefined : i;
}
/** Rank of each id in a profile's ascending effort list; unknown ids are spread over minimal..max by position. */
export function profileEffortRanks(efforts) {
    return efforts.map((id, i) => canonicalRank(id) ?? (efforts.length <= 1 ? 3 : 1 + (5 * i) / (efforts.length - 1)));
}
export function rankOf(profile, id) {
    if (id === undefined)
        return undefined;
    const c = canonicalRank(id);
    if (c !== undefined)
        return c;
    const i = profile.efforts?.indexOf(id) ?? -1;
    return i < 0 ? undefined : profileEffortRanks(profile.efforts)[i];
}
/** Nearest canonical level for a rank (used in prompts and notes). */
export function levelAt(rank) {
    return EFFORT_LEVELS[Math.max(0, Math.min(EFFORT_LEVELS.length - 1, Math.round(rank)))];
}
export const DEFAULT_COST_FACTORS = {
    off: 0.3, minimal: 0.4, low: 0.5, medium: 1, high: 2.5, xhigh: 3.5, max: 4.5,
};
/** Estimates, not measurements: thinking tokens per answer token. Tuned so a typical price gives low≈0.5, high≈2–2.5, max≈4. */
export const DEFAULT_THINKING_RATIO = {
    off: 0, minimal: 0.25, low: 0.5, medium: 2, high: 6, xhigh: 9, max: 12,
};
export const DEFAULT_EFFORT_BY_TASK = {
    'search': { low: 'low', medium: 'low', high: 'medium' },
    'mechanical-edit': { low: 'low', medium: 'low', high: 'medium' },
    'summarize': { low: 'low', medium: 'low', high: 'medium' },
    'code-edit': { low: 'low', medium: 'medium', high: 'high' },
    'test': { low: 'low', medium: 'medium', high: 'medium' },
    'web-research': { low: 'low', medium: 'medium', high: 'high' },
    'long-read': { low: 'low', medium: 'medium', high: 'medium' },
    'vision': { low: 'low', medium: 'medium', high: 'high' },
    'chinese-writing': { low: 'low', medium: 'medium', high: 'medium' },
    'review': { low: 'medium', medium: 'medium', high: 'high' },
    'refactor': { low: 'medium', medium: 'high', high: 'high' },
    'debug-hard': { low: 'high', medium: 'high', high: 'high' },
    'design': { low: 'high', medium: 'high', high: 'high' },
    'math': { low: 'medium', medium: 'high', high: 'high' },
};
export function defaultEffort(policy, taskType, difficulty) {
    return policy.byTask[taskType]?.[difficulty] ?? policy.fallback[difficulty];
}
/** Effective ceiling for a child at `childDepth`: the lowest ceiling among entries whose depth ≤ childDepth. */
export function depthCeiling(ceilings, childDepth) {
    let best;
    for (const [k, id] of Object.entries(ceilings ?? {})) {
        const d = Number(k);
        const r = canonicalRank(id);
        if (!Number.isFinite(d) || r === undefined || d > childDepth)
            continue;
        if (!best || r < best.rank)
            best = { id, rank: r };
    }
    return best?.id;
}
/**
 * Map a requested effort onto what a profile supports. A pinned effort
 * (legacy `route.reasoningEffort`) always wins. `off` is never chosen unless
 * requested. `maxRank` caps the result (ceilings); when nothing fits under the
 * cap, the lowest supported id is used and flagged.
 */
export function mapEffort(profile, requested, opts) {
    const L = tr(opts.language ?? 'zh');
    if (profile.pinnedEffort) {
        const exact = profile.pinnedEffort === requested;
        return { id: profile.pinnedEffort, rank: rankOf(profile, profile.pinnedEffort), exact, ...exact ? {} : { note: L(`${profile.id} 固定思考强度 ${profile.pinnedEffort}（route.reasoningEffort），没有用 ${requested}。`, `${profile.id} pins reasoning effort ${profile.pinnedEffort} (route.reasoningEffort); ${requested} was not used.`) } };
    }
    const efforts = profile.efforts;
    if (!efforts)
        return { exact: false, note: L(`${profile.id} 没有声明支持的思考强度，未传 effort，用模型默认。`, `${profile.id} declares no supported reasoning efforts; no effort was passed, so the model default applies.`) };
    if (efforts.length === 0)
        return { exact: false, note: L(`${profile.id} 的模型不支持选择思考强度，未传 effort。`, `The model of ${profile.id} does not support choosing a reasoning effort; no effort was passed.`) };
    const ranks = profileEffortRanks(efforts);
    if (efforts.includes(requested) && (opts.maxRank === undefined || ranks[efforts.indexOf(requested)] <= opts.maxRank)) {
        return { id: requested, rank: ranks[efforts.indexOf(requested)], exact: true };
    }
    const want = canonicalRank(requested) ?? rankOf(profile, requested) ?? 3;
    const target = opts.maxRank === undefined ? want : Math.min(want, opts.maxRank);
    let pool = efforts.map((id, i) => ({ id, rank: ranks[i] }));
    if (requested !== 'off' && pool.some(e => e.id !== 'off'))
        pool = pool.filter(e => e.id !== 'off');
    const capped = opts.maxRank === undefined ? pool : pool.filter(e => e.rank <= opts.maxRank);
    const usable = capped.length > 0 ? capped : [pool.reduce((a, b) => (b.rank < a.rank ? b : a))];
    usable.sort((a, b) => Math.abs(a.rank - target) - Math.abs(b.rank - target) || (opts.tieBreak === 'down' ? a.rank - b.rank : b.rank - a.rank));
    const pick = usable[0];
    const why = capped.length === 0 ? L(`（低于上限的强度都不支持，只能用最低档）`, ` (no effort below the ceiling is supported; using the lowest one)`) : '';
    return { id: pick.id, rank: pick.rank, exact: false, note: L(`${profile.id} 不支持 ${requested}，就近映射到 ${pick.id}${why}。支持：${efforts.join('/')}。`, `${profile.id} does not support ${requested}; mapped to the nearest, ${pick.id}${why}. Supported: ${efforts.join('/')}.`) };
}
/** Highest supported id strictly below `belowRank` (never `off` unless it is the only one). */
export function lowerEffort(profile, belowRank) {
    if (profile.pinnedEffort || !profile.efforts?.length)
        return undefined;
    const ranks = profileEffortRanks(profile.efforts);
    const pool = profile.efforts.map((id, i) => ({ id, rank: ranks[i] })).filter(e => e.rank < belowRank);
    const nonOff = pool.filter(e => e.id !== 'off');
    const use = nonOff.length > 0 ? nonOff : pool;
    return use.sort((a, b) => b.rank - a.rank)[0];
}
/** Cost factor of one effort id on one profile (relative to medium = 1). Unknown effort → 1. */
export function factorFor(profile, id, global) {
    if (id === undefined)
        return 1;
    const own = profile.effortCost?.[id];
    if (own !== undefined)
        return own;
    const g = global[id] ?? global[id.toLowerCase()];
    if (g !== undefined)
        return g;
    const r = rankOf(profile, id);
    if (r === undefined)
        return 1;
    // Interpolate between the two nearest canonical levels.
    const lo = Math.floor(r);
    const hi = Math.ceil(r);
    const a = global[EFFORT_LEVELS[lo]] ?? DEFAULT_COST_FACTORS[EFFORT_LEVELS[lo]];
    const b = global[EFFORT_LEVELS[hi]] ?? DEFAULT_COST_FACTORS[EFFORT_LEVELS[hi]];
    return Math.round((a + (b - a) * (r - lo)) * 100) / 100;
}
/**
 * Factors derived from price: thinking is billed as output, so with a 3:1
 * input:output blend, factor(e) = (3·in + out·(1+ratio_e)) / (3·in + out·(1+ratio_medium)).
 * `in` is the effective input price at cache hit ratio `hit` (list input price when hit = 0).
 */
export function factorsFromPrice(price, ratio, ids, hit = 0) {
    const input = effectiveInput(price, hit);
    const base = 3 * input + price.output * (1 + (ratio.medium ?? 2));
    const out = {};
    if (base <= 0)
        return out;
    for (const id of ids) {
        const r = ratio[id] ?? ratio[id.toLowerCase()];
        if (r === undefined)
            continue;
        out[id] = Math.round(((3 * input + price.output * (1 + r)) / base) * 100) / 100;
    }
    return out;
}
export function costBand(cost, bands) {
    if (cost >= bands.strong)
        return 'strong';
    if (cost >= bands.standard)
        return 'standard';
    return 'cheap';
}
/**
 * Tier a dispatch occupies: the model tier, raised by as many cost bands as
 * the effort moves the profile's cost (so a profile whose configured tier and
 * cost disagree is not reclassified at medium).
 */
export function accountingTier(tier, cost, factor, bands) {
    const shift = Math.max(0, tierIndex(costBand(cost * factor, bands)) - tierIndex(costBand(cost, bands)));
    return TIERS[Math.min(2, tierIndex(tier) + shift)];
}
/** Levels any profile supports, in canonical order (for the tool schema). */
export function offeredEfforts(profiles) {
    const set = new Set();
    for (const p of profiles)
        for (const id of p.efforts ?? (p.pinnedEffort ? [p.pinnedEffort] : []))
            set.add(id);
    const canonical = EFFORT_LEVELS.filter(l => set.has(l));
    const other = [...set].filter(id => !isEffortLevel(id)).sort();
    return [...canonical, ...other];
}
