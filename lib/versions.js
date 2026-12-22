/**
 * Upstream version watch: which dated release an API name serves right now.
 *
 * Providers replace the model behind one API name without renaming it, and leaderboards list the
 * releases one by one, some time later. A score may only be applied to a profile when it belongs to
 * the release that profile's API name serves today. This module answers that from public catalogs:
 *
 * - models.dev (https://models.dev/api.json): one entry per provider API name, with the display name
 *   and release date of what it currently is. The only source that states the answer.
 * - OpenRouter (https://openrouter.ai/api/v1/models): every dated release of a model. It lists the
 *   releases but not which one a provider's own API name points at, so the newest is taken (inferred).
 * - Hugging Face (optional, open weights only): repositories of one author, newest first; inferred too.
 *
 * Parsing and resolving are pure. The network goes through the injected FetchLike, each source is
 * fetched once per refresh, and a failed refresh never overwrites the cache.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { baseKey, servedLabel, servedText, tokenDate, versionBase } from "./leaderboard/calibrate.js";
import { tr } from "./i18n.js";
import { Ledger } from "./state.js";
export const VERSION_SOURCES = ['models.dev', 'openrouter', 'huggingface'];
export const MODELS_DEV_URL = 'https://models.dev/api.json';
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export const huggingFaceUrl = (query) => `https://huggingface.co/api/models?author=${encodeURIComponent(query.author)}&search=${encodeURIComponent(query.search)}&sort=createdAt&direction=-1`;
const TITLES = { 'models.dev': 'models.dev', openrouter: 'OpenRouter', huggingface: 'Hugging Face' };
/** Display name of a source, as used in messages and in ServedVersion.source. */
export const sourceTitle = (id) => TITLES[id] ?? id;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function release(name, date, source, id) {
    const { version } = versionBase(name);
    return { base: baseKey(name), ...version !== undefined ? { version } : {}, date, source, id };
}
/**
 * One release per (base, version). The earliest date wins: variants and re-listings of a release only
 * appear later than the release itself. On equal dates the shorter id is kept (the plain one, not a variant).
 */
function dedupe(list) {
    const by = new Map();
    for (const r of list) {
        const key = `${r.base}\n${r.version ?? ''}`;
        const prev = by.get(key);
        if (!prev || r.date < prev.date || (r.date === prev.date && r.id.length < prev.id.length))
            by.set(key, r);
    }
    return [...by.values()];
}
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** models.dev: { providerId: { models: { modelId: { name, release_date } } } }. */
export function parseModelsDev(json, language = 'zh') {
    const L = tr(language);
    if (!plain(json))
        throw new Error(L('返回结构不符合预期（不是对象）', 'Unexpected response structure (not an object)'));
    const out = [];
    const entries = new Map();
    for (const [providerId, provider] of Object.entries(json)) {
        const models = plain(provider) ? provider.models : undefined;
        if (!plain(models))
            continue;
        for (const [modelId, model] of Object.entries(models)) {
            if (!plain(model))
                continue;
            const date = typeof model.release_date === 'string' && DATE.test(model.release_date) ? model.release_date : undefined;
            const key = `${providerId}/${modelId}`;
            entries.set(key, { name: typeof model.name === 'string' && model.name.trim() ? model.name : modelId, ...date ? { date } : {} });
            if (date)
                out.push(release(modelId, date, 'models.dev', key));
        }
    }
    if (entries.size === 0)
        throw new Error(L('返回结构不符合预期（没有模型条目）', 'Unexpected response structure (no model entries)'));
    return { releases: dedupe(out), entries };
}
/**
 * OpenRouter: { data: [{ id, canonical_slug, created }] }. The date is the 8 digits that end
 * canonical_slug (else the `created` day). Variants (`id:batch`) share the slug of the plain id and
 * count as the same release; ids starting with `~` are floating aliases, not releases.
 */
