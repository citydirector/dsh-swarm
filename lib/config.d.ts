/**
 * Plugin configuration. Vendor neutral: no provider or model name is built in.
 * Profiles and task-type routing come from the user's profile patch (see
 * examples/). With no profiles at all, the plugin derives neutral profiles
 * from the Host subagent model whitelist and warns.
 */
import z from '@deepseek-ai/schemastery';
import type { ProfileInput, SelectionPolicy, TaskType, Tier, TierSpec } from './types.ts';
import type { EffortPolicy } from './effort.ts';
export interface IsolationConfig {
    enabled: boolean;
    /** Worktree directory, relative to the repository root. Added to .git/info/exclude. */
    root: string;
    branchPrefix: string;
    base: string;
    /** Commit leftover changes in a worker worktree before merging (done by the Host, not the worker). */
    commitDirty: boolean;
}
export interface LiveBenchConfig {
    enabled: boolean;
    /** `manual` refreshes only through /swarm-scores; `startup` also refreshes once when the plugin starts. */
    refresh: 'manual' | 'startup';
    /** Cache age limit in days, checked at startup (enabled only): an older cache is re-fetched once; 0 = never expires. */
    maxAgeDays: number;
    /** `v2` = LiveBench 2.0 (livebench.ai, current); `v1` = frozen LiveBench 1.0 (last release 2026-06-25). */
    generation: 'v2' | 'v1';
    /** Release id; `latest` discovers it from the site and falls back to the newest known release. */
    release: string;
    cacheFile: string;
    /** profile id → LiveBench model names. Matching never guesses beyond exact normalized names. */
    aliases: Record<string, string[]>;
    /** `segment` (default): without an alias, also accept a unique contiguous-token match; `exact`: exact names only. */
    match: 'segment' | 'exact';
    /** Fill price from LiveBench cost.csv (v2) when the profile has none. */
    fillPrice: boolean;
    /** Profile ids kept on their matched dated row even when the board lists a newer date version. */
    pinned: string[];
    timeoutMs: number;
}
/** Epoch AI Benchmarking Hub data package (CC BY 4.0): several benchmarks → several strength keys. */
export interface EpochConfig {
    enabled: boolean;
    /** Same semantics as LiveBenchConfig.refresh. */
    refresh: 'manual' | 'startup';
    maxAgeDays: number;
    cacheFile: string;
    /** profile id → Epoch model names (effort suffix stripped, date version kept). */
    aliases: Record<string, string[]>;
    match: 'segment' | 'exact';
    /** Profile ids kept on their matched dated row even when the board lists a newer date version. */
    pinned: string[];
    /** Benchmark name (benchmark_metadata.csv) → strength keys with weights; replaces the built-in mapping. */
    mapping?: Record<string, Record<string, number>>;
    timeoutMs: number;
}
/**
 * Terminal-Bench 4.1 leaderboard submissions (repository Apache-2.0): accuracy → agentic. Same fields as
 * EpochConfig; `aliases` name the submission's model id, `mapping` is keyed by `Terminal-Bench 4.1`, and
 * `timeoutMs` bounds the whole refresh (one listing plus one request per submission).
 */
export type TerminalBenchConfig = EpochConfig;
/**
 * ARC Prize leaderboard page (data license not stated): ARC-AGI-3 Standard → reasoning. Same fields as
 * EpochConfig; `aliases` name the board's display name and `mapping` is keyed by `ARC-AGI-3 Standard`.
 */
export type ArcPrizeConfig = EpochConfig;
/**
 * lechmazur creative-writing board (README table, no license stated): comparison score → writing. Same fields as
 * EpochConfig; `aliases` name the model without its reasoning setting (Claude Opus 5.5) and `mapping` is keyed by
 * `Creative Writing`.
 */
export type LechmazurConfig = EpochConfig;
/**
 * OpenCompass 司南 official leaderboard (JSON, data license not stated): the two language sub-scores → chinese. Same
 * fields as EpochConfig; `aliases` name the model without its reasoning setting (Claude Opus 5.5, DeepSeek-V4.1-Flash-1017)
 * and `mapping` is keyed by `Language Understanding`, `Language Expression and Pragmatics` or `Overall`.
 */
