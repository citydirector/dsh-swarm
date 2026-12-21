/**
 * Staged edits of the model profiles, saved through the plugin's Host route (one `configEditor.edit`).
 *
 * Profiles are a list in the row's config and are not volatile, so the shared configuration form cannot
 * write them. This model reads the page data from the Host, stages one draft per profile field, and turns
 * the drafts into path edits that name only what the user changed: an untouched key is never sent, a reset
 * removes the key, and adopting an automatic value writes that one value. Profiles are addressed by id.
 */
import { PRICE_KEYS, SETTINGS_ROUTE, SETTINGS_SAVE_ROUTE, WATCH_PATH, fieldKind, formatField, parseField, profileIdOf } from '../src/profile-fields.ts'
import type { FieldState, LogFilter, PriceKey, ProfileOp, ProfileRow, ProfileSettingsData, SourceId } from '../src/profile-fields.ts'
import type { ProfilePriceInput } from '../src/types.ts'

/** A refusal: `error` is the server's own text; `code` and `params` (when the plugin sent them) let the page word it. */
export type SaveReply = { ok: true } | { ok: false; error: string; code?: string; params?: Record<string, string | number> }

export interface ProfileTransport {
  load(): Promise<ProfileSettingsData>
  save(ops: readonly ProfileOp[]): Promise<SaveReply>
}

/** Reveal a Host path in the desktop's file manager, where the Host can (see `remote.desktopFiles`). */
export interface PathOpener {
  canOpen(): Promise<boolean>
  reveal(path: string): Promise<boolean>
}

export interface RouteValue { provider: string; model: string }

export interface ProfileFieldView {
  /** Value shown: the parsed draft, else the effective value. */
  value: unknown
  /** Draft text for text inputs. */
  text: string
  source: SourceId
  detail?: string
  calls?: number
  unmeasured?: FieldState['unmeasured']
  /** Shown as a control: the key is written, or a draft exists. */
  editable: boolean
  /** A save would leave this key written. */
  written: boolean
  staged: boolean
  invalid: boolean
  /** A staged reset: the key is removed on save and the automatic value returns. */
  resetting: boolean
}

export interface ProfileShell {
  status: 'loading' | 'ready' | 'unavailable'
  /** A save would send at least one edit. */
  dirty: boolean
  invalid: boolean
  saving: boolean
  /** Drafts exist, whether or not they amount to an edit. */
  staged: boolean
  /** The Host's reason for refusing the last save. */
  error?: string
  /** Machine-readable form of `error`, when the plugin gave one: the page words it in its own language. */
  errorCode?: string
  errorParams?: Record<string, string | number>
}

export type Notice = 'copied' | 'copy-failed' | 'opened' | 'open-failed'

interface Staged { clear: boolean; text: string; value?: RouteValue; tou?: TouDraft }

/** A profile staged for creation: written to the config as `{ id, route }` on save. */
export interface NewProfile { id: string; route: RouteValue }
/** The add form: the route picked from the allowlist and the id text (prefilled from the route until the user types one). */
export interface NewDraft { route?: RouteValue; id: string; edited: boolean }
/** Why the add form cannot be committed; undefined = it can. */
export type NewIdError = 'no-route' | 'empty' | 'taken'

/** One time window of a period, as text the user types. `days` is a list such as `1,2,3` or `mon,tue`; empty = every day. */
export interface WindowDraft { from: string; to: string; days: string; timezone: string }
export interface PeriodDraft { label: string; input: string; output: string; cacheRead: string; cacheWrite: string; windows: WindowDraft[] }
/** The hand-written price mode: `on` writes the base label and periods, off writes a flat price. Both are kept while the switch moves. */
export interface TouDraft { on: boolean; label: string; periods: PeriodDraft[] }

type PeriodOut = { label?: string; input: number; output: number; cacheRead?: number; cacheWrite?: number; windows: Array<{ from: string; to: string; days?: Array<number | string>; timezone?: string }> }

const WEEKDAY = /^(mon|tue|wed|thu|fri|sat|sun)/i

/** HH:MM from 00:00 to 24:00, as pricing.ts reads it. */
export function clockOk(text: string): boolean {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim())
  return m !== null && Number(m[2]) <= 59 && Number(m[1]) * 60 + Number(m[2]) <= 1440
}

/** Weekdays of a window: ISO numbers 1–7 or mon…sun, separated by commas or spaces. Empty = no restriction; `undefined` = not acceptable. */
export function parseDays(text: string): Array<number | string> | undefined | null {
  const tokens = text.split(/[\s,，、]+/).filter(s => s.length > 0)
  const out: Array<number | string> = []
  for (const tok of tokens) {
    if (/^[1-7]$/.test(tok)) out.push(Number(tok))
    else if (WEEKDAY.test(tok)) out.push(tok.toLowerCase())
    else return null
  }
  return out.length > 0 ? out : undefined
}

export function zoneOk(text: string): boolean {
  const t = text.trim()
  if (t === '') return true
  try { new Intl.DateTimeFormat('en-US', { timeZone: t }); return true } catch { return false }
}

const priceText = (text: string, required: boolean): boolean => {
  const p = parseField('number', text)
  return p === undefined ? false : p === 'clear' ? !required : true
}

export const windowOk = (w: WindowDraft): { from: boolean; to: boolean; days: boolean; timezone: boolean } =>
  ({ from: clockOk(w.from), to: clockOk(w.to), days: parseDays(w.days) !== null, timezone: zoneOk(w.timezone) })

