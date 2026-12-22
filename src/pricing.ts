/**
 * Time-of-use prices. A schedule is a base price plus optional periods (peak /
 * off-peak windows) that replace it while active. The price that counts is
 * always the one at the moment of the decision: `priceAt` is evaluated when a
 * delegation is selected and when the runtime context is assembled, so no
 * prompt has to remember a price from before a switch.
 *
 * Online source: the LiteLLM price table (MIT). Its `off_peak_pricing` field is
 * the only documented, structured encoding of off-peak windows among the
 * public catalogs checked; values are USD per token there and USD per million
 * here. A price the user wrote wins as a whole: a fixed user price ignores
 * online periods, and user periods ignore an online fixed price.
 */
import type { Price, Profile, SelectionPolicy, Tier } from './types.ts'
import { costFromPrice, tierFromPrice } from './price-tier.ts'
import type { BoardRow, BoardSnapshot, LeaderboardAdapter } from './leaderboard/types.ts'
import { textFetcher } from './fetch-text.ts'
import { matchProfiles } from './leaderboard/calibrate.ts'
import type { Lang } from './i18n.ts'
import { tr } from './i18n.ts'

/** Default names the plugin gives to price periods; a label the user wrote is never replaced. */
export function defaultPriceLabels(language: Lang = 'zh'): { flat: string; regular: string; peak: string; offPeak: string; period: (n: number) => string } {
  const L = tr(language)
  return { flat: L('固定', 'Flat'), regular: L('常规', 'Regular'), peak: L('高峰', 'Peak'), offPeak: L('低谷', 'Off-peak'), period: n => L(`时段${n}`, `Period ${n}`) }
}

/** One recurring window. Days are ISO weekdays (1 = Monday) in `dayTimezone ?? timezone`; omitted = every day. */
export interface PriceWindow {
  /** `HH:MM`, inclusive. */
  from: string
  /** `HH:MM`, exclusive; `24:00` = end of day. `to <= from` crosses midnight; `from == to` = the whole day. */
  to: string
  days?: number[]
  /** IANA zone of `from`/`to`; default UTC. */
  timezone?: string
  /** IANA zone that decides which weekday it is, when it differs from `timezone`. */
  dayTimezone?: string
}

export interface PricePeriod {
  label: string
  price: Price
  windows: PriceWindow[]
}

export interface PriceSchedule {
  /** Price outside every period. */
  base: Price
  baseLabel: string
  /** First active period wins. */
  periods: PricePeriod[]
  source: 'user' | 'online'
  /** Where the online row came from (catalog key and its `source` URL). */
  origin?: string
}

export interface PriceNow {
  price: Price
  label: string
  /** Next instant (ms) the price changes, within the search horizon. */
  nextChangeAt?: number
  nextPrice?: Price
  nextLabel?: string
}

const WEEKDAYS: Record<string, number> = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 }
const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', weekday: 'short', hour: '2-digit', minute: '2-digit' })
    formatters.set(tz, f)
  }
  return f
}

/** Weekday (1–7) and minute of day of an instant in a zone. */
export function zoned(at: number, tz = 'UTC'): { day: number; minute: number } {
  let day = 0; let hour = 0; let minute = 0
  for (const p of formatter(tz).formatToParts(at)) {
    if (p.type === 'weekday') day = WEEKDAYS[p.value.slice(0, 3).toLowerCase()] ?? 0
    else if (p.type === 'hour') hour = Number(p.value) % 24
    else if (p.type === 'minute') minute = Number(p.value)
  }
  return { day, minute: hour * 60 + minute }
}

export function parseClock(s: string, language: Lang = 'zh'): number {
  const L = tr(language)
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim())
  if (!m) throw new Error(L(`时间格式应为 HH:MM：${s}`, `Time must be HH:MM: ${s}`))
  const v = Number(m[1]) * 60 + Number(m[2])
  if (v > 24 * 60 || Number(m[2]) > 59) throw new Error(L(`时间超出范围：${s}`, `Time out of range: ${s}`))
  return v
}

/** Whether Intl knows the zone; malformed catalog or user zones must not break profile loading. */
export function validZone(tz: string): boolean {
  try { formatter(tz); return true } catch { return false }
}

