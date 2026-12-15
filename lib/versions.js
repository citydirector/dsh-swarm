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
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { baseKey, servedLabel, servedText, tokenDate, versionBase } from "./leaderboard/calibrate.js";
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
export function parseModelsDev(json) {
    if (!plain(json))
        throw new Error('返回结构不符合预期（不是对象）');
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
        throw new Error('返回结构不符合预期（没有模型条目）');
    return { releases: dedupe(out), entries };
}
/**
 * OpenRouter: { data: [{ id, canonical_slug, created }] }. The date is the 8 digits that end
 * canonical_slug (else the `created` day). Variants (`id:batch`) share the slug of the plain id and
 * count as the same release; ids starting with `~` are floating aliases, not releases.
 */
export function parseOpenRouter(json) {
    const data = plain(json) ? json.data : undefined;
    if (!Array.isArray(data))
        throw new Error('返回结构不符合预期（没有 data 数组）');
    const out = [];
    for (const item of data) {
        if (!plain(item) || typeof item.id !== 'string')
            continue;
        if (item.id.startsWith('~'))
            continue;
        const slug = typeof item.canonical_slug === 'string' ? /(\d{8})(?::[^/:]*)?$/.exec(item.canonical_slug)?.[1] : undefined;
        const created = typeof item.created === 'number' && Number.isFinite(item.created) && item.created > 0 ? new Date(item.created * 1000).toISOString().slice(0, 10) : undefined;
        const date = tokenDate(slug) ?? created;
        if (!date)
            continue;
        out.push(release(item.id.replace(/:[^/:]*$/, ''), date, 'openrouter', item.id));
    }
    return dedupe(out);
}
/** Hugging Face: [{ id: 'author/Repo-Name-1214', createdAt }]. */
export function parseHuggingFace(json) {
    if (!Array.isArray(json))
        throw new Error('返回结构不符合预期（不是数组）');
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
    for (const r of list)
        if (!best || r.date > best.date)
            best = r;
    return best;
}
/** models.dev states what the API name is: read its entry and place it among the known releases. */
function stated(watch, family, source, known) {
    const key = text(watch.modelsDev);
    const entry = source.entries?.get(key);
    if (!entry)
        return `没有 ${key} 这一条`;
    const title = sourceTitle(source.id);
    const shown = entry.name.replace(/[()（）]/g, ' ').trim();
    const named = versionBase(shown).version;
    const token = named ?? versionBase(key).version;
    if (token !== undefined) {
        const listed = known.find(r => r.base === family && r.version === token);
        // A name that carries a version but belongs to no release of the family: the API name moved elsewhere.
        const base = listed || named === undefined || baseKey(shown) === family ? family : baseKey(shown);
        const date = entry.date ?? listed?.date ?? tokenDate(token);
        return { served: { base, version: token, ...date ? { date } : {}, source: title, inferred: false }, ...base !== family ? { outside: entry.name } : {} };
    }
    if (!entry.date)
        return `${key} 既没有版本标记也没有发布日期`;
    const sameDay = known.filter(r => r.base === family && r.date === entry.date);
    const pick = sameDay.find(r => r.version !== undefined) ?? sameDay[0];
    if (!pick)
        return `${key} 的发布日期 ${entry.date} 对不上 ${watch.family} 的任何已知发布`;
    return { served: { base: family, ...pick.version !== undefined ? { version: pick.version } : {}, date: entry.date, source: title, inferred: false } };
}
/**
 * The release a watched profile's API name serves now. Sources are tried in the given order: models.dev
 * states it (inferred = false); OpenRouter and Hugging Face only list releases, so the newest of the
 * family is taken (inferred = true). A source that is unavailable or lacks the profile is recorded in
 * `failures` and the next one is tried; with none left there is no `served`.
 */
