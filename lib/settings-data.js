/**
 * Host side of the settings page's profile cards and file list: the data the page reads and the one write
 * it makes. Reads never change routing state. The write goes through the Host config editor, which keeps
 * the rest of the profile patch, validates the result against Config and reloads the plugin.
 */
import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { KNOWN_STRENGTHS } from "./types.js";
import { hitRatio } from "./usage.js";
import { priceOf, scheduleFromInput } from "./pricing.js";
import { followAllowlist, withCacheHit } from "./profiles.js";
import { Ledger } from "./state.js";
import { BOARD_SOURCES, PRICE_KEYS, ProfileOpError, applyProfileOps, fieldSource, hitSource } from "./profile-fields.js";
import { DEFAULT_LOG_FILE, DEFAULT_LOG_MAX_BYTES, logView } from "./plugin-log.js";
/** How long a read waits for a profile load in progress before answering with the first view. */
export const SETTINGS_WAIT_MS = 3000;
/** Upper bound on the edits of one save (a page has a few dozen controls per profile). */
export const MAX_OPS = 500;
/** Session directories listed for a relative `ledger.file`. */
export const MAX_LEDGER_ROWS = 5;
/** `$DSH_HOME/…` and `~/…` expanded, then absolute the way the readers open it (relative to the process directory). */
export function realPath(configured) {
    return resolve(Ledger.expand(configured));
}
/** The files the plugin reads and writes, with their real paths and whether they exist now. */
export function fileRows(config, env = {}) {
    const exists = env.exists ?? existsSync;
    const at = (id, configured) => {
        if (configured === undefined)
            return { id, configured: '', note: 'unknown' };
        if (configured === '')
            return { id, configured, note: 'memory' };
        const path = realPath(configured);
        return { id, configured, path, exists: exists(path) };
    };
    const rows = [at('home', '$DSH_HOME'), at('patch', env.patch || undefined)];
    // Same fallback as the usage store: a config without a `usage` section still writes the default file.
    rows.push(at('usage', config.usage?.file ?? '$DSH_HOME/.dsh-swarm/usage.json'));
    const ledger = config.ledger?.file ?? '';
    if (ledger === '' || isAbsolute(Ledger.expand(ledger)))
        rows.push(at('ledger', ledger));
    else {
        // A relative ledger lives under each tree root's working directory, so there is one file per session directory.
        const cwds = [...new Set(env.cwds ?? [])].slice(0, MAX_LEDGER_ROWS);
        if (cwds.length === 0)
            rows.push({ id: 'ledger', configured: ledger, note: 'relative' });
        for (const cwd of cwds) {
            const path = Ledger.resolvePath(ledger, cwd);
            rows.push({ id: 'ledger', configured: ledger, path, exists: exists(path) });
        }
    }
    // Same fallback as the log writer. An empty path switches the file off: nothing is kept in memory either.
    const log = config.log?.file ?? DEFAULT_LOG_FILE;
    rows.push(log === '' ? { id: 'log', configured: '', note: 'off' } : at('log', log));
    rows.push(at('litellm', config.prices?.litellm?.cacheFile), at('modelsdev', config.prices?.identity?.cacheFile), ...BOARD_SOURCES.map(id => at(id, config.leaderboards?.[id]?.cacheFile)), at('versions', config.leaderboards?.versions?.cacheFile));
    return rows;
}
// ── profiles ────────────────────────────────────────────────────────────────
const windowText = (w) => `${w.from}–${w.to} ${w.timezone ?? 'UTC'}${w.days?.length ? ` · ${w.days.join(',')}` : ''}${w.dayTimezone ? ` (${w.dayTimezone})` : ''}`;
/**
 * A schedule in the shape a hand-written `price:` takes, so adopting an online price keeps its periods.
 * Undefined when a window names a separate weekday zone, which that shape cannot express.
 */
export function priceInputOf(schedule) {
    if (schedule.periods.some(p => p.windows.some(w => w.dayTimezone !== undefined)))
        return undefined;
    if (schedule.periods.length === 0)
        return { ...schedule.base };
    return {
        ...schedule.base,
        label: schedule.baseLabel,
        periods: schedule.periods.map(p => ({
            label: p.label,
            ...p.price,
            windows: p.windows.map(w => ({ from: w.from, to: w.to, ...w.days?.length ? { days: [...w.days] } : {}, ...w.timezone ? { timezone: w.timezone } : {} })),
        })),
    };
}
function state(value, source, written, extra = {}) {
    return {
        ...value !== undefined ? { value } : {},
        source, written,
        ...extra.detail ? { detail: extra.detail } : {},
        ...extra.calls !== undefined ? { calls: extra.calls } : {},
    };
}
/** The schedule of a hand-written price; undefined when its periods are invalid (the loader then falls back to the flat price). */
function scheduleOfPrice(price) {
    try {
        return scheduleFromInput(price);
    }
    catch {
        return undefined;
    }
}
/**
 * Cost as routing sees it (`withCacheHit`, the function `profilesFor` uses with the same hit choice), only
 * when folding changes it. The tier is the list-price tier either way.
 */
