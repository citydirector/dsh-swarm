/**
 * Publishes the tree's swarm snapshot to its root Session as an ignorable
 * plugin record, debounced and deduplicated, so the web client's `swarm` tab
 * updates by push (projection change feed) without polling and without
 * reading the ledger file.
 *
 * `appendPluginRecord` comes from the Host's own `@deepseek-ai/dsh-session-store`
 * (it checks a class-private brand, so a second copy would not work). It is
 * imported lazily: the module is a peer, resolved through the Host's runtime
 * table. If it cannot be loaded, or an append throws, the panel stays empty and
 * `/swarm-status` keeps working.
 */
import type { SwarmStatus } from './status.ts';
import { STATUS_RECORD } from './status.ts';
import type { Lang } from './i18n.ts';
export type Appender = (session: unknown, type: typeof STATUS_RECORD, data: SwarmStatus) => unknown;
export interface PublisherOptions {
    debounceMs: number;
    /** Build the snapshot and find the root Session; undefined = nothing to publish (root gone). */
    snapshot(root: string): {
        status: SwarmStatus;
        session: unknown;
    } | undefined;
    warn(message: string): void;
    /** Language of the warnings and diagnostics this publisher writes; defaults to English. */
    language?: Lang;
    /** Test seam; defaults to the Host's appendPluginRecord. */
    appender?: Appender | Promise<Appender | undefined>;
}
export declare function loadHostAppender(): Promise<Appender | undefined>;
export declare class StatusPublisher {
    private readonly options;
    private readonly timers;
    /** Publications a timer started; settle() waits for them too. */
    private readonly inflight;
    private readonly last;
    private appender;
    private disposed;
    private warnedLoad;
    /** Warnings already sent, per root, so a root's entries end with it (`forget`). */
    private readonly warnedAppend;
    /** Last result, for diagnostics (`/swarm-status` footer and tests). */
    state: {
        appended: number;
        skipped: number;
        error?: string;
    };
    constructor(options: PublisherOptions);
    private get L();
    private loadAppender;
    /** Mark the tree changed; publishes after `debounceMs` (one append per burst). */
    changed(root: string): void;
    publish(root: string): Promise<boolean>;
    /** True the first time `key` is seen for `root`. */
    private firstWarning;
    forget(root: string): void;
    /**
     * Resolves once queued publications have run (tests). A timer that already fired has left `timers`
     * while its publish() may still be awaiting the appender, so those are awaited as well.
     */
    settle(): Promise<void>;
    dispose(): void;
}
