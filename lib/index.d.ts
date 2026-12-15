import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { Config, HostConfig } from './config.ts';
import { Swarm } from './swarm.ts';
import type { Appender } from './panel.ts';
import type { SessionLike, SessionLog } from './usage.ts';
import type { Profile } from './types.ts';
export { HostConfig as Config };
export { Swarm } from './swarm.ts';
export * from './types.ts';
export { select, rankCandidates, scoreFor, shiftTier } from './select.ts';
export * from './effort.ts';
export { normalizeProfiles, autofillFromCatalog, withCacheHit, userWrittenCost } from './profiles.ts';
export { ADAPTERS, calibrate, matchProfiles, loadSnapshot } from './leaderboard/calibrate.ts';
export type { ServedVersion, VersionDates } from './leaderboard/calibrate.ts';
export { loadVersions, resolveServed } from './versions.ts';
export type { Release, VersionSourceId, WatchSpec } from './versions.ts';
export { liveBenchAdapter } from './leaderboard/livebench.ts';
export { applyClock, applyOnlinePrices, liteLlmAdapter, nextChange, priceAt, rowsFromLiteLlm, scheduleFromInput, windowActive } from './pricing.ts';
export type { PriceSchedule, PricePeriod, PriceWindow, PriceNow } from './pricing.ts';
export type { LeaderboardAdapter, BoardSnapshot, BoardRow } from './leaderboard/types.ts';
export { PROJECTION_KEY, STATUS_RECORD, applyStatusEvent, formatStatus, isSwarmStatus, statusProjection } from './status.ts';
export type { SwarmStatus, RunRow, RunState, TierRow, LedgerRow, WarningRow } from './status.ts';
export { StatusPublisher } from './panel.ts';
export { UsageBook, UsageStore, HitWindow, chooseHitRatio, foldUsage, hitRatio, priceRoutes, spend, streamUsage, validUsage } from './usage.ts';
export type { HitChoice, HitSource, UsageTotals, SessionLike, SessionLog } from './usage.ts';
export { RESULT_SCHEMA, structuredPromptSuffix } from './structured.ts';
export { ESCALATE_TOOL, EscalationBook, escalationKey, escalationListNotice, escalationMergedNotice, normalizeRequests } from './escalation.ts';
export type { EscalationItem } from './escalation.ts';
export type { UsageRow, UsageStatus } from './status.ts';
export { SETTINGS_ROUTE, SETTINGS_SAVE_ROUTE, applyProfileOps, fieldSource, hitSource } from './profile-fields.ts';
export type { FieldOrigin, FieldState, FileRow, ProfileOp, ProfileRow, ProfileSettingsData, SourceId } from './profile-fields.ts';
export { fileRows, profileRows, saveProfileOps, settingsData } from './settings-data.ts';
export declare const name = "dsh-swarm";
export declare const inject: string[];
/** JSON schema of the swarm_delegate tool (default name; configurable via toolName), built from config so task types and profiles are enums. */
export declare function delegateDefinition(swarm: Swarm): ToolDefinition;
export declare function renderDelegate(value: unknown): string;
export declare function mergeDefinition(swarm: Swarm): ToolDefinition;
export declare function escalateDefinition(swarm: Swarm): ToolDefinition;
export declare function apply(ctx: Context, input: Config, options?: {
    appender?: Appender;
    sessionOf?: (childId: string) => SessionLike | undefined;
    readLog?: (childId: string) => Promise<SessionLog | undefined>;
}): Swarm | undefined;
/** One `/swarm-scores` row: tier and cost with their sources, the price now and the next switch, strengths. */
export declare function scoreLine(p: Profile): string;
/** `/swarm-status [json]`: the panel's snapshot as text, for CLI/TUI or when the tab is unavailable. */
export declare function statusCommand(swarm: Swarm, invocation: {
    rawInput?: string;
    agent?: Agent;
}): {
    kind: 'success' | 'error';
    text: string;
};
