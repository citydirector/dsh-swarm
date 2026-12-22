/**
 * Host runtime of dsh-swarm. Mounted once at Host level, it reaches agents of
 * every preset (Skadi included) because Host-level prompt sections, contexts,
 * tools and tool policy are inherited by preset and agent scopes:
 * - a policy section (root vs child text chosen per assembling agent),
 * - a depth/occupancy runtime context,
 * - the `swarm_delegate` tool (native subagent runtime, subagent tree UI),
 * - an optional `swarm_merge` tool,
 * - a `tools/pre-execute` guard over native `subagent` calls,
 * - lifecycle listeners for tier accounting, queue draining and fallback,
 * - the session panel snapshot (`status()`), published by `StatusPublisher`.
 * Only `import type` from DSH packages, except one lazy import of the Host's
 * own `@deepseek-ai/dsh-session-store` (a peer) in panel.ts for plugin records;
 * if that fails only the panel is off.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { effectivePolicy, effectiveTaskTypes } from "./config.js";
import { tierIndex } from "./types.js";
import { allowlistInvalidText, allowlistKey, allowlistNotices, allowlistText, autofillFromCatalog, coverageWarnings, defaultTierWarnings, deriveEffortCosts, duplicateRouteText, followAllowlist, followGeneratedText, noFollowText, normalizeProfiles, offlineText, profilesFromRoutes, routeKey, userWrittenCost, withCacheHit } from "./profiles.js";
import { composeName } from "./naming.js";
import { select } from "./select.js";
import { accountingTier, canonicalRank, depthCeiling, factorFor, offeredEfforts, rankOf } from "./effort.js";
import { ensureRunDir, HealthBook, isProviderFailure, Ledger, LoadTracker } from "./state.js";
import { readReport, reportFileName, reportNotice, reportPromptSuffix } from "./report-file.js";
import { DEFAULT_LOG_FILE, DEFAULT_LOG_MAX_BYTES, PluginLog } from "./plugin-log.js";
import { childPolicy, depthContext, rootPolicy } from "./prompt.js";
import { tr } from "./i18n.js";
import { createWorktree, mergeSerial, removeWorktree } from "./isolation.js";
import { ADAPTERS, baseKey, calibrateInOrder, loadSnapshot, versionBase } from "./leaderboard/calibrate.js";
import { EPOCH_MAPPING, mappingOption } from "./leaderboard/epoch.js";
import { TB_MAPPING } from "./leaderboard/terminal-bench.js";
import { ARC_MAPPING } from "./leaderboard/arc-prize.js";
import { LM_MAPPING } from "./leaderboard/lechmazur.js";
import { OC_MAPPING } from "./leaderboard/opencompass.js";
import { loadVersions } from "./versions.js";
import { applyClock, applyIdentityPrices, applyOnlinePrices, liteLlmAdapter, nextChange, previewAt } from "./pricing.js";
import { identifier, modelsDevAdapter, servedOf } from "./identity.js";
import { STATUS_VERSION, compact } from "./status.js";
import { StatusPublisher } from "./panel.js";
import { UsageBook, UsageStore, chooseHitRatio, hitRatio, priceRoutes, emptyTotals, addTotals } from "./usage.js";
import { RESULT_SCHEMA, structuredPromptSuffix } from "./structured.js";
import { EscalationBook, countEscalations, escalationListNotice, escalationMergedNotice, escalationNotice, normalizeRequests } from "./escalation.js";
/**
 * Score boards configured like `leaderboards.epoch`: the config key is the adapter id. Calibration order is
 * LEADERBOARD_ORDER, not the order here.
 */
/**
 * Waits before each retry of a profile the model catalog could not resolve. At startup a provider adapter
 * may not be registered yet; the count is bounded so a wrong provider name is not probed forever.
 */