export const periodOk = (p: PeriodDraft): { input: boolean; output: boolean; cacheRead: boolean; cacheWrite: boolean; windows: boolean } => ({
  input: priceText(p.input, true), output: priceText(p.output, true), cacheRead: priceText(p.cacheRead, false), cacheWrite: priceText(p.cacheWrite, false),
  windows: p.windows.length > 0,
})

/** The periods in the shape `price.periods` takes; `undefined` = a draft is not acceptable. */
function buildPeriods(d: TouDraft): PeriodOut[] | undefined {
  const out: PeriodOut[] = []
  for (const p of d.periods) {
    const ok = periodOk(p)
    if (!ok.input || !ok.output || !ok.cacheRead || !ok.cacheWrite || !ok.windows) return undefined
    const num = (text: string): number | undefined => { const v = parseField('number', text); return v === undefined || v === 'clear' ? undefined : v.value as number }
    const windows: PeriodOut['windows'] = []
    for (const w of p.windows) {
      const wk = windowOk(w)
      if (!wk.from || !wk.to || !wk.days || !wk.timezone) return undefined
      const days = parseDays(w.days)
      windows.push({ from: w.from.trim(), to: w.to.trim(), ...days ? { days } : {}, ...w.timezone.trim() ? { timezone: w.timezone.trim() } : {} })
    }
    const cacheRead = num(p.cacheRead)
    const cacheWrite = num(p.cacheWrite)
    out.push({ ...p.label.trim() ? { label: p.label.trim() } : {}, input: num(p.input)!, output: num(p.output)!, ...cacheRead !== undefined ? { cacheRead } : {}, ...cacheWrite !== undefined ? { cacheWrite } : {}, windows })
  }
  return out
}

/** Key-order independent text of a value, to tell whether the periods changed. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`
  if (v !== null && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v)
}

const numText = (v: unknown): string => typeof v === 'number' ? String(v) : ''

/** The editor's starting point: the label and periods of a price, the mode being on when it has periods. */
export function touDraftOf(price: ProfilePriceInput | undefined): TouDraft {
  const periods: PeriodDraft[] = (price?.periods ?? []).map(p => ({
    label: p.label ?? '', input: numText(p.input), output: numText(p.output), cacheRead: numText(p.cacheRead), cacheWrite: numText(p.cacheWrite),
    windows: p.windows.map(w => ({ from: w.from, to: w.to, days: (w.days ?? []).join(','), timezone: w.timezone ?? '' })),
  }))
  return { on: periods.length > 0, label: price?.label ?? '', periods }
}

const cloneTou = (d: TouDraft): TouDraft => ({ on: d.on, label: d.label, periods: d.periods.map(p => ({ ...p, windows: p.windows.map(w => ({ ...w })) })) })

/** Waits after a save or a config change before reading again: the plugin reloads and its routes return shortly after. */
export const RELOAD_DELAYS: readonly number[] = [400, 1000, 2000, 4000]
const NOTICE_MS = 2000
/** How often an open, visible page reads the data again: loads, price switches, usage and log entries change it with no config change. */
export const WATCH_MS = 5000
const REQUIRED_PRICE: readonly PriceKey[] = ['input', 'output']
/** Draft key of the time-of-use editor. Under `price.` so it is staged, cancelled and reset together with the prices. */
const TOU = 'price.tou'

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Config path of a field key below its profile: `price.input` → price, input; `strengths.coding` → strengths, coding. */
export function keyPath(key: string): string[] {
  for (const head of ['price', 'strengths']) if (key.startsWith(`${head}.`)) return [head, key.slice(head.length + 1)]
  return [key]
}

export interface ProfileFormOptions {
  /** Timer for retries and transient notices; resolves at once where the page has no timer. */
  wait?: (ms: number) => Promise<void>
  /** Repeating timer for the open page's reads; returns its stop. */
  every?: (fn: () => void, ms: number) => () => void
  /** Whether the page is on screen; a hidden tab reads nothing. */
  visible?: () => boolean
  copyText?: (text: string) => Promise<void>
}

function defaultWait(ms: number): Promise<void> {
  const timer = (globalThis as unknown as { setTimeout?: (fn: () => void, ms: number) => unknown }).setTimeout
  return typeof timer === 'function' ? new Promise(resolve => { timer(() => resolve(), ms) }) : Promise.resolve()
}

function defaultEvery(fn: () => void, ms: number): () => void {
  const g = globalThis as unknown as { setInterval?: (fn: () => void, ms: number) => unknown; clearInterval?: (id: unknown) => void }
  if (typeof g.setInterval !== 'function') return () => {}
  const id = g.setInterval(fn, ms)
  return () => { g.clearInterval?.(id) }
}

function defaultVisible(): boolean {
  return (globalThis as { document?: { visibilityState?: string } }).document?.visibilityState !== 'hidden'
}

function defaultCopy(text: string): Promise<void> {
  const clipboard = (globalThis as unknown as { navigator?: { clipboard?: { writeText?(text: string): Promise<void> } } }).navigator?.clipboard
  return clipboard && typeof clipboard.writeText === 'function' ? clipboard.writeText(text) : Promise.reject(new Error('clipboard is not available'))
}

