import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentRunEndInfo, SubagentRunInfo } from '@deepseek-ai/dsh-subagent';
import type { Config } from './config.ts';
import type { Difficulty, Profile, Route, TaskType, Tier } from './types.ts';
import type { AllowlistState } from './profiles.ts';
import type { EffortPolicy } from './effort.ts';
import { HealthBook, Ledger, LoadTracker } from './state.ts';
import { PluginLog } from './plugin-log.ts';
import type { Lang } from './i18n.ts';
import type { WorktreeEntry } from './isolation.ts';
import type { PriceChange } from './pricing.ts';
import type { SwarmStatus, WarningRow } from './status.ts';
import { StatusPublisher } from './panel.ts';
import type { Appender } from './panel.ts';
import type { FetchLike } from './leaderboard/types.ts';
import { UsageBook } from './usage.ts';
import type { HitChoice, SessionLike, SessionLog } from './usage.ts';
import type { UsageStatus } from './status.ts';
import type { FieldOrigin, RouteNotice } from './profile-fields.ts';
import { EscalationBook } from './escalation.ts';
declare const SCORE_BOARDS: readonly [{
    readonly id: "epoch";
    readonly label: "Epoch";
    readonly mapping: Record<string, Record<string, number>>;
    readonly skipped: (n: number, lang: Lang) => string;
}, {
    readonly id: "terminalbench";
    readonly label: "Terminal-Bench";
    readonly mapping: Record<string, Record<string, number>>;
    readonly skipped: (n: number, lang: Lang) => string;
}, {
    readonly id: "arcprize";
    readonly label: "ARC Prize";
    readonly mapping: Record<string, Record<string, number>>;
    readonly skipped: (n: number, lang: Lang) => string;
}, {
    readonly id: "lechmazur";
    readonly label: "lechmazur Writing";
    readonly mapping: Record<string, Record<string, number>>;
    readonly skipped: (n: number, lang: Lang) => string;
}, {
    readonly id: "opencompass";
    readonly label: "OpenCompass";
    readonly mapping: Record<string, Record<string, number>>;
    readonly skipped: (n: number, lang: Lang) => string;
}];
export type ScoreBoardId = typeof SCORE_BOARDS[number]['id'];
export interface DelegateArgs {
    description: string;
    prompt: string;
    task_type: string;
    difficulty?: Difficulty;
    reason: string;
    profile?: string;
    name?: string;
    isolation?: 'none' | 'worktree';
    /** Requested reasoning effort; omitted = default for task type × difficulty. */
    reasoning_effort?: string;
}
export type DelegateResult = {
    kind: 'activation';
    name: string;
    tier: Tier;
    profile: string;
    requested_tier: Tier;
    notes: string[];
    worktree?: string;
    branch?: string;
    effort?: string;
    requested_effort?: string;
    effort_source?: 'explicit' | 'default' | 'inherited';
    effective_cost?: number;
    accounting_tier?: Tier;
    /** Cache hit ratio the cost was folded with, and where it came from (profiles with a cache-read price only). */
    cache_hit?: HitChoice;
    structured?: boolean;
} | {
    kind: 'queued';
    ticket: string;
    position: number;
    requested_tier: Tier;
    notes: string[];
};
declare const DEPTH_ORDER_FALLBACK = 121;
declare const SECTION_ORDER = 9950;
/** Longest a delegation waits for the profile load (first-start fetches) before selecting with what it has. */
export declare const READY_WAIT_MS = 10000;
export declare function depthOf(agent: Agent): number;
export declare class Swarm {
    readonly ctx: Context;
    readonly config: Config;
    private readonly fetchImpl;
    profiles: Profile[];
    warnings: string[];
    /** The subset of `warnings` that asks for a look (failed or disabled sources, missing caches, ignored entries); `/swarm-scores` groups by it. */
    readonly attention: Set<string>;
    readonly tracker: LoadTracker;
    readonly health: HealthBook;
    readonly ledger: Ledger;
    /** Every message to the Host log also goes to the plugin's own log file (shown on the settings page). */
    readonly log: PluginLog;
    readonly worktrees: Map<string, WorktreeEntry[]>;
    private readonly pending;
    private readonly started;
    /** Parent agent id → child names composed under it (naming.suffix); the host refuses a repeated name. */
    private readonly childNames;
    private ready;
    /** The first load, from local caches only; what delegations wait for. */
    private firstLoad;
    /** Set when a load has finished: until then the policy does not list profiles, whose prices and scores are still missing. */
    private loaded;
    private seq;
    /** Names worktrees of calls that pass no name; separate from `seq` (queue tickets), which only counts queued calls. */
    private worktreeSeq;
    /** Loads started so far, and the newest one whose result was applied: an older load that ends later must not overwrite it. */
    private loadSeq;
    private appliedLoad;
    readonly taskTypes: TaskType[];
    readonly effort: EffortPolicy;
    private readonly routingWarnings;
    /** Child ids passed to startActivation by swarm_delegate, so subagent/start does not count them twice. */
    private readonly expecting;
    private readonly timers;
    /** Session panel rows per tree root: queued tickets, live children, recent finished ones. */
    private readonly runs;
    /** Queue origin of a delegation started from the queue (keyed by its args object). */
    private readonly queueOrigin;
    /** Root agents seen by rootId(), so the panel finds the Session to publish to. */
    private readonly rootAgents;
    readonly publisher: StatusPublisher | undefined;
    /** Clock (ms); injectable for tests. */
    readonly now: () => number;
    private priceTimer;
    /** The last price switch: when it was due (`at`), when it was applied (`seenAt`), what changed. */
    lastSwitch: {
        at: number;
        seenAt: number;
        changes: PriceChange[];
    } | undefined;
    private disposed;
    /** Route notice B: profiles the model catalog could not resolve at the last load or retry. */
    private unresolved;
    /** The allowlist-mismatch text last written to the log, so an unchanged state is not logged on every load. */
    private unlistedLogged;
    /** followHost: key of the allowlist the latest load started from (set when the load begins, so a failed load is not retried per call). */
    private followKey;
    /** The reload a changed allowlist started; calls arriving meanwhile share it. */
    private followLoad;
    private retryTimer;
    /** Retries made for the current `unresolved`; only a load started by a retry keeps it, any other load starts again at 0. */
    private retriesDone;
    private retryAt;
    private retryGaveUp;
    /** Bumped when the plan is cancelled, so a probe still running for the old plan does nothing when it ends. */
    private retryGen;
    /** Set by the load a retry starts, so that load keeps `retriesDone`. */
    private retryRebuild;
    /** Measured subagent token usage: per root session (rows, rolling hit windows) and global per profile. */
    readonly usage: UsageBook;
    /** Something was folded since the last save of the global usage file. */
    private usageDirty;
    /** Escalation requests registered with swarm_escalate, per agent, until that agent settles. */
    readonly escalations: EscalationBook;
    /** Tree root of each agent that registered requests, so a native child's list still reaches its lead. */
    private readonly escalationRoots;
    /** Version-watch messages of the last profile load, shown in every tree's panel next to the guard reminders. */
    versionNotices: WarningRow[];
    /**
     * Which external source filled each automatically written field at the last profile load: profile id →
     * field (`price`, `strengths.<key>`) → source id and matched row. A record for the settings page only;
     * routing never reads it.
     */
    boardOrigins: Record<string, Record<string, FieldOrigin>>;
    constructor(ctx: Context, config: Config, fetchImpl?: FetchLike, options?: {
        appender?: Appender;
        now?: () => number;
        sessionOf?: (childId: string) => SessionLike | undefined;
        readLog?: (childId: string) => Promise<SessionLog | undefined>;
        log?: PluginLog;
    });
    /** Build profiles: user config (or Host whitelist), catalog autofill, cached leaderboard calibration. */
    loadProfiles(options?: {
        refreshLeaderboard?: boolean | 'if-stale';
        refreshPrices?: boolean | 'if-stale';
        refreshBoards?: Partial<Record<ScoreBoardId, boolean | 'if-stale'>>;
        refreshVersions?: boolean | 'if-stale';
    }): Promise<string[]>;
    /**
     * Profiles with an unusable route, for the settings page: allowlist mismatches first (checked against the
     * allowlist as it is now, which the Host can change without a reload), then catalog failures with the retry state.
     */
    get routeNotices(): RouteNotice[];
    /** After a load: report profiles that recovered since the last one, and plan retries for those still unresolved. */
    private settleRetries;
    private cancelRetry;
    private armRetry;
    /**
     * One retry: probe only the profiles still unresolved. When any resolves, rebuild the profiles from the local
     * caches so efforts, context length, vision score and effective cost come out in the normal order; waiting for
     * all of them would leave a recovered profile without efforts while another one never resolves.
     */
    private retryCatalog;
    /** Replace the panel's version-watch rows. Unchanged texts keep their rows, so a reload publishes nothing new. */
    private setVersionNotices;
    /**
     * Startup refresh mode of a score board (`leaderboards.<id>`): `startup` always fetches; `manual` fetches
     * when there is no cache yet or it is older than maxAgeDays (> 0). Enabling a source is the consent to
     * fetch, so a first start needs no manual refresh.
     */
    boardStartupRefresh(id: ScoreBoardId): boolean | 'if-stale';
    /** Same rule for the price catalog. */
    priceStartupRefresh(): boolean | 'if-stale';
    start(): void;
    whenReady(): Promise<void>;
    /**
     * `/swarm-scores refresh`: fetch every enabled source now, whatever its cache age or startup setting:
     * the price table, each enabled score board and the version watch. Disabled sources make no request.
     */
    refresh(): Promise<string[]>;
    /**
     * Wait for the first load (local caches) at most `ms`; the network refresh after it is not waited for.
     * Returns false on timeout: selection then uses the synchronous first view (configured or whitelist
     * profiles), and the load replaces it when it lands.
     */
    waitReady(ms?: number): Promise<boolean>;
    /**
     * followHost: rebuild the profiles from the local caches when the Host allowlist changed since the last load
     * (the Host does not reload this plugin when the allowlist changes). Prices and boards are not refetched.
     * Calls during a reload share it; waits at most `ms`. The new key is recorded when the load starts, so a
     * failed load is not repeated until the allowlist changes again. Never rejects.
     */
    reloadIfAllowlistChanged(ms?: number): Promise<void>;
    /**
     * Apply a due price switch. Called by the timer and, in case the timer was
     * late (sleep, busy loop), before every selection and context assembly.
     * It mutates the profiles and re-arms the timer; callers rely on the Host
     * running these on one thread.
     */
    ensurePrices(at?: number): PriceChange[];
    private armPriceClock;
    /**
     * Runtime-context lines about time-of-use prices (empty when no profile has
     * periods). Applies a due switch first (see `ensurePrices`), so the text is
     * never older than the moment it is assembled.
     */
    priceText(root?: string, at?: number): string;
    /** Re-check one tree's queue after `ms` (queue-then-downgrade and queue timeouts need no child event). */
    private schedule;
    dispose(): void;
    /** Something in this tree changed: schedule a (debounced) panel publication. */
    changed(root: string | undefined): void;
    private rootAgent;
    private setRun;
    private patchRun;
    private dropRun;
    private pruneRuns;
    /** Root agent ended: publish its last state, then free the bookkeeping. */
    forgetRoot(root: string): void;
    /** The panel snapshot of one tree (also the data behind `/swarm-status`). */
    status(root: string): SwarmStatus;
    /** Working directory of the tree's root agent: where a relative ledger path is resolved. */
    ledgerCwd(agent: Agent | undefined): string | undefined;
    /**
     * The Host allowlist as it is now. The Host service never returns an empty list: it throws when the setting is on
     * but the list is empty or malformed, so an empty list is treated the same way.
     */
    allowlist(): AllowlistState;
    /** The allowlist routes, or undefined when there is none to apply (setting off or invalid). */
    allowedRoutes(): Route[] | undefined;
    /** With `root`, the profile as that tree's routing sees it (cache-hit folded cost). */
    profileByRoute(route: Pick<Route, 'provider' | 'model'>, root?: string): Profile | undefined;
    /**
     * Fold new events of this tree's running children (O(new events) per child). Awaited before every routing
     * decision that can await; never throws (a failed read only warns, routing then uses what was folded).
     */
    refreshUsage(root: string): Promise<void>;
    /**
     * Child finished: fold its remaining events, mark it ended, then save the global totals if anything was
     * counted since the last save. Runs detached from the settlement path; failures only warn.
     */
    private endUsage;
    /** Cache hit ratio for one profile in one tree: hand-written values first, then measurements (see chooseHitRatio). */
    hitFor(root: string, profile: Pick<Profile, 'id' | 'cacheHitRatio'>): HitChoice;
    /**
     * Cache hit ratio outside any tree, as the settings page shows it: hand-written values first, then the
     * global measured total. A session window needs a tree root, which a settings page does not have.
     */
    globalHit(profile: Pick<Profile, 'id' | 'cacheHitRatio'>): HitChoice;
    /** Working directories of the tree roots seen so far: where a relative `ledger.file` is written. */
    ledgerCwds(): string[];
    /**
     * Profiles as this tree's routing sees them: priced with a cache-read price and a non-zero hit ratio,
     * cost and effort factors are folded (`withCacheHit`; the tier stays the list-price tier, so the prompt and
     * the routing name the same tier); everything else is the shared object itself.
     * With no cache price or hit ratio 0 the result is `this.profiles` unchanged.
     */
    profilesFor(root: string): Profile[];
    /** Panel block: per-child tokens and spend of this tree; undefined while no child is followed. */
    usageStatus(root: string): UsageStatus | undefined;
    rootId(agent: Agent): string;
    maxDepth(): number | undefined;
    /** The agent's own effort: its recorded/explicit selection, else the profile's model default. */
    agentEffort(agent: Agent): {
        id?: string;
        source: 'selected' | 'model-default' | 'unknown';
    };
    /** Highest effort a child of `parent` may run at: depth ceiling and (optionally) the parent's own effort. */
    effortCeiling(parent: Agent): {
        id: string;
        why: string;
    } | undefined;
    treeFree(agent: Agent, root: string): {
        free: number;
        running: number;
        limit: number;
    };
    policyText(agent: Agent | undefined): string;
    depthText(agent: Agent | undefined): string;
    private decide;
    private effortContext;
    private record;
    delegate(args: DelegateArgs, parent: Agent, signal: AbortSignal): Promise<DelegateResult>;
    private act;
    private startOn;
    /** Remove the worktree and branch of a start that failed, so the failure leaves nothing behind and a retry can reuse the name. */
    private discardWorktree;
    private runIdOf;
    cwdOf(agent: Agent): string;
    private notify;
    private onSettled;
    /** Tell the parent about the report file when the child wrote one; a missing or empty file says nothing. */
    private announceReport;
    /**
     * swarm_escalate: a subagent registers the operations it needs wider access for. The list is held per
     * agent and relayed when that agent settles (relayEscalations). The lead has its own approval path.
     */
    escalate(agent: Agent, requests: unknown): {
        registered: number;
        total: number;
        note: string;
    };
    /**
     * At settlement: the child's registered list plus a structured `escalations` result, deduplicated. An
     * intermediate parent that is still running gets them merged into its own list (they go up when it
     * settles); the lead, or the lead in place of an intermediate that already settled, gets one notice with
     * the full list. With no registered or structured request, a report section is only counted (fallback).
     */
    private relayEscalations;
    /** Native child observed at start (e.g. via `subagent`): count it under its route's tier. */
    onChildStart(info: SubagentRunInfo): void;
    /** Tier slot a child of `profile` at `effort` occupies: the model tier raised by the effort's cost band, as selection counts it. */
    private slotTier;
    isHigh(effort: string | undefined, profile?: Pick<Profile, 'efforts'>): boolean;
    onChildEnd(info: SubagentRunEndInfo): void;
    /**
     * Start queued delegations of one tree while capacity allows. FIFO within a requested tier: once an item of a tier
     * cannot start, later items asking for that tier wait behind it, but items for tiers with room are not held up.
     */
    drain(root: string): void;
    pendingCount(root?: string): number;
    /**
     * Check a native `subagent` call. Returns the problem (a reason pointing at swarm_delegate), or undefined when
     * the call is fine. `nativeSubagent` decides what happens with it: warn = allow and remind, guard = deny,
     * takeover = every native call is a problem (denied), so all delegation goes through swarm_delegate.
     */
    guardNative(name: string, rawArgs: unknown, agent: Agent | undefined): string | undefined;
    /** The Host default route for subagents started without a model, if the setting names one. */
    private settingsDefaultRoute;
    /**
     * A native call without a model runs on the Host default route, else on the caller's own route; a fork always
     * runs on the caller's route. The Host checks its allowlist only for routes a call names, so a caller on an
     * unchecked model would pass it on to the child. Such a call is denied in every mode but `allow` (it bypasses
     * the Host setting, not just a routing hint), with the ways out. Undefined when the call names a model, the
     * allowlist is off or invalid, or the route is unknown.
     */
    inheritedOffAllowlist(name: string, rawArgs: unknown, agent: Agent | undefined): string | undefined;
    merge(agent: Agent, names: string[] | undefined, cleanup: boolean): Promise<unknown>;
}
export { DEPTH_ORDER_FALLBACK, SECTION_ORDER };
