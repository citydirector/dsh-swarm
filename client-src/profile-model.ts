/**
 * Staged edits of the model profiles, saved through the plugin's Host route (one `configEditor.edit`).
 *
 * Profiles are a list in the row's config and are not volatile, so the shared configuration form cannot
 * write them. This model reads the page data from the Host, stages one draft per profile field, and turns
 * the drafts into path edits that name only what the user changed: an untouched key is never sent, a reset
 * removes the key, and adopting an automatic value writes that one value. Profiles are addressed by id.
 */
import { PRICE_KEYS, SETTINGS_ROUTE, SETTINGS_SAVE_ROUTE, WATCH_PATH, fieldKind, formatField, parseField } from '../src/profile-fields.ts'
import type { FieldState, PriceKey, ProfileOp, ProfileRow, ProfileSettingsData, SourceId } from '../src/profile-fields.ts'

export type SaveReply = { ok: true } | { ok: false; error: string }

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
}

export type Notice = 'copied' | 'copy-failed' | 'opened' | 'open-failed'

interface Staged { clear: boolean; text: string; value?: RouteValue }

/** Waits after a save or a config change before reading again: the plugin reloads and its routes return shortly after. */
export const RELOAD_DELAYS: readonly number[] = [400, 1000, 2000, 4000]
const NOTICE_MS = 2000
const REQUIRED_PRICE: readonly PriceKey[] = ['input', 'output']

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Config path of a field key below its profile: `price.input` → price, input; `strengths.coding` → strengths, coding. */
export function keyPath(key: string): string[] {
  for (const head of ['price', 'strengths']) if (key.startsWith(`${head}.`)) return [head, key.slice(head.length + 1)]
  return [key]
}

export interface ProfileFormOptions {
  /** Timer for retries and transient notices; resolves at once where the page has no timer. */
  wait?: (ms: number) => Promise<void>
  copyText?: (text: string) => Promise<void>
}

function defaultWait(ms: number): Promise<void> {
  const timer = (globalThis as unknown as { setTimeout?: (fn: () => void, ms: number) => unknown }).setTimeout
  return typeof timer === 'function' ? new Promise(resolve => { timer(() => resolve(), ms) }) : Promise.resolve()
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
  private readonly listeners = new Set<() => void>()
  private readonly notices = new Map<string, Notice>()
  private readonly wait: (ms: number) => Promise<void>
  private readonly copyText: (text: string) => Promise<void>
  private opener: PathOpener | undefined
  private openable = false
  private saving = false
  private error: string | undefined
  private version = 0
  /** Bumped by every read, so a slower earlier read cannot overwrite a later one. */
  private generation = 0
  private scheduled = 0
  private disposed = false

  constructor(private readonly transport: ProfileTransport, options: ProfileFormOptions = {}) {
    this.wait = options.wait ?? defaultWait
    this.copyText = options.copyText ?? defaultCopy
  }

  /** For React.useSyncExternalStore. */
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readonly getVersion = (): number => this.version

  snapshot(): ProfileSettingsData | undefined { return this.data }
  row(id: string): ProfileRow | undefined { return this.data?.profiles.find(r => r.id === id) }

  // ── reading ───────────────────────────────────────────────────────────────

  /** Read the page data; on failure retry after each of `retryDelays`, then report it as unavailable. */
  async refresh(retryDelays: readonly number[] = []): Promise<void> {
    const generation = ++this.generation
    const stale = (): boolean => generation !== this.generation || this.disposed
    for (let attempt = 0; ; attempt++) {
      try {
        const data = await this.transport.load()
        if (stale()) return
        this.data = data
        this.status = 'ready'
        this.bump()
        return
      } catch {
        if (stale()) return
        const delay = retryDelays[attempt]
        if (delay === undefined) {
          this.status = 'unavailable'
          this.bump()
          return
        }
        await this.wait(delay)
        if (stale()) return
      }
    }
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
    this.error = undefined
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
    const keys = key.startsWith('price.') ? PRICE_KEYS.map(k => `price.${k}`) : [key]
    const drafts = this.drafts(id)
    if (key.startsWith('price.')) drafts.delete('price')
    for (const k of keys) {
      const kind = fieldKind(k)
      if (kind === undefined || kind === 'route') continue
      drafts.set(k, { clear: false, text: formatField(kind, this.state(row, k).value) })
    }
    this.error = undefined
    this.bump()
  }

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
    if (this.staged.size === 0 && this.error === undefined) return
    this.staged.clear()
    this.error = undefined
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
    // Label and periods of the schedule in effect come along, so adopting an online price keeps its off-peak periods.
    for (const [k, v] of Object.entries(row.priceInput ?? {})) if (!(PRICE_KEYS as readonly string[]).includes(k)) price[k] = v
    return price
  }

  private priceOps(row: ProfileRow, drafts: ReadonlyMap<string, Staged>): Array<ProfileOp | undefined> {
    const written = this.priceWritten(row)
    const path = ['profiles', row.id, 'price']
    if (drafts.get('price')?.clear) return written ? [{ op: 'unset', path }] : []
    const leaves = PRICE_KEYS.filter(k => drafts.has(`price.${k}`))
    if (leaves.length === 0) return []
    if (written) return leaves.flatMap(k => this.leafOps(row, `price.${k}`, drafts.get(`price.${k}`)!, REQUIRED_PRICE.includes(k)))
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
    const materialize = data.profiles.some(r => !r.configured && this.writes(this.staged.get(r.id)))
    for (const row of data.profiles) {
      const drafts = this.staged.get(row.id)
      if (!row.configured) {
        if (materialize) out.push(this.newEntry(row, drafts))
      } else if (drafts) out.push(...this.entryOps(row, drafts))
      if (drafts) out.push(...this.watchOps(row, drafts))
    }
    return out
  }

  shell(): ProfileShell {
    const plan = this.plan()
    return {
      status: this.status,
      dirty: plan.length > 0,
      invalid: plan.some(p => p === undefined),
      saving: this.saving,
      staged: this.staged.size > 0,
      ...this.error !== undefined ? { error: this.error } : {},
    }
  }

  /** Send the plan. On success the drafts are dropped and the data is read again; on refusal the drafts stay and the reason is kept. */
  async save(): Promise<boolean> {
    const plan = this.plan()
    if (plan.length === 0 || this.saving || plan.some(p => p === undefined)) return false
    this.saving = true
    this.error = undefined
    this.bump()
    let reply: SaveReply
    try { reply = await this.transport.save(plan as ProfileOp[]) } catch (error) {
      reply = { ok: false, error: String((error as Error | undefined)?.message ?? error) }
    }
    this.saving = false
    if (reply.ok) this.staged.clear()
    else this.error = reply.error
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
      const reply = body as { ok?: unknown; error?: unknown } | null | undefined
      if (reply && reply.ok === true) return { ok: true }
      return { ok: false, error: reply && typeof reply.error === 'string' && reply.error !== '' ? reply.error : `HTTP ${r.status}` }
    },
  }
}