export function parseOpenRouter(json, language = 'zh') {
    const data = plain(json) ? json.data : undefined;
    if (!Array.isArray(data))
        throw new Error(tr(language)('返回结构不符合预期（没有 data 数组）', 'Unexpected response structure (no data array)'));
    const out = [];
    for (const item of data) {
        if (!plain(item) || typeof item.id !== 'string')
            continue;
        if (item.id.startsWith('~'))
            continue;
        const slug = typeof item.canonical_slug === 'string' ? /(\d{8})(?::[^/:]*)?$/.exec(item.canonical_slug)?.[1] : undefined;
        // Beyond the Date range toISOString throws, which would fail the whole source.
        const ms = typeof item.created === 'number' ? item.created * 1000 : Number.NaN;
        const created = ms > 0 && ms <= 8.64e15 ? new Date(ms).toISOString().slice(0, 10) : undefined;
        const date = tokenDate(slug) ?? created;
        if (!date)
            continue;
        out.push(release(item.id.replace(/:[^/:]*$/, ''), date, 'openrouter', item.id));
    }
    return dedupe(out);
}
/** Hugging Face: [{ id: 'author/Repo-Name-1214', createdAt }]. */
export function parseHuggingFace(json, language = 'zh') {
    if (!Array.isArray(json))
        throw new Error(tr(language)('返回结构不符合预期（不是数组）', 'Unexpected response structure (not an array)'));
    const out = [];
    for (const item of json) {
        if (!plain(item) || typeof item.id !== 'string' || typeof item.createdAt !== 'string')
            continue;
        const date = item.createdAt.slice(0, 10);
        if (DATE.test(date))
            out.push(release(item.id, date, 'huggingface', item.id));
    }
    return dedupe(out);
}
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const hfQuery = (watch) => {
    const author = text(watch.huggingface?.author);
    const search = text(watch.huggingface?.search);
    return author && search ? { author, search } : undefined;
};
const hfKey = (q) => `${q.author}\n${q.search}`;
function newest(list) {
    let best;
    // On the same day the dated name is preferred, as in `stated`.
    for (const r of list)
        if (!best || r.date > best.date || (r.date === best.date && best.version === undefined && r.version !== undefined))
            best = r;
    return best;
}
/** models.dev states what the API name is: read its entry and place it among the known releases. */
function stated(watch, family, source, known, language = 'zh') {
    const L = tr(language);
    const key = text(watch.modelsDev);
    const entry = source.entries?.get(key);
    if (!entry)
        return L(`没有 ${key} 这一条`, `no entry for ${key}`);
    const title = sourceTitle(source.id);
    const shown = entry.name.replace(/[()（）]/g, ' ').trim();
    const named = versionBase(shown).version;
    const token = named ?? versionBase(key).version;
    if (token !== undefined) {
        // A short token (MMDD) names no year: the same token a year apart is another release.
        const listed = known.find(r => r.base === family && r.version === token && (!entry.date || entry.date.slice(0, 4) === r.date.slice(0, 4)));
        // A name that carries a version but belongs to no release of the family: the API name moved elsewhere.
        const base = listed || named === undefined || baseKey(shown) === family ? family : baseKey(shown);
        const date = entry.date ?? listed?.date ?? tokenDate(token);
        return { served: { base, version: token, ...date ? { date } : {}, source: title, inferred: false }, ...base !== family ? { outside: entry.name } : {} };
    }
    if (!entry.date)
        return L(`${key} 既没有版本标记也没有发布日期`, `${key} has neither a version marker nor a release date`);
    const sameDay = known.filter(r => r.base === family && r.date === entry.date);
    const pick = sameDay.find(r => r.version !== undefined) ?? sameDay[0];
    if (!pick)
        return L(`${key} 的发布日期 ${entry.date} 对不上 ${watch.family} 的任何已知发布`, `the release date ${entry.date} of ${key} matches no known release of ${watch.family}`);
    return { served: { base: family, ...pick.version !== undefined ? { version: pick.version } : {}, date: entry.date, source: title, inferred: false } };
}
/**
 * The release a watched profile's API name serves now. Sources are tried in the given order: models.dev
 * states it (inferred = false); OpenRouter and Hugging Face only list releases, so the newest of the
 * family is taken (inferred = true). A source that is unavailable or lacks the profile is recorded in
 * `failures` and the next one is tried; with none left there is no `served`.
 */
