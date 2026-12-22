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
import type { SwarmStatus } from './status.ts'
import { STATUS_RECORD, statusKey } from './status.ts'
import { tr } from './i18n.ts'
import type { Lang } from './i18n.ts'

export type Appender = (session: unknown, type: typeof STATUS_RECORD, data: SwarmStatus) => unknown

export interface PublisherOptions {
  debounceMs: number
  /** Build the snapshot and find the root Session; undefined = nothing to publish (root gone). */
  snapshot(root: string): { status: SwarmStatus; session: unknown } | undefined
  warn(message: string): void
  /** Language of the warnings and diagnostics this publisher writes; defaults to English. */
  language?: Lang
  /** Test seam; defaults to the Host's appendPluginRecord. */
  appender?: Appender | Promise<Appender | undefined>
}

export async function loadHostAppender(): Promise<Appender | undefined> {
  // Literal specifier on purpose: the Host's profile resolution routes this peer to its runtime copy.
  const mod = await import('@deepseek-ai/dsh-session-store') as { appendPluginRecord?: unknown }
  return typeof mod.appendPluginRecord === 'function' ? mod.appendPluginRecord as Appender : undefined
}

export class StatusPublisher {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Publications a timer started; settle() waits for them too. */
  private readonly inflight = new Set<Promise<boolean>>()
  private readonly last = new Map<string, string>()
  private appender: Promise<Appender | undefined> | undefined
  private disposed = false
  private warnedLoad = false
  /** Warnings already sent, per root, so a root's entries end with it (`forget`). */
  private readonly warnedAppend = new Map<string, Set<string>>()
  /** Last result, for diagnostics (`/swarm-status` footer and tests). */
  state: { appended: number; skipped: number; error?: string } = { appended: 0, skipped: 0 }

  constructor(private readonly options: PublisherOptions) {}

  private get L() { return tr(this.options.language ?? 'en') }

  private loadAppender(): Promise<Appender | undefined> {
    this.appender ??= Promise.resolve(this.options.appender ?? loadHostAppender()).catch((error: unknown) => {
      this.state.error = this.L('appendPluginRecord 不可用：', 'appendPluginRecord unavailable: ') + String((error as Error)?.message ?? error)
      return undefined
    })
    return this.appender
  }

  /** Mark the tree changed; publishes after `debounceMs` (one append per burst). */
  changed(root: string): void {
    if (this.disposed || !root || root === '-') return
    if (this.timers.has(root)) return
    // A macrotask: never append from inside another append's publication (the store refuses reentry).
    const timer = setTimeout(() => {
      this.timers.delete(root)
      const p = this.publish(root)
      this.inflight.add(p)
      void p.finally(() => this.inflight.delete(p))
    }, this.options.debounceMs)
    timer.unref?.()
    this.timers.set(root, timer)
  }

  async publish(root: string): Promise<boolean> {
    if (this.disposed) return false
    const appender = await this.loadAppender()
    if (!appender) {
      if (!this.warnedLoad) {
        this.warnedLoad = true
        const why = this.state.error ?? this.L('@deepseek-ai/dsh-session-store 没有导出 appendPluginRecord', 'appendPluginRecord not exported by @deepseek-ai/dsh-session-store')
        this.options.warn(this.L(`dsh-swarm: 本进程的会话面板已停用：${why}。/swarm-status 仍可使用。`, `dsh-swarm: session panel disabled for this process: ${why}. /swarm-status still works.`))
      }
      return false
    }
    // The plugin can be disposed while the appender loads; its context is gone by then.
    if (this.disposed) return false
    let snap: ReturnType<PublisherOptions['snapshot']>
    try {
      snap = this.options.snapshot(root)
    } catch (error) {
      // A timer-driven publish has no caller to catch this, so a throw here would be an unhandled rejection.
      const message = String((error as Error)?.message ?? error)
      this.state.error = message
      if (this.firstWarning(root, `snapshot: ${message}`)) { this.options.warn(this.L(`dsh-swarm: 面板快照（${root}）生成失败：${message}`, `dsh-swarm: panel snapshot for ${root} failed: ${message}`)) }
      return false
    }
    if (!snap) return false
    const key = statusKey(snap.status)
    if (this.last.get(root) === key) { this.state.skipped++; return false }
    try {
      appender(snap.session, STATUS_RECORD, snap.status)
      this.last.set(root, key)
      this.state.appended++
      return true
    } catch (error) {
      const message = String((error as Error)?.message ?? error)
      this.state.error = message
      // Once per root and message: a closed or unentered Session refuses every later append the same way.
      if (this.firstWarning(root, message)) { this.options.warn(this.L(`dsh-swarm: 面板更新（${root}）失败：${message}`, `dsh-swarm: panel update for ${root} failed: ${message}`)) }
      return false
    }
  }

  /** True the first time `key` is seen for `root`. */
  private firstWarning(root: string, key: string): boolean {
    let seen = this.warnedAppend.get(root)
    if (!seen) { seen = new Set(); this.warnedAppend.set(root, seen) }
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }

  forget(root: string): void {
    this.warnedAppend.delete(root)
    const t = this.timers.get(root)
    if (t) clearTimeout(t)
    this.timers.delete(root)
    this.last.delete(root)
  }

  /**
   * Resolves once queued publications have run (tests). A timer that already fired has left `timers`
   * while its publish() may still be awaiting the appender, so those are awaited as well.
   */
  async settle(): Promise<void> {
    const roots = [...this.timers.keys()]
    for (const root of roots) { clearTimeout(this.timers.get(root)!); this.timers.delete(root) }
    for (const root of roots) await this.publish(root)
    await Promise.all([...this.inflight])
  }

  dispose(): void {
    this.disposed = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }
}
