import type { Price } from './types.ts';
import type { Lang } from './i18n.ts';
export interface TokenCounts {
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    outputTokens: number;
    reasoningTokens: number;
}
export interface UsageTotals extends TokenCounts {
    calls: number;
}
export declare const UNKNOWN_ROUTE = "(unknown)";
export declare const emptyTotals: () => UsageTotals;
export declare function addTotals(into: UsageTotals, add: UsageTotals): UsageTotals;
/** TokenUsage → counts, or undefined when any present count is malformed (the whole record is dropped). */
export declare function validUsage(u: unknown): TokenCounts | undefined;
/** Usage of an attempt stream: the last raw `usage` chunk (same rule as the Host's lastAssistantStreamChunk). */
export declare function streamUsage(stream: unknown): unknown;
export interface EventLike {
    type: string;
    seq?: number;
    data?: unknown;
}
export interface FoldResult {
    byRoute: Record<string, UsageTotals>;
    /** Every counted call in order, with the route it is attributed to. */
    calls: Array<{
        route: string;
        counts: TokenCounts;
    }>;
    /** Usage records dropped for malformed counts. */
    skipped: number;
    /** Sequence number after the last event seen (the next cursor), when events carry `seq`. */
    nextSeq?: number;
    /** Route of the last assistant message seen (attributes later attempts). */
    lastRoute?: string;
}
/**
 * Sum the usage in a slice of session events. Attempts have no route of their own: they take the last
 * message route seen (also across slices via `lastRoute`), else `defaultRoute`, else UNKNOWN_ROUTE.
 * `isOwn` skips events of a fork-inherited prefix (they were billed to the parent).
 */
export declare function foldUsage(events: readonly EventLike[], opts?: {
    defaultRoute?: string;
    lastRoute?: string;
    isOwn?: (seq: number) => boolean;
}): FoldResult;
/** cacheRead / (input + cacheRead + cacheWrite); undefined without input tokens. */
export declare function hitRatio(t: Pick<TokenCounts, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): number | undefined;
/** USD spent: cache reads and writes at their prices, else at the input price (never cheaper for missing data). */
export declare function spend(t: TokenCounts, price: Price): number;
/**
 * Spend over routes. A route without a price is not estimated: its tokens still count, the route is
 * listed in `unpriced`, and `cost` covers priced routes only.
 */
export declare function priceRoutes(byRoute: Record<string, UsageTotals>, priceOf: (route: string) => Price | undefined): {
    cost: number;
    perRoute: Record<string, number>;
    unpriced: string[];
};
/** Rolling window of the last `cap` calls; the ratio is token-weighted (Σ cacheRead / Σ input-side tokens). */
export declare class HitWindow {
    readonly cap: number;
    private readonly items;
    private sum;
    constructor(cap: number);
    push(c: Pick<TokenCounts, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): void;
    get calls(): number;
    ratio(): number | undefined;
    totals(): Pick<TokenCounts, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>;
}
export type HitSource = 'user-profile' | 'user-global' | 'session' | 'global' | 'default';
export interface HitChoice {
    ratio: number;
    source: HitSource;
    calls?: number;
}
/**
 * Cache hit ratio for cost folding, first match wins (hand-written values beat measurements):
 * 1. the profile's own `cacheHitRatio`; 2. the global `usage.cacheHitRatio` (written, 0 included);
 * 3. this root session's window for the profile with ≥ minCalls calls; 4. the global measured total with
 * ≥ minCalls calls; 5. 0 (`default`, the list-price result). Measured ratios need input tokens to exist.
 */
export declare function chooseHitRatio(input: {
    profile?: number;
    global?: number;
    session?: {
        calls: number;
        ratio?: number | undefined;
    };
    measured?: {
        calls: number;
        ratio?: number | undefined;
    };
    minCalls: number;
}): HitChoice;
export interface UsageFile {
    v: 1;
    updatedAt: string;
    profiles: Record<string, UsageTotals>;
}
/**
 * Global per-profile totals. Loading is asynchronous; increments made before it finishes are kept and the
 * loaded totals are added to them. A missing file starts empty silently; an unreadable or corrupt one
 * starts empty with a warning (and is replaced on the next save). Never throws into a delegation.
 */