export function resolveServed(watch, sources, language = 'zh') {
    const L = tr(language);
    const family = baseKey(watch.family);
    const known = sources.flatMap(s => (s.ok ? s.releases : []));
    const failures = [];
    const notes = [];
    let served;
    let used;
    for (const s of sources) {
        if (s.id === 'models.dev' && !text(watch.modelsDev))
            continue;
        const query = s.id === 'huggingface' ? hfQuery(watch) : undefined;
        if (s.id === 'huggingface' && !query)
            continue;
        if (!s.ok) {
            failures.push({ source: s.id, reason: s.reason, unavailable: true });
            continue;
        }
        if (s.id === 'models.dev') {
            const r = stated(watch, family, s, known, language);
            if (typeof r === 'string') {
                failures.push({ source: s.id, reason: r, unavailable: false });
                continue;
            }
            served = r.served;
            if (r.outside)
                notes.push(L(`${sourceTitle(s.id)} 显示 ${text(watch.modelsDev)} 现在是 ${r.outside}，不属于 watch 里写的 ${watch.family}；请核对并更新 leaderboards.versions.watch。`, `${sourceTitle(s.id)} shows that ${text(watch.modelsDev)} is now ${r.outside}, which does not belong to the ${watch.family} given in watch; please check and update leaderboards.versions.watch.`));
        }
        else {
            const down = query ? s.failed?.[hfKey(query)] : undefined;
            if (down) {
                failures.push({ source: s.id, reason: down, unavailable: true });
                continue;
            }
            const latest = newest(s.releases.filter(r => r.base === family));
            if (!latest) {
                failures.push({ source: s.id, reason: L(`没有 ${watch.family} 的发布记录`, `no release record for ${watch.family}`), unavailable: false });
                continue;
            }
            served = { base: family, ...latest.version !== undefined ? { version: latest.version } : {}, date: latest.date, source: sourceTitle(s.id), inferred: true };
        }
        used = s.id;
        break;
    }
    const answer = served;
    const since = answer && !answer.inferred ? answer.date : undefined;
    if (answer && since) {
        // A stated version older than a release another source already lists: the statement may lag.
        for (const s of sources) {
            if (!s.ok || s.id === used)
                continue;
            const latest = newest(s.releases.filter(r => r.base === answer.base));
            if (!latest || latest.date <= since)
                continue;
            notes.push(L(`${answer.source} 给出的当前版本是 ${servedLabel(answer)}，${sourceTitle(s.id)} 上同型号最新发布是 ${servedLabel(latest)}；${answer.source} 可能还没更新。`, `${answer.source} gives the current version as ${servedLabel(answer, language)}, while the newest release of the same model on ${sourceTitle(s.id)} is ${servedLabel(latest, language)}; ${answer.source} may not be up to date yet.`));
            break;
        }
    }
    return { ...answer ? { served: answer } : {}, failures, notes };
}
/** Release dates of the given bases. Where sources disagree, the first in the list wins. */
export function releaseDates(sources, bases) {
    const wanted = new Set(bases);
    const out = {};
    for (const s of sources) {
        if (!s.ok)
            continue;
        for (const r of s.releases) {
            if (!wanted.has(r.base))
                continue;
            const table = out[r.base] ??= {};
            table[r.version ?? ''] ??= r.date;
        }
    }
    return out;
}
// ── fetching ───────────────────────────────────────────────────────────────
async function getJson(ctx, url) {
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.timeoutMs)]) : AbortSignal.timeout(ctx.timeoutMs);
    const res = await ctx.fetch(url, { signal });
    if (!res.ok)
        throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    try {
        return JSON.parse(body);
    }
    catch {
        throw new Error(tr(ctx.language ?? 'zh')('返回内容不是合法的 JSON', 'The response is not valid JSON'));
    }
}
function reasonOf(error, language = 'zh', signal) {
    const e = error;
    if (signal?.aborted)
        return tr(language)('已取消', 'Cancelled');
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError')
        return tr(language)('请求超时', 'Request timed out');
    return (e?.message || String(error)).slice(0, 200);
}
/**
 * Read every listed source once, all at the same time (each is bounded by ctx.timeoutMs, so the total
 * is one timeout, not their sum). A source no watched profile can use is not requested. Nothing is
 * retried: the caller falls back to the next source and then to the cache.
 */
