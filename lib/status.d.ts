/**
 * Session panel data: one whole-value snapshot of a subagent tree's swarm state
 * (children, tier occupancy, queue, native-guard reminders, recent ledger).
 *
 * Transport: the Host projection registry only folds committed Session events,
 * so the snapshot travels as an ignorable plugin record (`plugin:dsh-swarm/status`)
 * appended to the tree root's Session. The `swarmStatus` projection keeps the
 * latest record; the web client's `swarm` tab reads it with `useProjection`.
 * `/swarm-status` renders the same snapshot as text for clients without the tab.
 */
import type { Tier } from './types.ts';
export declare const STATUS_RECORD: "plugin:dsh-swarm/status";
export declare const PROJECTION_KEY: "swarmStatus";
export declare const STATUS_VERSION: 1;
/** queued: waiting for a slot · running · ended · dropped: queue timeout / cancelled before start. */
export type RunState = 'queued' | 'running' | 'ended' | 'dropped';
export interface RunRow {
    /** Child Session id, or the queue ticket (`q<n>`) while queued. */
    id: string;
    /** Activation name in the subagent tree (absent while queued). */
    name?: string;
    description?: string;
    source: 'swarm' | 'native';
    state: RunState;
    /** Started on a lower tier than requested (queue-then-downgrade, tier full, weak reason). */
    downgraded?: boolean;
    profile?: string;
    /** provider/model */
    model?: string;
    effort?: string;
    tier?: Tier;
    requestedTier?: Tier;
    taskType?: string;
    difficulty?: string;
    depth?: number;
    /** Epoch ms. */
    queuedAt?: number;
    startedAt?: number;
    endedAt?: number;
    /** Subagent stop reason, or `queue-timeout`. */
    stopReason?: string;
}
export interface TierRow {
    tier: Tier;
    running: number;
    max: number;
    queued: number;
}
export interface WarningRow {
    at: string;
    outcome: 'native-warned' | 'native-denied';
    text: string;
}
export interface LedgerRow {
    at: string;
    outcome: string;
    taskType: string;
    difficulty: string;
    requestedTier: string;
    tier?: string;
    profile?: string;
    effort?: string;
    child?: string;
    depth: number;
    note?: string;
}
export interface SwarmStatus {
    v: typeof STATUS_VERSION;
    /** Tree root agent id. */
    root: string;
    /** Epoch ms of this snapshot. */
    at: number;
    tiers: TierRow[];
    high: {
        running: number;
        max: number;
        threshold: string;
    };
    tree: {
        running: number;
        limit: number;
        maxDepth?: number;
    };
    /** Active rows first (queued, running), then the most recent finished rows. */
    runs: RunRow[];
    warnings: WarningRow[];
    ledger: LedgerRow[];
}
/** Structural check used by the projection fold and the view schema; never throws on foreign data, only reports. */
export declare function isSwarmStatus(value: unknown): value is SwarmStatus;
/** Equality key: the snapshot minus its own timestamp, so an unchanged tree appends nothing. */
export declare function statusKey(status: SwarmStatus): string;
/** Drop `undefined` keys so the record is lossless JSON (the store snapshots it with JSON rules). */
export declare function compact<T extends object>(row: T): T;
interface RecordEvent {
    type: string;
    data?: unknown;
    ignorable?: boolean;
}
/** Fold: the latest status record wins; every other event keeps the same state reference. */
export declare function applyStatusEvent(state: SwarmStatus | null, event: RecordEvent): SwarmStatus | null;
/** Definition registered on `ctx.sessionProjections` (schemas only need `.parse`). */
export declare function statusProjection(): {
    key: "swarmStatus";
    stateSchema: {
        parse(value: unknown): SwarmStatus | null;
    };
    stateVersion: number;
    init: () => null;
    apply: (state: SwarmStatus | null, event: RecordEvent) => SwarmStatus | null;
    wire: {
        viewSchema: {
            parse(value: unknown): SwarmStatus | null;
        };
        view: (state: SwarmStatus | null) => SwarmStatus | null;
        summary: boolean;
    };
};
export declare function duration(ms: number | undefined): string;
/** Elapsed time of a row: waiting time while queued, run time once started. */
export declare function elapsed(row: RunRow, now: number): number | undefined;
export declare function stateLabel(row: RunRow, language: 'zh' | 'en'): string;
/** Plain-text rendering of the same snapshot the panel shows. */
export declare function formatStatus(status: SwarmStatus, options?: {
    language?: 'zh' | 'en';
    now?: number;
    recent?: number;
}): string;
export {};