export function windowActive(w: PriceWindow, at: number): boolean {
  const tz = w.timezone ?? 'UTC'
  const { minute } = zoned(at, tz)
  const from = parseClock(w.from) % 1440
  const to = parseClock(w.to)
  const length = to === 1440 ? 1440 - from : from === to % 1440 ? 1440 : (to - from + 1440) % 1440
  const elapsed = (minute - from + 1440) % 1440
  if (elapsed >= length) return false
  if (!w.days?.length) return true
  // The weekday is taken once, at the moment the window opened, so both halves of a window that
  // crosses midnight belong to its start day, also when the weekday is read in another zone.
  // `elapsed` counts wall-clock minutes; across a DST change the real time since the opening differs by the
  // offset change, so move the guess until its local minute is the window's `from`.
  let opened = at - elapsed * 60_000
  opened -= (((zoned(opened, tz).minute - from + 1440 + 720) % 1440) - 720) * 60_000
  return w.days.includes(zoned(opened, w.dayTimezone ?? tz).day)
}

function current(schedule: PriceSchedule, at: number): { price: Price; label: string } {
  for (const p of schedule.periods) if (p.windows.some(w => windowActive(w, at))) return { price: p.price, label: p.label }
  return { price: schedule.base, label: schedule.baseLabel }
}

const keyOf = (c: { price: Price; label: string }) => `${c.label}|${c.price.input}|${c.price.output}|${c.price.cacheRead ?? ''}|${c.price.cacheWrite ?? ''}`

/**
 * Price at `at`, plus the next change within `horizonDays`. Real zone offsets
 * are multiples of 15 minutes, so a window edge in UTC falls on a minute
 * congruent (mod 15) to its local minute: only those minutes are probed.
 */
export function priceAt(schedule: PriceSchedule, at: number, horizonDays = 8): PriceNow {
  const now = current(schedule, at)
  if (!schedule.periods.length) return { ...now }
  const residues = new Set<number>()
  for (const p of schedule.periods) for (const w of p.windows) { residues.add(parseClock(w.from) % 15); residues.add(parseClock(w.to) % 15); residues.add(0) }
  const k = keyOf(now)
  const start = Math.floor(at / 60_000) + 1
  const end = start + horizonDays * 1440
  for (let m = start; m <= end; m++) {
    if (!residues.has(m % 15)) continue
    const t = m * 60_000
    const c = current(schedule, t)
    if (keyOf(c) !== k) return { ...now, nextChangeAt: t, nextPrice: c.price, nextLabel: c.label }
  }
  return { ...now }
}

/** Every distinct price a schedule can take (base first). */
export function schedulePrices(s: PriceSchedule): Array<{ label: string; price: Price }> {
  return [{ label: s.baseLabel, price: s.base }, ...s.periods.map(p => ({ label: p.label, price: p.price }))]
}

// ── user input ──────────────────────────────────────────────────────────

export interface PriceInput extends Price {
  label?: string
  periods?: Array<{ label?: string; input: number; output: number; cacheRead?: number; cacheWrite?: number; windows: Array<{ from: string; to: string; days?: Array<number | string>; timezone?: string }> }>
}

/** Price fields of a user or catalog entry; cache prices only when written (absent ≠ 0). */
export function priceOf(p: { input: number; output: number; cacheRead?: number; cacheWrite?: number }): Price {
  return { input: p.input, output: p.output, ...typeof p.cacheRead === 'number' ? { cacheRead: p.cacheRead } : {}, ...typeof p.cacheWrite === 'number' ? { cacheWrite: p.cacheWrite } : {} }
}

export function normalizeDays(days: ReadonlyArray<number | string> | undefined, language: Lang = 'zh'): number[] | undefined {
  if (!days?.length) return undefined
  const out = days.map(d => typeof d === 'number' ? d : WEEKDAYS[String(d).slice(0, 3).toLowerCase()] ?? Number(d))
  if (out.some(d => !Number.isInteger(d) || d < 1 || d > 7)) throw new Error(tr(language)(`星期应为 1–7 或 mon…sun：${days.join(',')}`, `Weekday must be 1–7 or mon…sun: ${days.join(',')}`))
  return out
}

/** Schedule from a user `price` (fixed when it has no periods). Throws on malformed windows. */
export function scheduleFromInput(price: PriceInput, language: Lang = 'zh'): PriceSchedule {
  const names = defaultPriceLabels(language)
  const periods = (price.periods ?? []).map((p, i) => ({
    label: p.label ?? names.period(i + 1),
    price: priceOf(p),
    windows: p.windows.map((w) => {
      parseClock(w.from, language); parseClock(w.to, language)
      if (w.timezone && !validZone(w.timezone)) throw new Error(tr(language)(`不认识的时区：${w.timezone}`, `Unknown time zone: ${w.timezone}`))
      const days = normalizeDays(w.days, language)
      return { from: w.from, to: w.to, ...days ? { days } : {}, ...w.timezone ? { timezone: w.timezone } : {} }
    }),
  })).filter(p => p.windows.length > 0)
  return { base: priceOf(price), baseLabel: price.label ?? (periods.length ? names.regular : names.flat), periods, source: 'user' }
}

