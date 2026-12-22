import { TIERS } from "./types.js";
/** Profile id a route gets when a profile is generated from it (also the page's default for a new profile). */
export function profileIdOf(route) {
    return route.model.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').slice(0, 40) || 'model';
}
/** Exact Host routes of the settings page (below the Host's authenticated `/api` channel). */
export const SETTINGS_ROUTE = '/api/dsh-swarm/settings';
export const SETTINGS_SAVE_ROUTE = '/api/dsh-swarm/settings/save';
// ── sources ─────────────────────────────────────────────────────────────────
/** Score boards a strength can come from; each is its own source on the page. Order as LEADERBOARD_ORDER. */
export const BOARD_SOURCES = ['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass'];
const isBoardSource = (s) => BOARD_SOURCES.includes(s ?? '');
export const SOURCE_LABELS = {
    'user': ['手写', 'Hand-written'],
    'user-global': ['手写（全局 usage.cacheHitRatio）', 'Hand-written (global usage.cacheHitRatio)'],
    'litellm': ['LiteLLM 价格', 'LiteLLM prices'],
    'modelsdev': ['models.dev 价格', 'models.dev prices'],
    'epoch': ['Epoch', 'Epoch'],
    'terminalbench': ['Terminal-Bench', 'Terminal-Bench'],
    'arcprize': ['ARC Prize', 'ARC Prize'],
    'lechmazur': ['lechmazur 写作', 'lechmazur Writing'],
    'opencompass': ['OpenCompass 司南', 'OpenCompass'],
    'leaderboard': ['榜单', 'Leaderboard'],
    'catalog': ['宿主目录', 'Host catalog'],
    'whitelist': ['宿主白名单', 'Host whitelist'],
    'measured-session': ['实测（本会话用量）', 'Measured (this session)'],
    'measured-global': ['实测（全局用量）', 'Measured (global usage)'],
    'derived': ['推导', 'Derived'],
    'default': ['默认值', 'Default'],
};
/**
 * Source of a profile field. A key written in the config is `user` whatever else is known. Normalization
 * also records `user` for a tier or cost it computed from a hand-written price; that value is not in the
 * config, so it is `derived` here and the page offers to write it.
 */
export function fieldSource(input) {
    if (input.written)
        return 'user';
    switch (input.provenance) {
        case 'user': return 'derived';
        case 'derived': return 'derived';
        case 'catalog': return 'catalog';
        case 'online': return input.origin === 'modelsdev' ? 'modelsdev' : 'litellm';
        case 'leaderboard': return isBoardSource(input.origin) ? input.origin : 'leaderboard';
        default: return 'default';
    }
}
/** Source of a cache hit ratio (see `chooseHitRatio`). */
export function hitSource(source) {
    switch (source) {
        case 'user-profile': return 'user';
        case 'user-global': return 'user-global';
        case 'session': return 'measured-session';
        case 'global': return 'measured-global';
        default: return 'default';
    }
}
/** A cache hit ratio as the page shows it: percent with one decimal (the stored value stays 0–1). */
export function formatPercent(ratio) {
    return `${(ratio * 100).toFixed(1)}%`;
}
export const PRICE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite'];
/** Entries the page data carries at most (newest ones). */
export const LOG_LIMIT = 200;
/** The badge beside the log heading counts warnings this recent. */
export const LOG_RECENT_MS = 24 * 60 * 60 * 1000;
export function fieldKind(key) {
    if (key === 'tier')
        return 'tier';
    if (key === 'cost' || key.startsWith('price.'))
        return 'number';
    if (key === 'cacheHitRatio')
        return 'ratio';
    if (key === 'maxConcurrent')
        return 'natural';
    if (key.startsWith('strengths.'))
        return 'score';
    if (key === 'efforts')
        return 'list';
    if (key === 'enabled')
        return 'boolean';
    if (key === 'route')
        return 'route';
    if (key === 'watch.family' || key === 'watch.modelsDev')
        return 'text';
    return undefined;
}
/** Draft text of a value. Routes are chosen from a list and have no text form. */
export function formatField(kind, value) {
    if (value === undefined || value === null)
        return '';
    if (kind === 'list')
        return Array.isArray(value) ? value.join(', ') : '';
    if (kind === 'boolean')
        return value === true ? 'true' : 'false';
    if (kind === 'route')
        return '';
    return typeof value === 'number' || typeof value === 'string' ? String(value) : '';
}
/**
 * Parse draft text. `clear` = empty (the key is not written); `undefined` = not acceptable, which blocks
 * a save. The bounds mirror the profile schema in config.ts, which the Host checks again on save.
 */
