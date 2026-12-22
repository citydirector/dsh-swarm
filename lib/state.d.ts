import type { Tier } from './types.ts';
import type { Lang } from './i18n.ts';
export interface LoadEntry {
    /** Tier slot occupied (accounting tier); undefined for a native child outside the profiles. */
    tier?: Tier;
    profileId: string;
    effort?: string;
    /** Counts toward the high-effort cap. */
    high?: boolean;
}
/** Counts per subagent-tree root. A reservation is released or turned live exactly once. */
export declare class LoadTracker {
    private readonly trees;
    private tree;
    reserve(root: string, entry: LoadEntry): {
        bind(childId: string): void;
        release(): void;
    };
    /** Record a live child observed without a reservation (native subagent). */
    add(root: string, childId: string, entry: LoadEntry): void;
    end(root: string | undefined, childId: string): LoadEntry | undefined;
    /** Drop a tree whose root agent is gone. */
    forgetRoot(root: string): void;
    has(childId: string): boolean;
    tierLoad(root: string, tier: Tier): number;
    profileLoad(root: string, profileId: string): number;
    highLoad(root: string): number;
    reservedCount(root: string): number;
    snapshot(root: string): Record<Tier, number>;
}
export declare function isProviderFailure(text: string | undefined): boolean;
export declare class HealthBook {
    private cooldownMs;
    private readonly now;
    private readonly until;
    constructor(cooldownMs: number, now?: () => number);
    setCooldown(ms: number): void;
    markDown(key: string, why: string): void;
    healthy(key: string): boolean;
    reason(key: string): string | undefined;
    down(): Array<{
        key: string;
        why: string;
        until: number;
    }>;
}
export interface LedgerRecord {
    at: string;
    root: string;
    parent: string;
    depth: number;
    child?: string;
    taskType: string;
    difficulty: string;
    requestedTier: string;
    tier?: string;
    profile?: string;
    route?: string;
    reason: string;
    /** Effort passed to DSH (undefined = model default / inherited). */
    effort?: string;
    requestedEffort?: string;
    effortSource?: 'explicit' | 'default' | 'inherited';
    effortFactor?: number;
    effectiveCost?: number;
    /** Tier slot occupied after effort cost accounting. */
    accountingTier?: string;
    highEffort?: boolean;
    /** Cache hit ratio folded into the profile's cost, and its source (user-profile / user-global / session / global / default). */
    cacheHit?: number;
    cacheHitSource?: string;
    outcome: 'started' | 'queued' | 'rejected' | 'retried' | 'queue-started' | 'queue-dropped' | 'native-allowed' | 'native-warned' | 'native-denied';
    notes: string[];
}
/**
 * Create `dir` (with parents). Run data out of the user's repository: a `.dsh-swarm` directory on the path
 * ignores itself through a `.gitignore` written at its top.
 */
export declare function ensureRunDir(dir: string): Promise<void>;
export declare class Ledger {
    private readonly file;
    private readonly keep;
    private readonly warn;
    private readonly onAdd;
    private readonly language;
    readonly records: LedgerRecord[];
    private writing;
    constructor(file: string, keep: number, warn?: (msg: string) => void, onAdd?: (record: LedgerRecord) => void, language?: Lang);
    /**
     * `~/…` → user home; `$DSH_HOME/…` → the DSH data directory (`DSH_HOME`, which the Host sets for its
     * process; `~/.dsh` when unset, the same fallback other DSH plugins use).
     */
    static expand(path: string): string;
    /** `~/…` → home; absolute stays; relative → against `cwd` (the tree root agent's working directory), else process.cwd(). */
    static resolvePath(path: string, cwd?: string): string;
    add(record: LedgerRecord, cwd?: string): void;
    flush(): Promise<void>;
}
