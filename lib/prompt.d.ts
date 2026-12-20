/**
 * Prompt text. The root policy is a stable system-prompt section (cache
 * friendly); depth and live occupancy go into a runtime context that changes
 * as children start and end.
 */
import type { Profile, TaskType, Tier, TierSpec } from './types.ts';
import type { EffortPolicy } from './effort.ts';
export interface PolicyInput {
    toolName: string;
    tiers: Record<Tier, TierSpec>;
    taskTypes: readonly TaskType[];
    profiles: readonly Profile[];
    minStrongReasonChars: number;
    isolation: boolean;
    language: 'zh' | 'en';
    /** Effort rules; omitted = no effort guidance (legacy callers). */
    effort?: EffortPolicy;
    /** nativeSubagent=takeover: native subagent calls are denied, so the policy says not to use them. */
    nativeTakeover?: boolean;
    /** escalation.relay: children batch escalation requests into their report; the lead handles them. */
    escalation?: boolean;
    /** result.reportFile: children may write a long report to a file and end with a section index. */
    reportFile?: boolean;
}
export declare function profileLine(profile: Profile, effort?: EffortPolicy, language?: 'zh' | 'en'): string;
/** Effort guidance for the root policy (zh). */
export declare function effortSection(input: PolicyInput): string[];
export declare function rootPolicy(input: PolicyInput): string;
export declare function childPolicy(depth: number, language: 'zh' | 'en', toolName?: string, nativeTakeover?: boolean, escalation?: boolean): string;
export interface DepthInput {
    depth: number;
    maxDepth: number | undefined;
    toolName: string;
    running: number;
    limit: number;
    load: Record<Tier, number>;
    tiers: Record<Tier, TierSpec>;
    language: 'zh' | 'en';
    effort?: {
        /** The agent's own effort, when known. */
        own?: string;
        /** Efforts its children may use (already filtered by the ceiling). */
        offered: string[];
        ceiling?: {
            id: string;
            why: string;
        };
        highLoad: number;
        highCap: number;
        highThreshold: string;
    };
    /** The agent's own profile; set only while it can still delegate, so the cost of delegating is comparable with its own. */
    self?: {
        id: string;
        cost: number;
        effort?: string;
        effective?: number;
    };
}
export declare function depthContext(input: DepthInput): string;