export function parseField(kind, text) {
    const t = text.trim();
    if (kind === 'boolean')
        return t === 'true' ? { value: true } : t === 'false' ? { value: false } : undefined;
    if (kind === 'route')
        return undefined;
    if (t === '')
        return 'clear';
    if (kind === 'tier')
        return TIERS.includes(t) ? { value: t } : undefined;
    if (kind === 'text')
        return { value: t };
    if (kind === 'list') {
        const items = [...new Set(t.split(/[\s,，、\/]+/).filter(s => s.length > 0))];
        return items.length > 0 ? { value: items } : 'clear';
    }
    const n = Number(t);
    if (!Number.isFinite(n) || n < 0)
        return undefined;
    if (kind === 'ratio' && n > 1)
        return undefined;
    if (kind === 'score' && n > 5)
        return undefined;
    if (kind === 'natural' && !Number.isInteger(n))
        return undefined;
    return { value: n };
}
/**
 * A refusal of the settings page's edits. `code` and `params` let the page word the reason in its own
 * language; `message` stays the Chinese text for hosts and logs that only show a string.
 */
export class ProfileOpError extends Error {
    code;
    params;
    constructor(code, params, message) {
        super(message);
        this.code = code;
        this.params = params;
        this.name = 'ProfileOpError';
    }
}
export const WATCH_PATH = ['leaderboards', 'versions', 'watch'];
/** Profile keys the page may write. Everything else in a profile stays in the config file. */
export const PROFILE_KEYS = ['route', 'tier', 'cost', 'price', 'strengths', 'cacheHitRatio', 'efforts', 'maxConcurrent', 'enabled'];
export const WATCH_KEYS = ['modelsDev', 'family'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** Ops arrive as JSON from the browser: check the shape before trusting the type. */
function checkOp(item) {
    if (!isObject(item) || (item.op !== 'set' && item.op !== 'unset') || !Array.isArray(item.path) || item.path.some(k => typeof k !== 'string'))
        throw new ProfileOpError('bad-op', {}, '无效的修改项。');
    return item;
}
/** A path segment must be an own-property name: the prototype chain is never written through. */
function segment(key) {
    if (key === '' || key === '__proto__' || key === 'constructor' || key === 'prototype')
        throw new ProfileOpError('bad-key', { key: JSON.stringify(key) }, `无效的配置键：${JSON.stringify(key)}。`);
    return key;
}
function setIn(node, path, value) {
    const head = path[0];
    if (head === undefined)
        return value;
    const key = segment(head);
    const out = isObject(node) ? { ...node } : {};
    out[key] = setIn(Object.hasOwn(out, key) ? out[key] : undefined, path.slice(1), value);
    return out;
}
/** Remove a leaf and every parent the removal leaves empty. `undefined` = the node itself is gone. */
function unsetIn(node, path) {
    const head = path[0];
    if (head === undefined)
        return undefined;
    const key = segment(head);
    if (!isObject(node) || !Object.hasOwn(node, key))
        return node;
    const out = { ...node };
    const child = unsetIn(out[key], path.slice(1));
    if (child === undefined)
        delete out[key];
    else
        out[key] = child;
    return Object.keys(out).length === 0 ? undefined : out;
}
function editProfile(config, rest, op) {
    const id = rest[0];
    if (id === undefined)
        throw new ProfileOpError('replace-profiles', {}, '不能整体替换 profiles。');
    const raw = config.profiles;
    let list = [];
    if (Array.isArray(raw))
        list = raw;
    else if (raw !== undefined)
        throw new ProfileOpError('profiles-not-list', {}, '配置里的 profiles 不是列表（可能是表达式），请直接在配置文件里改。');
    const index = list.findIndex(p => isObject(p) && p.id === id);
    const leaf = rest.slice(1);
    if (leaf.length === 0) {
        if (op.op === 'unset') {
            if (index < 0)
                throw new ProfileOpError('profile-missing', { id }, `档案 ${id} 不在配置里。`);
            // The version-watch entry is keyed by the profile id and means nothing without the profile.
            const out = unsetIn({ ...config, profiles: list.filter((_, i) => i !== index) }, [...WATCH_PATH, id]);
            return isObject(out) ? out : {};
        }
        if (index >= 0)
            throw new ProfileOpError('profile-exists', { id }, `档案 ${id} 已在配置里，不能整体覆盖。`);
        const value = op.value;
        const route = isObject(value) ? value.route : undefined;
        if (!isObject(value) || value.id !== id || !isObject(route) || typeof route.provider !== 'string' || route.provider === '' || typeof route.model !== 'string' || route.model === '') {
            throw new ProfileOpError('new-profile-needs-route', { id }, `新档案 ${id} 需要 id 和 route（provider、model）。`);
        }
        const extra = Object.keys(value).find(k => k !== 'id' && !PROFILE_KEYS.includes(k));
        if (extra !== undefined)
            throw new ProfileOpError('profile-extra-key', { key: extra }, `设置页不写档案的 ${extra}。`);
        return { ...config, profiles: [...list, value] };
    }
    if (index < 0)
        throw new ProfileOpError('profile-missing', { id }, `档案 ${id} 不在配置里。`);
    const key = leaf[0];
    if (!PROFILE_KEYS.includes(key))
        throw key === 'id' ? new ProfileOpError('profile-id-locked', {}, '档案 id 不能在设置页改。') : new ProfileOpError('profile-key-forbidden', { key }, `设置页不改档案的 ${key}。`);
    if (op.op === 'unset' && key === 'route')
        throw new ProfileOpError('route-required', {}, 'route 是必填项，不能清除。');
    const profiles = [...list];
    profiles[index] = op.op === 'set' ? setIn(list[index], leaf, op.value) : unsetIn(list[index], leaf);
    return { ...config, profiles };
}
function editWatch(config, path, op) {
    const leaf = path.slice(WATCH_PATH.length + 1);
    if (leaf.length > 1 || (leaf[0] !== undefined && !WATCH_KEYS.includes(leaf[0])))
        throw new ProfileOpError('watch-keys', { keys: WATCH_KEYS.join(',') }, `版本监测在设置页只改 ${WATCH_KEYS.join('、')}。`);
    if (op.op === 'unset') {
        const out = unsetIn(config, path);
        return isObject(out) ? out : {};
    }
    if (leaf.length === 0) {
        const value = op.value;
        if (!isObject(value) || typeof value.family !== 'string' || value.family.trim() === '')
            throw new ProfileOpError('watch-needs-family', {}, '版本监测需要 family（型号基名）。');
        if (Object.keys(value).some(k => !WATCH_KEYS.includes(k)) || (value.modelsDev !== undefined && typeof value.modelsDev !== 'string'))
            throw new ProfileOpError('watch-keys-write', { keys: WATCH_KEYS.join(',') }, `版本监测在设置页只写 ${WATCH_KEYS.join('、')}。`);
        let node = config;
        for (const k of path)
            node = isObject(node) && Object.hasOwn(node, k) ? node[k] : undefined;
        if (node !== undefined)
            throw new ProfileOpError('watch-exists', { id: path[WATCH_PATH.length] }, `档案 ${path[WATCH_PATH.length]} 已有版本监测设置，不能整体覆盖。`);
    }
    else if (typeof op.value !== 'string' || op.value.trim() === '') {
        throw new ProfileOpError('watch-value-text', { key: leaf[0] }, `版本监测的 ${leaf[0]} 要填非空文字。`);
    }
    return setIn(config, path, op.value);
}
/**
 * Apply the page's edits to the row's raw config and return the next raw config. Only the addressed keys
 * change: nothing is resolved against the schema, so defaults and values filled by price sources or boards
 * are never copied in. Throws a ProfileOpError (message in Chinese, plus a code and params for the page) on any path outside the profile
 * keys and the version watch; value ranges are left to the Host, which validates the result against Config.
 */
export function applyProfileOps(config, ops) {
    let next = { ...config };
    for (const item of ops) {
        const op = checkOp(item);
        const path = op.path;
        if (path[0] === 'profiles')
            next = editProfile(next, path.slice(1), op);
        else if (path.length > WATCH_PATH.length && WATCH_PATH.every((k, i) => path[i] === k))
            next = editWatch(next, path, op);
        else
            throw new ProfileOpError('bad-path', { allowed: WATCH_PATH.join('.'), path: path.join('.') }, `档案设置只改 profiles 和 ${WATCH_PATH.join('.')}，不改 ${path.join('.') || '（空路径）'}。`);
    }
    return next;
}