export declare class UsageStore {
    readonly file: string;
    readonly totals: Map<string, UsageTotals>;
    private readonly loading;
    private writing;
    /** Number of saves that reached rename (tests, diagnostics). */
    saves: number;
    private readonly warn;
    private readonly L;
    /** `language` picks the wording of the warnings; English by default. */
    constructor(file: string, warn?: (message: string) => void, language?: Lang);
    private load;
    private set;
    ready(): Promise<void>;
    add(key: string, t: UsageTotals): void;
    get(key: string): UsageTotals | undefined;
    /** Write the totals atomically: a unique temp file next to the target, then rename over it. Serialized. */
    persist(): Promise<void>;
}
/**
 * The part of a DSH Session the book reads: `readEvents` (the range is captured when the call starts) and
 * `isOwnSeq` to skip a fork-inherited prefix. The synchronous snapshot readers are deprecated by the Host.
 */
export interface SessionLike {
    readEvents(fromSeq?: number): Promise<readonly EventLike[]>;
    isOwnSeq?(seq: number): boolean;
}
/**
 * A complete child log read by id (the Host's `ctx.sessionQuery.readSession`, live first, else persisted).
 * Events below `inheritedEventCount` are a fork-inherited prefix.
 */
export interface SessionLog {
    inheritedEventCount: number;
    events: readonly EventLike[];
}
export interface ChildUsage {
    id: string;
    name: string;
    profile?: string;
    byRoute: Record<string, UsageTotals>;
    skipped: number;
    /** No local session could be read (external backend): usage unknown, not zero. */
    unknown: boolean;
    ended: boolean;
}
export interface UsageBookOptions {
    windowCalls: number;
    /** Profile id serving a route (`provider/model`), when profiled. */
    profileOf(route: string): string | undefined;
    store: UsageStore;
    /** Child session lookup; undefined = not (yet) available. */
    sessionOf(childId: string): SessionLike | undefined;
    /**
     * Fallback read of a child's complete log by id, used when the live Session is missing or fails. The Host
     * settles an activation only after the child Agent left the registry, so the final fold needs this path.
     */
    readLog?(childId: string): Promise<SessionLog | undefined>;
    warn?(message: string): void;
    /** Language of the warnings; English by default. */
    language?: Lang;
}
export declare class UsageBook {
    private readonly options;
    private readonly cursors;
    private readonly roots;
    constructor(options: UsageBookOptions);
    get store(): UsageStore;
    private rootOf;
    /**
     * Start following a child session (idempotent). An entry created earlier by markUnknown for the same id
     * is taken over: the host can report a child start before startActivation returns, and the caller of
     * track knows the real name and profile.
     */
    track(root: string, id: string, info: {
        name: string;
        profileId?: string;
        defaultRoute?: string;
    }): void;
    /** A child whose session cannot be read (external backend): listed as unknown, never folded. */
    markUnknown(root: string, id: string, name: string): void;
    /**
     * Fold the events appended since the child's cursor. Returns whether anything was counted. Calls for one
     * child are serialized on its cursor, so concurrent refreshes read disjoint ranges and count each event once.
     */
    fold(id: string): Promise<boolean>;
    private foldOnce;
    private safeSession;
    private warn;
    /** Fold every followed child of one root (awaited before routing). */
    refresh(root: string): Promise<boolean>;
    /**
     * Child finished: fold the rest (after any fold in flight), then mark it ended and stop following it.
     * A child never readable is marked unknown.
     */
    end(id: string): Promise<boolean>;
    /** Root of a followed child (undefined once it ended or was never followed). */
    rootOfChild(id: string): string | undefined;
    window(root: string, profileId: string): HitWindow | undefined;
    children(root: string): ChildUsage[];
    following(root?: string): number;
    /**
     * Release one root's session-level data (children rows, windows, cursors). Called when the root agent
     * is disposed; global totals are kept. Ids that are not roots are a no-op.
     */
    forgetRoot(root: string): void;
}