export async function fetchSources(ctx, sources, watches) {
    const one = async (id) => {
        try {
            if (id === 'models.dev') {
                if (!watches.some(w => text(w.modelsDev)))
                    return { id, ok: true, releases: [] };
                const catalog = parseModelsDev(await getJson(ctx, MODELS_DEV_URL), ctx.language);
                return { id, ok: true, releases: catalog.releases, entries: catalog.entries };
            }
            if (id === 'openrouter')
                return { id, ok: true, releases: parseOpenRouter(await getJson(ctx, OPENROUTER_MODELS_URL), ctx.language) };
            if (id !== 'huggingface')
                return { id, ok: false, reason: tr(ctx.language ?? 'zh')('未知的来源', 'Unknown source') };
            const queries = new Map();
            for (const w of watches) {
                const q = hfQuery(w);
                if (q)
                    queries.set(hfKey(q), q);
            }
            const releases = [];
            const failed = {};
            await Promise.all([...queries].map(async ([key, q]) => {
                try {
                    releases.push(...parseHuggingFace(await getJson(ctx, huggingFaceUrl(q)), ctx.language));
                }
                catch (error) {
                    failed[key] = reasonOf(error, ctx.language, ctx.signal);
                }
            }));
            return { id, ok: true, releases: dedupe(releases), ...Object.keys(failed).length ? { failed } : {} };
        }
        catch (error) {
            return { id, ok: false, reason: reasonOf(error, ctx.language, ctx.signal) };
        }
    };
    return Promise.all([...new Set(sources)].map(one));
}
const specKey = (watch) => JSON.stringify([baseKey(watch.family), text(watch.modelsDev), hfQuery(watch) ?? null]);
export async function readVersionCache(file) {
    try {
        const raw = JSON.parse(await readFile(Ledger.expand(file), 'utf8'));
        if (!plain(raw) || !plain(raw.entries))
            return undefined;
        const entries = {};
        for (const [id, e] of Object.entries(raw.entries)) {
            if (!plain(e) || typeof e.spec !== 'string' || typeof e.at !== 'string' || !plain(e.served))
                continue;
            const s = e.served;
            if (typeof s.base !== 'string' || typeof s.source !== 'string' || typeof s.inferred !== 'boolean')
                continue;
            if ([s.version, s.date, s.cachedAt].some(v => v !== undefined && typeof v !== 'string'))
                continue;
            entries[id] = e;
        }
        const dates = {};
        if (plain(raw.dates)) {
            for (const [base, table] of Object.entries(raw.dates)) {
                if (plain(table))
                    dates[base] = Object.fromEntries(Object.entries(table).filter((p) => typeof p[1] === 'string'));
            }
        }
        return { savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : '', entries, dates };
    }
    catch {
        return undefined;
    }
}
/** Atomic: a unique temporary file next to the target, then a rename over it. */
export async function writeVersionCache(file, cache) {
    const path = Ledger.expand(file);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    try {
        await writeFile(tmp, `${JSON.stringify(cache, null, 1)}\n`, 'utf8');
        await rename(tmp, path);
    }
    catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
    }
}
/**
 * Resolve every watched profile. `refresh` follows loadSnapshot in calibrate.ts:
 * - true: request the sources;
 * - false: read the cache only;
 * - 'if-stale': request them when a watched profile has no cached answer for its current settings, or
 *   that answer is older than maxAgeDays (> 0).
 * A profile no source can answer keeps its cached answer, however old, and says so; without one it is
 * reported as unverified. Only answers resolved now are written, so a failed refresh leaves the cache as it was.
 */