function effectiveOf(loaded, hit, src) {
    if (!loaded || !src.effort)
        return undefined;
    const folded = withCacheHit(loaded, hit, src.effort);
    if (folded === loaded || folded.cost === loaded.cost)
        return undefined;
    return { cost: folded.cost, hitRatio: folded.cacheHit?.ratio ?? hit.ratio, hitSource: hitSource(hit.source) };
}
/** Why the hit ratio is the default although the profile has recorded usage (see `chooseHitRatio`): too few calls, or no input-side tokens. */
function unmeasuredOf(id, hit, src) {
    if (hit.source !== 'default')
        return undefined;
    const totals = src.measured?.(id);
    if (!totals || totals.calls <= 0)
        return undefined;
    const min = Math.max(1, src.config.usage?.minCalls ?? 20);
    if (totals.calls < min)
        return { reason: 'min-calls', calls: totals.calls, min };
    return hitRatio(totals) === undefined ? { reason: 'no-input', calls: totals.calls, min } : undefined;
}
/**
 * One card: the config entry (`input`, absent for a profile generated from the Host whitelist) joined with
 * the loaded profile (`loaded`, absent while the entry is disabled). At least one of the two is given.
 */
export function profileRow(id, input, loaded, src) {
    const configured = input !== undefined;
    const origins = src.boardOrigins[id] ?? {};
    /** A field filled by normalization or an external source; `originKey` names the record that explains it. */
    const auto = (key, value, written, originKey = key) => {
        if (value === undefined && !written)
            return state(undefined, 'default', false);
        const origin = origins[originKey];
        const source = fieldSource({ written, provenance: loaded?.provenance[key], origin: origin?.source });
        const external = source === 'litellm' || source === 'modelsdev' || BOARD_SOURCES.includes(source);
        return state(value, source, written, { detail: external ? origin?.model : undefined });
    };
    const plain = (value, written) => state(value, written ? 'user' : 'default', written);
    const route = input?.route ?? loaded?.route;
    const fields = {};
    fields.route = state(route ? { provider: route.provider, model: route.model } : undefined, configured ? 'user' : 'whitelist', configured);
    fields.enabled = plain(input?.enabled !== false, input?.enabled !== undefined);
    // Tier and cost follow the price when they are not written, so the price's source record explains them.
    fields.tier = auto('tier', loaded?.tier ?? input?.tier, input?.tier !== undefined, 'price');
    fields.cost = auto('cost', loaded?.cost ?? input?.cost, input?.cost !== undefined, 'price');
    // The editable price is the one outside every period; `now` reports the period in effect.
    const base = loaded?.schedule?.base ?? loaded?.price ?? (input?.price ? priceOf(input.price) : undefined);
    for (const k of PRICE_KEYS)
        fields[`price.${k}`] = auto('price', base?.[k], input?.price?.[k] !== undefined);
    const strengths = loaded?.strengths ?? input?.strengths ?? {};
    for (const [k, v] of Object.entries(strengths))
        fields[`strengths.${k}`] = auto(`strengths.${k}`, v, input?.strengths?.[k] !== undefined);
    const hit = src.globalHit({ id, cacheHitRatio: input?.cacheHitRatio });
    const unmeasured = unmeasuredOf(id, hit, src);
    fields.cacheHitRatio = { ...state(hit.ratio, hitSource(hit.source), typeof input?.cacheHitRatio === 'number', { calls: hit.calls }), ...unmeasured ? { unmeasured } : {} };
    if (input?.efforts?.length)
        fields.efforts = state([...input.efforts], 'user', true);
    else if (loaded?.efforts) {
        const fromCatalog = loaded.provenance.efforts === 'catalog';
        const pinned = !fromCatalog && loaded.pinnedEffort !== undefined;
        fields.efforts = state([...loaded.efforts], fromCatalog ? 'catalog' : pinned ? 'derived' : 'default', false, { detail: pinned ? 'route.reasoningEffort' : undefined });
    }
    else
        fields.efforts = state(undefined, 'default', false);
    fields.maxConcurrent = plain(input?.maxConcurrent, input?.maxConcurrent !== undefined);
    // A disabled entry is not loaded: read its hand-written periods from the config so the card still lists them.
    const schedule = loaded?.schedule ?? (loaded || !input?.price ? undefined : scheduleOfPrice(input.price));
    const periods = (schedule?.periods ?? []).map(p => ({ label: p.label, ...p.price, windows: p.windows.map(windowText) }));
    const priceInput = schedule ? priceInputOf(schedule) : loaded?.price ? { ...loaded.price } : undefined;
    const now = loaded?.priceNow;
    const watch = src.config.leaderboards?.versions?.watch?.[id];
    const effective = effectiveOf(loaded, hit, src);
    return {
        id,
        label: loaded?.label ?? input?.label ?? id,
        configured,
        fields,
        periods,
        ...schedule ? { baseLabel: schedule.baseLabel } : {},
        ...now && periods.length > 0 ? { now: { label: now.label, input: now.price.input, output: now.price.output } } : {},
        ...priceInput ? { priceInput } : {},
        ...schedule && !priceInput ? { priceBlocked: true } : {},
        ...effective ? { effective } : {},
        ...watch ? { watch: { ...watch.modelsDev ? { modelsDev: watch.modelsDev } : {}, ...watch.family ? { family: watch.family } : {} } } : {},
    };
}
/**
 * One card per config entry (disabled ones included, duplicates of an id dropped), or per generated profile when the
 * config has none. `routes` is the Host allowlist when it is a route list: an entry outside it is offline and its card
 * goes last. While profiles follow the allowlist, the routes it lists without an entry get a generated card after the
 * entries, as the load generates them.
 */
