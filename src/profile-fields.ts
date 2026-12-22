/**
 * Model-profile settings shared by the Host half and the browser page: what the page shows for each
 * profile, where every value came from, and the path edits a save sends. The browser bundle includes
 * this file, so it imports no Node module.
 */
import type { ProfilePriceInput, Provenance, Route } from './types.ts'
import { TIERS } from './types.ts'
import type { HitSource } from './usage.ts'

/** Profile id a route gets when a profile is generated from it (also the page's default for a new profile). */
export function profileIdOf(route: Pick<Route, 'model'>): string {
  return route.model.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').slice(0, 40) || 'model'
}

/** Exact Host routes of the settings page (below the Host's authenticated `/api` channel). */
export const SETTINGS_ROUTE = '/api/dsh-swarm/settings'
export const SETTINGS_SAVE_ROUTE = '/api/dsh-swarm/settings/save'

// ── sources ─────────────────────────────────────────────────────────────────

/** Score boards a strength can come from; each is its own source on the page. Order as LEADERBOARD_ORDER. */
export const BOARD_SOURCES = ['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass'] as const
export type BoardSourceId = typeof BOARD_SOURCES[number]
const isBoardSource = (s: string | undefined): s is BoardSourceId => (BOARD_SOURCES as readonly string[]).includes(s ?? '')

/** Where an effective value came from, as the page names it. */
export type SourceId =
  | 'user' | 'user-global' | 'litellm' | 'modelsdev' | BoardSourceId | 'leaderboard' | 'catalog' | 'whitelist'
  | 'measured-session' | 'measured-global' | 'derived' | 'default'

export const SOURCE_LABELS: Record<SourceId, [zh: string, en: string]> = {
  'user': ['手写', 'Hand-written'],
  'user-global': ['手写（全局 usage.cacheHitRatio）', 'Hand-written (global usage.cacheHitRatio)'],
  'litellm': ['LiteLLM 价格', 'LiteLLM prices'],
  'modelsdev': ['models.dev 价格', 'models.dev prices'],
  'epoch': ['Epoch', 'Epoch'],
  'terminalbench': ['Terminal-Bench', 'Terminal-Bench'],
  'arcprize': ['ARC Prize', 'ARC Prize'],
  'lechmazur': ['lechmazur 写作', 'lechmazur Writing'],
  'opencompass': ['OpenCompass 司南', 'OpenCompass'],
  'leaderboard': ['榜单', 'Leaderboard'],
  'catalog': ['宿主目录', 'Host catalog'],
  'whitelist': ['宿主白名单', 'Host whitelist'],
  'measured-session': ['实测（本会话用量）', 'Measured (this session)'],
  'measured-global': ['实测（全局用量）', 'Measured (global usage)'],
  'derived': ['推导', 'Derived'],
  'default': ['默认值', 'Default'],
}

/** The external row a field was filled from: source id (`litellm`, `modelsdev` or a board in BOARD_SOURCES) and the matched model name. */
export interface FieldOrigin { source: string; model: string }

/**
 * Source of a profile field. A key written in the config is `user` whatever else is known. Normalization
 * also records `user` for a tier or cost it computed from a hand-written price; that value is not in the
 * config, so it is `derived` here and the page offers to write it.
 */
export function fieldSource(input: { written: boolean; provenance?: Provenance | undefined; origin?: string | undefined }): SourceId {
  if (input.written) return 'user'
  switch (input.provenance) {
    case 'user': return 'derived'
    case 'derived': return 'derived'
    case 'catalog': return 'catalog'
    case 'online': return input.origin === 'modelsdev' ? 'modelsdev' : 'litellm'
    case 'leaderboard': return isBoardSource(input.origin) ? input.origin : 'leaderboard'
    default: return 'default'
  }
}

/** Source of a cache hit ratio (see `chooseHitRatio`). */
export function hitSource(source: HitSource): SourceId {
  switch (source) {
    case 'user-profile': return 'user'
    case 'user-global': return 'user-global'
    case 'session': return 'measured-session'
    case 'global': return 'measured-global'
    default: return 'default'
  }
}

// ── page data ───────────────────────────────────────────────────────────────