// ── applying the clock to profiles ──────────────────────────────────────

export interface PriceChange { profile: string; from: { label: string; price: Price; tier: Tier; cost: number }; to: { label: string; price: Price; tier: Tier; cost: number } }

const costOf = costFromPrice

/**
 * Put the price at `at` into every scheduled profile: `price`, and `cost` /
 * `tier` where they are derived from price. Returns what changed.
 */
export function applyClock(profiles: Profile[], at: number, thresholds: SelectionPolicy['tierThresholds']): PriceChange[] {
  const changes: PriceChange[] = []
  for (const p of profiles) {
    if (!p.schedule) continue
    const now = priceAt(p.schedule, at)
    const before = { label: p.priceNow?.label ?? '', price: p.price ?? now.price, tier: p.tier, cost: p.cost }
    p.price = { ...now.price }
    if (p.priceDriven?.cost) p.cost = costOf(now.price)
    if (p.priceDriven?.tier) p.tier = tierFromPrice(now.price, thresholds)
    p.priceNow = now
    const all = schedulePrices(p.schedule).map(x => ({ tier: p.priceDriven?.tier ? tierFromPrice(x.price, thresholds) : p.tier, cost: p.priceDriven?.cost ? costOf(x.price) : p.cost }))
    const costs = all.map(x => x.cost)
    p.priceRange = { tiers: (['cheap', 'standard', 'strong'] as const).filter(t => all.some(x => x.tier === t)), costs: [Math.min(...costs), Math.max(...costs)] }
    const after = { label: now.label, price: p.price, tier: p.tier, cost: p.cost }
    const moved = before.label !== after.label || before.tier !== after.tier || before.cost !== after.cost
      || before.price.input !== after.price.input || before.price.output !== after.price.output
      || before.price.cacheRead !== after.price.cacheRead || before.price.cacheWrite !== after.price.cacheWrite
    if (before.label && moved) changes.push({ profile: p.id, from: before, to: after })
  }
  return changes
}

/** Earliest upcoming change over all scheduled profiles. */
export function nextChange(profiles: readonly Profile[]): number | undefined {
  let best: number | undefined
  for (const p of profiles) { const t = p.priceNow?.nextChangeAt; if (t !== undefined && (best === undefined || t < best)) best = t }
  return best
}

/** What `applyClock` would produce at `at`, without touching the profiles. */
export function previewAt(profiles: readonly Profile[], at: number, thresholds: SelectionPolicy['tierThresholds']): Map<string, { label: string; price: Price; tier: Tier; cost: number }> {
  const out = new Map<string, { label: string; price: Price; tier: Tier; cost: number }>()
  for (const p of profiles) {
    if (!p.schedule) continue
    const c = current(p.schedule, at)
    out.set(p.id, { label: c.label, price: c.price, tier: p.priceDriven?.tier ? tierFromPrice(c.price, thresholds) : p.tier, cost: p.priceDriven?.cost ? costOf(c.price) : p.cost })
  }
  return out
}

// ── LiteLLM price table ─────────────────────────────────────────────────

export const LITELLM_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
export const LITELLM_LICENSE = 'MIT — BerriAI/litellm model_prices_and_context_window.json'

const perMillion = (v: number) => Math.round(v * 1e12) / 1e6
const CHAT_MODES = new Set(['chat', 'responses', 'completion'])

interface LiteLlmEntry {
  input_cost_per_token?: number
  output_cost_per_token?: number
  cache_read_input_token_cost?: number
  cache_creation_input_token_cost?: number
  mode?: string
  source?: string
  off_peak_pricing?: {
    input_cost_per_token?: number
    output_cost_per_token?: number
    cache_read_input_token_cost?: number
    cache_creation_input_token_cost?: number
    windows?: LiteLlmWindow[]
  } & LiteLlmWindow
}

/** A window either inside `windows[]` or written directly on `off_peak_pricing` (both shapes occur in the table). */
interface LiteLlmWindow { hours_utc?: string | string[]; weekdays?: Array<number | string>; weekday_timezone?: string }

/** Cache prices of a catalog entry (USD per million), only the fields the entry has as non-negative numbers. */
function cachePrices(e: { cache_read_input_token_cost?: number; cache_creation_input_token_cost?: number } | undefined): Pick<Price, 'cacheRead' | 'cacheWrite'> {
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
  return {
    ...ok(e?.cache_read_input_token_cost) ? { cacheRead: perMillion(e!.cache_read_input_token_cost!) } : {},
    ...ok(e?.cache_creation_input_token_cost) ? { cacheWrite: perMillion(e!.cache_creation_input_token_cost!) } : {},
  }
}

