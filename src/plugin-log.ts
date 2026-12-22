/**
 * The plugin's own log. Every message the plugin sends to the Host logger is also appended to a JSONL file
 * (`{ at, level, text }` per line), because the Host log is not readable from the settings page. The file is
* rolled over to `<file>.1` before a write would take it past `maxBytes`; one old file is kept. A failing
* write never reaches the caller: the Host logger gets one warning and the plugin carries on.
 * A warning already in the file from the last 24 hours is not written again (the Host logger still gets
 * it): every load repeats the same notices, and the file is for spotting what is new.
* Messages are written as given; the plugin handles no secrets, so none can reach the file.
 */
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { LOG_LIMIT, LOG_RECENT_MS } from './profile-fields.ts'
import type { LogEntry, LogLevel, LogView } from './profile-fields.ts'
import { Ledger } from './state.ts'
import { tr } from './i18n.ts'
import type { Lang } from './i18n.ts'

export const DEFAULT_LOG_FILE = '$DSH_HOME/.dsh-swarm/plugin.log.jsonl'
/** Per file; with the one old file kept, the log holds at most twice this. */
export const DEFAULT_LOG_MAX_BYTES = 256 * 1024
/** A longer message is cut when written, so one line cannot outgrow the file limit. */
export const MAX_LOG_TEXT = 4000
/** At most this much of each file is read back; a larger file is read from its tail. */
export const READ_CAP_BYTES = 4 * 1024 * 1024

/** The part of the Host logger the plugin uses. */
export interface HostLogger {
  info(message: string): void
  warn(message: string): void
}

/** `$DSH_HOME/…` and `~/…` expanded, then absolute. */
export function logPath(configured: string): string {
  return resolve(Ledger.expand(configured))
}

export class PluginLog {
  private writing: Promise<void> = Promise.resolve()
  private failed = false
  /** Warning text → time last written; read from the files on the first warning. */
  private warned: Map<string, number> | undefined
  private readonly file: string
  private readonly maxBytes: number
  private readonly now: () => number
  private readonly language: Lang

  /** `host` is read on every message, so a logger that appears later is still reached. Empty `file` = no file. */
  constructor(private readonly host: () => HostLogger, options: { file?: string; maxBytes?: number; now?: () => number; language?: Lang } = {}) {
    this.language = options.language ?? 'zh'
    const configured = options.file ?? DEFAULT_LOG_FILE
    this.file = configured === '' ? '' : logPath(configured)
    this.maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_LOG_MAX_BYTES)
    this.now = options.now ?? Date.now
  }

  /** `via` names another Host logger (a child context's) to forward to instead of the plugin's own. */
  info(text: string, via?: HostLogger): void { this.emit('info', text, via) }
  warn(text: string, via?: HostLogger): void { this.emit('warn', text, via) }

  /** Resolves when every write queued so far has settled; never rejects. */
  flush(): Promise<void> { return this.writing }

  private emit(level: LogLevel, text: string, via: HostLogger | undefined): void {
    try { (via ?? this.host())[level](text) } finally { this.record(level, text) }
  }

  private record(level: LogLevel, text: string): void {
    if (this.file === '') return
    const cut = text.length > MAX_LOG_TEXT ? `${text.slice(0, MAX_LOG_TEXT)}…` : text
    const at = this.now()
    // Marked when queued, so an identical warning right behind it is suppressed too; a failed write takes the mark back.
    const mark = level === 'warn' ? this.markWarned(cut, at) : undefined
    if (mark === 'repeated') return
    const line = `${JSON.stringify({ at: new Date(at).toISOString(), level, text: cut })}\n`
    // One queue, so lines keep their order and a rollover never overlaps an append.
    this.writing = this.writing.then(() => this.append(line)).catch((error) => {
      if (mark) { if (mark.previous === undefined) this.warned?.delete(cut); else this.warned?.set(cut, mark.previous) }
      this.fail(error)
    })
  }

  /** 'repeated' when the same warning was written less than LOG_RECENT_MS ago; otherwise marks it as written now and returns the mark it replaced. */
  private markWarned(text: string, at: number): 'repeated' | { previous: number | undefined } {
    if (!this.warned) {
      this.warned = new Map()
      for (const e of [...parseLog(readTail(`${this.file}.1`)), ...parseLog(readTail(this.file))]) {
        if (e.level === 'warn') this.warned.set(e.text, Math.max(this.warned.get(e.text) ?? 0, Date.parse(e.at)))
      }
    }
    const last = this.warned.get(text)
    if (last !== undefined && at - last < LOG_RECENT_MS) return 'repeated'
    this.warned.set(text, at)
    return { previous: last }
  }

  private async append(line: string): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const size = await stat(this.file).then(s => s.size, () => 0)
    if (size > 0 && size + Buffer.byteLength(line) > this.maxBytes) await rename(this.file, `${this.file}.1`)
    await appendFile(this.file, line, 'utf8')
  }

  /** The first failure is reported to the Host once; later ones stay silent so a broken disk does not flood its log. */
  private fail(error: unknown): void {
    if (this.failed) return
    this.failed = true
    try { { const why = String((error as Error | undefined)?.message ?? error); this.host().warn(tr(this.language)(`dsh-swarm: 插件日志写入失败，之后不再提醒：${why}`, `dsh-swarm: writing the plugin log failed; further failures are not reported: ${why}`)) } } catch { /* the Host logger is gone too */ }
  }
}