export interface FieldState {
  /** Effective value; absent = nothing is in effect. */
  value?: unknown
  source: SourceId
  /** The key is in the plugin row's config: it can be edited in place and reset. */
  written: boolean
  /** Matched row of an external source, or the config key a derived value comes from. */
  detail?: string
  /** Sample size behind a measured value. */
  calls?: number
  /**
   * Why a cache hit ratio is the default 0 although usage was recorded: fewer calls than `usage.minCalls`
   * (`min-calls`), or recorded calls without any input-side token (`no-input`).
   */
  unmeasured?: { reason: 'min-calls' | 'no-input'; calls: number; min: number }
}

/** A cache hit ratio as the page shows it: percent with one decimal (the stored value stays 0–1). */
export function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`
}

/** Relative cost routing uses once the cache hit ratio is folded in (the tier stays the list-price tier); given only when it differs from the list-price cost. */
export interface EffectiveRow {
  cost: number
  hitRatio: number
  hitSource: SourceId
}

/** One time-of-use period, read only on the page. */
export interface PeriodRow { label: string; input: number; output: number; cacheRead?: number; cacheWrite?: number; windows: string[] }

export const PRICE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const
export type PriceKey = typeof PRICE_KEYS[number]

/**
 * One profile card. Field keys: `route`, `enabled`, `tier`, `cost`, `price.<PriceKey>`, `strengths.<key>`,
 * `cacheHitRatio`, `efforts`, `maxConcurrent`.
 */
export interface ProfileRow {
  id: string
  label: string
  /** false = generated from the Host whitelist: the config has no entry yet. */
  configured: boolean
  /** A written profile whose route the Host allowlist does not list (only reported while the allowlist is a route list): not used for dispatch. */
  offline?: boolean
  /** A written profile that repeats the route of an earlier one; ignored while profiles follow the allowlist. */
  duplicate?: boolean
  fields: Record<string, FieldState>
  periods: PeriodRow[]
  /** Name of the price outside every period. */
  baseLabel?: string
  /** The period in effect when the data was read, when the schedule has periods. */
  now?: { label: string; input: number; output: number }
  /** Tier and cost after the cache hit ratio is folded in (what routing uses); absent when folding changes neither. */
  effective?: EffectiveRow
  /** The effective price schedule in the shape a hand-written `price:` takes. */
  priceInput?: ProfilePriceInput
  /** A schedule exists but a hand-written `price:` cannot express it, so adopting it would drop the periods. */
  priceBlocked?: boolean
  /** `leaderboards.versions.watch[id]`, when written. */
  watch?: { modelsDev?: string; family?: string }
}

export type FileId = 'home' | 'patch' | 'usage' | 'ledger' | 'log' | 'litellm' | 'modelsdev' | BoardSourceId | 'versions'

export interface FileRow {
  id: FileId
  /** The path as the config has it (`$DSH_HOME/…`, `~/…`, relative); empty when the config names none. */
  configured: string
  /** Absolute path after expansion; absent when it cannot be known here (see `note`). */
  path?: string
  exists?: boolean
  /** `memory`: no file is written; `relative`: resolved per session against the root agent's directory; `unknown`: the Host did not report it; `off`: the file is switched off by an empty path. */
  note?: 'memory' | 'relative' | 'unknown' | 'off'
}

// ── plugin log ──────────────────────────────────────────────────────────────

export type LogLevel = 'info' | 'warn'
/** The page's filter over the log: every entry, or warnings only. */
export type LogFilter = 'all' | 'warn'

/** One line of the plugin log file. */
export interface LogEntry {
  /** ISO 8601 time. */
  at: string
  level: LogLevel
  text: string
}

/** Entries the page data carries at most (newest ones). */
export const LOG_LIMIT = 200
/** The badge beside the log heading counts warnings this recent. */
export const LOG_RECENT_MS = 24 * 60 * 60 * 1000

/** The plugin log as the page shows it. */
export interface LogView {
  /** The path as the config has it; empty = the file is switched off. */
  file: string
  /** Absolute path after expansion; absent when the file is off. */
  path?: string
  /** Size at which the file is rolled over to `<file>.1`. */
  maxBytes: number
  /** Newest first, at most LOG_LIMIT, read from `<file>.1` and `<file>` together. */
  entries: LogEntry[]
  /** Warnings from the last 24 hours among every line read (not only the entries above). */
  recentWarnings: number
}

/**
 * A profile whose route cannot be used. The page words it in its own language from these codes and parameters.
 * - `allowlist`: the route is not in the Host subagent model allowlist (a config problem; no retry). A profile
 *   generated from the allowlist is never in this state, so the profile was written in the dsh-swarm config.
 *   `suggest`: an allowlist entry with the same model under another provider.
 * - `allowlist-invalid`: the Host allowlist setting is on but unusable (`error` is the Host's message), so no
 *   dispatch can name a model; it stands for the whole setup, not for one profile.
 * - `catalog`: the model catalog could not resolve the route (may be transient). `attempt` retries are done of
 *   `max`; `nextAt` (ms since epoch) is the next one, absent while one is running; `gaveUp` = all `max` used.
 */
export type RouteNotice =
  | { kind: 'allowlist'; profile: string; route: Pick<Route, 'provider' | 'model'>; suggest?: Pick<Route, 'provider' | 'model'> }
  | { kind: 'allowlist-invalid'; error: string }
  | { kind: 'catalog'; profile: string; route: Pick<Route, 'provider' | 'model'>; error: string; attempt: number; max: number; nextAt?: number; gaveUp: boolean }

export interface ProfileSettingsData {
  v: 1
  /** Profiles follow the Host allowlist (`followHost`). Rows: loaded profiles, then offline ones last. */
  followHost?: boolean
  profiles: ProfileRow[]
  /** Profiles with an unusable route; absent when there are none or the plugin predates it. */
  routeNotices?: RouteNotice[]
  /** Host subagent model whitelist; null = the Host reports none (routes are then read only). */
  routes: Route[] | null
  files: FileRow[]
  /** The plugin log; absent from a Host that predates it, which the page then leaves out. */
  log?: LogView
  /** Strength keys offered when adding a score. */
  strengthKeys: string[]
}

// ── field text ──────────────────────────────────────────────────────────────

export type ProfileFieldKind = 'tier' | 'number' | 'ratio' | 'natural' | 'score' | 'list' | 'boolean' | 'route' | 'text'

export function fieldKind(key: string): ProfileFieldKind | undefined {
  if (key === 'tier') return 'tier'
  if (key === 'cost' || key.startsWith('price.')) return 'number'
  if (key === 'cacheHitRatio') return 'ratio'
  if (key === 'maxConcurrent') return 'natural'
  if (key.startsWith('strengths.')) return 'score'
  if (key === 'efforts') return 'list'
  if (key === 'enabled') return 'boolean'
  if (key === 'route') return 'route'
  if (key === 'watch.family' || key === 'watch.modelsDev') return 'text'
  return undefined
}

/** Draft text of a value. Routes are chosen from a list and have no text form. */
export function formatField(kind: ProfileFieldKind, value: unknown): string {
  if (value === undefined || value === null) return ''
  if (kind === 'list') return Array.isArray(value) ? value.join(', ') : ''
  if (kind === 'boolean') return value === true ? 'true' : 'false'
  if (kind === 'route') return ''
  return typeof value === 'number' || typeof value === 'string' ? String(value) : ''
}

/**
 * Parse draft text. `clear` = empty (the key is not written); `undefined` = not acceptable, which blocks
 * a save. The bounds mirror the profile schema in config.ts, which the Host checks again on save.
 */
export function parseField(kind: ProfileFieldKind, text: string): { value: unknown } | 'clear' | undefined {
  const t = text.trim()
  if (kind === 'boolean') return t === 'true' ? { value: true } : t === 'false' ? { value: false } : undefined
  if (kind === 'route') return undefined
  if (t === '') return 'clear'
  if (kind === 'tier') return (TIERS as readonly string[]).includes(t) ? { value: t } : undefined
  if (kind === 'text') return { value: t }
  if (kind === 'list') {
    const items = [...new Set(t.split(/[\s,，、\/]+/).filter(s => s.length > 0))]
    return items.length > 0 ? { value: items } : 'clear'
  }
  const n = Number(t)
  if (!Number.isFinite(n) || n < 0) return undefined
  if (kind === 'ratio' && n > 1) return undefined
  if (kind === 'score' && n > 5) return undefined
  if (kind === 'natural' && !Number.isInteger(n)) return undefined
  return { value: n }
}

// ── path edits ──────────────────────────────────────────────────────────────

/**
 * One edit of the plugin row's raw config. Paths start with `profiles`, followed by the profile **id**
 * (not its index, so a list that changed meanwhile is still addressed correctly), or with
 * `leaderboards.versions.watch.<profile id>`.
 */
export type ProfileOp = { op: 'set'; path: readonly string[]; value: unknown } | { op: 'unset'; path: readonly string[] }

/**
 * A refusal of the settings page's edits. `code` and `params` let the page word the reason in its own
 * language; `message` stays the Chinese text for hosts and logs that only show a string.
 */
export class ProfileOpError extends Error {
  constructor(readonly code: string, readonly params: Record<string, string | number>, message: string) {
    super(message)
    this.name = 'ProfileOpError'
  }
}

export const WATCH_PATH = ['leaderboards', 'versions', 'watch'] as const
/** Profile keys the page may write. Everything else in a profile stays in the config file. */
export const PROFILE_KEYS: readonly string[] = ['route', 'tier', 'cost', 'price', 'strengths', 'cacheHitRatio', 'efforts', 'maxConcurrent', 'enabled']
export const WATCH_KEYS: readonly string[] = ['modelsDev', 'family']

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Ops arrive as JSON from the browser: check the shape before trusting the type. */
function checkOp(item: unknown): ProfileOp {
  if (!isObject(item) || (item.op !== 'set' && item.op !== 'unset') || !Array.isArray(item.path) || item.path.some(k => typeof k !== 'string')) throw new ProfileOpError('bad-op', {}, '无效的修改项。')
  return item as unknown as ProfileOp
}

/** A path segment must be an own-property name: the prototype chain is never written through. */
function segment(key: string): string {
  if (key === '' || key === '__proto__' || key === 'constructor' || key === 'prototype') throw new ProfileOpError('bad-key', { key: JSON.stringify(key) }, `无效的配置键：${JSON.stringify(key)}。`)
  return key
}

function setIn(node: unknown, path: readonly string[], value: unknown): unknown {
  const head = path[0]
  if (head === undefined) return value
  const key = segment(head)
  const out: Record<string, unknown> = isObject(node) ? { ...node } : {}
  out[key] = setIn(Object.hasOwn(out, key) ? out[key] : undefined, path.slice(1), value)
  return out
}

/** Remove a leaf and every parent the removal leaves empty. `undefined` = the node itself is gone. */
function unsetIn(node: unknown, path: readonly string[]): unknown {
  const head = path[0]
  if (head === undefined) return undefined
  const key = segment(head)
  if (!isObject(node) || !Object.hasOwn(node, key)) return node
  const out: Record<string, unknown> = { ...node }
  const child = unsetIn(out[key], path.slice(1))
  if (child === undefined) delete out[key]
  else out[key] = child
  return Object.keys(out).length === 0 ? undefined : out
}

function editProfile(config: Record<string, unknown>, rest: readonly string[], op: ProfileOp): Record<string, unknown> {
  const id = rest[0]
  if (id === undefined) throw new ProfileOpError('replace-profiles', {}, '不能整体替换 profiles。')
  const raw = config.profiles
  let list: unknown[] = []
  if (Array.isArray(raw)) list = raw
  else if (raw !== undefined) throw new ProfileOpError('profiles-not-list', {}, '配置里的 profiles 不是列表（可能是表达式），请直接在配置文件里改。')
  const index = list.findIndex(p => isObject(p) && p.id === id)
  const leaf = rest.slice(1)
  if (leaf.length === 0) {
    if (op.op === 'unset') {
      if (index < 0) throw new ProfileOpError('profile-missing', { id }, `档案 ${id} 不在配置里。`)
      // The version-watch entry is keyed by the profile id and means nothing without the profile.
      const out = unsetIn({ ...config, profiles: list.filter((_, i) => i !== index) }, [...WATCH_PATH, id])
      return isObject(out) ? out : {}
    }
    if (index >= 0) throw new ProfileOpError('profile-exists', { id }, `档案 ${id} 已在配置里，不能整体覆盖。`)
    const value = op.value
    const route = isObject(value) ? value.route : undefined
    if (!isObject(value) || value.id !== id || !isObject(route) || typeof route.provider !== 'string' || route.provider === '' || typeof route.model !== 'string' || route.model === '') {
      throw new ProfileOpError('new-profile-needs-route', { id }, `新档案 ${id} 需要 id 和 route（provider、model）。`)
    }
    const extra = Object.keys(value).find(k => k !== 'id' && !PROFILE_KEYS.includes(k))
    if (extra !== undefined) throw new ProfileOpError('profile-extra-key', { key: extra }, `设置页不写档案的 ${extra}。`)
    return { ...config, profiles: [...list, value] }
  }
  if (index < 0) throw new ProfileOpError('profile-missing', { id }, `档案 ${id} 不在配置里。`)
  const key = leaf[0]!
  if (!PROFILE_KEYS.includes(key)) throw key === 'id' ? new ProfileOpError('profile-id-locked', {}, '档案 id 不能在设置页改。') : new ProfileOpError('profile-key-forbidden', { key }, `设置页不改档案的 ${key}。`)
  if (op.op === 'unset' && key === 'route') throw new ProfileOpError('route-required', {}, 'route 是必填项，不能清除。')
  const profiles = [...list]
  profiles[index] = op.op === 'set' ? setIn(list[index], leaf, op.value) : unsetIn(list[index], leaf)
  return { ...config, profiles }
}

function editWatch(config: Record<string, unknown>, path: readonly string[], op: ProfileOp): Record<string, unknown> {
  const leaf = path.slice(WATCH_PATH.length + 1)
  if (leaf.length > 1 || (leaf[0] !== undefined && !WATCH_KEYS.includes(leaf[0]))) throw new ProfileOpError('watch-keys', { keys: WATCH_KEYS.join(',') }, `版本监测在设置页只改 ${WATCH_KEYS.join('、')}。`)
  if (op.op === 'unset') {
    const out = unsetIn(config, path)
    return isObject(out) ? out : {}
  }
  if (leaf.length === 0) {
    const value = op.value
    if (!isObject(value) || typeof value.family !== 'string' || value.family.trim() === '') throw new ProfileOpError('watch-needs-family', {}, '版本监测需要 family（型号基名）。')
    if (Object.keys(value).some(k => !WATCH_KEYS.includes(k)) || (value.modelsDev !== undefined && typeof value.modelsDev !== 'string')) throw new ProfileOpError('watch-keys-write', { keys: WATCH_KEYS.join(',') }, `版本监测在设置页只写 ${WATCH_KEYS.join('、')}。`)
    let node: unknown = config
    for (const k of path) node = isObject(node) && Object.hasOwn(node, k) ? node[k] : undefined
    if (node !== undefined) throw new ProfileOpError('watch-exists', { id: path[WATCH_PATH.length]! }, `档案 ${path[WATCH_PATH.length]!} 已有版本监测设置，不能整体覆盖。`)
  } else if (typeof op.value !== 'string' || op.value.trim() === '') {
    throw new ProfileOpError('watch-value-text', { key: leaf[0]! }, `版本监测的 ${leaf[0]!} 要填非空文字。`)
  }
  return setIn(config, path, op.value) as Record<string, unknown>
}

/**
 * Apply the page's edits to the row's raw config and return the next raw config. Only the addressed keys
 * change: nothing is resolved against the schema, so defaults and values filled by price sources or boards
 * are never copied in. Throws a ProfileOpError (message in Chinese, plus a code and params for the page) on any path outside the profile
 * keys and the version watch; value ranges are left to the Host, which validates the result against Config.
 */
export function applyProfileOps(config: Record<string, unknown>, ops: readonly ProfileOp[]): Record<string, unknown> {
  let next: Record<string, unknown> = { ...config }
  for (const item of ops) {
    const op = checkOp(item)
    const path = op.path
    if (path[0] === 'profiles') next = editProfile(next, path.slice(1), op)
    else if (path.length > WATCH_PATH.length && WATCH_PATH.every((k, i) => path[i] === k)) next = editWatch(next, path, op)
    else throw new ProfileOpError('bad-path', { allowed: WATCH_PATH.join('.'), path: path.join('.') }, `档案设置只改 profiles 和 ${WATCH_PATH.join('.')}，不改 ${path.join('.') || '（空路径）'}。`)
  }
  return next
}