const CATALOG_RETRY_MS = [5_000, 15_000, 30_000, 60_000, 120_000];
const SCORE_BOARDS = [
    { id: 'epoch', label: 'Epoch', mapping: EPOCH_MAPPING, skipped: (n, lang) => tr(lang)(`Epoch 数据包里 ${n} 个基准不可用，对应能力键这次不校准`, `${n} benchmarks in the Epoch bundle are unavailable; the matching capability keys are not calibrated this time`) },
    { id: 'terminalbench', label: 'Terminal-Bench', mapping: TB_MAPPING, skipped: (n, lang) => tr(lang)(`Terminal-Bench 有 ${n} 条提交没有采用`, `${n} Terminal-Bench submissions were not used`) },
    { id: 'arcprize', label: 'ARC Prize', mapping: ARC_MAPPING, skipped: (n, lang) => tr(lang)(`ARC Prize 榜单有 ${n} 行没有采用`, `${n} rows of the ARC Prize board were not used`) },
    { id: 'lechmazur', label: 'lechmazur Writing', mapping: LM_MAPPING, skipped: (n, lang) => tr(lang)(`lechmazur Writing 榜单有 ${n} 行没有采用`, `${n} rows of the lechmazur Writing board were not used`) },
    { id: 'opencompass', label: 'OpenCompass', mapping: OC_MAPPING, skipped: (n, lang) => tr(lang)(`OpenCompass 榜单有 ${n} 个模型没有采用`, `${n} models of the OpenCompass board were not used`) },
];
/** Name of a calibration source in the per-profile result lines. */
const BOARD_LABELS = Object.fromEntries(SCORE_BOARDS.map(b => [b.id, b.label]));
const DEPTH_ORDER_FALLBACK = 121;
const SECTION_ORDER = 9950;
/** Longest a delegation waits for the profile load (first-start fetches) before selecting with what it has. */
export const READY_WAIT_MS = 10_000;
export function depthOf(agent) {
    const runtime = agent.options?.subagentDepth;
    const header = agent.session?.header?.delegationDepth;
    return Math.max(typeof header === 'number' ? header : 0, typeof runtime === 'number' ? runtime : 0);
}
function currentRoute(agent) {
    try {
        const cur = agent.model?.current?.();
        if (cur?.provider && cur.model)
            return { provider: cur.provider, model: cur.model, ...cur.reasoningEffort ? { reasoningEffort: cur.reasoningEffort } : {} };
    }
    catch { /* fall through */ }
    const o = agent.options;
    return o?.provider && o.model ? { provider: o.provider, model: o.model, ...o.reasoningEffort ? { reasoningEffort: o.reasoningEffort } : {} } : undefined;
}
/** Arguments of a native subagent call, from an object or a JSON string; anything unreadable is no arguments. */
function nativeArgs(raw) {
    if (typeof raw !== 'string')
        return (raw ?? {});
    try {
        return JSON.parse(raw);
    }
    catch {
        return {};
    }
}
function textOf(result) {
    return result.output.map(b => (b.type === 'text' ? b.text : '')).join('\n');
}
export class Swarm {
    ctx;
    config;
    fetchImpl;
    profiles = [];
    warnings = [];
    /** The subset of `warnings` that asks for a look (failed or disabled sources, missing caches, ignored entries); `/swarm-scores` groups by it. */
    attention = new Set();
    tracker = new LoadTracker();
    health;
    ledger;
    /** Every message to the Host log also goes to the plugin's own log file (shown on the settings page). */
    log;
    worktrees = new Map();
    pending = [];
    started = new Map();
    /** Parent agent id → child names composed under it (naming.suffix); the host refuses a repeated name. */
    childNames = new Map();
    ready = Promise.resolve();
    /** The first load, from local caches only; what delegations wait for. */
    firstLoad = Promise.resolve();
    /** Set when a load has finished: until then the policy does not list profiles, whose prices and scores are still missing. */
    loaded = false;
    seq = 0;
    /** Names worktrees of calls that pass no name; separate from `seq` (queue tickets), which only counts queued calls. */
    worktreeSeq = 0;
    /** Loads started so far, and the newest one whose result was applied: an older load that ends later must not overwrite it. */
    loadSeq = 0;
    appliedLoad = 0;
    taskTypes;
    effort;
    routingWarnings;
    /** Child ids passed to startActivation by swarm_delegate, so subagent/start does not count them twice. */
    expecting = new Set();
    timers = new Set();
    /** Session panel rows per tree root: queued tickets, live children, recent finished ones. */
    runs = new Map();
    /** Queue origin of a delegation started from the queue (keyed by its args object). */
    queueOrigin = new WeakMap();
    /** Root agents seen by rootId(), so the panel finds the Session to publish to. */
    rootAgents = new Map();
    publisher;
    /** Clock (ms); injectable for tests. */
    now;
    priceTimer;
    /** The last price switch: when it was due (`at`), when it was applied (`seenAt`), what changed. */
    lastSwitch;
    disposed = false;
    /** Route notice B: profiles the model catalog could not resolve at the last load or retry. */
    unresolved = [];
    /** The allowlist-mismatch text last written to the log, so an unchanged state is not logged on every load. */
    unlistedLogged = '';
    /** followHost: key of the allowlist the latest load started from (set when the load begins, so a failed load is not retried per call). */
    followKey;
    /** The reload a changed allowlist started; calls arriving meanwhile share it. */
    followLoad;
    retryTimer;
    /** Retries made for the current `unresolved`; only a load started by a retry keeps it, any other load starts again at 0. */
    retriesDone = 0;
    retryAt;
    retryGaveUp = false;
    /** Bumped when the plan is cancelled, so a probe still running for the old plan does nothing when it ends. */
    retryGen = 0;
    /** Set by the load a retry starts, so that load keeps `retriesDone`. */
    retryRebuild = false;
    /** Measured subagent token usage: per root session (rows, rolling hit windows) and global per profile. */
    usage;
    /** Something was folded since the last save of the global usage file. */
    usageDirty = false;
    /** Escalation requests registered with swarm_escalate, per agent, until that agent settles. */
    escalations = new EscalationBook();
    /** Tree root of each agent that registered requests, so a native child's list still reaches its lead. */
    escalationRoots = new Map();
    /** Version-watch messages of the last profile load, shown in every tree's panel next to the guard reminders. */
    versionNotices = [];
    /**
     * Which external source filled each automatically written field at the last profile load: profile id →
     * field (`price`, `strengths.<key>`) → source id and matched row. A record for the settings page only;
     * routing never reads it.
     */
    boardOrigins = {};
    constructor(ctx, config, fetchImpl = globalThis.fetch, options = {}) {
        this.ctx = ctx;
        this.config = config;
        this.fetchImpl = fetchImpl;
        this.now = options.now ?? Date.now;
        this.log = options.log ?? new PluginLog(() => ctx.logger, { file: config.log?.file ?? DEFAULT_LOG_FILE, maxBytes: config.log?.maxBytes ?? DEFAULT_LOG_MAX_BYTES, language: config.language });
        const usageCfg = config.usage;
        const store = new UsageStore(Ledger.expand(usageCfg?.file ?? '$DSH_HOME/.dsh-swarm/usage.json'), msg => this.log.warn(msg), config.language);
        this.usage = new UsageBook({
            windowCalls: usageCfg?.windowCalls ?? 50,
            store,
            profileOf: route => this.profiles.find(p => routeKey(p.route) === route)?.id,
            // Local children only: the Agent registry holds their Session. External backends stay undefined (unknown).
            sessionOf: options.sessionOf ?? (id => this.ctx.get('agents')?.get(id)?.session),
            // The Host settles an activation after the child Agent left the registry; the final fold reads the log by id.
            readLog: options.readLog ?? (async (id) => {
                const query = this.ctx.get('sessionQuery');
                return query ? await query.readSession(id) : undefined;
            }),
            warn: msg => this.log.warn(msg),
            language: config.language,
        });
        this.health = new HealthBook(config.health.cooldownMs);
        this.ledger = new Ledger(config.ledger.file, config.ledger.keep, msg => this.log.warn(msg), record => this.changed(record.root), config.language);
        const panel = config.panel;
        this.publisher = panel?.enabled === false ? undefined : new StatusPublisher({
            debounceMs: panel?.debounceMs ?? 500,
            snapshot: root => {
                const agent = this.rootAgent(root);
                return agent?.session ? { status: this.status(root), session: agent.session } : undefined;
            },
            warn: msg => this.log.warn(msg),
            language: config.language,
            ...options.appender ? { appender: options.appender } : {},
        });
        const eff = effectiveTaskTypes(config);
        this.taskTypes = eff.taskTypes;
        this.routingWarnings = eff.warnings;
        this.effort = effectivePolicy(config);
        // Synchronous first view, so a prompt assembled before the async load already lists the configured profiles.
        this.profiles = normalizeProfiles(config.profiles, config.selection).profiles;
        applyClock(this.profiles, this.now(), config.selection.tierThresholds);
        deriveEffortCosts(this.profiles, this.effort);
    }
    // ── profiles ────────────────────────────────────────────────────────────
    /** Build profiles: user config (or Host whitelist), catalog autofill, cached leaderboard calibration. */
    async loadProfiles(options = {}) {
        const language = this.config.language;
        const L = tr(language);
        const gen = ++this.loadSeq;
        const keepRetries = this.retryRebuild;
        this.retryRebuild = false;
        this.cancelRetry();
        const attention = new Set();
        const warnings = [];
        const warn = (text, needsAttention = false) => { if (needsAttention)
            attention.add(text); warnings.push(text); };
        for (const w of this.routingWarnings)
            warn(w, true);
        const origins = {};
        const allowlist = this.allowlist();
        const followKey = this.config.followHost ? allowlistKey(allowlist) : undefined;
        this.followKey = followKey;
        let inputs = this.config.profiles;
        const following = this.config.followHost && allowlist.kind === 'routes';
        if (this.config.followHost && allowlist.kind !== 'routes')
            warn(noFollowText(allowlist, language));
        if (following) {
            const merged = followAllowlist(inputs, allowlist.routes);
            if (inputs.length === 0)
                warn(L('没有配置模型档案；已从 Host 子代理模型白名单生成中性档案。档位先按 standard，启用价格源（prices.litellm）后按价格定档；也可以在 dsh-swarm 配置里手写 tier/price/strengths。', 'No model profiles are configured; neutral profiles were generated from the Host subagent model allowlist. Tiers start at standard and follow the price once a price source (prices.litellm) is enabled; you can also write tier/price/strengths by hand in the dsh-swarm config.'));
            else if (merged.generated.length > 0)
                warn(followGeneratedText(merged.generated, language));
            for (const o of merged.offline)
                warn(offlineText(o, language));
            for (const d of merged.duplicates)
                warn(duplicateRouteText(d, language));
            inputs = merged.inputs;
        }
        else if (inputs.length === 0) {
            if (allowlist.kind === 'routes') {
                inputs = profilesFromRoutes(allowlist.routes);
                warn(L('没有配置模型档案；已从 Host 子代理模型白名单生成中性档案。档位先按 standard，启用价格源（prices.litellm）后按价格定档；也可以在 dsh-swarm 配置里手写 tier/price/strengths。', 'No model profiles are configured; neutral profiles were generated from the Host subagent model allowlist. Tiers start at standard and follow the price once a price source (prices.litellm) is enabled; you can also write tier/price/strengths by hand in the dsh-swarm config.'));
            }
            else if (allowlist.kind === 'off') {
                warn(L('没有配置模型档案，Host 白名单也为空；swarm_delegate 不选模型，子代理继承父级模型。', 'No model profiles are configured and the Host allowlist is empty; swarm_delegate does not pick a model and subagents inherit the parent model.'));
            }
        }
        const normalized = normalizeProfiles(inputs, this.config.selection, { deferCoverage: true, language });
        const failures = [];
        warnings.push(...normalized.warnings);
        if (this.config.catalogAutofill) {
            warnings.push(...await autofillFromCatalog(normalized.profiles, this.ctx.get('llm'), undefined, { priceWarning: false, language, attention, failures }));
        }
        const thresholds = this.config.selection.tierThresholds;
        const pc = this.config.prices?.litellm;
        const wantPrices = options.refreshPrices ?? options.refreshLeaderboard;
        // All sources start together: offline, each waits up to its own timeout, and in series they would add up.
        const logFailure = (res) => { if (res.refreshWarning) {
            failed.add(res.refreshWarning);
            this.log.warn(`dsh-swarm: ${res.refreshWarning}`);
        } };
        const failed = new Set();
        const priceByName = (profiles, snapshot) => applyOnlinePrices(profiles, snapshot, pc.aliases, { segment: pc.match === 'segment', label: L(`LiteLLM 价格表（${snapshot.release}）`, `LiteLLM price table (${snapshot.release})`), language, attention });
        const priceRefresh = wantPrices === true ? true : wantPrices === 'if-stale' ? 'if-stale' : false;
        const pricesLoad = pc?.enabled ? loadSnapshot(liteLlmAdapter, { fetch: this.fetchImpl, timeoutMs: pc.timeoutMs, language }, { url: pc.url }, pc.cacheFile, priceRefresh, { maxAgeDays: pc.maxAgeDays, attention }) : undefined;
        // Score boards (Epoch, Terminal-Bench, ARC Prize, lechmazur, OpenCompass) share one config shape. Each has its own startup refresh
        // setting; /swarm-scores refresh passes only refreshLeaderboard and refreshes them too.
        const boards = SCORE_BOARDS.map((board) => {
            const cfg = this.config.leaderboards[board.id];
            const want = options.refreshBoards?.[board.id] ?? options.refreshLeaderboard;
            const refresh = want === true ? true : want === 'if-stale' ? 'if-stale' : false;
            const mapping = mappingOption(cfg?.mapping);
            const load = cfg?.enabled ? loadSnapshot(ADAPTERS[board.id], { fetch: this.fetchImpl, timeoutMs: cfg.timeoutMs, language }, mapping ? { mapping } : {}, cfg.cacheFile, refresh, { maxAgeDays: cfg.maxAgeDays, attention }) : undefined;
            return { board, cfg, mapping, load };
        });
        const boardOn = () => boards.some(b => Boolean(b.cfg?.enabled));
        // Version watch only decides which board row applies, so it is not queried without a board.
        const vc = this.config.leaderboards.versions;
        const wantVersions = options.refreshVersions ?? options.refreshLeaderboard;
        const watching = Boolean(vc?.enabled) && Object.keys(vc?.watch ?? {}).length > 0;
        const versionsLoad = watching && boardOn()
            ? loadVersions({ fetch: this.fetchImpl, timeoutMs: vc.timeoutMs, language }, { sources: vc.sources ?? [], watch: vc.watch, cacheFile: vc.cacheFile, maxAgeDays: vc.maxAgeDays, attention }, wantVersions === true ? true : wantVersions === 'if-stale' ? 'if-stale' : false, this.now())
                .catch((error) => ({ served: {}, dates: {}, unverified: {}, notices: [L(`上游版本监测出错（${String(error?.message ?? error)}），这次按原有的版本守卫处理。`, `Upstream version watch failed (${String(error?.message ?? error)}); the ordinary version guard applies this time.`)], info: [], fetched: false }))
            : undefined;
        // Identities serve prices and boards alike. The file is large and changes slowly, so a start never forces it.
        const ic = this.config.prices?.identity;
        const wantIdentity = options.refreshLeaderboard === true ? true : options.refreshLeaderboard === 'if-stale' || wantPrices ? 'if-stale' : false;
        const identityLoad = ic?.enabled && (pc?.enabled || (vc?.enabled && boardOn())) && normalized.profiles.length > 0
            ? loadSnapshot(modelsDevAdapter, { fetch: this.fetchImpl, timeoutMs: ic.timeoutMs, language }, {}, ic.cacheFile, wantIdentity, { maxAgeDays: ic.maxAgeDays, attention })
            : undefined;
        const identities = new Map();
        if (identityLoad) {
            const res = await identityLoad;
            warnings.push(...res.warnings);
            logFailure(res);
            if (res.snapshot) {
                const identify = identifier(res.snapshot.rows);
                for (const p of normalized.profiles) {
                    const row = identify([p.route.model, p.catalogName]);
                    if (row)
                        identities.set(p.id, row);
                }
            }
        }
        if (pc?.enabled) {
            const res = await pricesLoad;
            warnings.push(...res.warnings);
            logFailure(res);
            if (res.snapshot) {
                if (res.snapshot.skipped?.length)
                    warn(L(`LiteLLM 价格表里 ${res.snapshot.skipped.length} 个条目的峰谷时段无法解析，已丢弃（不按峰时价误用）：${res.snapshot.skipped.slice(0, 3).join('；')}${res.snapshot.skipped.length > 3 ? ' 等' : ''}。`, `${res.snapshot.skipped.length} entries in the LiteLLM price table have peak/off-peak windows that cannot be parsed and were dropped (so they are not mispriced at the peak rate): ${res.snapshot.skipped.slice(0, 3).join('; ')}${res.snapshot.skipped.length > 3 ? ' and more' : ''}.`), true);
                const report = priceByName(normalized.profiles, res.snapshot);
                for (const a of report.applied)
                    (origins[a.profile] ??= {}).price = { source: 'litellm', model: a.model };
                for (const a of report.applied)
                    warnings.push(L(`价格：${a.profile} ← ${a.model}（${a.how === 'segment' ? '按名字片段唯一匹配，不对请写 prices.litellm.aliases' : a.how === 'alias' ? '别名' : '同名'}${a.periods ? '，含峰谷时段' : ''}）`, `Price: ${a.profile} ← ${a.model} (${a.how === 'segment' ? 'unique name-segment match; if wrong, write prices.litellm.aliases' : a.how === 'alias' ? 'alias' : 'same name'}${a.periods ? ', with peak/off-peak periods' : ''})`));
            }
            for (const a of applyIdentityPrices(normalized.profiles.filter(p => !pc.aliases[p.id]?.length), identities, res.snapshot, { language })) {
                (origins[a.profile] ??= {}).price = { source: a.source, model: a.model };
                const known = identities.get(a.profile).model;
                warnings.push(L(`价格：${a.profile} ← ${a.model}（按 models.dev 认出是 ${known}，取${a.source === 'litellm' ? ' LiteLLM 的厂商价' : ' models.dev 的厂商价，没有峰谷时段'}${a.periods ? '，含峰谷时段' : ''}）`, `Price: ${a.profile} ← ${a.model} (identified by models.dev as ${known}; the maker's price from ${a.source === 'litellm' ? 'LiteLLM' : 'models.dev, without peak/off-peak periods'}${a.periods ? ', with peak/off-peak periods' : ''})`));
            }
            // Only what no source could price is reported as unmatched.
            const unpriced = normalized.profiles.filter(p => !p.price);
            if (res.snapshot && unpriced.length)
                warnings.push(...priceByName(unpriced, res.snapshot).warnings);
        }
        else if (wantPrices === true) {
            warn(L('价格源未启用（prices.litellm.enabled=false），refresh 没有拉取价格。要启用：在 dsh-swarm 配置里写 prices: { litellm: { enabled: true } }。', 'The price source is not enabled (prices.litellm.enabled=false), so refresh did not fetch prices. To enable it, write prices: { litellm: { enabled: true } } in the dsh-swarm config.'), true);
        }
        applyClock(normalized.profiles, this.now(), thresholds);
        const unknownTasks = Object.keys(this.config.effort?.byTask ?? {}).filter(k => !this.taskTypes.some(t => t.id === k));
        if (unknownTasks.length)
            warn(L(`effort.byTask 里的任务类型 ${unknownTasks.join(', ')} 不存在，已忽略。`, `The task types ${unknownTasks.join(', ')} in effort.byTask do not exist; ignored.`), true);
        // All boards load independently; calibration then runs in LEADERBOARD_ORDER (Epoch, Terminal-Bench,
        // ARC Prize, lechmazur, OpenCompass), so a later board wins a strength key an earlier one also provides (user-written values are
        // never touched).
        const sources = [];
        const versionNotices = [];
        let watchOpts = {};
        if (versionsLoad) {
            const res = await versionsLoad;
            const known = new Set(normalized.profiles.map(p => p.id));
            for (const id of Object.keys(vc.watch))
                if (!known.has(id)) {
                    const missing = L(`leaderboards.versions.watch 里的档案 ${id} 不存在，已忽略。`, `The profile ${id} in leaderboards.versions.watch does not exist; ignored.`);
                    attention.add(missing);
                    res.notices.push(missing);
                }
            warnings.push(...res.info, ...res.notices);
            versionNotices.push(...res.notices);
            watchOpts = { served: res.served, versionDates: res.dates };
        }
        else if (watching) {
            warn(L('上游版本监测已启用，但没有启用任何榜单（leaderboards 下的 epoch、terminalbench、arcprize、lechmazur、opencompass），这次不查询。', 'Upstream version watch is enabled, but no board is enabled (epoch, terminalbench, arcprize, lechmazur, opencompass under leaderboards), so nothing is queried this time.'));
        }
        // A profile the user does not watch gets its release from the identity, on the boards that list that release;
        // elsewhere the ordinary version guard decides. A name that states its version, or an alias, needs no help.
        const releasesOn = (rows, aliases) => {
            const out = {};
            if (!vc?.enabled)
                return out;
            for (const p of normalized.profiles) {
                const row = identities.get(p.id);
                const served = row && servedOf(row);
                if (!served || aliases[p.id]?.length || vc.watch?.[p.id] || versionBase(p.route.model).version !== undefined)
                    continue;
                if (rows.some(r => baseKey(r.model) === served.base && versionBase(r.model).version === served.version))
                    out[p.id] = served;
            }
            return out;
        };
        for (const { board, cfg, mapping, load } of boards) {
            if (cfg?.enabled) {
                const res = await load;
                warnings.push(...res.warnings);
                logFailure(res);
                if (res.snapshot) {
                    const skipped = res.snapshot.skipped ?? [];
                    if (skipped.length)
                        warn(L(`${board.skipped(skipped.length, language)}：${skipped.slice(0, 3).join('；')}${skipped.length > 3 ? ' 等' : ''}。`, `${board.skipped(skipped.length, language)}: ${skipped.slice(0, 3).join('; ')}${skipped.length > 3 ? ' and more' : ''}.`), true);
                    // The configured mapping applies to a cached snapshot too (its rows hold per-category scores).
                    sources.push({ id: board.id, snapshot: { ...res.snapshot, mapping: mapping ?? board.mapping }, aliases: cfg.aliases, opts: { segment: cfg.match !== 'exact', pinned: cfg.pinned ?? [], configKey: `leaderboards.${board.id}`, language, attention, ...watchOpts, served: { ...releasesOn(res.snapshot.rows, cfg.aliases), ...watchOpts.served } } });
                }
            }
        }
        if (options.refreshLeaderboard === true && !boardOn()) {
            warn(L(`能力分来源都未启用（leaderboards 下的 ${SCORE_BOARDS.map(b => b.id).join('、')}），refresh 没有拉取能力分。在设置页「能力分来源」里打开需要的来源。`, `No capability score source is enabled (${SCORE_BOARDS.map(b => b.id).join(', ')} under leaderboards), so refresh did not fetch scores. Turn on the sources you need under "Capability score sources" in the settings page.`), true);
        }
        for (const { source, report } of calibrateInOrder(normalized.profiles, sources)) {
            const label = BOARD_LABELS[source.id] ?? source.id;
            warnings.push(...report.warnings);
            versionNotices.push(...report.versionNotices);
            // Sources run in calibration order, so a key both boards provide ends up recorded under the one that won.
            for (const a of report.applied)
                for (const k of a.keys)
                    (origins[a.profile] ??= {})[`strengths.${k}`] = { source: source.id, model: a.model };
            for (const a of report.applied)
                warnings.push(L(`${label} ${source.snapshot.release}：${a.profile} ← ${a.model}（${a.keys.join(', ') || '无新字段'}${a.how === 'segment' ? `；按名字片段唯一匹配，不对请写 leaderboards.${source.id}.aliases` : ''}）`, `${label} ${source.snapshot.release}: ${a.profile} ← ${a.model} (${a.keys.join(', ') || 'no new fields'}${a.how === 'segment' ? `; unique name-segment match; if wrong, write leaderboards.${source.id}.aliases` : ''})`));
        }
        deriveEffortCosts(normalized.profiles, this.effort);
        // After price sources and boards: earlier these would report gaps that were filled since.
        warnings.push(...defaultTierWarnings(normalized.profiles, new Set(inputs.filter(i => i.origin === 'host-whitelist').map(i => i.id)), language));
        warnings.push(...coverageWarnings(normalized.profiles, this.config.selection, { prices: this.config.catalogAutofill, language }));
        // A route outside the allowlist is a config problem the catalog cannot fix, so it is not retried.
        // An invalid allowlist is one problem for the whole setup, so profiles are not also reported one by one.
        const unlisted = allowlistNotices(normalized.profiles, allowlist);
        const unlistedTexts = allowlist.kind === 'invalid' ? [allowlistInvalidText(allowlist.error, language)] : unlisted.map(n => allowlistText(n, language));
        for (const text of unlistedTexts)
            warn(text, true);
        // A load for a newer allowlist started meanwhile: its profiles replace these, so these must not overwrite them.
        // The same applies to a load started later with the same key (a background refresh and /swarm-scores overlapping).
        if (this.disposed || this.followKey !== followKey || gen < this.appliedLoad)
            return warnings;
        this.appliedLoad = gen;
        const resolvedBefore = new Set(this.unresolved.map(f => f.id));
        this.unresolved = failures.filter(f => !unlisted.some(n => n.profile === f.id));
        this.profiles = normalized.profiles;
        this.loaded = true;
        this.boardOrigins = origins;
        // A reload rebuilds the profiles; keep a recent switch notice so it is not lost to a refresh.
        const after = (this.config.prices?.notice.afterMinutes ?? 30) * 60_000;
        if (this.lastSwitch && this.now() - this.lastSwitch.seenAt >= after)
            this.lastSwitch = undefined;
        this.armPriceClock();
        this.warnings = warnings;
        this.attention.clear();
        for (const w of attention)
            this.attention.add(w);
        // Version-watch messages go three ways: the warnings above, the Host log at warn level, and the panel.
        const noticed = [...new Set(versionNotices)];
        for (const w of warnings)
            if (!noticed.includes(w) && !unlistedTexts.includes(w) && !failed.has(w))
                this.log.info(`dsh-swarm: ${w}`);
        for (const w of noticed)
            this.log.warn(`dsh-swarm: ${w}`);
        this.setVersionNotices(noticed);
        const unlistedKey = unlistedTexts.join('\n');
        if (unlistedKey !== this.unlistedLogged) {
            this.unlistedLogged = unlistedKey;
            for (const text of unlistedTexts)
                this.log.warn(`dsh-swarm: ${text}`);
        }
        this.settleRetries(resolvedBefore, keepRetries, unlisted.map(n => n.profile));
        return warnings;
    }
    /**
     * Profiles with an unusable route, for the settings page: allowlist mismatches first (checked against the
     * allowlist as it is now, which the Host can change without a reload), then catalog failures with the retry state.
     */
    get routeNotices() {
        const allowlist = this.allowlist();
        return [
            // Following the allowlist, a route outside it is an offline profile (not loaded), not a notice.
            ...allowlist.kind === 'invalid' ? [{ kind: 'allowlist-invalid', error: allowlist.error }] : this.config.followHost ? [] : allowlistNotices(this.profiles, allowlist),
            ...this.unresolved.map((f) => ({
                kind: 'catalog', profile: f.id, route: f.route, error: f.message, attempt: this.retriesDone, max: CATALOG_RETRY_MS.length,
                ...this.retryAt !== undefined ? { nextAt: this.retryAt } : {}, gaveUp: this.retryGaveUp,
            })),
        ];
    }
    /** After a load: report profiles that recovered since the last one, and plan retries for those still unresolved. */
    settleRetries(before, keep, unlisted) {
        const L = tr(this.config.language);
        const recovered = [...before].filter(id => !this.unresolved.some(f => f.id === id) && !unlisted.includes(id) && this.profiles.some(p => p.id === id));
        if (recovered.length > 0)
            this.log.info(L(`dsh-swarm: 档案 ${recovered.join('、')} 的模型目录查询已恢复。`, `dsh-swarm: the model catalog now resolves profile ${recovered.join(', ')}.`));
        if (!keep || this.unresolved.length === 0)
            this.retriesDone = 0;
        this.retryGaveUp = false;
        this.armRetry();
    }
    cancelRetry() {
        this.retryGen++;
        if (this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = undefined;
        }
        this.retryAt = undefined;
    }
    armRetry() {
        if (this.disposed || this.unresolved.length === 0)
            return;
        if (this.retriesDone >= CATALOG_RETRY_MS.length) {
            this.retryGaveUp = true;
            const L = tr(this.config.language);
            const what = this.unresolved.map(f => `${f.id} (${routeKey(f.route)}): ${f.message}`).join('; ');
            this.log.warn(L(`dsh-swarm: 模型目录里仍查不到这些档案，已重试 ${this.retriesDone} 次，不再重试：${what}。思考强度和上下文长度保持未知。请确认对应的供应商插件已启用、provider/model 写法与 DSH 模型设置一致，然后运行 /swarm-scores 重新加载档案，或重启 DSH。`, `dsh-swarm: the model catalog still cannot resolve these profiles after ${this.retriesDone} retries; not retrying again: ${what}. Reasoning efforts and context length stay unknown. Check that the provider plugin is enabled and that provider/model match the DSH model settings, then run /swarm-scores to reload the profiles, or restart DSH.`));
            return;
        }
        const delay = CATALOG_RETRY_MS[this.retriesDone];
        this.retryAt = this.now() + delay;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            this.retryCatalog().catch(error => this.log.warn(tr(this.config.language)(`dsh-swarm: 档案重新加载失败：${String(error)}`, `dsh-swarm: profile reload failed: ${String(error)}`)));
        }, delay);
        this.retryTimer.unref?.();
    }
    /**
     * One retry: probe only the profiles still unresolved. When any resolves, rebuild the profiles from the local
     * caches so efforts, context length, vision score and effective cost come out in the normal order; waiting for
     * all of them would leave a recovered profile without efforts while another one never resolves.
     */
    async retryCatalog() {
        const gen = this.retryGen;
        this.retryAt = undefined;
        const llm = this.ctx.get('llm');
        const probed = await Promise.all(this.unresolved.map(async (f) => {
            try {
                if (!llm)
                    throw new Error('llm service is not available');
                await llm.resolveModelInfo(f.route.provider, f.route.model);
                return undefined;
            }
            catch (error) {
                return { ...f, message: error.message };
            }
        }));
        if (gen !== this.retryGen || this.disposed)
            return;
        this.retriesDone++;
        const still = probed.filter((f) => f !== undefined);
        if (still.length < this.unresolved.length) {
            this.retryRebuild = true;
            await this.loadProfiles({ refreshLeaderboard: false, refreshPrices: false });
            return;
        }
        this.unresolved = still;
        this.armRetry();
    }
    /** Replace the panel's version-watch rows. Unchanged texts keep their rows, so a reload publishes nothing new. */
    setVersionNotices(texts) {
        const rows = texts.slice(0, 12).map(t => t.slice(0, 300));
        if (rows.length === this.versionNotices.length && rows.every((t, i) => this.versionNotices[i].text === t))
            return;
        const at = new Date(this.now()).toISOString();
        this.versionNotices = rows.map(text => ({ at, outcome: 'version', text }));
        for (const root of this.rootAgents.keys())
            this.changed(root);
    }
    /**
     * Startup refresh mode of a score board (`leaderboards.<id>`): `startup` always fetches; `manual` fetches
     * when there is no cache yet or it is older than maxAgeDays (> 0). Enabling a source is the consent to
     * fetch, so a first start needs no manual refresh.
     */
    boardStartupRefresh(id) {
        return this.config.leaderboards[id]?.refresh === 'startup' ? true : 'if-stale';
    }
    /** Same rule for the price catalog. */
    priceStartupRefresh() {
        const pc = this.config.prices?.litellm;
        if (!pc)
            return false;
        return pc.refresh === 'startup' ? true : 'if-stale';
    }
    start() {
        const failed = (error) => { this.log.warn(tr(this.config.language)(`dsh-swarm: 档案加载失败：${String(error)}`, `dsh-swarm: profile load failed: ${String(error)}`)); };
        // Local caches first: the profiles are complete after a local read, so neither the prompt nor a delegation
        // waits on the network. The network refresh replaces them when it lands; a failed fetch keeps the cached view.
        this.firstLoad = this.loadProfiles({ refreshLeaderboard: false, refreshPrices: false }).then(() => undefined, failed);
        this.ready = this.firstLoad.then(() => this.disposed ? undefined : this.loadProfiles({ refreshLeaderboard: 'if-stale', refreshPrices: this.priceStartupRefresh(), refreshBoards: Object.fromEntries(SCORE_BOARDS.map(b => [b.id, this.boardStartupRefresh(b.id)])), refreshVersions: 'if-stale' }))
            .then(() => undefined, failed);
    }
    whenReady() { return this.ready; }
    /**
     * `/swarm-scores refresh`: fetch every enabled source now, whatever its cache age or startup setting:
     * the price table, each enabled score board and the version watch. Disabled sources make no request.
     */
    refresh() {
        return this.loadProfiles({ refreshLeaderboard: true });
    }
    /**
     * Wait for the first load (local caches) at most `ms`; the network refresh after it is not waited for.
     * Returns false on timeout: selection then uses the synchronous first view (configured or whitelist
     * profiles), and the load replaces it when it lands.
     */
    async waitReady(ms = READY_WAIT_MS) {
        let timer;
        const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); timer.unref?.(); });
        try {
            return await Promise.race([this.firstLoad.then(() => true), timeout]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    /**
     * followHost: rebuild the profiles from the local caches when the Host allowlist changed since the last load
     * (the Host does not reload this plugin when the allowlist changes). Prices and boards are not refetched.
     * Calls during a reload share it; waits at most `ms`. The new key is recorded when the load starts, so a
     * failed load is not repeated until the allowlist changes again. Never rejects.
     */
    async reloadIfAllowlistChanged(ms = READY_WAIT_MS) {
        if (this.disposed || this.followKey === undefined)
            return;
        if (!this.followLoad) {
            if (allowlistKey(this.allowlist()) === this.followKey)
                return;
            this.followLoad = this.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })
                .then(() => undefined, (error) => { this.log.warn(tr(this.config.language)(`dsh-swarm: 白名单变化后重新加载档案失败：${String(error)}`, `dsh-swarm: reloading profiles after an allowlist change failed: ${String(error)}`)); })
                .finally(() => { this.followLoad = undefined; });
        }
        let timer;
        const timeout = new Promise(resolve => { timer = setTimeout(resolve, ms); timer.unref?.(); });
        try {
            await Promise.race([this.followLoad, timeout]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    // ── price clock ─────────────────────────────────────────────────────────
    /**
     * Apply a due price switch. Called by the timer and, in case the timer was
     * late (sleep, busy loop), before every selection and context assembly.
     * It mutates the profiles and re-arms the timer; callers rely on the Host
     * running these on one thread.
     */
    ensurePrices(at = this.now()) {
        const due = nextChange(this.profiles);
        if (due === undefined || at < due)
            return [];
        const changes = applyClock(this.profiles, at, this.config.selection.tierThresholds);
        deriveEffortCosts(this.profiles, this.effort);
        if (changes.length) {
            this.lastSwitch = { at: due, seenAt: at, changes };
            for (const c of changes)
                this.log.info(tr(this.config.language)(`dsh-swarm: 价格切换 ${c.profile}：${c.from.label} ${c.from.price.input}/${c.from.price.output} → ${c.to.label} ${c.to.price.input}/${c.to.price.output}，档位 ${c.from.tier} → ${c.to.tier}`, `dsh-swarm: price switch ${c.profile}: ${c.from.label} ${c.from.price.input}/${c.from.price.output} → ${c.to.label} ${c.to.price.input}/${c.to.price.output}, tier ${c.from.tier} → ${c.to.tier}`));
        }
        this.armPriceClock();
        return changes;
    }
    armPriceClock() {
        if (this.priceTimer) {
            clearTimeout(this.priceTimer);
            this.priceTimer = undefined;
        }
        if (this.disposed)
            return;
        const due = nextChange(this.profiles);
        if (due === undefined)
            return;
        // setTimeout caps at ~24.8 days; the horizon is 8 days, so one timer always fits.
        this.priceTimer = setTimeout(() => { this.priceTimer = undefined; this.ensurePrices(); }, Math.max(0, due - this.now()) + 1000);
        this.priceTimer.unref?.();
    }
    /**
     * Runtime-context lines about time-of-use prices (empty when no profile has
     * periods). Applies a due switch first (see `ensurePrices`), so the text is
     * never older than the moment it is assembled.
     */
    priceText(root, at = this.now()) {
        this.ensurePrices(at);
        const scheduled = this.profiles.filter(p => p.schedule?.periods.length);
        if (!scheduled.length)
            return '';
        const notice = this.config.prices?.notice ?? { leadMinutes: 15, afterMinutes: 30 };
        // UTC, plus the first non-UTC zone a schedule is written in, so a window written as 22:00 Asia/Shanghai reads back that way.
        const zone = scheduled.flatMap(p => p.schedule.periods.flatMap(x => x.windows.map(w => w.timezone))).find(z => z && z !== 'UTC');
        const local = zone ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : undefined;
        const en = this.config.language === 'en';
        const fmt = (t) => `${new Date(t).toISOString().slice(11, 16)} UTC${local ? (en ? ` (${zone} ${local.format(t)})` : `（${zone} ${local.format(t)}）`) : ''}`;
        const mins = (ms) => Math.max(1, Math.round(ms / 60_000));
        const pr = (p) => `${p.input}/${p.output}`;
        const lines = [];
        const sw = this.lastSwitch;
        // Measured from when the switch was applied: after a sleep the notice still shows, with the real switch time.
        if (sw && at - sw.seenAt < notice.afterMinutes * 60_000) {
            const what = en ? sw.changes.map(c => `${c.profile} ${c.from.label}→${c.to.label} (input/output ${pr(c.from.price)} → ${pr(c.to.price)}${c.from.tier !== c.to.tier ? `, tier ${c.from.tier}→${c.to.tier}` : ''}${c.from.cost !== c.to.cost ? `, relative cost ${c.from.cost}→${c.to.cost}` : ''})`).join('; ') : sw.changes.map(c => `${c.profile} ${c.from.label}→${c.to.label}（输入/输出 ${pr(c.from.price)} → ${pr(c.to.price)}${c.from.tier !== c.to.tier ? `，档位 ${c.from.tier}→${c.to.tier}` : ''}${c.from.cost !== c.to.cost ? `，相对成本 ${c.from.cost}→${c.to.cost}` : ''}）`).join('；');
            lines.push(en
                ? `Prices switched at ${fmt(sw.at)} (${mins(at - sw.at)} min ago): ${what}. Effective costs and tiers shown earlier in the conversation and in tool results are now stale; rely on this note and /swarm-scores. Tasks dispatched from now on are routed by the new prices.`
                : `价格已在 ${fmt(sw.at)}（${mins(at - sw.at)} 分钟前）切换：${what}。这之前对话和工具结果里的有效成本、档位都已过时，以本条和 /swarm-scores 为准；新派的任务已按新价格选路。`);
        }
        const due = nextChange(this.profiles);
        if (due !== undefined && due - at <= notice.leadMinutes * 60_000) {
            const after = previewAt(this.profiles, due + 1, this.config.selection.tierThresholds);
            const diffs = [];
            let cheaper = false;
            let pricier = false;
            const affected = new Set();
            for (const p of scheduled) {
                const n = after.get(p.id);
                if (!n || (n.label === p.priceNow?.label && n.price.input === p.price?.input && n.price.output === p.price?.output && n.price.cacheRead === p.price?.cacheRead && n.price.cacheWrite === p.price?.cacheWrite))
                    continue;
                affected.add(p.id);
                if (n.cost < p.cost)
                    cheaper = true;
                if (n.cost > p.cost)
                    pricier = true;
                diffs.push(en
                    ? `${p.id} ${p.priceNow?.label ?? ''}→${n.label} (input/output ${p.price ? pr(p.price) : '?'} → ${pr(n.price)}${n.tier !== p.tier ? `, tier ${p.tier}→${n.tier}` : ''}${n.cost !== p.cost ? `, relative cost ${p.cost}→${n.cost}` : ''})`
                    : `${p.id} ${p.priceNow?.label ?? ''}→${n.label}（输入/输出 ${p.price ? pr(p.price) : '?'} → ${pr(n.price)}${n.tier !== p.tier ? `，档位 ${p.tier}→${n.tier}` : ''}${n.cost !== p.cost ? `，相对成本 ${p.cost}→${n.cost}` : ''}）`);
            }
            if (diffs.length) {
                const tierDiffs = [];
                for (const tier of ['cheap', 'standard', 'strong']) {
                    const nowBest = this.profiles.filter(p => p.tier === tier).sort((a, b) => a.cost - b.cost)[0];
                    const nextOf = (p) => after.get(p.id) ?? { tier: p.tier, cost: p.cost };
                    const nextBest = this.profiles.filter(p => nextOf(p).tier === tier).sort((a, b) => nextOf(a).cost - nextOf(b).cost)[0];
                    if (nowBest?.id !== nextBest?.id)
                        tierDiffs.push(en
                            ? `cheapest ${tier} profile ${nowBest ? `${nowBest.id}(${nowBest.cost})` : 'none'} → ${nextBest ? `${nextBest.id}(${nextOf(nextBest).cost})` : 'none'}`
                            : `${tier} 档最便宜 ${nowBest ? `${nowBest.id}(${nowBest.cost})` : '无'} → ${nextBest ? `${nextBest.id}(${nextOf(nextBest).cost})` : '无'}`);
                }
                const running = [...this.started.values()].filter(s => (root === undefined || s.root === root) && s.profile && affected.has(s.profile.id)).map(s => en ? `${s.name} (${s.profile.id})` : `${s.name}（${s.profile.id}）`);
                lines.push(en ? [
                    `Prices will switch at ${fmt(due)} (in about ${mins(due - at)} min): ${diffs.join('; ')}.`,
                    tierDiffs.length ? ` After the switch: ${tierDiffs.join('; ')}.` : '',
                    ' Tasks dispatched after the switch are routed by the new prices automatically. Re-compare: ',
                    cheaper ? 'some profiles get cheaper, so non-urgent tasks can wait until after the switch; ' : '',
                    pricier ? 'some profiles get pricier, and tasks on them dispatched before the switch start at the current price (providers usually bill at request completion, so a long task may run into the new price); ' : '',
                    running.length ? `affected running subagents: ${running.join(', ')}; decide whether to let them continue or re-dispatch after the switch.` : '',
                ].join('') : [
                    `价格将在 ${fmt(due)}（约 ${mins(due - at)} 分钟后）切换：${diffs.join('；')}。`,
                    tierDiffs.length ? `切换后：${tierDiffs.join('；')}。` : '',
                    '切换后新派的任务自动按新价格选路。请重新比对：',
                    cheaper ? '有档案要变便宜，不急的任务可以等切换后再派；' : '',
                    pricier ? '有档案要变贵，用它的任务切换前派出会先按现价开始（供应商一般按请求完成时刻计价，长任务可能跨到新价格）；' : '',
                    running.length ? `正在运行且受影响的子代理：${running.join('、')}，自行决定继续还是等切换后改派。` : '',
                ].join(''));
            }
        }
        if (!lines.length) {
            const parts = scheduled.map(p => en
                ? `${p.id} is now ${p.priceNow?.label ?? ''} ${p.price ? pr(p.price) : '?'} (${p.tier})${p.priceNow?.nextChangeAt ? `, switching at ${fmt(p.priceNow.nextChangeAt)} (in about ${mins(p.priceNow.nextChangeAt - at)} min) to ${p.priceNow.nextLabel} ${p.priceNow.nextPrice ? pr(p.priceNow.nextPrice) : ''}` : ''}`
                : `${p.id} 现为${p.priceNow?.label ?? ''} ${p.price ? pr(p.price) : '?'}（${p.tier}）${p.priceNow?.nextChangeAt ? `，${fmt(p.priceNow.nextChangeAt)}（约 ${mins(p.priceNow.nextChangeAt - at)} 分钟后）变为${p.priceNow.nextLabel} ${p.priceNow.nextPrice ? pr(p.priceNow.nextPrice) : ''}` : ''}`);
            lines.push(en
                ? `Price periods (USD per million tokens, input/output): ${parts.join('; ')}. Routing always uses the price at dispatch time.`
                : `价格时段（美元/百万 token，输入/输出）：${parts.join('；')}。选路总按派发时刻的价格。`);
        }
        return lines.join('\n');
    }
    /** Re-check one tree's queue after `ms` (queue-then-downgrade and queue timeouts need no child event). */
    schedule(root, ms) {
        const timer = setTimeout(() => { this.timers.delete(timer); this.drain(root); }, ms);
        timer.unref?.();
        this.timers.add(timer);
    }
    dispose() {
        this.disposed = true;
        this.cancelRetry();
        for (const t of this.timers)
            clearTimeout(t);
        this.timers.clear();
        if (this.priceTimer) {
            clearTimeout(this.priceTimer);
            this.priceTimer = undefined;
        }
        this.publisher?.dispose();
        this.escalations.clear();
        this.escalationRoots.clear();
    }
    // ── session panel ───────────────────────────────────────────────────────
    /** Something in this tree changed: schedule a (debounced) panel publication. */
    changed(root) {
        if (root && root !== '-')
            this.publisher?.changed(root);
    }
    rootAgent(root) {
        const live = this.ctx.get('agents')?.get(root);
        return live ?? this.rootAgents.get(root);
    }
    setRun(root, row) {
        let rows = this.runs.get(root);
        if (!rows) {
            rows = new Map();
            this.runs.set(root, rows);
        }
        rows.set(row.id, compact(row));
        this.pruneRuns(rows);
        this.changed(root);
    }
    patchRun(root, id, patch) {
        const trees = root !== undefined ? [[root, this.runs.get(root)]] : [...this.runs.entries()];
        for (const [r, rows] of trees) {
            const row = rows?.get(id);
            if (!rows || !row)
                continue;
            rows.set(id, compact({ ...row, ...patch }));
            this.pruneRuns(rows);
            this.changed(r);
            return;
        }
    }
    dropRun(root, id) {
        if (this.runs.get(root)?.delete(id))
            this.changed(root);
    }
    pruneRuns(rows) {
        const keep = this.config.panel?.keepEnded ?? 10;
        const done = [...rows.values()].filter(r => r.state === 'ended' || r.state === 'dropped');
        if (done.length <= keep)
            return;
        done.sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0));
        for (const r of done.slice(0, done.length - keep))
            rows.delete(r.id);
    }
    /** Root agent ended: publish its last state, then free the bookkeeping. */
    forgetRoot(root) {
        // Release point of session-level usage (rows, rolling hit windows, cursors); global totals stay.
        this.usage.forgetRoot(root);
        this.runs.delete(root);
        this.rootAgents.delete(root);
        // Called for every disposed agent: a parent's composed child names and a root's load entries end with it.
        this.childNames.delete(root);
        this.tracker.forgetRoot(root);
        this.publisher?.forget(root);
    }
    /** The panel snapshot of one tree (also the data behind `/swarm-status`). */
    status(root) {
        const agent = this.rootAgent(root);
        const tree = agent ? this.treeFree(agent, root) : { running: 0, limit: (() => { try {
                return this.ctx.subagents.maxActiveSubagents;
            }
            catch {
                return 0;
            } })() };
        const queuedByTier = (tier) => this.pending.filter(p => p.root === root && p.requestedTier === tier).length;
        const tiers = ['cheap', 'standard', 'strong'].map(tier => ({
            tier, running: this.tracker.tierLoad(root, tier), max: this.config.tiers[tier].maxConcurrent, queued: queuedByTier(tier),
        }));
        const rows = [...this.runs.get(root)?.values() ?? []];
        const order = { running: 0, queued: 1, ended: 2, dropped: 2 };
        rows.sort((a, b) => order[a.state] - order[b.state]
            || (order[a.state] === 2 ? (b.endedAt ?? 0) - (a.endedAt ?? 0) : (a.startedAt ?? a.queuedAt ?? 0) - (b.startedAt ?? b.queuedAt ?? 0)));
        const records = this.ledger.records.filter(r => r.root === root);
        const recent = this.config.panel?.recent ?? 10;
        const warnings = records.filter(r => r.outcome === 'native-warned' || r.outcome === 'native-denied').slice(-5)
            .map(r => ({ at: r.at, outcome: r.outcome, text: (r.notes[0] ?? '').replace(/^dsh-swarm[：:] ?/, '').slice(0, 300) }));
        const ledger = records.slice(-recent).map(r => compact({
            at: r.at, outcome: r.outcome, taskType: r.taskType, difficulty: r.difficulty, requestedTier: r.requestedTier, depth: r.depth,
            tier: r.tier, profile: r.profile, effort: r.effort, child: r.child, note: r.notes[0]?.slice(0, 100),
        }));
        const maxDepth = this.maxDepth();
        const usage = this.usageStatus(root);
        return {
            v: STATUS_VERSION, root, at: this.now(), tiers,
            high: { running: this.tracker.highLoad(root), max: this.effort.highConcurrency, threshold: this.effort.highThreshold },
            tree: { running: tree.running, limit: tree.limit, ...maxDepth !== undefined ? { maxDepth } : {} },
            runs: rows, warnings: [...warnings, ...this.versionNotices], ledger,
            ...usage ? { usage } : {},
        };
    }
    /** Working directory of the tree's root agent: where a relative ledger path is resolved. */
    ledgerCwd(agent) {
        if (!agent)
            return undefined;
        let root = agent;
        try {
            root = this.ctx.subagents.rootOf(agent) ?? agent;
        }
        catch { /* keep agent */ }
        try {
            return this.cwdOf(root);
        }
        catch {
            return undefined;
        }
    }
    /**
     * The Host allowlist as it is now. The Host service never returns an empty list: it throws when the setting is on
     * but the list is empty or malformed, so an empty list is treated the same way.
     */
    allowlist() {
        try {
            const routes = this.ctx.get('subagentModelSelection')?.allowedRoutes();
            if (!routes)
                return { kind: 'off' };
            if (routes.length === 0)
                return { kind: 'invalid', error: tr(this.config.language)('白名单设置已开启但列表为空', 'the allowlist setting is on but the list is empty') };
            return { kind: 'routes', routes };
        }
        catch (error) {
            return { kind: 'invalid', error: error instanceof Error ? error.message : String(error) };
        }
    }
    /** The allowlist routes, or undefined when there is none to apply (setting off or invalid). */
    allowedRoutes() {
        const allowlist = this.allowlist();
        return allowlist.kind === 'routes' ? allowlist.routes : undefined;
    }
    /** With `root`, the profile as that tree's routing sees it (cache-hit folded cost). */
    profileByRoute(route, root) {
        return (root ? this.profilesFor(root) : this.profiles).find(p => p.route.provider === route.provider && p.route.model === route.model);
    }
    // ── measured usage and cache hit ratio ─────────────────────────────────
    /**
     * Fold new events of this tree's running children (O(new events) per child). Awaited before every routing
     * decision that can await; never throws (a failed read only warns, routing then uses what was folded).
     */
    async refreshUsage(root) {
        try {
            if (await this.usage.refresh(root)) {
                this.usageDirty = true;
                this.changed(root);
            }
        }
        catch (error) {
            this.log.warn(tr(this.config.language)(`dsh-swarm: 用量汇总失败：${String(error?.message ?? error)}`, `dsh-swarm: usage fold failed: ${String(error?.message ?? error)}`));
        }
    }
    /**
     * Child finished: fold its remaining events, mark it ended, then save the global totals if anything was
     * counted since the last save. Runs detached from the settlement path; failures only warn.
     */
    async endUsage(childId) {
        const root = this.usage.rootOfChild(childId);
        try {
            if (await this.usage.end(childId))
                this.usageDirty = true;
        }
        catch (error) {
            this.log.warn(tr(this.config.language)(`dsh-swarm: 用量汇总失败：${String(error?.message ?? error)}`, `dsh-swarm: usage fold failed: ${String(error?.message ?? error)}`));
        }
        if (root)
            this.changed(root);
        if (this.usageDirty) {
            this.usageDirty = false;
            await this.usage.store.persist();
        }
    }
    /** Cache hit ratio for one profile in one tree: hand-written values first, then measurements (see chooseHitRatio). */
    hitFor(root, profile) {
        const cfg = this.config.usage;
        const win = this.usage.window(root, profile.id);
        const g = this.usage.store.get(profile.id);
        return chooseHitRatio({
            ...typeof profile.cacheHitRatio === 'number' ? { profile: profile.cacheHitRatio } : {},
            ...typeof cfg?.cacheHitRatio === 'number' ? { global: cfg.cacheHitRatio } : {},
            ...win ? { session: { calls: win.calls, ratio: win.ratio() } } : {},
            ...g ? { measured: { calls: g.calls, ratio: hitRatio(g) } } : {},
            minCalls: cfg?.minCalls ?? 20,
        });
    }
    /**
     * Cache hit ratio outside any tree, as the settings page shows it: hand-written values first, then the
     * global measured total. A session window needs a tree root, which a settings page does not have.
     */
    globalHit(profile) {
        const cfg = this.config.usage;
        const g = this.usage.store.get(profile.id);
        return chooseHitRatio({
            ...typeof profile.cacheHitRatio === 'number' ? { profile: profile.cacheHitRatio } : {},
            ...typeof cfg?.cacheHitRatio === 'number' ? { global: cfg.cacheHitRatio } : {},
            ...g ? { measured: { calls: g.calls, ratio: hitRatio(g) } } : {},
            minCalls: cfg?.minCalls ?? 20,
        });
    }
    /** Working directories of the tree roots seen so far: where a relative `ledger.file` is written. */
    ledgerCwds() {
        const out = new Set();
        for (const agent of this.rootAgents.values()) {
            try {
                out.add(this.cwdOf(agent));
            }
            catch { /* the agent is gone */ }
        }
        return [...out];
    }
    /**
     * Profiles as this tree's routing sees them: priced with a cache-read price and a non-zero hit ratio,
     * cost and effort factors are folded (`withCacheHit`; the tier stays the list-price tier, so the prompt and
     * the routing name the same tier); everything else is the shared object itself.
     * With no cache price or hit ratio 0 the result is `this.profiles` unchanged.
     */
    profilesFor(root) {
        let changed = false;
        const out = this.profiles.map((p) => {
            if (!p.price || p.price.cacheRead === undefined)
                return p;
            const q = withCacheHit(p, this.hitFor(root, p), this.effort);
            if (q !== p)
                changed = true;
            return q;
        });
        return changed ? out : this.profiles;
    }
    /** Panel block: per-child tokens and spend of this tree; undefined while no child is followed. */
    usageStatus(root) {
        const children = this.usage.children(root);
        if (!children.length)
            return undefined;
        const priceOf = (route) => this.profiles.find(p => routeKey(p.route) === route)?.price;
        const total = emptyTotals();
        let cost = 0;
        // Priced only when some route with calls has a price; a total of unpriced routes is unknown, not zero.
        let anyPriced = false;
        const unpriced = new Set();
        const rows = children.map((c) => {
            const t = emptyTotals();
            for (const x of Object.values(c.byRoute))
                addTotals(t, x);
            addTotals(total, t);
            const priced = priceRoutes(c.byRoute, priceOf);
            for (const u of priced.unpriced)
                unpriced.add(u);
            cost += priced.cost;
            if (t.calls > 0 && priced.unpriced.length < Object.keys(c.byRoute).length)
                anyPriced = true;
            const hit = hitRatio(t);
            return compact({
                id: c.id, name: c.name, profile: c.profile, calls: t.calls, input: t.inputTokens, cacheRead: t.cacheReadTokens, cacheWrite: t.cacheWriteTokens,
                output: t.outputTokens, reasoning: t.reasoningTokens,
                cost: t.calls > 0 && priced.unpriced.length < Object.keys(c.byRoute).length ? round6(priced.cost) : undefined,
                unpriced: priced.unpriced.length ? true : undefined, hit: hit === undefined ? undefined : round4(hit),
                unknown: c.unknown ? true : undefined, skipped: c.skipped || undefined, ended: c.ended,
            });
        });
        const hit = hitRatio(total);
        return {
            total: compact({ calls: total.calls, input: total.inputTokens, cacheRead: total.cacheReadTokens, cacheWrite: total.cacheWriteTokens, output: total.outputTokens, reasoning: total.reasoningTokens, cost: anyPriced ? round6(cost) : undefined, hit: hit === undefined ? undefined : round4(hit), unpriced: [...unpriced] }),
            rows,
        };
    }
    // ── tree facts ──────────────────────────────────────────────────────────
    rootId(agent) {
        let root = agent;
        try {
            root = this.ctx.subagents.rootOf(agent) ?? agent;
        }
        catch { /* keep agent */ }
        if (this.publisher && !this.rootAgents.has(root.id))
            this.rootAgents.set(root.id, root);
        return root.id;
    }
    maxDepth() {
        try {
            return this.ctx.subagents.resolveMaxDepth();
        }
        catch {
            return undefined;
        }
    }
    /** The agent's own effort: its recorded/explicit selection, else the profile's model default. */
    agentEffort(agent) {
        const route = currentRoute(agent);
        if (route?.reasoningEffort)
            return { id: route.reasoningEffort, source: 'selected' };
        const def = route && this.profileByRoute(route)?.defaultEffort;
        return def ? { id: def, source: 'model-default' } : { source: 'unknown' };
    }
    /** Highest effort a child of `parent` may run at: depth ceiling and (optionally) the parent's own effort. */
    effortCeiling(parent) {
        const parentDepth = depthOf(parent);
        const childDepth = parentDepth + 1;
        let best;
        const d = depthCeiling(this.effort.ceilingByDepth, childDepth);
        const dr = canonicalRank(d);
        if (d && dr !== undefined)
            best = { id: d, why: this.config.language === 'en' ? `depth ${childDepth} ceiling` : `深度 ${childDepth} 上限`, rank: dr };
        if (this.effort.childNotAboveParent && (parentDepth >= 1 || this.effort.parentCapAppliesToRoot)) {
            const own = this.agentEffort(parent);
            const r = canonicalRank(own.id);
            if (own.id && r !== undefined && (!best || r < best.rank))
                best = { id: own.id, why: this.config.language === 'en' ? 'a child is not above its parent' : '子级不高于父级', rank: r };
        }
        return best ? { id: best.id, why: best.why } : undefined;
    }
    treeFree(agent, root) {
        try {
            const cap = this.ctx.subagents.capacityOf(agent);
            return { free: cap.limit - cap.running - this.tracker.reservedCount(root), running: cap.running, limit: cap.limit };
        }
        catch {
            const limit = this.ctx.subagents.maxActiveSubagents;
            return { free: limit - this.tracker.reservedCount(root), running: 0, limit };
        }
    }
    // ── prompt ──────────────────────────────────────────────────────────────
    policyText(agent) {
        if (!agent || !this.config.enabled)
            return '';
        void this.reloadIfAllowlistChanged(); // synchronous caller: starts the reload, this text uses the current profiles
        const depth = depthOf(agent);
        const nativeTakeover = this.config.nativeSubagent === 'takeover';
        const escalation = this.config.escalation?.relay !== false;
        if (depth > 0)
            return childPolicy(depth, this.config.language, this.config.toolName, nativeTakeover, escalation);
        if (!this.config.rootPolicy)
            return '';
        return rootPolicy({
            toolName: this.config.toolName, tiers: this.config.tiers, taskTypes: this.taskTypes,
            // The shared profiles, not this tree's cache-hit-folded view: the root policy is a stable system prompt, and the folded cost and tier move as children finish.
            profiles: this.loaded ? this.profiles : [],
            minStrongReasonChars: this.config.selection.minStrongReasonChars, isolation: this.config.isolation.enabled, language: this.config.language,
            effort: this.effort, nativeTakeover, escalation, reportFile: this.config.result?.reportFile !== false,
        });
    }
    depthText(agent) {
        if (!agent || !this.config.enabled || !this.config.depthContext)
            return '';
        void this.reloadIfAllowlistChanged();
        const root = this.rootId(agent);
        const t = this.treeFree(agent, root);
        const ceiling = this.effortCeiling(agent);
        const cr = canonicalRank(ceiling?.id);
        const offered = offeredEfforts(this.profiles).filter(id => cr === undefined || (canonicalRank(id) ?? 0) <= cr);
        const maxDepth = this.maxDepth();
        const canDelegate = maxDepth === undefined || depthOf(agent) < maxDepth;
        const route = canDelegate ? currentRoute(agent) : undefined;
        const profile = route && this.profileByRoute(route, root);
        const effortId = this.agentEffort(agent).id;
        const text = depthContext({
            depth: depthOf(agent), maxDepth, toolName: this.config.toolName, running: t.running, limit: t.limit,
            load: this.tracker.snapshot(root), tiers: this.config.tiers, language: this.config.language,
            effort: {
                own: effortId, offered, ...ceiling ? { ceiling } : {},
                highLoad: this.tracker.highLoad(root), highCap: this.effort.highConcurrency, highThreshold: this.effort.highThreshold,
            },
            // Effective cost as the dispatch result reports it (cost × effort factor on the tree's folded profile), so the two compare.
            ...profile ? { self: { id: profile.id, cost: profile.cost, ...effortId ? { effort: effortId, effective: profile.cost * factorFor(profile, effortId, this.effort.costFactors) } : {} } } : {},
        });
        const prices = canDelegate ? this.priceText(root) : '';
        return prices ? `${text}\n${prices}` : text;
    }
    // ── delegate ────────────────────────────────────────────────────────────
    decide(args, parent, root, exclude, allowDowngrade = false) {
        this.ensurePrices();
        void this.reloadIfAllowlistChanged();
        // Synchronous: callers that can await fold running children first (delegate, act retry). The queue drain
        // and the settlement auto-retry run synchronously and use the windows as last folded.
        const allowlist = this.allowlist();
        // The Host rejects every dispatch that names a model while the setting is invalid; do not fall back to inheriting the parent's model, which would bypass the tiers.
        if (allowlist.kind === 'invalid')
            return { kind: 'reject', notes: [allowlistInvalidText(allowlist.error, this.config.language)] };
        const allowed = allowlist.kind === 'routes' ? allowlist.routes : undefined;
        // With queuing off there is nothing to wait in, so queue-then-downgrade downgrades at once.
        const downgrade = allowDowngrade || !this.config.queue.enabled;
        return select({ taskType: args.task_type, difficulty: args.difficulty ?? 'medium', reason: args.reason ?? '', ...args.profile ? { profile: args.profile } : {}, ...args.reasoning_effort ? { effort: args.reasoning_effort } : {}, ...downgrade ? { allowDowngrade: true } : {} }, {
            profiles: this.profilesFor(root), taskTypes: this.taskTypes, tiers: this.config.tiers, policy: this.config.selection,
            ...allowed ? { allowed: (r) => allowed.some(a => a.provider === r.provider && a.model === r.model) } : {},
            healthy: p => this.health.healthy(routeKey(p.route)),
            tierLoad: tier => this.tracker.tierLoad(root, tier),
            profileLoad: id => this.tracker.profileLoad(root, id),
            treeFree: this.treeFree(parent, root).free,
            ...exclude ? { exclude } : {},
            effort: this.effortContext(parent, root),
            language: this.config.language,
        });
    }
    effortContext(parent, root) {
        const ceiling = this.effortCeiling(parent);
        return { policy: this.effort, ...ceiling ? { ceiling } : {}, highLoad: this.tracker.highLoad(root) };
    }
    record(parent, root, args, partial) {
        this.ledger.add({
            at: new Date(this.now()).toISOString(), root, parent: parent.id, depth: depthOf(parent) + 1, taskType: args.task_type,
            difficulty: args.difficulty ?? 'medium', reason: args.reason ?? '', notes: [], ...partial,
        }, this.ledgerCwd(parent));
    }
    async delegate(args, parent, signal) {
        const L = tr(this.config.language);
        if (!await this.waitReady())
            this.log.warn(L('dsh-swarm: 档案仍在加载（价格表或榜单拉取中），这次先按已有档案选路', 'dsh-swarm: profiles are still loading (price table or boards being fetched); routing with the profiles available now'));
        await this.reloadIfAllowlistChanged();
        const maxDepth = this.maxDepth();
        const depth = depthOf(parent);
        if (maxDepth !== undefined && depth + 1 > maxDepth) {
            throw new Error(L(`委派深度已到上限：当前 ${depth}，上限 ${maxDepth}。不要再委派，直接完成这项工作。`, `Delegation depth limit reached: current ${depth}, limit ${maxDepth}. Do not delegate further; finish this work yourself.`));
        }
        const root = this.rootId(parent);
        if (this.profiles.length === 0) {
            // No profiles: delegate still works, the child inherits the parent's route.
            const notes = [L('没有模型档案，子代理继承父级模型。', 'No model profiles; the subagent inherits the parent model.')];
            let effort;
            if (args.reasoning_effort) {
                const ceiling = this.effortCeiling(parent);
                let id = args.reasoning_effort;
                const r = canonicalRank(id);
                const cr = canonicalRank(ceiling?.id);
                if (ceiling && r !== undefined && cr !== undefined && r > cr) {
                    notes.push(L(`思考强度 ${id} 超过上限 ${ceiling.id}（${ceiling.why}），按 ${ceiling.id} 派。`, `Reasoning effort ${id} exceeds the ceiling ${ceiling.id} (${ceiling.why}); dispatching at ${ceiling.id}.`));
                    id = ceiling.id;
                }
                effort = { id, requested: args.reasoning_effort, source: 'explicit', factor: 1, effectiveCost: 0, accountingTier: 'standard', high: (canonicalRank(id) ?? 0) >= (canonicalRank(this.effort.highThreshold) ?? 4) };
                notes.push(L('没有档案信息，无法核对该模型是否支持这个强度；不支持时 DSH 会拒绝启动。', 'No profile information, so support for this effort cannot be checked; DSH rejects the start if it is unsupported.'));
            }
            return this.startOn(args, parent, root, undefined, 'standard', 'standard', notes, signal, 0, new Set(), effort);
        }
        // Steps finished by running children count before this routing decision.
        await this.refreshUsage(root);
        const decision = this.decide(args, parent, root);
        return this.act(decision, args, parent, root, signal, 0, new Set());
    }
    async act(decision, args, parent, root, signal, attempt, tried) {
        const L = tr(this.config.language);
        if (decision.kind === 'reject') {
            this.record(parent, root, args, { outcome: 'rejected', requestedTier: '-', notes: decision.notes });
            throw new Error(L(`没有派出去：${decision.notes.join(' ')}`, `Not dispatched: ${decision.notes.join(' ')}`));
        }
        if (decision.kind === 'queue') {
            if (!this.config.queue.enabled) {
                this.record(parent, root, args, { outcome: 'rejected', requestedTier: decision.requestedTier, notes: decision.notes });
                throw new Error(L(`没有派出去：${decision.notes.join(' ')} 排队已关闭；等已有子代理完成后再派，或自己先做。`, `Not dispatched: ${decision.notes.join(' ')} Queuing is off; wait for running subagents to finish before dispatching again, or do the work yourself first.`));
            }
            const ticket = `q${++this.seq}`;
            const tierHold = this.config.selection.onTierFull === 'queue-then-downgrade' && this.treeFree(parent, root).free > 0;
            const enqueuedAt = this.now();
            this.pending.push({ ticket, args, parent, root, enqueuedAt, controller: new AbortController(), tierHold, requestedTier: decision.requestedTier });
            this.setRun(root, { id: ticket, source: 'swarm', state: 'queued', description: args.description, taskType: args.task_type, difficulty: args.difficulty ?? 'medium', requestedTier: decision.requestedTier, depth: depthOf(parent) + 1, queuedAt: enqueuedAt });
            const position = this.pending.filter(p => p.root === root).length;
            const holdNote = tierHold ? L(`等待超过 ${Math.round(this.config.queue.downgradeAfterMs / 1000)} 秒仍满就自动降档启动。`, `if it is still full after ${Math.round(this.config.queue.downgradeAfterMs / 1000)} seconds, it starts automatically at a lower tier.`) : '';
            if (tierHold)
                this.schedule(root, this.config.queue.downgradeAfterMs + 50);
            this.schedule(root, this.config.queue.maxWaitMs + 50);
            this.record(parent, root, args, { outcome: 'queued', requestedTier: decision.requestedTier, notes: decision.notes });
            return { kind: 'queued', ticket, position, requested_tier: decision.requestedTier,
                notes: [...decision.notes, L(`已排队（第 ${position} 位），有空位时自动启动${holdNote ? `；${holdNote}` : '。'}完成后照常通知你。不要重复派发；没别的事就结束本轮。`, `Queued (position ${position}); it starts automatically when a slot is free${holdNote ? `; ${holdNote}` : '.'} You are notified on completion as usual. Do not dispatch it again; if there is nothing else to do, end this turn.`)] };
        }
        tried.add(decision.profile.id);
        try {
            return await this.startOn(args, parent, root, decision.profile, decision.tier, decision.requestedTier, decision.notes, signal, attempt, tried, decision.effort);
        }
        catch (error) {
            const message = String(error.message ?? error);
            const code = error.code;
            if (code === 'ACTIVATION_LIMIT_REACHED')
                return this.act({ kind: 'queue', requestedTier: decision.requestedTier, notes: [...decision.notes, L('子代理树已满。', 'The subagent tree is full.')] }, args, parent, root, signal, attempt, tried);
            if (isProviderFailure(message) || /MODEL|LLM_|route/i.test(code ?? '')) {
                this.health.markDown(routeKey(decision.profile.route), message);
                if (attempt < this.config.health.maxRetries) {
                    await this.refreshUsage(root);
                    const next = this.decide(args, parent, root, tried);
                    if (next.kind === 'start')
                        next.notes.unshift(L(`${decision.profile.id} 启动失败（${message.slice(0, 120)}），改用同类备选。`, `${decision.profile.id} failed to start (${message.slice(0, 120)}); using a similar alternative.`));
                    return this.act(next, args, parent, root, signal, attempt + 1, tried);
                }
            }
            throw error;
        }
    }
    async startOn(args, parent, root, profile, tier, requestedTier, notes, signal, attempt, tried, effort) {
        const slot = effort?.accountingTier ?? tier;
        const reservation = this.tracker.reserve(root, { tier: slot, profileId: profile?.id ?? '(inherit)', ...effort?.id ? { effort: effort.id } : {}, ...effort?.high ? { high: true } : {} });
        // A reserved child id lets subagent/start recognize this child; rc.1 allows it only for local (continuable) backends.
        const local = (() => { try {
            return this.ctx.subagents.getProvider(this.config.provider)?.continuable === true;
        }
        catch {
            return false;
        } })();
        const childId = local ? randomUUID() : undefined;
        if (childId)
            this.expecting.add(childId);
        let worktree;
        let prompt = args.prompt;
        // Set once the child exists: a failure before that leaves a worktree nobody works in.
        let activated = false;
        try {
            if (args.isolation === 'worktree' && this.config.isolation.enabled) {
                const cwd = this.cwdOf(parent);
                const name = (args.name ?? `w${++this.worktreeSeq}`).replace(/[^a-z0-9-]/gi, '-').toLowerCase();
                worktree = await createWorktree({ cwd, root: this.config.isolation.root, branchPrefix: this.config.isolation.branchPrefix, base: this.config.isolation.base, run: this.runIdOf(root), name: attempt > 0 ? `${name}-r${attempt}` : name, language: this.config.language });
                prompt += this.config.language === 'en'
                    ? `\n\n[dsh-swarm] You are working in a separate git worktree: ${worktree.path} (branch ${worktree.branch}). Change files only in this directory. Commit on that branch when you finish if you can; uncommitted changes are committed by the lead before merging. State in your final answer: which files changed, test results, unfinished items.`
                    : `\n\n[dsh-swarm] 你在独立的 git worktree 里工作：${worktree.path}（分支 ${worktree.branch}）。只改这个目录。完成后尽量在该分支提交；没提交的改动会在合并前由主代理代为提交。最终回答写明：改了哪些文件、测试结果、未完成项。`;
            }
            // Structured reports only where the provider can enforce the schema; otherwise it would refuse the start.
            let outputSchema;
            if (this.config.result?.structured === true) {
                const caps = (() => { try {
                    return this.ctx.subagents.getProvider(this.config.provider)?.capabilities;
                }
                catch {
                    return undefined;
                } })();
                if (caps?.outputSchema === true) {
                    outputSchema = RESULT_SCHEMA;
                    prompt += structuredPromptSuffix(this.config.language);
                }
                else {
                    notes.push(tr(this.config.language)(`result.structured 已开启，但子代理提供方 ${this.config.provider} 不支持 outputSchema，这次按普通文本回报。`, `result.structured is on, but the subagent provider ${this.config.provider} does not support outputSchema; reporting as plain text this time.`));
                }
            }
            const hit = profile?.price?.cacheRead !== undefined && !userWrittenCost(profile) ? this.hitFor(root, profile) : undefined;
            if (hit && hit.ratio > 0)
                notes.push(tr(this.config.language)(`缓存命中率 ${Math.round(hit.ratio * 1000) / 1000}（来源 ${hit.source}${hit.calls !== undefined ? `，${hit.calls} 次调用` : ''}）已计入有效成本。`, `Cache hit ratio ${Math.round(hit.ratio * 1000) / 1000} (source ${hit.source}${hit.calls !== undefined ? `, ${hit.calls} calls` : ''}) is counted in the effective cost.`));
            const maxDepth = this.maxDepth();
            const effortId = effort ? effort.id : profile?.pinnedEffort;
            const agentOptions = profile
                ? { provider: profile.route.provider, model: profile.route.model, ...effortId ? { reasoningEffort: effortId } : {} }
                : effortId ? { reasoningEffort: effortId } : undefined;
            const taken = this.config.naming.suffix ? this.childNames.get(parent.id) ?? new Set() : undefined;
            const childName = taken
                ? composeName({ ...args.name ? { name: args.name } : {}, taskType: args.task_type, ...profile ? { profileId: profile.id } : {}, allProfileIds: this.profiles.map(p => p.id), ...effortId ? { effort: effortId } : {}, attempt, taken })
                : args.name ? (attempt > 0 ? `${args.name}-r${attempt}`.slice(0, 32) : args.name) : undefined;
            // Recorded before the start: a refused start may still hold the name on the host side.
            if (taken && childName) {
                taken.add(childName);
                this.childNames.set(parent.id, taken);
            }
            // The child gets a path only; the file itself is created by the child when it has a lot to report.
            let reportFile;
            if (this.config.result?.reportFile !== false) {
                const dir = join(worktree ? worktree.path : this.cwdOf(parent), '.dsh-swarm', 'reports');
                try {
                    await ensureRunDir(dir);
                    reportFile = join(dir, reportFileName(childName, args.task_type));
                    prompt += reportPromptSuffix(this.config.language, reportFile);
                }
                catch (error) {
                    notes.push(tr(this.config.language)(`报告文件目录创建失败（${String(error?.message ?? error)}），这次不提供报告文件。`, `Could not create the report directory (${String(error?.message ?? error)}); no report file is offered this time.`));
                }
            }
            const activation = await this.ctx.subagents.startActivation({
                ...childId ? { childId: childId } : {},
                provider: this.config.provider,
                label: args.description,
                ...childName ? { name: childName } : {},
                prompt: [{ type: 'text', text: prompt }],
                parent,
                ...agentOptions ? { agentOptions } : {},
                ...maxDepth !== undefined ? { maxDepth } : {},
                ...worktree ? { cwd: worktree.path } : {},
                ...outputSchema ? { outputSchema: outputSchema } : {},
                signal,
                delivery: 'parent',
            });
            activated = true;
            if (worktree)
                this.worktrees.set(root, [...this.worktrees.get(root) ?? [], worktree]);
            reservation.bind(activation.childId);
            this.usage.track(root, activation.childId, { name: activation.name, ...profile ? { profileId: profile.id, defaultRoute: routeKey(profile.route) } : {} });
            const started = { childId: activation.childId, name: activation.name, root, parent, args, ...profile ? { profile } : {}, tier, attempt, tried, ...worktree ? { worktree } : {}, ...reportFile ? { reportFile } : {} };
            this.started.set(activation.childId, started);
            const origin = this.queueOrigin.get(args);
            if (origin) {
                this.queueOrigin.delete(args);
                this.dropRun(root, origin.ticket);
            }
            this.setRun(root, {
                id: activation.childId, name: activation.name, description: args.description, source: 'swarm', state: 'running',
                ...profile ? { profile: profile.id, model: routeKey(profile.route) } : { profile: '(inherit)' },
                effort: effort?.id ?? profile?.pinnedEffort, tier, requestedTier, downgraded: tierIndex(tier) < tierIndex(requestedTier),
                taskType: args.task_type, difficulty: args.difficulty ?? 'medium', depth: depthOf(parent) + 1,
                ...origin ? { queuedAt: origin.queuedAt } : {}, startedAt: this.now(),
            });
            activation.result.then(result => this.onSettled(started, result), error => this.onSettled(started, { output: [], stopReason: 'error', diagnostic: String(error) }));
            this.record(parent, root, args, {
                outcome: attempt > 0 ? 'retried' : 'started', requestedTier, tier, child: activation.name, notes,
                ...profile ? { profile: profile.id, route: routeKey(profile.route) } : {},
                ...effortFields(effort, profile),
                ...hit ? { cacheHit: hit.ratio, cacheHitSource: hit.source } : {},
            });
            return {
                kind: 'activation', name: activation.name, tier, profile: profile?.id ?? '(inherit)', requested_tier: requestedTier, notes,
                ...worktree ? { worktree: worktree.path, branch: worktree.branch } : {},
                ...effort ? {
                    ...effort.id ? { effort: effort.id } : {}, requested_effort: effort.requested, effort_source: effort.source,
                    ...profile ? { effective_cost: effort.effectiveCost, accounting_tier: effort.accountingTier } : {},
                } : profile?.pinnedEffort ? { effort: profile.pinnedEffort } : {},
                ...hit ? { cache_hit: hit } : {},
                ...outputSchema ? { structured: true } : {},
            };
        }
        catch (error) {
            reservation.release();
            if (worktree && !activated)
                await this.discardWorktree(worktree);
            throw error;
        }
        finally {
            if (childId)
                this.expecting.delete(childId);
        }
    }
    /** Remove the worktree and branch of a start that failed, so the failure leaves nothing behind and a retry can reuse the name. */
    async discardWorktree(entry) {
        const failures = await removeWorktree(entry);
        if (failures.length > 0)
            this.log.warn(tr(this.config.language)(`dsh-swarm: 启动失败后清理 worktree ${entry.path} 没有完全成功：${failures.join('；')}`, `dsh-swarm: cleaning up worktree ${entry.path} after a failed start was incomplete: ${failures.join('; ')}`));
    }
    runIdOf(root) {
        return root.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase() || 'run';
    }
    cwdOf(agent) {
        try {
            const wd = this.ctx.get('workingDirectory');
            if (wd)
                return wd.get(agent.session);
        }
        catch { /* fall through */ }
        return agent.session?.header?.cwd ?? process.cwd();
    }
    notify(agent, text, wake) {
        const message = { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'dsh-swarm', form: 'notice', summary: 'dsh-swarm' } };
        try {
            if (this.ctx.get('agents')?.get(agent.id) !== agent)
                return;
            if (wake)
                agent.steer(message);
            else
                agent.inject(message);
        }
        catch (error) {
            this.log.warn(tr(this.config.language)(`dsh-swarm: 通知发送失败：${String(error)}`, `dsh-swarm: notice failed: ${String(error)}`));
        }
    }
    onSettled(started, result) {
        this.started.delete(started.childId);
        this.tracker.end(started.root, started.childId);
        void this.endUsage(started.childId);
        this.patchRun(started.root, started.childId, { state: 'ended', endedAt: this.now(), stopReason: result.stopReason });
        if (this.config.escalation?.relay !== false)
            this.relayEscalations(started, result);
        if (started.reportFile)
            void this.announceReport(started, started.reportFile);
        // Only the provider's own diagnostic says the route failed; the child's output text may quote any status code or error word.
        const failed = started.profile;
        if (result.stopReason === 'error' && failed && isProviderFailure(result.diagnostic)) {
            this.health.markDown(routeKey(failed.route), (result.diagnostic ?? '').slice(0, 200));
            if (this.config.health.autoRetry && started.attempt < this.config.health.maxRetries && this.ctx.get('agents')?.get(started.parent.id) === started.parent) {
                const L = tr(this.config.language);
                // Any decision goes through act: a full tier queues the retry and no alternative left rejects it, and the parent hears of either.
                const decision = this.decide(started.args, started.parent, started.root, started.tried);
                // With naming.suffix the retry composes a new name from the work name; the started name already carries model and effort.
                const args = this.config.naming.suffix ? started.args : { ...started.args, name: started.args.name ?? started.name.split('/').pop() };
                void this.act(decision, args, started.parent, started.root, new AbortController().signal, started.attempt + 1, started.tried)
                    .then((r) => {
                    this.notify(started.parent, r.kind === 'activation'
                        ? L(`[dsh-swarm] 子代理 ${started.name} 在 ${failed.id} 上因供应商不可用或额度问题失败，已自动改派到 ${r.profile}（${r.tier}），新名字 ${r.name}。不要重复派发，等它的结果。`, `[dsh-swarm] Subagent ${started.name} failed on ${failed.id} because the provider was unavailable or out of quota, and was reassigned to ${r.profile} (${r.tier}) as ${r.name}. Do not dispatch it again; wait for its result.`)
                        : L(`[dsh-swarm] 子代理 ${started.name} 在 ${failed.id} 上因供应商不可用或额度问题失败，自动改派的任务已排队（${r.ticket}），有空位时自动启动。不要重复派发，等它的结果。`, `[dsh-swarm] Subagent ${started.name} failed on ${failed.id} because the provider was unavailable or out of quota; the automatic reassignment is queued (${r.ticket}) and starts when a slot is free. Do not dispatch it again; wait for its result.`), false);
                })
                    .catch((error) => this.notify(started.parent, L(`[dsh-swarm] 子代理 ${started.name} 失败后自动改派也失败：${String(error)}`, `[dsh-swarm] Subagent ${started.name} failed, and the automatic reassignment failed too: ${String(error)}`), true));
            }
        }
        this.drain(started.root);
    }
    /** Tell the parent about the report file when the child wrote one; a missing or empty file says nothing. */
    async announceReport(started, path) {
        const report = await readReport(path);
        if (report !== undefined)
            this.notify(started.parent, reportNotice(this.config.language, started.name, path, report.lines, started.worktree !== undefined, report.outline), false);
    }
    /**
     * swarm_escalate: a subagent registers the operations it needs wider access for. The list is held per
     * agent and relayed when that agent settles (relayEscalations). The lead has its own approval path.
     */
    escalate(agent, requests) {
        const zh = this.config.language === 'zh';
        if (depthOf(agent) === 0) {
            return { registered: 0, total: 0, note: zh ? '主代理不需要登记提权申请：直接用你自己的工具执行，需要时会走审批。' : 'The lead does not register escalation requests: run the operation with your own tools; approval is asked when needed.' };
        }
        const from = this.started.get(agent.id)?.name ?? agent.name ?? agent.id;
        const items = normalizeRequests(requests, from);
        if (items.length === 0)
            throw new Error(zh ? 'swarm_escalate：requests 里没有有效条目，每条都要有非空的 action 和 why。' : 'swarm_escalate: no valid entry in requests; each needs a non-empty action and why.');
        const registered = this.escalations.add(agent.id, items);
        this.escalationRoots.set(agent.id, this.rootId(agent));
        const total = this.escalations.peek(agent.id).length;
        return {
            registered, total,
            note: zh
                ? `已登记 ${registered} 项（重复的已合并），当前共 ${total} 项，你结束时由 dsh-swarm 交给上级。被拒绝的操作不要重试，继续做现有权限能做的事；报告里写一句登记了几项即可。`
                : `Registered ${registered} (duplicates merged); ${total} in total, handed to your parent by dsh-swarm when you finish. Do not retry denied operations; keep doing what your access allows; your report only needs the count.`,
        };
    }
    /**
     * At settlement: the child's registered list plus a structured `escalations` result, deduplicated. An
     * intermediate parent that is still running gets them merged into its own list (they go up when it
     * settles); the lead, or the lead in place of an intermediate that already settled, gets one notice with
     * the full list. With no registered or structured request, a report section is only counted (fallback).
     */
    relayEscalations(started, result) {
        const language = this.config.language;
        this.escalationRoots.delete(started.childId);
        this.escalations.add(started.childId, normalizeRequests(result.structured?.escalations, started.name));
        const list = this.escalations.take(started.childId);
        const parent = started.parent;
        const parentIsLead = depthOf(parent) === 0;
        if (list.length === 0) {
            const count = countEscalations(textOf(result), result.structured);
            if (count > 0)
                this.notify(parent, escalationNotice(started.name, count, parentIsLead, language), false);
            return;
        }
        if (!parentIsLead && this.started.has(parent.id)) {
            this.escalations.add(parent.id, list);
            this.escalationRoots.set(parent.id, started.root);
            this.notify(parent, escalationMergedNotice(started.name, list.length, language), false);
            return;
        }
        const lead = parentIsLead ? parent : this.rootAgent(started.root);
        if (lead)
            this.notify(lead, escalationListNotice(started.name, list, language), false);
    }
    /** Native child observed at start (e.g. via `subagent`): count it under its route's tier. */
    onChildStart(info) {
        if (this.expecting.has(info.id) || this.started.has(info.id) || this.tracker.has(info.id))
            return;
        const child = info.local ? this.ctx.get('agents')?.get(info.id) : undefined;
        if (!child) {
            // External backend (no local Agent): list it on the panel under its parent's tree; it takes no tier slot.
            const parent = this.ctx.get('agents')?.get(info.parentSessionId);
            if (parent) {
                const root = this.rootId(parent);
                this.setRun(root, { id: info.id, name: info.id, source: 'native', state: 'running', model: info.provider, depth: depthOf(parent) + 1, startedAt: this.now() });
                // No readable session: its usage is unknown, not zero.
                this.usage.markUnknown(root, info.id, info.id);
            }
            return;
        }
        const route = currentRoute(child);
        const root = this.rootId(child);
        // The tree's folded view, as selection counts it, so a native child fills the same slot a swarm_delegate child of that model would.
        const profile = route && this.profileByRoute(route, root);
        const effort = route?.reasoningEffort ?? profile?.defaultEffort;
        const high = this.isHigh(effort, profile);
        // Every native child is listed on the panel; only profiled or high-effort ones count toward the slots.
        this.setRun(root, {
            id: info.id, name: child.name ?? info.id, source: 'native', state: 'running',
            ...profile ? { profile: profile.id, tier: profile.tier } : {}, ...route ? { model: routeKey(route) } : {},
            effort, depth: depthOf(child), startedAt: this.now(),
        });
        this.usage.track(root, info.id, { name: child.name ?? info.id, ...profile ? { profileId: profile.id } : {}, ...route ? { defaultRoute: routeKey(route) } : {} });
        if (!profile && !high)
            return;
        this.tracker.add(root, info.id, { ...profile ? { tier: this.slotTier(profile, effort) } : {}, profileId: profile?.id ?? '(native)', ...effort ? { effort } : {}, ...high ? { high: true } : {} });
        this.ledger.add({
            at: new Date(this.now()).toISOString(), root, parent: '-', depth: depthOf(child), child: info.id, taskType: '(native)', difficulty: '-', requestedTier: '-',
            reason: '', outcome: 'native-allowed', notes: [], ...profile ? { tier: profile.tier, profile: profile.id, route: routeKey(profile.route) } : {},
            ...effort ? { effort } : {}, effortSource: route?.reasoningEffort ? 'inherited' : 'default', highEffort: high,
        }, this.ledgerCwd(child));
    }
    /** Tier slot a child of `profile` at `effort` occupies: the model tier raised by the effort's cost band, as selection counts it. */
    slotTier(profile, effort) {
        if (!this.effort.costTierAccounting)
            return profile.tier;
        return accountingTier(profile.tier, profile.cost, factorFor(profile, effort, this.effort.costFactors), this.config.selection.tierThresholds);
    }
    isHigh(effort, profile) {
        const r = profile ? rankOf(profile, effort) : canonicalRank(effort);
        return r !== undefined && r >= (canonicalRank(this.effort.highThreshold) ?? 4);
    }
    onChildEnd(info) {
        if (this.started.has(info.id))
            return;
        void this.endUsage(info.id);
        // A native child that registered requests: hand them to its tree's lead.
        const orphan = this.escalations.take(info.id);
        const orphanRoot = this.escalationRoots.get(info.id);
        this.escalationRoots.delete(info.id);
        if (orphan.length > 0 && orphanRoot && this.config.escalation?.relay !== false) {
            const lead = this.rootAgent(orphanRoot);
            if (lead)
                this.notify(lead, escalationListNotice(orphan[0].from[0] ?? info.id, orphan, this.config.language), false);
        }
        this.patchRun(undefined, info.id, { state: 'ended', endedAt: this.now(), stopReason: info.stopReason });
        this.tracker.end(undefined, info.id);
        for (const root of new Set(this.pending.map(p => p.root)))
            this.drain(root);
    }
    /**
     * Start queued delegations of one tree while capacity allows. FIFO within a requested tier: once an item of a tier
     * cannot start, later items asking for that tier wait behind it, but items for tiers with room are not held up.
     */
    drain(root) {
        const now = this.now();
        const blocked = new Set();
        for (const item of [...this.pending]) {
            if (item.root !== root)
                continue;
            if (this.ctx.get('agents')?.get(item.parent.id) !== item.parent) {
                this.pending.splice(this.pending.indexOf(item), 1);
                this.patchRun(root, item.ticket, { state: 'dropped', endedAt: now, stopReason: 'parent-gone' });
                continue;
            }
            if (now - item.enqueuedAt > this.config.queue.maxWaitMs) {
                this.pending.splice(this.pending.indexOf(item), 1);
                this.patchRun(root, item.ticket, { state: 'dropped', endedAt: now, stopReason: 'queue-timeout' });
                this.record(item.parent, root, item.args, { outcome: 'queue-dropped', requestedTier: '-', notes: [tr(this.config.language)('排队超时', 'queue wait timed out')] });
                this.notify(item.parent, tr(this.config.language)(`[dsh-swarm] 排队的任务「${item.args.description}」（${item.ticket}）等待超时，已取消。需要的话重新派发或自己做。`, `[dsh-swarm] The queued task "${item.args.description}" (${item.ticket}) timed out while waiting and was cancelled. Dispatch it again or do it yourself if still needed.`), true);
                continue;
            }
            if (blocked.has(item.requestedTier))
                continue;
            const waited = now - item.enqueuedAt;
            const downgrade = item.tierHold && waited >= this.config.queue.downgradeAfterMs;
            const decision = this.decide(item.args, item.parent, root, undefined, downgrade);
            if (decision.kind !== 'start') {
                blocked.add(item.requestedTier);
                continue;
            }
            if (downgrade && decision.tier !== decision.requestedTier)
                decision.notes.unshift(tr(this.config.language)(`排队 ${Math.round(waited / 1000)} 秒后 ${decision.requestedTier} 档仍满，降档启动。`, `After queuing for ${Math.round(waited / 1000)} seconds the ${decision.requestedTier} tier is still full; starting at a lower tier.`));
            this.pending.splice(this.pending.indexOf(item), 1);
            this.queueOrigin.set(item.args, { ticket: item.ticket, queuedAt: item.enqueuedAt });
            void this.act(decision, item.args, item.parent, root, item.controller.signal, 0, new Set())
                .then((r) => {
                // The result says where it really started: a failover may have moved it off the decided profile, and a full tree re-queues it instead.
                if (r.kind !== 'activation')
                    return;
                this.record(item.parent, root, item.args, {
                    outcome: 'queue-started', requestedTier: r.requested_tier, tier: r.tier, ...r.profile !== '(inherit)' ? { profile: r.profile } : {}, notes: [item.ticket],
                    ...r.effort ? { effort: r.effort } : {}, ...r.requested_effort ? { requestedEffort: r.requested_effort } : {}, ...r.effort_source ? { effortSource: r.effort_source } : {},
                    ...r.effective_cost !== undefined ? { effectiveCost: r.effective_cost } : {}, ...r.accounting_tier ? { accountingTier: r.accounting_tier } : {},
                });
            })
                .catch((error) => {
                this.queueOrigin.delete(item.args);
                this.patchRun(root, item.ticket, { state: 'dropped', endedAt: this.now(), stopReason: 'start-failed' });
                this.notify(item.parent, tr(this.config.language)(`[dsh-swarm] 排队的任务「${item.args.description}」（${item.ticket}）启动失败：${String(error)}`, `[dsh-swarm] The queued task "${item.args.description}" (${item.ticket}) failed to start: ${String(error)}`), true);
            })
                .finally(() => {
                // Re-queued (tree full again) instead of started: the old ticket row is superseded by the new one.
                if (this.queueOrigin.get(item.args)?.ticket === item.ticket) {
                    this.queueOrigin.delete(item.args);
                    this.dropRun(root, item.ticket);
                }
            });
        }
    }
    pendingCount(root) { return root ? this.pending.filter(p => p.root === root).length : this.pending.length; }
    // ── native subagent guard ───────────────────────────────────────────────
    /**
     * Check a native `subagent` call. Returns the problem (a reason pointing at swarm_delegate), or undefined when
     * the call is fine. `nativeSubagent` decides what happens with it: warn = allow and remind, guard = deny,
     * takeover = every native call is a problem (denied), so all delegation goes through swarm_delegate.
     */
    guardNative(name, rawArgs, agent) {
        if (this.config.nativeSubagent === 'allow' || !agent || !this.config.nativeToolNames.includes(name))
            return undefined;
        const t = this.config.toolName;
        const L = tr(this.config.language);
        if (this.config.nativeSubagent === 'takeover')
            return L(`dsh-swarm：子代理已由 dsh-swarm 接管（nativeSubagent=takeover），原生 ${name} 调用一律拒绝。请改用 \`${t}\`：填 task_type、difficulty、reason，由插件选模型和思考强度。`, `dsh-swarm: subagents are taken over by dsh-swarm (nativeSubagent=takeover); every native ${name} call is denied. Use \`${t}\` instead: pass task_type, difficulty and reason, and the plugin picks the model and reasoning effort.`);
        const args = nativeArgs(rawArgs);
        const root = this.rootId(agent);
        const ep = this.effort;
        const highCapFull = ep.highConcurrency > 0 && this.tracker.highLoad(root) >= ep.highConcurrency;
        const ceiling = this.effortCeiling(agent);
        let profile;
        let effort;
        let inherited = false;
        if (args.provider && args.model) {
            if (this.profiles.length > 0) {
                profile = this.profileByRoute({ provider: args.provider, model: args.model }, root);
                if (!profile)
                    return L(`dsh-swarm：路由 ${args.provider}/${args.model} 不在模型档案里。请改用 \`${t}\`（填 task_type、difficulty、reason，由插件选模型），或把这个模型加进档案。`, `dsh-swarm: route ${args.provider}/${args.model} is not in the model profiles. Use \`${t}\` (pass task_type, difficulty and reason, and the plugin picks the model), or add this model to the profiles.`);
                if (profile.tier === 'strong')
                    return L(`dsh-swarm：${profile.id} 属于 strong 档（≈Pro），需要写理由。请改用 \`${t}\` 并在 reason 里说明为什么便宜档做不好。`, `dsh-swarm: ${profile.id} is in the strong tier (≈Pro) and needs a stated reason. Use \`${t}\` and explain in reason why a cheaper tier will not do.`);
            }
            // rc.1: an explicit route without reasoning_effort clears the parent's effort; the model default applies.
            effort = args.reasoning_effort ?? profile?.defaultEffort;
            // The model default is what runs when no effort is named, so it is held to the ceiling like an explicit one.
            if (effort && ceiling) {
                const r = canonicalRank(effort);
                const cr = canonicalRank(ceiling.id);
                if (r !== undefined && cr !== undefined && r > cr)
                    return L(`dsh-swarm：思考强度 ${effort} 超过上限 ${ceiling.id}（${ceiling.why}）。降低 reasoning_effort，或改用 \`${t}\`（会自动限到上限）。`, `dsh-swarm: reasoning effort ${effort} exceeds the ceiling ${ceiling.id} (${ceiling.why}). Lower reasoning_effort, or use \`${t}\` (it caps to the ceiling automatically).`);
            }
        }
        else {
            const settingsDefault = this.settingsDefaultRoute();
            // rc.1 tool-subagent: the settings default route clears inherited effort; otherwise the child inherits the parent's route and effort.
            const route = settingsDefault ?? currentRoute(agent);
            profile = route && this.profileByRoute(route, root);
            effort = settingsDefault ? profile?.defaultEffort : (currentRoute(agent)?.reasoningEffort ?? profile?.defaultEffort);
            inherited = !settingsDefault;
            if (this.profiles.length > 0 && this.config.denyInheritedStrong && profile?.tier === 'strong')
                return L(`dsh-swarm：不指定模型时，子代理会继承你当前的模型 ${profile.id}（strong 档，≈Pro）。请改用 \`${t}\` 按任务类型选档；确实需要 strong 时在 reason 里写明理由。`, `dsh-swarm: without a model, the subagent inherits your current model ${profile.id} (strong tier, ≈Pro). Use \`${t}\` to pick a tier by task type; if you really need strong, state the reason in reason.`);
        }
        const high = this.isHigh(effort, profile);
        if (high && inherited && !args.reasoning_effort) {
            if (ep.nativeInheritedHigh === 'deny')
                return L(`dsh-swarm：不指定强度时，子代理会继承你当前的思考强度 ${effort}（≥${ep.highThreshold}）。请改用 \`${t}\`（按任务类型给默认强度），或在 subagent 里写明 provider/model/reasoning_effort。`, `dsh-swarm: without an effort, the subagent inherits your current reasoning effort ${effort} (≥${ep.highThreshold}). Use \`${t}\` (it sets a default effort by task type), or state provider/model/reasoning_effort in the subagent call.`);
            if (ep.nativeInheritedHigh === 'deny-when-full' && highCapFull)
                return L(`dsh-swarm：高强度子代理已满（上限 ${ep.highConcurrency}），而这次会继承你的强度 ${effort}。请改用 \`${t}\`（会自动降强度）。`, `dsh-swarm: high-effort subagents are full (limit ${ep.highConcurrency}) and this call would inherit your effort ${effort}. Use \`${t}\` (it lowers the effort automatically).`);
        }
        else if (high && !inherited && highCapFull) {
            return L(`dsh-swarm：高强度子代理已满（≥${ep.highThreshold}，上限 ${ep.highConcurrency}）。降低 reasoning_effort，或改用 \`${t}\`（会自动降强度）。`, `dsh-swarm: high-effort subagents are full (≥${ep.highThreshold}, limit ${ep.highConcurrency}). Lower reasoning_effort, or use \`${t}\` (it lowers the effort automatically).`);
        }
        if (profile) {
            const cap = this.config.tiers[profile.tier].maxConcurrent;
            if (this.tracker.tierLoad(root, profile.tier) >= cap)
                return L(`dsh-swarm：${profile.tier} 档已满（上限 ${cap}）。等已有子代理完成，或改用 \`${t}\`（会自动降档或排队）。`, `dsh-swarm: the ${profile.tier} tier is full (limit ${cap}). Wait for running subagents to finish, or use \`${t}\` (it downgrades or queues automatically).`);
        }
        return undefined;
    }
    /** The Host default route for subagents started without a model, if the setting names one. */
    settingsDefaultRoute() {
        try {
            return this.ctx.get('subagentModelSelection')?.defaultRoute();
        }
        catch {
            return undefined;
        }
    }
    /**
     * A native call without a model runs on the Host default route, else on the caller's own route; a fork always
     * runs on the caller's route. The Host checks its allowlist only for routes a call names, so a caller on an
     * unchecked model would pass it on to the child. Such a call is denied in every mode but `allow` (it bypasses
     * the Host setting, not just a routing hint), with the ways out. Undefined when the call names a model, the
     * allowlist is off or invalid, or the route is unknown.
     */
    inheritedOffAllowlist(name, rawArgs, agent) {
        if (this.config.nativeSubagent === 'allow' || !agent)
            return undefined;
        const fork = this.config.forkToolNames.includes(name);
        if (!fork && !this.config.nativeToolNames.includes(name))
            return undefined;
        const args = nativeArgs(rawArgs);
        if (!fork && args.provider && args.model)
            return undefined;
        const allowed = this.allowedRoutes();
        const route = allowed && (fork ? currentRoute(agent) : this.settingsDefaultRoute() ?? currentRoute(agent));
        if (!allowed || !route || allowed.some(r => r.provider === route.provider && r.model === route.model))
            return undefined;
        const m = `${route.provider}/${route.model}`;
        const t = this.config.toolName;
        const L = tr(this.config.language);
        const name2 = L(`在 ${name} 里写明白名单里的 provider/model；`, `name an allowlisted provider/model in ${name}; `);
        return L(`dsh-swarm：子代理会沿用 ${m}，它不在宿主的子代理模型白名单里，已拒绝。可以：改用 \`${t}\`，按档案选模型，不受当前模型影响；${fork ? '' : name2}或请用户在 DSH 设置的子代理模型列表里勾选 ${m}。`, `dsh-swarm: the subagent would run on ${m}, which is not in the Host subagent model allowlist; denied. Options: use \`${t}\`, which picks a profiled model regardless of the current one; ${fork ? '' : name2}or ask the user to check ${m} in the DSH subagent model list.`);
    }
    // ── merge ───────────────────────────────────────────────────────────────
    async merge(agent, names, cleanup) {
        const root = this.rootId(agent);
        const all = this.worktrees.get(root) ?? [];
        const chosen = names?.length ? all.filter(e => names.includes(e.name) || names.includes(e.branch)) : all;
        const L = tr(this.config.language);
        if (chosen.length === 0)
            return { merged: [], conflicts: [], skipped: [], error: L('这个会话没有可合并的 worktree。', 'This session has no worktree to merge.') };
        const busy = chosen.filter(e => [...this.started.values()].some(s => s.worktree === e));
        if (busy.length > 0)
            return { merged: [], conflicts: [], skipped: busy.map(e => ({ name: e.name, branch: e.branch, why: L('子代理还在运行', 'subagent still running') })), error: L('还有子代理在这些 worktree 里运行；等它们完成后再合并。', 'Subagents are still running in these worktrees; merge after they finish.') };
        return mergeSerial(chosen, { commitDirty: this.config.isolation.commitDirty, cleanup, language: this.config.language });
    }
}
export { DEPTH_ORDER_FALLBACK, SECTION_ORDER };
function effortFields(effort, profile) {
    if (!effort)
        return profile?.pinnedEffort ? { effort: profile.pinnedEffort, effortSource: 'default' } : {};
    return {
        ...effort.id ? { effort: effort.id } : {}, requestedEffort: effort.requested, effortSource: effort.source,
        effortFactor: effort.factor, ...profile ? { effectiveCost: effort.effectiveCost, accountingTier: effort.accountingTier } : {}, highEffort: effort.high,
    };
}
const round4 = (v) => Math.round(v * 1e4) / 1e4;
const round6 = (v) => Math.round(v * 1e6) / 1e6;