/**
 * Rows with a chat price; `off_peak_pricing` becomes one period with UTC windows.
 * Cache prices (`cache_read_input_token_cost`, `cache_creation_input_token_cost`) are read when present,
 * per period: an off-peak cache price applies only off-peak and is not copied to the base price.
 * A row whose windows cannot be read is dropped (and listed in `skipped`):
 * keeping it would price it at the peak rate all week without saying why.
 */
export function rowsFromLiteLlm(table: Record<string, unknown>, language: Lang = 'zh'): { rows: BoardRow[]; skipped: string[] } {
  const L = tr(language)
  const rows: BoardRow[] = []
  const skipped: string[] = []
  for (const [model, raw] of Object.entries(table)) {
    const e = raw as LiteLlmEntry
    if (model === 'sample_spec' || !e || typeof e !== 'object') continue
    if (typeof e.input_cost_per_token !== 'number' || typeof e.output_cost_per_token !== 'number') continue
    if (e.mode && !CHAT_MODES.has(e.mode)) continue
    const price: Price = { input: perMillion(e.input_cost_per_token), output: perMillion(e.output_cost_per_token), ...cachePrices(e) }
    let periods: PricePeriod[] | undefined
    const op = e.off_peak_pricing
    // `weekdays` / `weekday_timezone` written on off_peak_pricing apply to every window that does not set its own.
    const inherit = (w: LiteLlmWindow): LiteLlmWindow => ({
      ...w,
      ...w.weekdays === undefined && op?.weekdays !== undefined ? { weekdays: op.weekdays } : {},
      ...w.weekday_timezone === undefined && op?.weekday_timezone !== undefined ? { weekday_timezone: op.weekday_timezone } : {},
    })
    const source: LiteLlmWindow[] = op?.windows?.length ? op.windows.map(inherit) : op?.hours_utc !== undefined ? [inherit({ hours_utc: op.hours_utc })] : []
    if (op && !source.length) { skipped.push(`${model}: ${L('off_peak_pricing 没有时间窗', 'off_peak_pricing has no time window')}`); continue }
    if (source.length) {
      try {
        const windows: PriceWindow[] = []
        for (const w of source) {
          const hours = Array.isArray(w.hours_utc) ? w.hours_utc : [w.hours_utc ?? '00:00-00:00']
          const days = normalizeDays(w.weekdays, language)
          if (w.weekday_timezone && !validZone(w.weekday_timezone)) throw new Error(L(`不认识的时区：${w.weekday_timezone}`, `Unknown time zone: ${w.weekday_timezone}`))
          for (const h of hours) {
            const [from, to] = h.split('-').map(s => s.trim())
            if (!from || !to) throw new Error(L(`hours_utc 格式不对：${h}`, `Malformed hours_utc: ${h}`))
            parseClock(from, language); parseClock(to, language)
            const end = to === '00:00' && from !== '00:00' ? '24:00' : to
            windows.push({ from, to: end, ...days ? { days } : {}, timezone: 'UTC', ...w.weekday_timezone && w.weekday_timezone !== 'UTC' ? { dayTimezone: w.weekday_timezone } : {} })
          }
        }
        if (!windows.length) throw new Error(L('没有可用的时间窗', 'No usable time window'))
        periods = [{ label: defaultPriceLabels(language).offPeak, price: { input: perMillion(op!.input_cost_per_token ?? e.input_cost_per_token), output: perMillion(op!.output_cost_per_token ?? e.output_cost_per_token), ...cachePrices(op) }, windows }]
      } catch (error) {
        skipped.push(`${model}: ${(error as Error).message}`)
        continue
      }
    }
    rows.push({ model, scores: {}, price, ...periods ? { periods } : {}, ...e.source ? { source: e.source } : {} })
  }
  return { rows, skipped }
}

export const liteLlmAdapter: LeaderboardAdapter = {
  id: 'litellm-prices',
  title: 'LiteLLM 价格表',
  titleEn: 'LiteLLM price table',
  homepage: 'https://github.com/BerriAI/litellm',
  license: LITELLM_LICENSE,
  implemented: true,
  async fetchSnapshot(ctx, options) {
    const url = typeof options.url === 'string' && options.url ? options.url : LITELLM_URL
    const { rows, skipped } = rowsFromLiteLlm(JSON.parse(await textFetcher(ctx)(url)) as Record<string, unknown>, ctx.language)
    const fetchedAt = new Date().toISOString()
    return { source: 'litellm', release: fetchedAt.slice(0, 10), fetchedAt, urls: [url], license: LITELLM_LICENSE, rows, mapping: {}, ...skipped.length ? { skipped } : {} } satisfies BoardSnapshot
  },
}