// ── reading ─────────────────────────────────────────────────────────────────

function isEntry(v: unknown): v is LogEntry {
  if (v === null || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at)) && (o.level === 'info' || o.level === 'warn') && typeof o.text === 'string'
}

/** Entries of JSONL text in file order; blank and damaged lines are skipped, so one bad line never hides the rest. */
export function parseLog(text: string): LogEntry[] {
  const out: LogEntry[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let value: unknown
    try { value = JSON.parse(line) } catch { continue }
    if (isEntry(value)) out.push({ at: value.at, level: value.level, text: value.text })
  }
  return out
}

/** The text of a file, or its last READ_CAP_BYTES from the first whole line on; empty when it cannot be read. */
function readTail(path: string): string {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    const size = fstatSync(fd).size
    const start = Math.max(0, size - READ_CAP_BYTES)
    const buffer = Buffer.alloc(size - start)
    let filled = 0
    while (filled < buffer.length) {
      const n = readSync(fd, buffer, filled, buffer.length - filled, start + filled)
      if (n === 0) break
      filled += n
    }
    const text = buffer.subarray(0, filled).toString('utf8')
    if (start === 0) return text
    const nl = text.indexOf('\n')
    return nl < 0 ? '' : text.slice(nl + 1)
  } catch {
    return ''
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch { /* nothing to release */ }
  }
}

/** The last `limit` entries of `<file>.1` followed by `<file>`, oldest first, and the distinct warnings of the last 24 hours among all lines read. */
export function readLog(file: string, options: { limit?: number; now?: number } = {}): { entries: LogEntry[]; recentWarnings: number } {
  const limit = options.limit ?? LOG_LIMIT
  const since = (options.now ?? Date.now()) - LOG_RECENT_MS
  const all = [...parseLog(readTail(`${file}.1`)), ...parseLog(readTail(file))]
  return {
    entries: all.slice(-limit),
    recentWarnings: new Set(all.filter(e => e.level === 'warn' && Date.parse(e.at) >= since).map(e => e.text)).size,
  }
}

/** What the settings page shows: newest entry first. */
export function logView(configured: string, maxBytes: number, options: { limit?: number; now?: number } = {}): LogView {
  if (configured === '') return { file: '', maxBytes, entries: [], recentWarnings: 0 }
  const path = logPath(configured)
  const read = readLog(path, options)
  return { file: configured, path, maxBytes, entries: read.entries.reverse(), recentWarnings: read.recentWarnings }
}