export async function loadVersions(ctx, options, refresh, now = Date.now()) {
    const language = ctx.language ?? 'zh';
    const L = tr(language);
    const result = { served: {}, dates: {}, unverified: {}, notices: [], info: [], fetched: false };
    const seen = new Set();
    const say = (message) => { if (!seen.has(message)) {
        seen.add(message);
        result.notices.push(message);
    } };
    const sayA = (message) => { options.attention?.add(message); say(message); };
    const ids = [];
    for (const [id, watch] of Object.entries(options.watch ?? {})) {
        if (text(watch?.family))
            ids.push(id);
        else
            sayA(L(`leaderboards.versions.watch.${id} 没有写 family，已忽略。`, `leaderboards.versions.watch.${id} has no family; ignored.`));
    }
    if (ids.length === 0)
        return result;
    const cache = await readVersionCache(options.cacheFile);
    const cached = (id) => {
        const e = cache?.entries[id];
        return e && e.spec === specKey(options.watch[id]) ? e : undefined;
    };
    const expired = (e) => options.maxAgeDays > 0 && !((now - Date.parse(e.at)) / 86_400_000 <= options.maxAgeDays);
    const stale = ids.some((id) => { const e = cached(id); return !e || expired(e); });
    const families = () => [...ids.map(id => baseKey(options.watch[id].family)), ...Object.values(result.served).map(s => s.base)];
    const keep = (dates, bases) => Object.fromEntries(bases.filter(b => dates[b]).map(b => [b, dates[b]]));
    if (!(refresh === true || (refresh === 'if-stale' && stale))) {
        for (const id of ids) {
            const e = cached(id);
            if (e) {
                result.served[id] = e.served;
                result.info.push(L(`上游版本：档案 ${id} 当前为 ${servedText(e.served)}，取自 ${e.at.slice(0, 10)} 的缓存。`, `Upstream version: profile ${id} is currently ${servedText(e.served, language)}, taken from the cache of ${e.at.slice(0, 10)}.`));
            }
            else {
                result.unverified[id] = L('没有本地缓存', 'no local cache');
                sayA(L(`档案 ${id} 的版本未核实（没有本地缓存，用 /swarm-scores refresh 拉取），按原有的版本守卫处理。`, `The version of profile ${id} is unverified (no local cache; fetch it with /swarm-scores refresh); the ordinary version guard applies.`));
            }
        }
        result.dates = keep(cache?.dates ?? {}, families());
        return result;
    }
    result.fetched = true;
    const data = await fetchSources(ctx, options.sources, ids.map(id => options.watch[id]));
    const entries = {};
    let resolved = 0;
    for (const id of ids) {
        const watch = options.watch[id];
        const r = resolveServed(watch, data, language);
        if (r.served) {
            const tail = L(`已改用 ${r.served.source} 的版本数据${r.served.inferred ? '；当前版本按最新发布推断，未直接核实' : ''}。`, `Using the version data of ${r.served.source} instead${r.served.inferred ? ' (the current version is inferred from the latest release, not verified directly)' : ''}.`);
            for (const f of r.failures)
                (f.unavailable ? sayA : say)(f.unavailable ? L(`${sourceTitle(f.source)} 不可用（${f.reason}），${tail}`, `${sourceTitle(f.source)} is unavailable (${f.reason}). ${tail}`) : L(`档案 ${id}：${sourceTitle(f.source)} ${f.reason}，${tail}`, `Profile ${id}: ${sourceTitle(f.source)}: ${f.reason}. ${tail}`));
            for (const n of r.notes)
                sayA(L(`档案 ${id}：${n}`, `Profile ${id}: ${n}`));
            result.served[id] = r.served;
            entries[id] = { spec: specKey(watch), served: r.served, at: new Date(now).toISOString() };
            resolved++;
            continue;
        }
        const why = r.failures.map(f => `${sourceTitle(f.source)}${L('：', ': ')}${f.reason}`).join(L('；', '; ')) || L('没有可用的来源', 'no usable source');
        const old = cached(id);
        if (old) {
            const day = old.at.slice(0, 10);
            result.served[id] = { ...old.served, cachedAt: day };
            entries[id] = old;
            say(L(`档案 ${id} 的版本这次没取到（${why}），沿用 ${day} 的缓存：当前为 ${servedText(old.served)}。`, `The version of profile ${id} could not be fetched this time (${why}); keeping the cache of ${day}: currently ${servedText(old.served, language)}.`));
        }
        else {
            result.unverified[id] = why;
            sayA(L(`档案 ${id} 的版本未核实（${why}），也没有本地缓存；按原有的版本守卫处理。`, `The version of profile ${id} is unverified (${why}) and there is no local cache; the ordinary version guard applies.`));
        }
    }
    const bases = families();
    const fresh = releaseDates(data, bases);
    const old = keep(cache?.dates ?? {}, bases);
    result.dates = Object.fromEntries(bases.filter(b => old[b] || fresh[b]).map(b => [b, { ...old[b], ...fresh[b] }]));
    // Failed answers are never stored: with nothing resolved now, the file is left exactly as it was.
    if (resolved > 0) {
        await writeVersionCache(options.cacheFile, { savedAt: new Date(now).toISOString(), entries, dates: result.dates })
            .catch((error) => sayA(L(`上游版本缓存写入失败：${String(error?.message ?? error)}`, `Writing the upstream version cache failed: ${String(error?.message ?? error)}`)));
    }
    return result;
}
