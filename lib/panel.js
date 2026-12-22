import { STATUS_RECORD, statusKey } from "./status.js";
import { tr } from "./i18n.js";
export async function loadHostAppender() {
    // Literal specifier on purpose: the Host's profile resolution routes this peer to its runtime copy.
    const mod = await import('@deepseek-ai/dsh-session-store');
    return typeof mod.appendPluginRecord === 'function' ? mod.appendPluginRecord : undefined;
}
export class StatusPublisher {
    options;
    timers = new Map();
    /** Publications a timer started; settle() waits for them too. */
    inflight = new Set();
    last = new Map();
    appender;
    disposed = false;
    warnedLoad = false;
    /** Warnings already sent, per root, so a root's entries end with it (`forget`). */
    warnedAppend = new Map();
    /** Last result, for diagnostics (`/swarm-status` footer and tests). */
    state = { appended: 0, skipped: 0 };
    constructor(options) {
        this.options = options;
    }
    get L() { return tr(this.options.language ?? 'en'); }
    loadAppender() {
        this.appender ??= Promise.resolve(this.options.appender ?? loadHostAppender()).catch((error) => {
            this.state.error = this.L('appendPluginRecord 不可用：', 'appendPluginRecord unavailable: ') + String(error?.message ?? error);
            return undefined;
        });
        return this.appender;
    }
    /** Mark the tree changed; publishes after `debounceMs` (one append per burst). */
    changed(root) {
        if (this.disposed || !root || root === '-')
            return;
        if (this.timers.has(root))
            return;
        // A macrotask: never append from inside another append's publication (the store refuses reentry).
        const timer = setTimeout(() => {
            this.timers.delete(root);
            const p = this.publish(root);
            this.inflight.add(p);
            void p.finally(() => this.inflight.delete(p));
        }, this.options.debounceMs);
        timer.unref?.();
        this.timers.set(root, timer);
    }
    async publish(root) {
        if (this.disposed)
            return false;
        const appender = await this.loadAppender();
        if (!appender) {
            if (!this.warnedLoad) {
                this.warnedLoad = true;
                const why = this.state.error ?? this.L('@deepseek-ai/dsh-session-store 没有导出 appendPluginRecord', 'appendPluginRecord not exported by @deepseek-ai/dsh-session-store');
                this.options.warn(this.L(`dsh-swarm: 本进程的会话面板已停用：${why}。/swarm-status 仍可使用。`, `dsh-swarm: session panel disabled for this process: ${why}. /swarm-status still works.`));
            }
            return false;
        }
        // The plugin can be disposed while the appender loads; its context is gone by then.
        if (this.disposed)
            return false;
        let snap;
        try {
            snap = this.options.snapshot(root);
        }
        catch (error) {
            // A timer-driven publish has no caller to catch this, so a throw here would be an unhandled rejection.
            const message = String(error?.message ?? error);
            this.state.error = message;
            if (this.firstWarning(root, `snapshot: ${message}`)) {
                this.options.warn(this.L(`dsh-swarm: 面板快照（${root}）生成失败：${message}`, `dsh-swarm: panel snapshot for ${root} failed: ${message}`));
            }
            return false;
        }
        if (!snap)
            return false;
        const key = statusKey(snap.status);
        if (this.last.get(root) === key) {
            this.state.skipped++;
            return false;
        }
        try {
            appender(snap.session, STATUS_RECORD, snap.status);
            this.last.set(root, key);
            this.state.appended++;
            return true;
        }
        catch (error) {
            const message = String(error?.message ?? error);
            this.state.error = message;
            // Once per root and message: a closed or unentered Session refuses every later append the same way.
            if (this.firstWarning(root, message)) {
                this.options.warn(this.L(`dsh-swarm: 面板更新（${root}）失败：${message}`, `dsh-swarm: panel update for ${root} failed: ${message}`));
            }
            return false;
        }
    }
    /** True the first time `key` is seen for `root`. */
    firstWarning(root, key) {
        let seen = this.warnedAppend.get(root);
        if (!seen) {
            seen = new Set();
            this.warnedAppend.set(root, seen);
        }
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    }
    forget(root) {
        this.warnedAppend.delete(root);
        const t = this.timers.get(root);
        if (t)
            clearTimeout(t);
        this.timers.delete(root);
        this.last.delete(root);
    }
    /**
     * Resolves once queued publications have run (tests). A timer that already fired has left `timers`
     * while its publish() may still be awaiting the appender, so those are awaited as well.
     */
    async settle() {
        const roots = [...this.timers.keys()];
        for (const root of roots) {
            clearTimeout(this.timers.get(root));
            this.timers.delete(root);
        }
        for (const root of roots)
            await this.publish(root);
        await Promise.all([...this.inflight]);
    }
    dispose() {
        this.disposed = true;
        for (const t of this.timers.values())
            clearTimeout(t);
        this.timers.clear();
    }
}
