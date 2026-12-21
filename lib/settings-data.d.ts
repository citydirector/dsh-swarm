import type { Config } from './config.ts';
import type { Profile, ProfileInput, ProfilePriceInput, Route } from './types.ts';
import type { HitChoice, UsageTotals } from './usage.ts';
import type { EffortPolicy } from './effort.ts';
import type { PriceSchedule } from './pricing.ts';
import type { FieldOrigin, FileRow, ProfileRow, ProfileSettingsData, RouteNotice } from './profile-fields.ts';
/** How long a read waits for a profile load in progress before answering with the first view. */
export declare const SETTINGS_WAIT_MS = 3000;
/** Upper bound on the edits of one save (a page has a few dozen controls per profile). */
export declare const MAX_OPS = 500;
/** Session directories listed for a relative `ledger.file`. */
export declare const MAX_LEDGER_ROWS = 5;
/** What the page data is built from; `Swarm` satisfies it. */
export interface SettingsSource {
    readonly config: Config;
    readonly profiles: readonly Profile[];
    readonly boardOrigins: Readonly<Record<string, Record<string, FieldOrigin>>>;
    /** Effort factors routing folds with the cache hit ratio; without it no folded view (`effective`) is computed. */
    readonly effort?: Pick<EffortPolicy, 'deriveFromPrice' | 'thinkingRatio'>;
    /** Profiles whose route cannot be used (`Swarm.routeNotices`); a source without it reports none. */
    readonly routeNotices?: readonly RouteNotice[];
    allowedRoutes(): Route[] | undefined;
    globalHit(profile: Pick<Profile, 'id' | 'cacheHitRatio'>): HitChoice;
    ledgerCwds(): string[];
}
export interface FileEnv {
    /** The active profile's patch file, as the Host config editor reports it. */
    patch?: string | undefined;
    /** Working directories of known tree roots, for a relative `ledger.file`. */
    cwds?: readonly string[];
    exists?: (path: string) => boolean;
}
/** `$DSH_HOME/…` and `~/…` expanded, then absolute the way the readers open it (relative to the process directory). */
export declare function realPath(configured: string): string;
/** The files the plugin reads and writes, with their real paths and whether they exist now. */
export declare function fileRows(config: Pick<Config, 'usage' | 'ledger' | 'prices' | 'leaderboards' | 'log'>, env?: FileEnv): FileRow[];
/**
 * A schedule in the shape a hand-written `price:` takes, so adopting an online price keeps its periods.
 * Undefined when a window names a separate weekday zone, which that shape cannot express.
 */
export declare function priceInputOf(schedule: PriceSchedule): ProfilePriceInput | undefined;
/** What a card is built from: the source plus the global usage totals of a profile, which explain a default hit ratio. */
export type RowSource = Pick<SettingsSource, 'config' | 'boardOrigins' | 'globalHit' | 'effort'> & {
    measured?: ((id: string) => UsageTotals | undefined) | undefined;
};
/**
 * One card: the config entry (`input`, absent for a profile generated from the Host whitelist) joined with
 * the loaded profile (`loaded`, absent while the entry is disabled). At least one of the two is given.
 */
export declare function profileRow(id: string, input: ProfileInput | undefined, loaded: Profile | undefined, src: RowSource): ProfileRow;
/**
 * One card per config entry (disabled ones included, duplicates of an id dropped), or per generated profile when the
 * config has none. `routes` is the Host allowlist when it is a route list: an entry outside it is offline and its card
 * goes last. While profiles follow the allowlist, the routes it lists without an entry get a generated card after the
 * entries, as the load generates them.
 */
export declare function profileRows(src: RowSource & Pick<SettingsSource, 'profiles'>, routes?: readonly Route[]): ProfileRow[];
export declare function settingsData(src: SettingsSource, env?: Pick<FileEnv, 'patch' | 'exists'> & {
    measured?: RowSource['measured'];
    now?: () => number;
}): ProfileSettingsData;
/** The part of the Host config editor a save uses (`ctx.get('configEditor')`). */
export interface ConfigEditorLike {
    edit(entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>;
    readonly documentPath?: string;
}
/** A refusal carries a code and parameters so the page can word it in its own language; `error` is the Chinese fallback. */
export type SaveResult = {
    ok: true;
} | {
    ok: false;
    error: string;
    code?: string;
    params?: Record<string, string | number>;
};
/**
 * One save: every edit is applied to the row's raw config inside a single `configEditor.edit`, so the patch
 * changes only at the addressed keys and either all edits land or none. A refusal (unknown path, a value
 * the Config schema rejects, a higher layer overriding the row) is returned with the Host's own message.
 */
export declare function saveProfileOps(editor: ConfigEditorLike | undefined, entry: unknown, ops: unknown): Promise<SaveResult>;
