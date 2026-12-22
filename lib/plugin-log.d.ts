import type { LogEntry, LogView } from './profile-fields.ts';
import type { Lang } from './i18n.ts';
export declare const DEFAULT_LOG_FILE = "$DSH_HOME/.dsh-swarm/plugin.log.jsonl";
/** Per file; with the one old file kept, the log holds at most twice this. */
export declare const DEFAULT_LOG_MAX_BYTES: number;
/** A longer message is cut when written, so one line cannot outgrow the file limit. */
export declare const MAX_LOG_TEXT = 4000;
/** At most this much of each file is read back; a larger file is read from its tail. */
export declare const READ_CAP_BYTES: number;
/** The part of the Host logger the plugin uses. */
export interface HostLogger {
    info(message: string): void;
    warn(message: string): void;
}
/** `$DSH_HOME/…` and `~/…` expanded, then absolute. */
export declare function logPath(configured: string): string;
export declare class PluginLog {
    private readonly host;
    private writing;
    private failed;
    /** Warning text → time last written; read from the files on the first warning. */
    private warned;
    private readonly file;
    private readonly maxBytes;
    private readonly now;
    private readonly language;
    /** `host` is read on every message, so a logger that appears later is still reached. Empty `file` = no file. */
    constructor(host: () => HostLogger, options?: {
        file?: string;
        maxBytes?: number;
        now?: () => number;
        language?: Lang;
    });
    /** `via` names another Host logger (a child context's) to forward to instead of the plugin's own. */
    info(text: string, via?: HostLogger): void;
    warn(text: string, via?: HostLogger): void;
    /** Resolves when every write queued so far has settled; never rejects. */
    flush(): Promise<void>;
    private emit;
    private record;
    /** 'repeated' when the same warning was written less than LOG_RECENT_MS ago; otherwise marks it as written now and returns the mark it replaced. */
    private markWarned;
    private append;
    /** The first failure is reported to the Host once; later ones stay silent so a broken disk does not flood its log. */
    private fail;
}
/** Entries of JSONL text in file order; blank and damaged lines are skipped, so one bad line never hides the rest. */
export declare function parseLog(text: string): LogEntry[];
/** The last `limit` entries of `<file>.1` followed by `<file>`, oldest first, and the distinct warnings of the last 24 hours among all lines read. */
export declare function readLog(file: string, options?: {
    limit?: number;
    now?: number;
}): {
    entries: LogEntry[];
    recentWarnings: number;
};
/** What the settings page shows: newest entry first. */
export declare function logView(configured: string, maxBytes: number, options?: {
    limit?: number;
    now?: number;
}): LogView;