export function resolveServed(watch, sources) {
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
            const r = stated(watch, family, s, known);
            if (typeof r === 'string') {
                failures.push({ source: s.id, reason: r, unavailable: false });
                continue;
            }
            served = r.served;
            if (r.outside)
                notes.push(`${sourceTitle(s.id)} 显示 ${text(watch.modelsDev)} 现在是 ${r.outside}，不属于 watch 里写的 ${watch.family}；请核对并更新 leaderboards.versions.watch。`);
        }
        else {
            const down = query ? s.failed?.[hfKey(query)] : undefined;
            if (down) {
                failures.push({ source: s.id, reason: down, unavailable: true });
                continue;
            }
            const latest = newest(s.releases.filter(r => r.base === family));
            if (!latest) {
                failures.push({ source: s.id, reason: `没有 ${watch.family} 的发布记录`, unavailable: false });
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
            notes.push(`${answer.source} 给出的当前版本是 ${servedLabel(answer)}，${sourceTitle(s.id)} 上同型号最新发布是 ${servedLabel(latest)}；${answer.source} 可能还没更新。`);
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
        throw new Error('返回内容不是合法的 JSON');
    }
}
function reasonOf(error) {
    const e = error;
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError')
        return '请求超时';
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
                const catalog = parseModelsDev(await getJson(ctx, MODELS_DEV_URL));
                return { id, ok: true, releases: catalog.releases, entries: catalog.entries };
            }
            if (id === 'openrouter')
                return { id, ok: true, releases: parseOpenRouter(await getJson(ctx, OPENROUTER_MODELS_URL)) };
            if (id !== 'huggingface')
                return { id, ok: false, reason: '未知的来源' };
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
                    releases.push(...parseHuggingFace(await getJson(ctx, huggingFaceUrl(q))));
                }
                catch (error) {
                    failed[key] = reasonOf(error);
                }
            }));
            return { id, ok: true, releases: dedupe(releases), ...Object.keys(failed).length ? { failed } : {} };
        }
        catch (error) {
            return { id, ok: false, reason: reasonOf(error) };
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
            if (typeof e.served.base !== 'string' || typeof e.served.source !== 'string' || typeof e.served.inferred !== 'boolean')
                continue;
            entries[id] = e;
        }
        return { savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : '', entries, dates: plain(raw.dates) ? raw.dates : {} };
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
    await writeFile(tmp, `${JSON.stringify(cache, null, 1)}\n`, 'utf8');
    await rename(tmp, path);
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
    const result = { served: {}, dates: {}, unverified: {}, notices: [], info: [], fetched: false };
    const seen = new Set();
    const say = (message) => { if (!seen.has(message)) {
        seen.add(message);
        result.notices.push(message);
    } };
    const ids = [];
    for (const [id, watch] of Object.entries(options.watch ?? {})) {
        if (text(watch?.family))
            ids.push(id);
        else
            say(`leaderboards.versions.watch.${id} 没有写 family，已忽略。`);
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
                result.info.push(`上游版本：档案 ${id} 当前为 ${servedText(e.served)}，取自 ${e.at.slice(0, 10)} 的缓存。`);
            }
            else {
                result.unverified[id] = '没有本地缓存';
                say(`档案 ${id} 的版本未核实（没有本地缓存，用 /swarm-scores refresh 拉取），按原有的版本守卫处理。`);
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
        const r = resolveServed(watch, data);
        if (r.served) {
            const tail = `已改用 ${r.served.source} 的版本数据${r.served.inferred ? '；当前版本按最新发布推断，未直接核实' : ''}。`;
            for (const f of r.failures)
                say(f.unavailable ? `${sourceTitle(f.source)} 不可用（${f.reason}），${tail}` : `档案 ${id}：${sourceTitle(f.source)} ${f.reason}，${tail}`);
            for (const n of r.notes)
                say(`档案 ${id}：${n}`);
            result.served[id] = r.served;
            entries[id] = { spec: specKey(watch), served: r.served, at: new Date(now).toISOString() };
            resolved++;
            continue;
        }
        const why = r.failures.map(f => `${sourceTitle(f.source)}：${f.reason}`).join('；') || '没有可用的来源';
        const old = cached(id);
        if (old) {
            const day = old.at.slice(0, 10);
            result.served[id] = { ...old.served, cachedAt: day };
            entries[id] = old;
            say(`档案 ${id} 的版本这次没取到（${why}），沿用 ${day} 的缓存：当前为 ${servedText(old.served)}。`);
        }
        else {
            result.unverified[id] = why;
            say(`档案 ${id} 的版本未核实（${why}），也没有本地缓存；按原有的版本守卫处理。`);
        }
    }
    const bases = families();
    const fresh = releaseDates(data, bases);
    const old = keep(cache?.dates ?? {}, bases);
    result.dates = Object.fromEntries(bases.filter(b => old[b] || fresh[b]).map(b => [b, { ...old[b], ...fresh[b] }]));
    // Failed answers are never stored: with nothing resolved now, the file is left exactly as it was.
    if (resolved > 0) {
        await writeVersionCache(options.cacheFile, { savedAt: new Date(now).toISOString(), entries, dates: result.dates })
            .catch((error) => say(`上游版本缓存写入失败：${String(error?.message ?? error)}`));
    }
    return result;
}