export function profileRows(src, routes) {
    const inputs = src.config.profiles ?? [];
    const loaded = new Map(src.profiles.map(p => [p.id, p]));
    const follow = Boolean(src.config.followHost) && routes !== undefined;
    const merged = follow ? followAllowlist(inputs, routes) : undefined;
    if (inputs.length === 0 && !follow)
        return src.profiles.map(p => profileRow(p.id, undefined, p, src));
    const listed = (r) => routes === undefined || routes.some(a => a.provider === r.provider && a.model === r.model);
    const duplicates = new Set(merged?.duplicates.map(d => d.id));
    const seen = new Set();
    const rows = [];
    const offline = [];
    for (const input of inputs) {
        if (seen.has(input.id))
            continue;
        seen.add(input.id);
        const row = profileRow(input.id, input, loaded.get(input.id), src);
        if (!listed(input.route))
            offline.push({ ...row, offline: true });
        else
            rows.push(duplicates.has(input.id) ? { ...row, duplicate: true } : row);
    }
    for (const id of merged?.generated ?? []) {
        const p = loaded.get(id);
        if (p)
            rows.push(profileRow(id, undefined, p, src));
    }
    return [...rows, ...offline];
}
export function settingsData(src, env = {}) {
    const routes = src.allowedRoutes();
    // An explicit view, not a spread of `src`: the source is a class instance whose methods need their `this`.
    const view = {
        config: src.config, profiles: src.profiles, boardOrigins: src.boardOrigins, globalHit: p => src.globalHit(p), ...src.effort ? { effort: src.effort } : {}, measured: env.measured,
    };
    return {
        v: 1,
        followHost: Boolean(src.config.followHost),
        profiles: profileRows(view, routes),
        ...src.routeNotices?.length ? { routeNotices: [...src.routeNotices] } : {},
        routes: routes ? routes.map(r => ({ provider: r.provider, model: r.model })) : null,
        files: fileRows(src.config, { ...env, cwds: src.ledgerCwds() }),
        log: logView(src.config.log?.file ?? DEFAULT_LOG_FILE, src.config.log?.maxBytes ?? DEFAULT_LOG_MAX_BYTES, env.now ? { now: env.now() } : {}),
        strengthKeys: [...KNOWN_STRENGTHS],
    };
}
/**
 * One save: every edit is applied to the row's raw config inside a single `configEditor.edit`, so the patch
 * changes only at the addressed keys and either all edits land or none. A refusal (unknown path, a value
 * the Config schema rejects, a higher layer overriding the row) is returned with the Host's own message.
 */
export async function saveProfileOps(editor, entry, ops) {
    if (!editor || typeof editor.edit !== 'function' || entry === undefined || entry === null) {
        return { ok: false, error: '这个 profile 不能保存配置：宿主没有提供 configEditor，或 dsh-swarm 不是 profile 里的条目。', code: 'no-editor', params: {} };
    }
    if (!Array.isArray(ops) || ops.length === 0)
        return { ok: false, error: '没有可保存的修改。', code: 'no-ops', params: {} };
    if (ops.length > MAX_OPS)
        return { ok: false, error: `一次保存最多 ${MAX_OPS} 项修改。`, code: 'too-many-ops', params: { max: MAX_OPS } };
    try {
        await editor.edit(entry, current => applyProfileOps(current, ops));
        return { ok: true };
    }
    catch (error) {
        const message = String(error?.message ?? error);
        return error instanceof ProfileOpError ? { ok: false, error: message, code: error.code, params: error.params } : { ok: false, error: message };
    }
}