const samePrice = (a: BoardRow, b: BoardRow) => JSON.stringify([a.price, a.periods ?? []]) === JSON.stringify([b.price, b.periods ?? []])

export interface OnlinePriceReport { applied: Array<{ profile: string; model: string; how: string; periods: number }>; warnings: string[] }

/**
 * Attach online prices to profiles that have no user price. Catalogs list one
 * model under many keys (`claude-opus-5-5`, `anthropic.claude-opus-5-5`, …):
 * several hits count as one when their prices and periods are identical.
 * Sets the base price only: call `applyClock` afterwards to get the price of
 * the moment (and derived cost / tier).
 */
export function applyOnlinePrices(profiles: Profile[], snapshot: BoardSnapshot, aliases: Record<string, string[]>, opts: { segment: boolean; label?: string; language?: Lang; attention?: Set<string> }): OnlinePriceReport {
  const names = defaultPriceLabels(opts.language)
  // A cached snapshot may carry the default off-peak name of either language; show the current one.
  const periodLabel = (label: string): string => label === defaultPriceLabels('zh').offPeak || label === defaultPriceLabels('en').offPeak ? names.offPeak : label
  const source = opts.label ?? `${snapshot.source} ${snapshot.release}`
  const targets = profiles.filter(p => p.provenance.price !== 'user')
  const { matches, how, warnings } = matchProfiles(targets, snapshot.rows.filter(r => r.price), aliases, source, { segment: opts.segment, equivalent: samePrice, versionGuard: false, ...opts.language ? { language: opts.language } : {}, ...opts.attention ? { attention: opts.attention } : {} })
  const applied: OnlinePriceReport['applied'] = []
  for (const p of targets) {
    const row = matches.get(p.id)
    if (!row?.price) continue
    p.schedule = { base: { ...row.price }, baseLabel: row.periods?.length ? names.peak : names.flat, periods: (row.periods ?? []).map(x => ({ ...x, label: periodLabel(x.label), windows: x.windows.map(w => ({ ...w })) })), source: 'online', origin: row.source ? tr(opts.language ?? 'zh')(`${row.model}（${row.source}）`, `${row.model} (${row.source})`) : row.model }
    p.price = { ...row.price }
    p.provenance.price = 'online'
    p.priceDriven = { tier: p.provenance.tier === 'default' || p.priceDriven?.tier === true, cost: p.provenance.cost === 'default' || p.priceDriven?.cost === true }
    if (p.priceDriven.tier) p.provenance.tier = 'online'
    if (p.priceDriven.cost) p.provenance.cost = 'online'
    applied.push({ profile: p.id, model: row.model, how: how.get(p.id) ?? 'exact', periods: row.periods?.length ?? 0 })
  }
  return { applied, warnings }
}

/**
 * Price profiles whose own name found nothing, by their identity (see identity.ts): the maker's row of the price table, which has its off-peak windows, else the list price models.dev
 * gives. A reseller row never stands in for the maker's.
 */
export function applyIdentityPrices(profiles: Profile[], identities: ReadonlyMap<string, BoardRow>, table: BoardSnapshot | undefined, opts: { language?: Lang } = {}): Array<OnlinePriceReport['applied'][number] & { source: 'litellm' | 'modelsdev' }> {
  const out: Array<OnlinePriceReport['applied'][number] & { source: 'litellm' | 'modelsdev' }> = []
  for (const p of profiles) {
    const id = identities.get(p.id)
    if (p.price || p.provenance.price === 'user' || !id) continue
    // The API entry of the maker first; the canonical id finds models the maker no longer lists on models.dev.
    const keys = [id.source, id.model].flatMap(k => k ? [k.toLowerCase(), k.toLowerCase().replace(/^[^/]+\//, '')] : [])
    const own = keys.map(k => table?.rows.find(r => r.price && r.model.toLowerCase() === k)).find(Boolean)
    const row: BoardRow | undefined = own ?? (id.source && id.price ? { model: id.source, scores: {}, price: id.price } : undefined)
    if (!row) continue
    const source = own ? 'litellm' as const : 'modelsdev' as const
    const snapshot: BoardSnapshot = { source, release: '', fetchedAt: '', urls: [], license: '', mapping: {}, rows: [row] }
    for (const a of applyOnlinePrices([p], snapshot, { [p.id]: [row.model] }, { segment: false, ...opts.language ? { language: opts.language } : {} }).applied) out.push({ ...a, source })
  }
  return out
}