export class ProfileForm {
  private data: ProfileSettingsData | undefined
  private status: ProfileShell['status'] = 'loading'
  /** profile id → field key → draft. Extra keys: `price` (reset of the whole price) and `watch` (removal of the watch entry). */
  private readonly staged = new Map<string, Map<string, Staged>>()
  /** Profiles staged for deletion (config entry and version watch go on save). */
  private readonly removals = new Set<string>()
  /** Ids a delete-confirmation is open for; confirming moves them to `removals`. */
  private confirming: string[] | undefined
  private readonly additions: NewProfile[] = []
  private draftNew: NewDraft = { id: '', edited: false }
  private readonly listeners = new Set<() => void>()
  private readonly notices = new Map<string, Notice>()
  private readonly wait: (ms: number) => Promise<void>
  private readonly copyText: (text: string) => Promise<void>
  private readonly every: (fn: () => void, ms: number) => () => void
  private readonly visible: () => boolean
  /** Open pages showing the data; the timer runs while there is at least one. */
  private watchers = 0
  private stopWatch: (() => void) | undefined
  private reading = false
  private opener: PathOpener | undefined
  private openable = false
  private saving = false
  private error: string | undefined
  private errorWhy: { code: string; params: Record<string, string | number> } | undefined
  /** Which log entries the page lists. Local to the page: switching it reads nothing. */
  private logShown: LogFilter = 'all'
  private version = 0
  /** Bumped by every read, so a slower earlier read cannot overwrite a later one. */
  private generation = 0
  private scheduled = 0
  private disposed = false

  constructor(private readonly transport: ProfileTransport, options: ProfileFormOptions = {}) {
    this.wait = options.wait ?? defaultWait
    this.copyText = options.copyText ?? defaultCopy
    this.every = options.every ?? defaultEvery
    this.visible = options.visible ?? defaultVisible
  }

  /** For React.useSyncExternalStore. */
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readonly getVersion = (): number => this.version

  snapshot(): ProfileSettingsData | undefined { return this.data }
  logFilter(): LogFilter { return this.logShown }
  setLogFilter(filter: LogFilter): void {
    if (filter === this.logShown) return
    this.logShown = filter
    this.bump()
  }
  row(id: string): ProfileRow | undefined { return this.data?.profiles.find(r => r.id === id) }

  // ── reading ───────────────────────────────────────────────────────────────

