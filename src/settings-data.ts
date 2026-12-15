/**
 * Host side of the settings page's profile cards and file list: the data the page reads and the one write
 * it makes. Reads never change routing state. The write goes through the Host config editor, which keeps
 * the rest of the profile patch, validates the result against Config and reloads the plugin.
 */
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { Config } from './config.ts'
import type { Profile, ProfileInput, ProfilePriceInput, Route } from './types.ts'
import { KNOWN_STRENGTHS } from './types.ts'
import type { HitChoice } from './usage.ts'
import type { PriceSchedule, PriceWindow } from './pricing.ts'
import { priceOf } from './pricing.ts'
import { Ledger } from './state.ts'
import { PRICE_KEYS, applyProfileOps, fieldSource, hitSource } from './profile-fields.ts'
import type { FieldOrigin, FieldState, FileId, FileRow, PeriodRow, ProfileOp, ProfileRow, ProfileSettingsData, SourceId } from './profile-fields.ts'

/** How long a read waits for a profile load in progress before answering with the first view. */
export const SETTINGS_WAIT_MS = 3000
/** Upper bound on the edits of one save (a page has a few dozen controls per profile). */
export const MAX_OPS = 500
/** Session directories listed for a relative `ledger.file`. */
export const MAX_LEDGER_ROWS = 5

/** What the page data is built from; `Swarm` satisfies it. */
export interface SettingsSource {
  readonly config: Config
  readonly profiles: readonly Profile[]
  readonly boardOrigins: Readonly<Record<string, Record<string, FieldOrigin>>>
  allowedRoutes(): Route[] | undefined
  globalHit(profile: Pick<Profile, 'id' | 'cacheHitRatio'>): HitChoice
  ledgerCwds(): string[]
}

// ── files ───────────────────────────────────────────────────────────────────

export interface FileEnv {
  /** The active profile's patch file, as the Host config editor reports it. */
  patch?: string | undefined
  /** Working directories of known tree roots, for a relative `ledger.file`. */
  cwds?: readonly string[]
  exists?: (path: string) => boolean
}

/** `$DSH_HOME/…` and `~/…` expanded, then absolute the way the readers open it (relative to the process directory). */
export function realPath(configured: string): string {
  return resolve(Ledger.expand(configured))
}

/** The files the plugin reads and writes, with their real paths and whether they exist now. */
export function fileRows(config: Pick<Config, 'usage' | 'ledger' | 'prices' | 'leaderboards'>, env: FileEnv = {}): FileRow[] {
  const exists = env.exists ?? existsSync
  const at = (id: FileId, configured: string | undefined): FileRow => {
    if (configured === undefined) return { id, configured: '', note: 'unknown' }
    if (configured === '') return { id, configured, note: 'memory' }
    const path = realPath(configured)
    return { id, configured, path, exists: exists(path) }
  }
  const rows: FileRow[] = [at('home', '$DSH_HOME'), at('patch', env.patch || undefined)]
  // Same fallback as the usage store: a config without a `usage` section still writes the default file.
  rows.push(at('usage', config.usage?.file ?? '$DSH_HOME/.dsh-swarm/usage.json'))
  const ledger = config.ledger?.file ?? ''
  if (ledger === '' || isAbsolute(Ledger.expand(ledger))) rows.push(at('ledger', ledger))
  else {
    // A relative ledger lives under each tree root's working directory, so there is one file per session directory.
    const cwds = [...new Set(env.cwds ?? [])].slice(0, MAX_LEDGER_ROWS)
    if (cwds.length === 0) rows.push({ id: 'ledger', configured: ledger, note: 'relative' })
    for (const cwd of cwds) {
      const path = Ledger.resolvePath(ledger, cwd)
      rows.push({ id: 'ledger', configured: ledger, path, exists: exists(path) })
    }
  }
  rows.push(
    at('litellm', config.prices?.litellm?.cacheFile),
    at('livebench', config.leaderboards?.livebench?.cacheFile),
    at('epoch', config.leaderboards?.epoch?.cacheFile),
    at('versions', config.leaderboards?.versions?.cacheFile),
  )
  return rows
}

// ── profiles ────────────────────────────────────────────────────────────────