export type OpenCompassConfig = EpochConfig;
/** How one profile's upstream version is watched (see versions.ts). */
export interface VersionWatch {
    /** `providerId/modelId` on models.dev: the API name the profile's route really calls. */
    modelsDev?: string;
    /** Model family whose dated releases are the candidates (the board name without its date suffix). */
    family: string;
    /** Hugging Face listing, read only when `huggingface` is among the sources. */
    huggingface?: {
        author?: string;
        search?: string;
    };
}
/** Upstream version watch: which dated release each watched profile's API name serves now. */
export interface VersionsConfig {
    enabled: boolean;
    /** Sources in fallback order. */
    sources: Array<'models.dev' | 'openrouter' | 'huggingface'>;
    /** profile id → watch settings. */
    watch: Record<string, VersionWatch>;
    cacheFile: string;
    /** A cached answer older than this is resolved again at startup; 0 = never expires. */
    maxAgeDays: number;
    timeoutMs: number;
}
/** Online price catalog (LiteLLM price table), including off-peak windows. */
export interface PriceSourceConfig {
    enabled: boolean;
    refresh: 'manual' | 'startup';
    maxAgeDays: number;
    url: string;
    cacheFile: string;
    /** profile id → catalog keys (e.g. `deepseek/deepseek-flash`). */
    aliases: Record<string, string[]>;
    match: 'segment' | 'exact';
    timeoutMs: number;
}
export interface PricesConfig {
    litellm: PriceSourceConfig;
    /** Runtime-context notice around a price switch. */
    notice: {
        leadMinutes: number;
        afterMinutes: number;
    };
}
/** Cache-aware cost folding and measured usage (see usage.ts). */
export interface UsageConfig {
    /**
     * Hand-written global cache hit ratio (0–1). Optional on purpose: undefined = not written (measurements
     * may apply), 0 = written as 0 (wins over measurements). A profile's own `cacheHitRatio` wins over it.
     */
    cacheHitRatio?: number;
    /** Measured samples needed before a session window or the global total is used. */
    minCalls: number;
    /** Calls kept in each root-session × profile rolling window. */
    windowCalls: number;
    /** Global per-profile usage totals; `$DSH_HOME/` and `~/` expand; empty = memory only. */
    file: string;
}
export interface Config {
    enabled: boolean;
    /** Inject the delegation policy into root agents of every preset. */
    rootPolicy: boolean;
    /** Inject depth facts into every agent. */
    depthContext: boolean;
    toolName: string;
    /** Subagent provider used by the swarm_delegate tool. */
    provider: string;
    profiles: ProfileInput[];
    tiers: Record<Tier, TierSpec>;
    taskTypes: TaskType[];
    /** Per-task-type overrides merged onto `taskTypes` (so a profile patch need not restate every task type). */
    routing: Record<string, Partial<Pick<TaskType, 'preferred' | 'fallback' | 'defaultTier' | 'description'>>>;
    selection: SelectionPolicy;
    /** Reasoning effort: defaults by task type × difficulty, cost factors, ceilings, high-effort cap. */
    effort: EffortPolicy;
    /** Native `subagent` calls: warn = allow but remind (default), guard = deny, allow = untouched. */
    nativeSubagent: 'warn' | 'guard' | 'allow' | 'takeover';
    /** Native calls without a route inherit the parent's model; when that model is strong, remind (warn) or deny (guard) and point at swarm_delegate. */
    denyInheritedStrong: boolean;
    nativeToolNames: string[];
    queue: {
        enabled: boolean;
        maxWaitMs: number;
        downgradeAfterMs: number;
    };
    health: {
        cooldownMs: number;
        autoRetry: boolean;
        maxRetries: number;
    };
    isolation: IsolationConfig;
    ledger: {
        file: string;
        keep: number;
    };
    /** Per-session `swarm` tab (web client) fed by plugin records on the root Session. */
    panel: {
        enabled: boolean;
        recent: number;
        keepEnded: number;
        debounceMs: number;
    };
    catalogAutofill: boolean;
    leaderboards: {
        livebench: LiveBenchConfig;
        epoch: EpochConfig;
        terminalbench: TerminalBenchConfig;
        arcprize: ArcPrizeConfig;
        lechmazur: LechmazurConfig;
        opencompass: OpenCompassConfig;
        versions: VersionsConfig;
    };
    prices: PricesConfig;
    /** Measured subagent usage and the cache hit ratio used for cost folding (price sources live in `prices`). */
    usage: UsageConfig;
    /** Structured child reports through the subagent `outputSchema` (providers that support it). */
    result: {
        structured: boolean;
    };
    escalation: {
        relay: boolean;
    };
    /** Reply language of injected prompt text. */
    language: 'zh' | 'en';
}
/** Vendor-neutral default task types. Profile preferences are left empty on purpose. */
export declare const DEFAULT_TASK_TYPES: TaskType[];
export declare const DEFAULT_TIERS: Record<Tier, TierSpec>;
export declare const Config: z<Config>;
/** Task types with `routing` overrides applied. Unknown routing keys add nothing (and are reported). */
export declare function effectiveTaskTypes(config: Pick<Config, 'taskTypes' | 'routing'>): {
    taskTypes: TaskType[];
    warnings: string[];
};
/** Merge user `effort.byTask` entries over the built-in table (a patch need not restate every task type). */
export declare function effectivePolicy(config: Pick<Config, 'effort'>): EffortPolicy;
/**
 * The schema handed to the Host. The Settings service only describes, and only accepts writes to,
 * volatile fields, so every field on the settings page is marked volatile here. Volatile values arrive as
 * references; `plainConfig` turns them back into plain values at the plugin entry, and the plugin reloads
 * itself on `loader/volatile-update`, so the rest of the code keeps reading an ordinary Config.
 */
export declare const HostConfig: z<Config>;
/** Detached plain copy of a resolved config: volatile references replaced by their current values. */
export declare function plainConfig<T>(value: T): T;