  /**
   * Read the page data; on failure retry after each of `retryDelays`, then report it as unavailable. Data equal
   * to what the page shows changes nothing. `quiet`: a failed read keeps data already shown (the plugin may be
   * reloading for a moment).
   */
  async refresh(retryDelays: readonly number[] = [], options: { quiet?: boolean } = {}): Promise<void> {
    const generation = ++this.generation
    const stale = (): boolean => generation !== this.generation || this.disposed
    this.reading = true
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const data = await this.transport.load()
          if (stale()) return
          if (this.status === 'ready' && same(data, this.data)) return
          this.data = data
          this.status = 'ready'
          this.bump()
          return
        } catch {
          if (stale()) return
          const delay = retryDelays[attempt]
          if (delay === undefined) {
            if (options.quiet && this.status === 'ready') return
            this.status = 'unavailable'
            this.bump()
            return
          }
          await this.wait(delay)
          if (stale()) return
        }
      }
    } finally {
      if (generation === this.generation) this.reading = false
    }
  }

  /**
   * A page showing the data: read now, then every WATCH_MS while any page is open and visible. Returns the
   * page's release; the timer stops with the last one.
   */
  watch(): () => void {
    this.watchers++
    if (this.watchers === 1) {
      void this.poll()
      this.stopWatch = this.every(() => { void this.poll() }, WATCH_MS)
    }
    let released = false
    return () => {
      if (released) return
      released = true
      if (--this.watchers === 0) { this.stopWatch?.(); this.stopWatch = undefined }
    }
  }

  /** One timed read; skipped while a read or a save is under way, or while the page is hidden. */
  private poll(): Promise<void> {
    if (this.disposed || this.reading || this.saving || !this.visible()) return Promise.resolve()
    return this.refresh([], { quiet: true })
  }

  /** Read again shortly, once for a burst of calls: the row's config changed, so the plugin is reloading. */
  refreshSoon(): void {
    const ticket = ++this.scheduled
    void this.wait(RELOAD_DELAYS[0] ?? 0).then(() => {
      if (ticket !== this.scheduled || this.saving || this.disposed) return
      return this.refresh(RELOAD_DELAYS)
    })
  }

  // ── drafts ────────────────────────────────────────────────────────────────

  private drafts(id: string): Map<string, Staged> {
    let d = this.staged.get(id)
    if (!d) { d = new Map(); this.staged.set(id, d) }
    return d
  }

  private stage(id: string, key: string, s: Staged): void {
    this.drafts(id).set(key, s)
    this.error = undefined; this.errorWhy = undefined
    this.bump()
  }

  /** What the Host reported for a field; the watch entry is config only, so its keys are always hand-written. */
  private state(row: ProfileRow, key: string): FieldState {
    if (key === 'watch.family' || key === 'watch.modelsDev') {
      const value = key === 'watch.family' ? row.watch?.family : row.watch?.modelsDev
      return { ...value !== undefined ? { value } : {}, source: value !== undefined ? 'user' : 'default', written: value !== undefined }
    }
    return row.fields[key] ?? { source: 'default', written: false }
  }

  private priceWritten(row: ProfileRow): boolean { return row.fields['price.input']?.written === true }

  view(id: string, key: string): ProfileFieldView {
    const row = this.row(id)
    const kind = fieldKind(key)
    if (!row || !kind) return { value: undefined, text: '', source: 'default', editable: false, written: false, staged: false, invalid: false, resetting: false }
    const state = this.state(row, key)
    const drafts = this.staged.get(id)
    const isPrice = key.startsWith('price.')
    const extra = { ...state.detail ? { detail: state.detail } : {}, ...state.calls !== undefined ? { calls: state.calls } : {}, ...state.unmeasured ? { unmeasured: state.unmeasured } : {} }
    const whole = isPrice ? drafts?.get('price') : key.startsWith('watch.') ? drafts?.get('watch') : undefined
    const s = drafts?.get(key)
    if (whole?.clear || s?.clear) return { value: undefined, text: '', source: 'default', editable: false, written: false, staged: true, invalid: false, resetting: true }
    if (!s) {
      const editable = state.written || (isPrice && this.priceWritten(row))
      return { value: state.value, text: formatField(kind, state.value), source: state.source, ...extra, editable, written: state.written, staged: false, invalid: false, resetting: false }
    }
    if (kind === 'route') return { value: s.value ?? state.value, text: '', source: 'user', editable: true, written: true, staged: true, invalid: s.value === undefined, resetting: false }
    const parsed = parseField(kind, s.text)
    const required = key === 'watch.family' || (isPrice && (REQUIRED_PRICE as readonly string[]).includes(key.slice('price.'.length)))
    const invalid = parsed === undefined || (parsed === 'clear' && required)
    const value = parsed === undefined || parsed === 'clear' ? state.value : parsed.value
    return { value, text: s.text, source: 'user', editable: true, written: parsed !== undefined && parsed !== 'clear', staged: true, invalid, resetting: false }
  }

  /** Stage a draft: text for typed fields, a boolean for the switch, a route for the route list. */
  edit(id: string, key: string, input: string | boolean | RouteValue): void {
    if (typeof input === 'object') this.stage(id, key, { clear: false, text: '', value: { provider: input.provider, model: input.model } })
    else this.stage(id, key, { clear: false, text: typeof input === 'boolean' ? String(input) : input })
  }

  /** Whether an automatic value can be written by hand as it stands. */
  canAdopt(id: string, key: string): boolean {
    const row = this.row(id)
    if (!row) return false
    return !(key.startsWith('price.') && row.priceBlocked === true)
  }

  /**
   * Make an automatic value hand-written: its current value becomes the draft, and saving writes it. A
   * price is adopted whole (all four prices; its periods are added on save), because `price` needs input
   * and output together and a hand-written price replaces the online one entirely.
   */
  adopt(id: string, key: string): void {
    const row = this.row(id)
    if (!row || !this.canAdopt(id, key)) return
    if (key === 'route') {
      // A generated profile has no config entry: staging its own route is what makes a save write one.
      const current = this.state(row, 'route').value as RouteValue | undefined
      if (current) this.edit(id, 'route', current)
      return
    }
    if (key.startsWith('price.')) { this.stagePrice(row); return }
    const kind = fieldKind(key)
    if (kind !== undefined && kind !== 'route') this.drafts(id).set(key, { clear: false, text: formatField(kind, this.state(row, key).value) })
    this.error = undefined; this.errorWhy = undefined
    this.bump()
  }

  /** Stage the four current prices and the time-of-use editor as drafts, which makes the price hand-written on save. */
  private stagePrice(row: ProfileRow): void {
    const drafts = this.drafts(row.id)
    drafts.delete('price')
    for (const k of PRICE_KEYS) drafts.set(`price.${k}`, { clear: false, text: formatField('number', this.state(row, `price.${k}`).value) })
    // The mode starts as the automatic price has it: periods in the price put the switch on, with the periods in the editor.
    drafts.set(TOU, { clear: false, text: '', tou: touDraftOf(row.priceInput) })
    this.error = undefined; this.errorWhy = undefined
    this.bump()
  }

  // ── time-of-use mode ──────────────────────────────────────────────────────

  /**
   * The editor state of a price: the staged draft, else what the card's price has now (a written price
   * is on when it has periods). Not stored until the first edit.
   */
  touDraft(id: string): TouDraft {
    const staged = this.staged.get(id)?.get(TOU)?.tou
    return cloneTou(staged ?? touDraftOf(this.row(id)?.priceInput))
  }

  private editTou(id: string, change: (d: TouDraft) => void): void {
    if (!this.row(id)) return
    const d = this.touDraft(id)
    change(d)
    this.drafts(id).delete('price')
    this.stage(id, TOU, { clear: false, text: '', tou: d })
  }

  /** A period for the editor, priced like the base price shown now and open all day. */
  private newPeriod(id: string): PeriodDraft {
    const text = (k: PriceKey): string => this.view(id, `price.${k}`).text
    return { label: '', input: text('input'), output: text('output'), cacheRead: text('cacheRead'), cacheWrite: text('cacheWrite'), windows: [{ from: '00:00', to: '00:00', days: '', timezone: '' }] }
  }

  /**
   * Switch between a flat hand-written price (off) and one with periods (on). The periods stay in the draft
   * while it is off, so switching back loses nothing; saving writes what the switch says then.
   */
  setTou(id: string, on: boolean): void {
    const fresh = on && this.touDraft(id).periods.length === 0 ? this.newPeriod(id) : undefined
    this.editTou(id, (d) => { d.on = on; if (fresh) d.periods.push(fresh) })
  }

  setTouLabel(id: string, text: string): void { this.editTou(id, (d) => { d.label = text }) }

  setPeriod(id: string, i: number, key: 'label' | 'input' | 'output' | 'cacheRead' | 'cacheWrite', text: string): void {
    this.editTou(id, (d) => { const p = d.periods[i]; if (p) p[key] = text })
  }

  addPeriod(id: string): void {
    const fresh = this.newPeriod(id)
    this.editTou(id, (d) => { d.periods.push(fresh) })
  }

  removePeriod(id: string, i: number): void { this.editTou(id, (d) => { d.periods.splice(i, 1) }) }

  setWindow(id: string, i: number, j: number, key: keyof WindowDraft, text: string): void {
    this.editTou(id, (d) => { const w = d.periods[i]?.windows[j]; if (w) w[key] = text })
  }

  addWindow(id: string, i: number): void {
    this.editTou(id, (d) => { d.periods[i]?.windows.push({ from: '00:00', to: '00:00', days: '', timezone: '' }) })
  }

  removeWindow(id: string, i: number, j: number): void { this.editTou(id, (d) => { d.periods[i]?.windows.splice(j, 1) }) }

  /**
   * Stage the removal of a hand-written key, so its automatic value returns. `price.input` and
   * `price.output` cannot be removed alone: resetting either removes the whole hand-written price.
   * `watch` removes the profile's version-watch entry.
   */
  reset(id: string, key: string): void {
    const drafts = this.drafts(id)
    const priceKey = key.startsWith('price.') ? key.slice('price.'.length) : undefined
    if (key === 'price' || (priceKey !== undefined && (REQUIRED_PRICE as readonly string[]).includes(priceKey))) {
      for (const k of PRICE_KEYS) drafts.delete(`price.${k}`)
      drafts.delete(TOU)
      this.stage(id, 'price', { clear: true, text: '' })
    } else if (key === 'watch') {
      drafts.delete('watch.family')
      drafts.delete('watch.modelsDev')
      this.stage(id, 'watch', { clear: true, text: '' })
    } else this.stage(id, key, { clear: true, text: '' })
  }

  /** Drop one draft (`price` and `watch` drop the whole group). */
  unstage(id: string, key: string): void {
    const drafts = this.staged.get(id)
    if (!drafts) return
    for (const k of [...drafts.keys()]) if (k === key || k.startsWith(`${key}.`)) drafts.delete(k)
    if (drafts.size === 0) this.staged.delete(id)
    this.bump()
  }

  /** Keys with a draft that the Host did not report: strength scores and watch fields being added. */
  added(id: string, prefix: string): string[] {
    const row = this.row(id)
    return [...this.staged.get(id)?.keys() ?? []].filter(k => k.startsWith(prefix) && row?.fields[k] === undefined)
  }

  /** A staged draft exists for this key (or for a key below it). */
  hasDraft(id: string, key: string): boolean {
    return [...this.staged.get(id)?.keys() ?? []].some(k => k === key || k.startsWith(`${key}.`))
  }

  discard(): void {
    if (!this.hasStaged() && this.error === undefined) return
    this.staged.clear()
    this.removals.clear()
    this.confirming = undefined
    this.additions.length = 0
    this.draftNew = { id: '', edited: false }
    this.error = undefined; this.errorWhy = undefined
    this.bump()
  }

  private hasStaged(): boolean {
    return this.staged.size > 0 || this.removals.size > 0 || this.confirming !== undefined || this.additions.length > 0
  }

  // ── delete and add profiles ────────────────────────────────────────────────

  /** Ids of the offline profiles (a written profile whose route the Host allowlist does not list), in card order. */
  offlineIds(): string[] { return this.data?.profiles.filter(r => r.offline).map(r => r.id) ?? [] }
  isRemoving(id: string): boolean { return this.removals.has(id) }
  /** Ids the open delete confirmation lists; undefined = none is open. */
  confirmingIds(): readonly string[] | undefined { return this.confirming }

  /** Open the confirmation for these profiles. Only profiles written in the config can be deleted. */
  askRemove(ids: readonly string[]): void {
    const known = ids.filter(id => this.row(id)?.configured === true && !this.removals.has(id))
    if (known.length === 0) return
    this.confirming = known
    this.bump()
  }

  cancelRemove(): void {
    if (this.confirming === undefined) return
    this.confirming = undefined
    this.bump()
  }

  /** The confirmed profiles are staged for deletion (the save sends it); their other drafts are dropped. */
  confirmRemove(): void {
    const ids = this.confirming
    if (!ids) return
    for (const id of ids) { this.removals.add(id); this.staged.delete(id) }
    this.confirming = undefined
    this.error = undefined; this.errorWhy = undefined
    this.bump()
  }

  unremove(id: string): void {
    if (this.removals.delete(id)) this.bump()
  }

  /** Allowlist routes no profile uses yet, for a new profile. Empty while profiles follow the allowlist, or without a route list. */
  addable(): RouteValue[] {
    const data = this.data
    if (!data || data.followHost === true || data.routes === null) return []
    const used = [...data.profiles.map(r => r.fields.route?.value as RouteValue | undefined), ...this.additions.map(a => a.route)]
    return data.routes.filter(r => !used.some(u => u?.provider === r.provider && u.model === r.model))
  }

  private takenIds(): Set<string> {
    return new Set([...this.data?.profiles.map(r => r.id) ?? [], ...this.additions.map(a => a.id)])
  }

  /** The id a route gets when profiles are generated from the allowlist, made unique among the ids in use. */
  suggestId(route: RouteValue): string {
    const base = profileIdOf(route)
    const taken = this.takenIds()
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`
    return id
  }

  newDraft(): NewDraft { return this.draftNew }
  newError(): NewIdError | undefined {
    const d = this.draftNew
    if (!d.route) return 'no-route'
    const id = d.id.trim()
    if (id === '') return 'empty'
    return this.takenIds().has(id) ? 'taken' : undefined
  }
  setNewRoute(route: RouteValue): void {
    const d = this.draftNew
    this.draftNew = { route: { provider: route.provider, model: route.model }, id: d.edited ? d.id : this.suggestId(route), edited: d.edited }
    this.bump()
  }
  setNewId(text: string): void {
    this.draftNew = { ...this.draftNew, id: text, edited: true }
    this.bump()
  }
  /** Stage the profile of the add form; refused while `newError` says why. */
  commitNew(): void {
    const d = this.draftNew
    if (this.newError() !== undefined || !d.route) return
    this.additions.push({ id: d.id.trim(), route: d.route })
    this.draftNew = { id: '', edited: false }
    this.error = undefined; this.errorWhy = undefined
    this.bump()
  }
  additionsStaged(): readonly NewProfile[] { return this.additions }
  removeAddition(id: string): void {
    const i = this.additions.findIndex(a => a.id === id)
    if (i < 0) return
    this.additions.splice(i, 1)
    this.bump()
  }

  // ── plan ──────────────────────────────────────────────────────────────────

  /** Edit of one plain field of an entry that is in the config. */
  private leafOps(row: ProfileRow, key: string, s: Staged, required = false): Array<ProfileOp | undefined> {
    const state = this.state(row, key)
    const path = ['profiles', row.id, ...keyPath(key)]
    if (s.clear) return state.written ? (required ? [undefined] : [{ op: 'unset', path }]) : []
    const kind = fieldKind(key)
    if (kind === undefined || kind === 'route') return [undefined]
    const parsed = parseField(kind, s.text)
    if (parsed === undefined) return [undefined]
    if (parsed === 'clear') return required ? [undefined] : state.written ? [{ op: 'unset', path }] : []
    // Already written with this value: nothing to send. An automatic value equal to the draft is still
    // written, because writing it is what adopting means.
    if (state.written && same(parsed.value, state.value)) return []
    return [{ op: 'set', path, value: parsed.value }]
  }

  /** The whole `price` object for an entry without a hand-written price; `undefined` = a draft is not acceptable. */
  private buildPrice(row: ProfileRow, drafts: ReadonlyMap<string, Staged>): Record<string, unknown> | undefined {
    const price: Record<string, unknown> = {}
    for (const k of PRICE_KEYS) {
      const s = drafts.get(`price.${k}`)
      const text = s ? (s.clear ? '' : s.text) : formatField('number', this.state(row, `price.${k}`).value)
      const parsed = parseField('number', text)
      if (parsed === undefined) return undefined
      if (parsed === 'clear') {
        if (REQUIRED_PRICE.includes(k)) return undefined
        continue
      }
      price[k] = parsed.value
    }
    // The label and periods of the editor come along when the mode is on, so adopting an online price keeps its off-peak periods.
    const tou = drafts.get(TOU)?.tou ?? touDraftOf(row.priceInput)
    if (tou.on) {
      const periods = buildPeriods(tou)
      if (periods === undefined) return undefined
      if (periods.length > 0) {
        if (tou.label.trim()) price.label = tou.label.trim()
        price.periods = periods
      }
    }
    return price
  }

  /**
   * Edits of `label` and `periods` inside a hand-written price, only where the editor differs from the
   * config. Mode off, or on without periods, removes both keys: a missing `periods` is what makes a price flat.
   */
  private touOps(row: ProfileRow, d: TouDraft, path: readonly string[]): Array<ProfileOp | undefined> {
    const was = row.priceInput?.periods ?? []
    const wasLabel = row.priceInput?.label
    const periods = d.on ? buildPeriods(d) : []
    if (periods === undefined) return [undefined]
    const ops: Array<ProfileOp | undefined> = []
    if (periods.length === 0) {
      if (was.length > 0) ops.push({ op: 'unset', path: [...path, 'periods'] })
      if (wasLabel !== undefined) ops.push({ op: 'unset', path: [...path, 'label'] })
      return ops
    }
    if (canon(periods) !== canon(was)) ops.push({ op: 'set', path: [...path, 'periods'], value: periods })
    const label = d.label.trim()
    if (label !== (wasLabel ?? '')) ops.push(label ? { op: 'set', path: [...path, 'label'], value: label } : { op: 'unset', path: [...path, 'label'] })
    return ops
  }

  private priceOps(row: ProfileRow, drafts: ReadonlyMap<string, Staged>): Array<ProfileOp | undefined> {
    const written = this.priceWritten(row)
    const path = ['profiles', row.id, 'price']
    if (drafts.get('price')?.clear) return written ? [{ op: 'unset', path }] : []
    const leaves = PRICE_KEYS.filter(k => drafts.has(`price.${k}`))
    const tou = drafts.get(TOU)?.tou
    if (leaves.length === 0 && !tou) return []
    if (written) {
      const ops = leaves.flatMap(k => this.leafOps(row, `price.${k}`, drafts.get(`price.${k}`)!, REQUIRED_PRICE.includes(k)))
      if (tou) ops.push(...this.touOps(row, tou, path))
      return ops
    }
    const price = this.buildPrice(row, drafts)
    return [price === undefined ? undefined : { op: 'set', path, value: price }]
  }

  private routeOps(row: ProfileRow, s: Staged): Array<ProfileOp | undefined> {
    if (s.clear || !s.value) return [undefined]
    const current = this.state(row, 'route').value as RouteValue | undefined
    const ops: ProfileOp[] = []
    // Two leaf edits, so a `route.reasoningEffort` written in the config stays.
    if (current?.provider !== s.value.provider) ops.push({ op: 'set', path: ['profiles', row.id, 'route', 'provider'], value: s.value.provider })
    if (current?.model !== s.value.model) ops.push({ op: 'set', path: ['profiles', row.id, 'route', 'model'], value: s.value.model })
    return ops
  }

  private entryOps(row: ProfileRow, drafts: ReadonlyMap<string, Staged>): Array<ProfileOp | undefined> {
    const ops: Array<ProfileOp | undefined> = [...this.priceOps(row, drafts)]
    for (const [key, s] of drafts) {
      if (key === 'price' || key.startsWith('price.') || key === 'watch' || key.startsWith('watch.')) continue
      ops.push(...key === 'route' ? this.routeOps(row, s) : this.leafOps(row, key, s))
    }
    return ops
  }

  /** Drafts that would write something into a profile that has no config entry yet. */
  private writes(drafts: ReadonlyMap<string, Staged> | undefined): boolean {
    if (!drafts) return false
    for (const [key, s] of drafts) if (!s.clear && key !== 'watch' && !key.startsWith('watch.')) return true
    return false
  }

  /** The config entry of a profile generated from the whitelist: id, route and whatever the drafts write. */
  private newEntry(row: ProfileRow, drafts: ReadonlyMap<string, Staged> | undefined): ProfileOp | undefined {
    const current = this.state(row, 'route').value as RouteValue | undefined
    const route = drafts?.get('route')?.value ?? current
    if (!route) return undefined
    const entry: Record<string, unknown> = { id: row.id, route: { provider: route.provider, model: route.model } }
    if (drafts) {
      if (PRICE_KEYS.some(k => { const s = drafts.get(`price.${k}`); return s !== undefined && !s.clear })) {
        const price = this.buildPrice(row, drafts)
        if (price === undefined) return undefined
        entry.price = price
      }
      for (const [key, s] of drafts) {
        if (s.clear || key === 'route' || key === 'price' || key.startsWith('price.') || key === 'watch' || key.startsWith('watch.')) continue
        const kind = fieldKind(key)
        if (kind === undefined || kind === 'route') return undefined
        const parsed = parseField(kind, s.text)
        if (parsed === undefined) return undefined
        if (parsed === 'clear') continue
        const [head, leaf] = keyPath(key)
        if (leaf === undefined) entry[head!] = parsed.value
        else entry[head!] = { ...entry[head!] as Record<string, unknown> | undefined, [leaf]: parsed.value }
      }
    }
    return { op: 'set', path: ['profiles', row.id], value: entry }
  }

  private watchOps(row: ProfileRow, drafts: ReadonlyMap<string, Staged>): Array<ProfileOp | undefined> {
    const path = [...WATCH_PATH, row.id]
    if (drafts.get('watch')?.clear) return row.watch ? [{ op: 'unset', path }] : []
    const fam = drafts.get('watch.family')
    const dev = drafts.get('watch.modelsDev')
    if (!fam && !dev) return []
    const text = (s: Staged | undefined, current: string | undefined): string => s ? (s.clear ? '' : s.text.trim()) : current ?? ''
    const family = text(fam, row.watch?.family)
    const modelsDev = text(dev, row.watch?.modelsDev)
    // `family` names the releases to compare, so an entry without it watches nothing.
    if (family === '') return [undefined]
    if (!row.watch) return [{ op: 'set', path, value: { family, ...modelsDev ? { modelsDev } : {} } }]
    const ops: ProfileOp[] = []
    if (family !== (row.watch.family ?? '')) ops.push({ op: 'set', path: [...path, 'family'], value: family })
    if (modelsDev !== (row.watch.modelsDev ?? '')) ops.push(modelsDev ? { op: 'set', path: [...path, 'modelsDev'], value: modelsDev } : { op: 'unset', path: [...path, 'modelsDev'] })
    return ops
  }

  /**
   * The edits a save would send; an `undefined` entry is a draft that cannot be saved and blocks the save.
   * While the profiles are generated from the Host whitelist the config has none, and writing one entry
   * would make it the only profile. So the first edit writes an entry (id and route) for every generated
   * profile, and the set of profiles stays what it was.
   */
  plan(): Array<ProfileOp | undefined> {
    const data = this.data
    if (!data) return []
    const out: Array<ProfileOp | undefined> = []
    // Following the allowlist, a generated profile that is edited becomes a written one on its own; the others stay generated.
    const materialize = data.followHost !== true && data.profiles.some(r => !r.configured && this.writes(this.staged.get(r.id)))
    for (const row of data.profiles) {
      if (this.removals.has(row.id)) { out.push({ op: 'unset', path: ['profiles', row.id] }); continue }
      const drafts = this.staged.get(row.id)
      if (!row.configured) {
        if (materialize || (data.followHost === true && this.writes(drafts))) out.push(this.newEntry(row, drafts))
      } else if (drafts) out.push(...this.entryOps(row, drafts))
      if (drafts) out.push(...this.watchOps(row, drafts))
    }
    for (const a of this.additions) out.push({ op: 'set', path: ['profiles', a.id], value: { id: a.id, route: { provider: a.route.provider, model: a.route.model } } })
    return out
  }

  shell(): ProfileShell {
    const plan = this.plan()
    return {
      status: this.status,
      dirty: plan.length > 0,
      invalid: plan.some(p => p === undefined),
      saving: this.saving,
      staged: this.hasStaged(),
      ...this.error !== undefined ? { error: this.error } : {},
      ...this.errorWhy ? { errorCode: this.errorWhy.code, errorParams: this.errorWhy.params } : {},
    }
  }

  /** Send the plan. On success the drafts are dropped and the data is read again; on refusal the drafts stay and the reason is kept. */
  async save(): Promise<boolean> {
    const plan = this.plan()
    if (plan.length === 0 || this.saving || plan.some(p => p === undefined)) return false
    this.saving = true
    this.error = undefined; this.errorWhy = undefined
    this.bump()
    let reply: SaveReply
    try { reply = await this.transport.save(plan as ProfileOp[]) } catch (error) {
      reply = { ok: false, error: String((error as Error | undefined)?.message ?? error) }
    }
    this.saving = false
    if (reply.ok) { this.staged.clear(); this.removals.clear(); this.additions.length = 0; this.confirming = undefined }
    else {
      this.error = reply.error
      this.errorWhy = reply.code !== undefined ? { code: reply.code, params: reply.params ?? {} } : undefined
    }
    this.bump()
    if (reply.ok) await this.refresh(RELOAD_DELAYS)
    return reply.ok
  }

  // ── files ─────────────────────────────────────────────────────────────────

  /** Give or withdraw the Host's file-manager access; the Open control shows only when the Host says it can open paths. */
  setOpener(opener: PathOpener | undefined): void {
    this.opener = opener
    this.openable = false
    this.bump()
    if (!opener) return
    void opener.canOpen().then(ok => ok, () => false).then((ok) => {
      if (this.opener !== opener || this.disposed) return
      this.openable = ok
      this.bump()
    })
  }

  canOpen(): boolean { return this.openable && this.opener !== undefined }
  notice(key: string): Notice | undefined { return this.notices.get(key) }

  private flash(key: string, notice: Notice): void {
    this.notices.set(key, notice)
    this.bump()
    void this.wait(NOTICE_MS).then(() => {
      if (this.notices.get(key) !== notice || this.disposed) return
      this.notices.delete(key)
      this.bump()
    })
  }

  async copy(key: string, text: string): Promise<void> {
    let ok = true
    try { await this.copyText(text) } catch { ok = false }
    this.flash(key, ok ? 'copied' : 'copy-failed')
  }

  async reveal(key: string, path: string): Promise<void> {
    const opener = this.opener
    let ok = false
    if (opener) { try { ok = await opener.reveal(path) } catch { ok = false } }
    this.flash(key, ok ? 'opened' : 'open-failed')
  }

  dispose(): void {
    this.disposed = true
    this.stopWatch?.()
    this.stopWatch = undefined
    this.listeners.clear()
  }

  private bump(): void {
    this.version++
    for (const l of this.listeners) l()
  }
}

// ── transport ───────────────────────────────────────────────────────────────

interface FetchReply { ok: boolean; status: number; json(): Promise<unknown> }
export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<FetchReply>

/**
 * The Host routes over the page's own `fetch`: same origin, with the session cookie the Host set. A reply
 * that is not the route's JSON (the plugin is off or reloading, the page is remote) fails the read and
 * turns a save into a refusal that names the HTTP status.
 */
export function fetchTransport(fetchImpl?: FetchLike): ProfileTransport {
  const call: FetchLike = (url, init) => {
    if (fetchImpl) return fetchImpl(url, init)
    const page = globalThis as unknown as { fetch?: FetchLike }
    if (typeof page.fetch !== 'function') return Promise.reject(new Error('fetch is not available'))
    return page.fetch(url, init)
  }
  return {
    async load() {
      const r = await call(SETTINGS_ROUTE, { credentials: 'same-origin', cache: 'no-store' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const data = await r.json() as Partial<ProfileSettingsData> | null
      if (!data || data.v !== 1 || !Array.isArray(data.profiles) || !Array.isArray(data.files)) throw new Error('unexpected settings data')
      return data as ProfileSettingsData
    },
    async save(ops) {
      const r = await call(SETTINGS_SAVE_ROUTE, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ops }) })
      let body: unknown
      try { body = await r.json() } catch { body = undefined }
      const reply = body as { ok?: unknown; error?: unknown; code?: unknown; params?: unknown } | null | undefined
      if (reply && reply.ok === true) return { ok: true }
      const code = reply && typeof reply.code === 'string' && reply.code !== '' ? reply.code : undefined
      const params = reply && reply.params !== null && typeof reply.params === 'object' && !Array.isArray(reply.params) ? reply.params as Record<string, string | number> : undefined
      return { ok: false, error: reply && typeof reply.error === 'string' && reply.error !== '' ? reply.error : `HTTP ${r.status}`, ...code !== undefined ? { code, ...params ? { params } : {} } : {} }
    },
  }
}
