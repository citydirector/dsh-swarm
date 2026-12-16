/**
 * Route selection: task type + difficulty + reason (+ optional pinned profile)
 * → one profile, honoring the Host whitelist, provider health, tier caps and
 * the shared subagent-tree capacity. Pure: every live fact comes in through
 * `SelectContext`.
 */
import type { Candidate, Difficulty, Profile, Route, SelectionPolicy, TaskType, Tier, TierSpec } from './types.ts';
import type { EffortPolicy } from './effort.ts';
import type { Lang } from './i18n.ts';
export interface SelectRequest {
    taskType: string;
    difficulty: Difficulty;
    reason: string;
    profile?: string;
    /** Requested reasoning effort; omitted = default for task type × difficulty. */
    effort?: string;
    /**
     * onTierFull=queue-then-downgrade only: the request has waited long enough
     * (or queuing is off), so a full tier may be downgraded like `downgrade`.
     */
    allowDowngrade?: boolean;
}
export interface EffortContext {
    policy: EffortPolicy;
    /** Highest effort this child may run at (depth ceiling and/or parent cap). */
    ceiling?: {
        id: string;
        why: string;
    };
    /** High-effort children currently running or reserved in this tree. */
    highLoad: number;
}
export interface EffortChoice {
    /** Effort id passed to DSH; undefined = none passed (model default). */
    id?: string;
    requested: string;
    source: 'explicit' | 'default';
    factor: number;
    effectiveCost: number;
    /** Tier slot the dispatch occupies (model tier raised by the effort's cost band). */
    accountingTier: Tier;
    high: boolean;
}
export interface SelectContext {
    profiles: readonly Profile[];
    taskTypes: readonly TaskType[];
    tiers: Record<Tier, TierSpec>;
    policy: SelectionPolicy;
    /** Host whitelist check; undefined when the Host setting is off. */
    allowed?: (route: Route) => boolean;
    healthy: (profile: Profile) => boolean;
    tierLoad: (tier: Tier) => number;
    profileLoad: (profileId: string) => number;
    /** Free slots in the subagent tree (maxActiveSubagents − running − reserved). */
    treeFree: number;
    /** Profiles already tried for this task (fallback after a failure). */
    exclude?: ReadonlySet<string>;
    /** Effort rules; absent = effort-unaware selection (no effort passed). */
    effort?: EffortContext;
    /** Language of the notes and rejection reasons; default zh. */
    language?: Lang;
}
export type Decision = {
    kind: 'start';
    profile: Profile;
    tier: Tier;
    requestedTier: Tier;
    notes: string[];
    rest: Candidate[];
    effort?: EffortChoice;
} | {
    kind: 'queue';
    requestedTier: Tier;
    notes: string[];
} | {
    kind: 'reject';
    notes: string[];
};
export declare function shiftTier(base: Tier, difficulty: Difficulty): Tier;
/** Weighted mean of the strengths a task needs; missing strengths count as neutral. */
export declare function scoreFor(profile: Profile, needs: Record<string, number>, neutral: number): number;
export declare function rankCandidates(task: TaskType, requested: Tier, profiles: readonly Profile[], neutral: number, pinned?: Profile, costOf?: (p: Profile) => number): Candidate[];
export declare function select(request: SelectRequest, ctx: SelectContext): Decision;