const windowText = (w: PriceWindow): string =>
  `${w.from}–${w.to} ${w.timezone ?? 'UTC'}${w.days?.length ? ` · ${w.days.join(',')}` : ''}${w.dayTimezone ? ` (${w.dayTimezone})` : ''}`

/**
 * A schedule in the shape a hand-written `price:` takes, so adopting an online price keeps its periods.
 * Undefined when a window names a separate weekday zone, which that shape cannot express.
 */
export function priceInputOf(schedule: PriceSchedule): ProfilePriceInput | undefined {
  if (schedule.periods.some(p => p.windows.some(w => w.dayTimezone !== undefined))) return undefined
  if (schedule.periods.length === 0) return { ...schedule.base }
  return {
    ...schedule.base,
    label: schedule.baseLabel,
    periods: schedule.periods.map(p => ({
      label: p.label,
      ...p.price,
      windows: p.windows.map(w => ({ from: w.from, to: w.to, ...w.days?.length ? { days: [...w.days] } : {}, ...w.timezone ? { timezone: w.timezone } : {} })),
    })),
  }
}

function state(value: unknown, source: SourceId, written: boolean, extra: { detail?: string | undefined; calls?: number | undefined } = {}): FieldState {
  return {
    ...value !== undefined ? { value } : {},
    source, written,
    ...extra.detail ? { detail: extra.detail } : {},
    ...extra.calls !== undefined ? { calls: extra.calls } : {},
  }
}

/**
 * One card: the config entry (`input`, absent for a profile generated from the Host whitelist) joined with
 * the loaded profile (`loaded`, absent while the entry is disabled). At least one of the two is given.
 */
export function profileRow(id: string, input: ProfileInput | undefined, loaded: Profile | undefined, src: Pick<SettingsSource, 'config' | 'boardOrigins' | 'globalHit'>): ProfileRow {
  const configured = input !== undefined
  const origins = src.boardOrigins[id] ?? {}
  /** A field filled by normalization or an external source; `originKey` names the record that explains it. */
  const auto = (key: string, value: unknown, written: boolean, originKey: string = key): FieldState => {
    if (value === undefined && !written) return state(undefined, 'default', false)
    const origin = origins[originKey]
    const source = fieldSource({ written, provenance: loaded?.provenance[key], origin: origin?.source })
    const external = source === 'litellm' || source === 'livebench' || source === 'epoch'
    return state(value, source, written, { detail: external ? origin?.model : undefined })
  }
  const plain = (value: unknown, written: boolean): FieldState => state(value, written ? 'user' : 'default', written)

  const route = input?.route ?? loaded?.route
  const fields: Record<string, FieldState> = {}
  fields.route = state(route ? { provider: route.provider, model: route.model } : undefined, configured ? 'user' : 'whitelist', configured)
  fields.enabled = plain(input?.enabled !== false, input?.enabled !== undefined)
  // Tier and cost follow the price when they are not written, so the price's source record explains them.
  fields.tier = auto('tier', loaded?.tier ?? input?.tier, input?.tier !== undefined, 'price')
  fields.cost = auto('cost', loaded?.cost ?? input?.cost, input?.cost !== undefined, 'price')
  // The editable price is the one outside every period; `now` reports the period in effect.
  const base = loaded?.schedule?.base ?? loaded?.price ?? (input?.price ? priceOf(input.price) : undefined)
  for (const k of PRICE_KEYS) fields[`price.${k}`] = auto('price', base?.[k], input?.price?.[k] !== undefined)
  const strengths = loaded?.strengths ?? input?.strengths ?? {}
  for (const [k, v] of Object.entries(strengths)) fields[`strengths.${k}`] = auto(`strengths.${k}`, v, input?.strengths?.[k] !== undefined)
  const hit = src.globalHit({ id, cacheHitRatio: input?.cacheHitRatio })
  fields.cacheHitRatio = state(hit.ratio, hitSource(hit.source), typeof input?.cacheHitRatio === 'number', { calls: hit.calls })
  if (input?.efforts?.length) fields.efforts = state([...input.efforts], 'user', true)
  else if (loaded?.efforts) {
    const fromCatalog = loaded.provenance.efforts === 'catalog'
    const pinned = !fromCatalog && loaded.pinnedEffort !== undefined
    fields.efforts = state([...loaded.efforts], fromCatalog ? 'catalog' : pinned ? 'derived' : 'default', false, { detail: pinned ? 'route.reasoningEffort' : undefined })
  } else fields.efforts = state(undefined, 'default', false)
  fields.maxConcurrent = plain(input?.maxConcurrent, input?.maxConcurrent !== undefined)

  const schedule = loaded?.schedule
  const periods: PeriodRow[] = (schedule?.periods ?? []).map(p => ({ label: p.label, ...p.price, windows: p.windows.map(windowText) }))
  const priceInput: ProfilePriceInput | undefined = schedule ? priceInputOf(schedule) : loaded?.price ? { ...loaded.price } : undefined
  const now = loaded?.priceNow
  const watch = src.config.leaderboards?.versions?.watch?.[id]
  return {
    id,
    label: loaded?.label ?? input?.label ?? id,
    configured,
    fields,
    periods,
    ...schedule ? { baseLabel: schedule.baseLabel } : {},
    ...now && periods.length > 0 ? { now: { label: now.label, input: now.price.input, output: now.price.output } } : {},
    ...priceInput ? { priceInput } : {},
    ...schedule && !priceInput ? { priceBlocked: true } : {},
    ...watch ? { watch: { ...watch.modelsDev ? { modelsDev: watch.modelsDev } : {}, ...watch.family ? { family: watch.family } : {} } } : {},
  }
}

/** One card per config entry (disabled ones included, duplicates of an id dropped), or per generated profile when the config has none. */
export function profileRows(src: Pick<SettingsSource, 'config' | 'profiles' | 'boardOrigins' | 'globalHit'>): ProfileRow[] {
  const inputs = src.config.profiles ?? []
  if (inputs.length === 0) return src.profiles.map(p => profileRow(p.id, undefined, p, src))
  const loaded = new Map(src.profiles.map(p => [p.id, p]))
  const seen = new Set<string>()
  const rows: ProfileRow[] = []
  for (const input of inputs) {
    if (seen.has(input.id)) continue
    seen.add(input.id)
    rows.push(profileRow(input.id, input, loaded.get(input.id), src))
  }
  return rows
}

export function settingsData(src: SettingsSource, env: Pick<FileEnv, 'patch' | 'exists'> = {}): ProfileSettingsData {
  const routes = src.allowedRoutes()
  return {
    v: 1,
    profiles: profileRows(src),
    routes: routes ? routes.map(r => ({ provider: r.provider, model: r.model })) : null,
    files: fileRows(src.config, { ...env, cwds: src.ledgerCwds() }),
    strengthKeys: [...KNOWN_STRENGTHS],
  }
}

// ── save ────────────────────────────────────────────────────────────────────

/** The part of the Host config editor a save uses (`ctx.get('configEditor')`). */
export interface ConfigEditorLike {
  edit(entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>
  readonly documentPath?: string
}

export type SaveResult = { ok: true } | { ok: false; error: string }

/**
 * One save: every edit is applied to the row's raw config inside a single `configEditor.edit`, so the patch
 * changes only at the addressed keys and either all edits land or none. A refusal (unknown path, a value
 * the Config schema rejects, a higher layer overriding the row) is returned with the Host's own message.
 */
export async function saveProfileOps(editor: ConfigEditorLike | undefined, entry: unknown, ops: unknown): Promise<SaveResult> {
  if (!editor || typeof editor.edit !== 'function' || entry === undefined || entry === null) {
    return { ok: false, error: '这个 profile 不能保存配置：宿主没有提供 configEditor，或 dsh-swarm 不是 profile 里的条目。' }
  }
  if (!Array.isArray(ops) || ops.length === 0) return { ok: false, error: '没有可保存的修改。' }
  if (ops.length > MAX_OPS) return { ok: false, error: `一次保存最多 ${MAX_OPS} 项修改。` }
  try {
    await editor.edit(entry, current => applyProfileOps(current, ops as ProfileOp[]))
    return { ok: true }
  } catch (error) {
    return { ok: false, error: String((error as Error | undefined)?.message ?? error) }
  }
}
