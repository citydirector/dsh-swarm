/**
 * Shared leaderboard plumbing: name matching through an alias table (exact
 * normalized names only), percentile scaling to 0–5, calibration that never
 * overwrites user values, a timestamped disk cache with offline fallback, and
 * the adapter registry (Epoch, Terminal-Bench, ARC Prize, lechmazur and OpenCompass implemented; others are interface stubs).
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Profile } from '../types.ts'
import type { AdapterContext, BoardRow, BoardSnapshot, LeaderboardAdapter } from './types.ts'
import { NotImplementedAdapterError } from './types.ts'
import { epochAdapter } from './epoch.ts'
import { terminalBenchAdapter } from './terminal-bench.ts'
import { arcPrizeAdapter } from './arc-prize.ts'
import { lechmazurAdapter } from './lechmazur.ts'
import { openCompassAdapter } from './opencompass.ts'
import { Ledger } from '../state.ts'
import { fetchErrorText } from '../fetch-text.ts'
import type { Lang } from '../i18n.ts'
import { tr } from '../i18n.ts'

/** Adapter title for messages in `language` (falls back to the base title). */
export const adapterTitle = (adapter: Pick<LeaderboardAdapter, 'title' | 'titleEn'>, language: Lang = 'zh'): string => language === 'en' && adapter.titleEn ? adapter.titleEn : adapter.title

/** Lowercase, drop every `provider/` prefix (`openrouter/deepseek/x` → `x`), unify separators. No other rewriting: no guessing. */
export function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/^(?:[^/]+\/)+/, '').replace(/[_\s]+/g, '-')
}

export interface MatchResult {
  matches: Map<string, BoardRow>
  /** How each match was made: `exact`, `alias` or `segment`. */
  how: Map<string, 'exact' | 'alias' | 'segment'>
  warnings: string[]
  /** The subset of `warnings` that comes from version watch (`served`): bindings, missing rows, alias conflicts. */
  notices: string[]
}

/** Name split into tokens on `-`, `.`, `_`, `:`, `/` (so `opus-5.5` and `claude-opus-5-5` share `opus 5 5`). */
export function nameTokens(name: string): string[] {
  return normalizeName(name).split(/[-._:/]+/).filter(Boolean)
}

function containsRun(hay: readonly string[], needle: readonly string[]): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer
    return true
  }
  return false
}

export interface MatchOptions {
  /**
   * Without an alias and without an exact hit, accept a row whose tokens contain
   * the profile model's tokens as one contiguous run, when exactly one row does.
   */
  segment?: boolean
  /** Several hits that are equivalent (e.g. identical prices) count as one; the shortest name is reported. */
  equivalent?: (a: BoardRow, b: BoardRow) => boolean
  /**
   * Date-version guard (default on). Without an alias, a profile name with no version suffix never
   * takes a row whose base name has several versions on the board, and segment matching never lets
   * it reach a row that carries a version token. Dated releases of one model are different models.
   */
  versionGuard?: boolean
  /**
   * With the guard on: profile ids whose matched dated row is kept even when the board lists a newer
   * date version of the same base (a notice is still given). Others are not calibrated from that row.
   */
  pinned?: readonly string[]
  /** Config path named in the newer-version warning, e.g. `leaderboards.epoch`. */
  configKey?: string
  /**
   * Release dates of date versions. Where both versions have a date they are ordered by it, so an MMDD
   * token is not misread across a year boundary; tokens are compared only when a date is missing.
   */
  versionDates?: VersionDates
  /**
   * Profile id → the release its API name serves now (version watch). Such a profile takes the board row
   * of exactly that release and no other; a user alias still decides the row, but is applied only when it
   * is that release or the profile is pinned.
   */
  served?: Readonly<Record<string, ServedVersion>>
  /** Language of the warnings; default zh. */
  language?: Lang
  /** Collects the warnings that ask for a look (a failed source, an unapplied binding, a missing row); a subset of `warnings`. */
  attention?: Set<string>
}

/** Release dates known for date versions: base key → version token (`''` = the unsuffixed release) → `YYYY-MM-DD`. */
export type VersionDates = Record<string, Record<string, string>>

/** The release an API name currently serves, as resolved by version watch (see versions.ts). */
export interface ServedVersion {
  /** Base key (see `baseKey`) of the served model. */
  base: string
  /** Date-version token; undefined = the first release, which carries no suffix. */
  version?: string
  /** Release date, `YYYY-MM-DD`. */
  date?: string
  /** Display name of the source that gave it. */
  source: string
  /** True when it is the newest listed release, taken as what the API name points at; false when a source states it. */
  inferred: boolean
  /** Day the value was cached, when no source could be read this time. */
  cachedAt?: string
  /** Found without a watch entry: a match is routine and is reported as an ordinary line, not as a notice. */
  automatic?: true
}

/** A 4-digit (MMDD), 6-digit or 8-digit (YYYYMMDD) all-numeric token: a date-version suffix. */
const VERSION_TOKEN = /^(?:\d{4}|\d{6}|\d{8})$/

/**
 * Split a trailing date-version token off a model name (after dropping the provider prefix):
 * `deepseek-v4.1-flash-1017` → base `deepseek-v4.1-flash`, version `1017`. Names without one are
 * returned whole as `base`.
 */
export function versionBase(name: string): { base: string; version?: string } {
  const n = normalizeName(name)
  const tokens = n.split(/[-._:/]+/).filter(Boolean)
  const last = tokens[tokens.length - 1]
  if (tokens.length < 2 || last === undefined || !VERSION_TOKEN.test(last)) return { base: n }
  return { base: n.slice(0, n.lastIndexOf(last)).replace(/[-._:/]+$/, ''), version: last }
}

/** Grouping key of a base name, so `deepseek-v4.1-flash` and `deepseek-v4-1-flash` fall together. */
export const baseKey = (name: string): string => nameTokens(versionBase(name).base).join('-')

/** An 8-digit token states its own date. Shorter ones (MMDD, 6 digits) do not name the year reliably. */
export function tokenDate(token: string | undefined): string | undefined {
  const m = /^(20\d{2})(\d{2})(\d{2})$/.exec(token ?? '')
  if (!m) return undefined
  const month = Number(m[2])
  const day = Number(m[3])
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? `${m[1]}-${m[2]}-${m[3]}` : undefined
}

/** Release date of one version of a base: the table first, else the date an 8-digit token states. */
export function versionDate(dates: VersionDates | undefined, base: string, version: string | undefined): string | undefined {
  return dates?.[base]?.[version ?? ''] ?? tokenDate(version)
}

/**
 * Order two versions of one base: negative when `a` is older, positive when newer, 0 when the same.
 * Dates decide when both are known; otherwise tokens of equal length are compared as text. `undefined`
 * means the two cannot be ordered.
 */
export function compareVersions(a: { version?: string; date?: string }, b: { version?: string; date?: string }): number | undefined {
  if (a.date && b.date) return a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  if (a.version !== undefined && b.version !== undefined && a.version.length === b.version.length) return a.version < b.version ? -1 : a.version > b.version ? 1 : 0
  return undefined
}

/** Short name of a release in messages: its version token, or a phrase for the unsuffixed first release. */
export function servedName(served: { version?: string }, language: Lang = 'zh'): string {
  return served.version ?? tr(language)('不带日期后缀的初版', 'the first release (no date suffix)')
}

/** A release with its date: `1214（2026-12-14 发布）`. */
export function servedLabel(served: { version?: string; date?: string }, language: Lang = 'zh'): string {
  return `${servedName(served, language)}${served.date ? tr(language)(`（${served.date} 发布）`, ` (released ${served.date})`) : ''}`
}

/** A served release with its date and where the answer came from: `1214（2026-12-14 发布，来源 models.dev）`. */
export function servedText(served: ServedVersion, language: Lang = 'zh'): string {
  const L = tr(language)
  const parts = [
    ...served.date ? [L(`${served.date} 发布`, `released ${served.date}`)] : [],
    L(`来源 ${served.source}`, `source ${served.source}`),
    ...served.inferred ? [L('按最新发布推断，未直接核实', 'inferred from the latest release, not verified directly')] : [],
    ...served.cachedAt ? [L(`${served.cachedAt} 的缓存`, `cache from ${served.cachedAt}`)] : [],
  ]
  return L(`${servedName(served, language)}（${parts.join('，')}）`, `${servedName(served, language)} (${parts.join(', ')})`)
}

/** Tokens of `hay` outside the first contiguous run of `needle` (all of `hay` when there is none). */
function outsideRun(hay: readonly string[], needle: readonly string[]): string[] {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer
    return [...hay.slice(0, i), ...hay.slice(i + needle.length)]
  }
  return [...hay]
}

/**
 * Among segment hits keep the closest ones: fewest tokens outside the matched
 * run, counting provider and region prefixes (`claude-opus-5-5` beats
 * `us.anthropic.claude-opus-5-5` and `kyma/claude-opus-5.5`).
 */
function closest(found: Map<string, BoardRow>, needle: readonly string[]): Map<string, BoardRow> {
  const extra = (m: string) => m.toLowerCase().split(/[-._:/\s]+/).filter(Boolean).length - needle.length
  let min = Infinity
  for (const m of found.keys()) min = Math.min(min, extra(m))
  return new Map([...found].filter(([m]) => extra(m) === min))
}

function resolve(found: Map<string, BoardRow>, equivalent?: MatchOptions['equivalent']): BoardRow | 'many' | undefined {
  const list = [...found.values()]
  if (list.length === 0) return undefined
  if (list.length === 1) return list[0]
  if (equivalent && list.every(r => equivalent(r, list[0]!))) return [...list].sort((a, b) => a.model.length - b.model.length || a.model.localeCompare(b.model))[0]
  return 'many'
}

export function matchProfiles(profiles: readonly Profile[], rows: readonly BoardRow[], aliases: Record<string, string[]>, source: string, opts: MatchOptions = {}): MatchResult {
  const language = opts.language ?? 'zh'
  const L = tr(language)
  const join = (items: readonly string[]): string => items.join(L('、', ', '))
  const more = L(' 等', ' and more')
  const sText = (s: ServedVersion): string => servedText(s, language)
  const sLabel = (s: ServedVersion): string => servedLabel(s, language)
  const guard = opts.versionGuard ?? true
  const index = new Map<string, BoardRow[]>()
  const full = new Map<string, BoardRow[]>()
  // base key → distinct versions on the board (normalized name → one shown name); '' = no suffix.
  const variants = new Map<string, Map<string, string>>()
  for (const row of rows) {
    const key = normalizeName(row.model)
    index.set(key, [...index.get(key) ?? [], row])
    const whole = row.model.trim().toLowerCase()
    full.set(whole, [...full.get(whole) ?? [], row])
    if (guard) {
      const group = variants.get(baseKey(row.model)) ?? new Map<string, string>()
      if (!group.has(key)) group.set(key, row.model)
      variants.set(baseKey(row.model), group)
    }
  }
  /** Version variants of the row's base when there are two or more, else undefined. */
  const versionsOf = (row: BoardRow): string[] | undefined => {
    const group = variants.get(baseKey(row.model))
    return group && group.size >= 2 ? [...group.values()] : undefined
  }
  const matches = new Map<string, BoardRow>()
  const how = new Map<string, 'exact' | 'alias' | 'segment'>()
  const warnings: string[] = []
  const notices: string[] = []
  const note = (text: string): void => { warnings.push(text); notices.push(text) }
  const warnA = (text: string): void => { opts.attention?.add(text); warnings.push(text) }
  const noteA = (text: string): void => { opts.attention?.add(text); note(text) }
  const dateOf = (name: string): string | undefined => versionDate(opts.versionDates, baseKey(name), versionBase(name).version)
  /** Whether a board row is the release a profile's API name serves now. */
  const isServed = (row: BoardRow, served: ServedVersion): boolean => {
    if (baseKey(row.model) !== served.base) return false
    // Dates decide when both sides have one: the same MMDD token in another year is another release.
    const d = dateOf(row.model)
    if (d !== undefined && served.date !== undefined) return d === served.date
    return versionBase(row.model).version === served.version
  }
  const tokenized = opts.segment ? rows.map(r => ({ row: r, tokens: nameTokens(r.model) })) : []
  const pinned = new Set(opts.pinned ?? [])
  const configKey = opts.configKey ?? 'leaderboards.<source>'
  /**
   * Record a match unless the row carries a date version and the board already has a newer one of the
   * same base: providers swap versions behind one API name, so an old binding is not applied silently.
   */
  const accept = (profile: Profile, row: BoardRow, kind: 'exact' | 'alias' | 'segment', served?: ServedVersion): void => {
    const own = { version: versionBase(row.model).version, date: dateOf(row.model) }
    if (guard && (own.version !== undefined || own.date !== undefined)) {
      const others = [...variants.get(baseKey(row.model)) ?? []]
        .map(([key, shown]) => ({ version: versionBase(key).version, date: dateOf(key), shown }))
        .filter(x => x.version !== own.version)
        .map(x => ({ ...x, order: compareVersions(x, own) }))
      // Both carry a version token, but neither dates nor tokens of equal length order them.
      const odd = others.filter(x => x.order === undefined && x.version !== undefined && own.version !== undefined)
      if (odd.length && !served) warnA(L(`${source}：档案 ${profile.id} 绑定的 ${row.model} 与榜上的 ${join(odd.map(x => x.shown))} 版本号位数不同，无法比较新旧，照常套用；请人工确认 API 当前对应哪个版本。`, `${source}: profile ${profile.id} is bound to ${row.model}, whose version number has a different digit count from ${join(odd.map(x => x.shown))} on the board, so they cannot be ordered; applying it anyway. Please confirm which version the API serves now.`))
      const newest = others.filter(x => x.order !== undefined && x.order > 0).sort((a, b) => compareVersions(a, b) ?? 0).at(-1)
      if (newest && served) {
        // The row is the release a source reports as current; a newer row means that report may lag.
        note(L(`${source}：档案 ${profile.id} 对上的 ${row.model} 是 ${served.source} 给出的当前版本，但榜上还有更新的 ${newest.shown}；版本数据可能滞后，请核对。`, `${source}: profile ${profile.id} matched ${row.model}, which ${served.source} reports as the current version, but the board has a newer ${newest.shown}; the version data may lag, please check.`))
      } else if (newest) {
        if (!pinned.has(profile.id)) {
          warnA(L(`${source}：档案 ${profile.id} 绑定 ${row.model}，榜上已有更新的 ${newest.shown}，这次不套用。如果 API 已换到 ${newest.shown}，请把别名改成 ${newest.shown}；确认仍用 ${row.model} 就在 ${configKey}.pinned 里列出该档案。`, `${source}: profile ${profile.id} is bound to ${row.model}, but the board has a newer ${newest.shown}; not applied this time. If the API has moved to ${newest.shown}, change the alias to ${newest.shown}; to keep ${row.model}, list the profile in ${configKey}.pinned.`))
          return
        }
        warnings.push(L(`${source}：档案 ${profile.id} 绑定 ${row.model}，榜上已有更新的 ${newest.shown}；该档案在 ${configKey}.pinned 里，照常套用。`, `${source}: profile ${profile.id} is bound to ${row.model}, but the board has a newer ${newest.shown}; the profile is in ${configKey}.pinned, so it is applied as usual.`))
      }
    }
    matches.set(profile.id, row); how.set(profile.id, kind)
  }
  const ambiguousWarning = (profile: Profile, name: string, versions: string[]) =>
    L(`${source}：档案 ${profile.id}（${name}）在榜单里有多个版本（${join(versions.slice(0, 6))}${versions.length > 6 ? more : ''}），不同版本的分数不混用，未采用。请在别名表里写准确的名字。`, `${source}: profile ${profile.id} (${name}) has several versions on the board (${join(versions.slice(0, 6))}${versions.length > 6 ? more : ''}); scores of different versions are not mixed, so it was not used. Write the exact name in the alias table.`)
  for (const profile of profiles) {
    const aliased = Boolean(aliases[profile.id]?.length)
    const names = aliased ? aliases[profile.id]! : [profile.route.model]
    // The guard applies only to guessed matches of a name that does not state a version itself.
    const guarded = guard && !aliased && versionBase(names[0]!).version === undefined
    const served = opts.served?.[profile.id]
    if (served && !aliased) {
      // Version watch knows the release: bind to its row, like an alias, or to nothing.
      const hits = new Map<string, BoardRow>()
      for (const row of rows) if (isServed(row, served)) hits.set(row.model, row)
      const picked = resolve(hits, opts.equivalent)
      if (picked === 'many') noteA(L(`${source}：档案 ${profile.id} 当前为 ${sText(served)}，榜上有多行对应这个版本（${join([...hits.keys()].slice(0, 6))}），未采用。请在别名表里写准确的名字。`, `${source}: profile ${profile.id} is currently ${sText(served)}; several board rows match this version (${join([...hits.keys()].slice(0, 6))}); not used. Write the exact name in the alias table.`))
      else if (!picked) noteA(L(`${source}：档案 ${profile.id} 当前为 ${sText(served)}，榜上还没有 ${servedName(served)} 的成绩，保持原值。`, `${source}: profile ${profile.id} is currently ${sText(served)}; the board has no result for ${servedName(served, language)} yet; keeping the existing value.`))
      else {
        ;(served.automatic ? (text: string) => { warnings.push(text) } : note)(served.inferred || served.cachedAt
          ? L(`${source}：档案 ${profile.id} 当前为 ${sText(served)}，已对上榜上的 ${picked.model}。`, `${source}: profile ${profile.id} is currently ${sText(served)}; matched board row ${picked.model}.`)
          : L(`${source}：档案 ${profile.id} 按 ${served.source} 确认当前为 ${sLabel(served)}，已对上榜上的 ${picked.model}。`, `${source}: profile ${profile.id} is confirmed by ${served.source} as ${sLabel(served)}; matched board row ${picked.model}.`))
        accept(profile, picked, 'alias', served)
      }
      continue
    }
    const found = new Map<string, BoardRow>()
    // The full name first: an alias like `deepseek/deepseek-flash` must not collide with `x/deepseek-flash`
    // once the provider prefix is stripped.
    for (const name of names) for (const row of full.get(name.trim().toLowerCase()) ?? []) found.set(row.model, row)
    if (found.size === 0) for (const name of names) for (const row of index.get(normalizeName(name)) ?? []) found.set(row.model, row)
    let exact = resolve(found, opts.equivalent)
    if (exact === 'many') {
      // A row without any provider prefix is the maker's own listing; rows under reseller prefixes
      // (`perplexity/anthropic/x`) that differ from it do not make the name ambiguous.
      const bare = new Map([...found].filter(([model]) => !model.includes('/')))
      if (bare.size > 0 && bare.size < found.size) { const own = resolve(bare, opts.equivalent); if (own) exact = own }
    }
    if (exact && exact !== 'many') {
      if (served && !isServed(exact, served)) {
        // The user's alias names another release than the one served now.
        const keep = pinned.has(profile.id)
        ;(keep ? note : noteA)(L(`${source}：档案 ${profile.id} 的别名 ${exact.model} 不是当前版本 ${sText(served)}${keep
          ? `；该档案在 ${configKey}.pinned 里，照常套用。`
          : `，这次不套用。删掉别名或改成当前版本即可自动对上；确认 API 仍是 ${exact.model} 就在 ${configKey}.pinned 里列出该档案。`}`, `${source}: the alias ${exact.model} of profile ${profile.id} is not the current version ${sText(served)}${keep
          ? `; the profile is in ${configKey}.pinned, so it is applied as usual.`
          : `; not applied this time. Remove the alias or change it to the current version to match automatically; to keep ${exact.model}, list the profile in ${configKey}.pinned.`}`))
        if (keep) { matches.set(profile.id, exact); how.set(profile.id, 'alias') }
        continue
      }
      const versions = guarded ? versionsOf(exact) : undefined
      if (versions) { warnings.push(ambiguousWarning(profile, names[0]!, versions)); continue }
      accept(profile, exact, aliased ? 'alias' : 'exact', served); continue
    }
    if (exact === 'many') { warnings.push(L(`${source}：档案 ${profile.id} 匹配到多个模型（${join([...found.keys()].slice(0, 6))}），未采用。请在别名表里写准确的名字。`, `${source}: profile ${profile.id} matches several models (${join([...found.keys()].slice(0, 6))}); not used. Write the exact name in the alias table.`)); continue }
    const needle = nameTokens(names[0]!)
    const dated: string[] = []
    if (opts.segment && !aliased && needle.length >= 2) {
      const seg = new Map<string, BoardRow>()
      for (const t of tokenized) {
        if (!containsRun(t.tokens, needle)) continue
        // An undated profile name never reaches a row whose extra tokens include a date version.
        if (guarded && outsideRun(t.tokens, needle).some(x => VERSION_TOKEN.test(x))) { dated.push(t.row.model); continue }
        seg.set(t.row.model, t.row)
      }
      const picked = resolve(closest(seg, needle), opts.equivalent)
      if (picked && picked !== 'many') {
        const versions = guarded ? versionsOf(picked) : undefined
        if (versions) { warnings.push(ambiguousWarning(profile, names[0]!, versions)); continue }
        accept(profile, picked, 'segment'); continue
      }
      if (picked === 'many') { const near = [...closest(seg, needle).keys()]; warnings.push(L(`${source}：档案 ${profile.id}（${names[0]}）按名字片段匹配到多个同样接近、价格或分数不同的模型（${join(near.slice(0, 6))}${near.length > 6 ? more : ''}），未采用。请在别名表里写准确的名字。`, `${source}: profile ${profile.id} (${names[0]}) matches several models by name segment that are equally close but differ in price or score (${join(near.slice(0, 6))}${near.length > 6 ? more : ''}); not used. Write the exact name in the alias table.`)); continue }
    }
    if (dated.length) {
      warnings.push(L(`${source}：档案 ${profile.id}（${names[0]}）在榜单里没有不带版本的同名模型，只有带日期版本的 ${join(dated.slice(0, 6))}${dated.length > 6 ? more : ''}；不同版本的分数不混用，未采用。确认对应哪个版本后写进别名表。`, `${source}: profile ${profile.id} (${names[0]}) has no unversioned model of the same name on the board, only the dated versions ${join(dated.slice(0, 6))}${dated.length > 6 ? more : ''}; scores of different versions are not mixed, so it was not used. Once you know which version applies, write it in the alias table.`))
      continue
    }
    const head = normalizeName(names[0]!).split('-').slice(0, 2).join('-')
    const hints = [...new Set([
      // An empty head would make every row a "close name".
      ...head ? rows.map(r => r.model).filter(m => normalizeName(m).startsWith(head)) : [],
      ...needle.length ? rows.map(r => r.model).filter(m => nameTokens(m).includes(needle[0]!)) : [],
    ])].slice(0, 3)
    warnings.push(L(`${source}：档案 ${profile.id}（${names.join('、')}）在榜单里没有${opts.segment && !aliased ? '同名或唯一片段匹配' : '完全同名'}的模型，未采用${hints.length ? `。相近的有 ${hints.join('、')}，确认后写进别名表` : ''}。`, `${source}: profile ${profile.id} (${names.join(', ')}) has no ${opts.segment && !aliased ? 'same-name or unique segment match' : 'exact same-name match'} on the board; not used${hints.length ? `. Close names: ${hints.join(', ')}; confirm and write the right one in the alias table` : ''}.`))
  }
  return { matches, how, warnings, notices }
}

/** Percentile rank within the board, scaled to 0–5 (one decimal). */
export function percentileScale(rows: readonly BoardRow[]): Map<string, Record<string, number>> {
  const cats = new Set(rows.flatMap(r => Object.keys(r.scores)))
  const out = new Map<string, Record<string, number>>(rows.map(r => [r.model, {}]))
  for (const cat of cats) {
    const values = rows.map(r => r.scores[cat]).filter((v): v is number => v !== undefined).sort((a, b) => a - b)
    if (values.length === 0) continue
    for (const row of rows) {
      const v = row.scores[cat]
      if (v === undefined) continue
      const below = values.filter(x => x < v).length
      const equal = values.filter(x => x === v).length
      const pct = values.length === 1 ? 1 : (below + (equal - 1) / 2) / (values.length - 1)
      out.get(row.model)![cat] = Math.round(pct * 50) / 10
    }
  }
  return out
}

export interface CalibrationReport {
  applied: Array<{ profile: string; model: string; keys: string[]; how: 'exact' | 'alias' | 'segment' }>
  warnings: string[]
  /** The warnings that come from version watch (also listed in `warnings`). */
  versionNotices: string[]
}

/** Write leaderboard-derived strengths into profiles; user-written fields are untouched. */
export function calibrate(profiles: Profile[], snapshot: BoardSnapshot, aliases: Record<string, string[]>, opts: { segment?: boolean; pinned?: readonly string[]; configKey?: string; served?: MatchOptions['served']; versionDates?: VersionDates; language?: Lang; attention?: Set<string> }): CalibrationReport {
  const { matches, how, warnings, notices } = matchProfiles(profiles, snapshot.rows, aliases, `${snapshot.source} ${snapshot.release}`, {
    segment: opts.segment ?? false, pinned: opts.pinned ?? [], configKey: opts.configKey ?? `leaderboards.${snapshot.source}`,
    ...opts.served ? { served: opts.served } : {}, ...opts.versionDates ? { versionDates: opts.versionDates } : {}, ...opts.language ? { language: opts.language } : {}, ...opts.attention ? { attention: opts.attention } : {},
  })
  const scaled = percentileScale(snapshot.rows)
  const applied: CalibrationReport['applied'] = []
  for (const profile of profiles) {
    const row = matches.get(profile.id)
    if (!row) continue
    const byCat = scaled.get(row.model) ?? {}
    const acc = new Map<string, { sum: number; w: number }>()
    for (const [cat, keys] of Object.entries(snapshot.mapping)) {
      const v = byCat[cat]
      if (v === undefined) continue
      for (const [key, w] of Object.entries(keys)) {
        const a = acc.get(key) ?? { sum: 0, w: 0 }
        a.sum += v * w; a.w += w
        acc.set(key, a)
      }
    }
    const keys: string[] = []
    for (const [key, a] of acc) {
      if (profile.provenance[`strengths.${key}`] === 'user' || a.w === 0) continue
      profile.strengths[key] = Math.round(a.sum / a.w * 10) / 10
      profile.provenance[`strengths.${key}`] = 'leaderboard'
      keys.push(key)
    }
    applied.push({ profile: profile.id, model: row.model, keys, how: how.get(profile.id) ?? 'exact' })
  }
  return { applied, warnings, versionNotices: notices }
}

/**
 * Order in which leaderboard sources calibrate: a later source overwrites the strengths an earlier one
 * wrote for the same key (never user-written ones), so the last listed wins. Terminal-Bench, ARC Prize, lechmazur
 * and OpenCompass come after Epoch: each is the dedicated board for one key (agentic, reasoning, writing, chinese)
 * that Epoch may also fill.
 */
export const LEADERBOARD_ORDER: readonly string[] = ['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass']

export interface CalibrationSource {
  id: string
  snapshot: BoardSnapshot
  aliases: Record<string, string[]>
  opts: Parameters<typeof calibrate>[3]
}

/** Calibrate from several sources in LEADERBOARD_ORDER (unknown ids last, in the given order). */
export function calibrateInOrder(profiles: Profile[], sources: readonly CalibrationSource[]): Array<{ source: CalibrationSource; report: CalibrationReport }> {
  const rank = (id: string) => { const i = LEADERBOARD_ORDER.indexOf(id); return i < 0 ? LEADERBOARD_ORDER.length : i }
  return sources.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.id) - rank(b.s.id) || a.i - b.i)
    .map(({ s }) => ({ source: s, report: calibrate(profiles, s.snapshot, s.aliases, s.opts) }))
}

export interface CachedSnapshot { savedAt: string; snapshot: BoardSnapshot }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The parts of a cache file that loadSnapshot and calibrate read without further checks. */
function isCachedSnapshot(value: unknown): value is CachedSnapshot {
  if (!isObject(value) || !isObject(value.snapshot)) return false
  const { rows, mapping } = value.snapshot
  return isObject(mapping) && Array.isArray(rows) && rows.every(r => isObject(r) && typeof r.model === 'string' && isObject(r.scores))
}

/** The cached snapshot, or undefined when the file is missing, not JSON or not shaped like a snapshot. */
export async function readCache(file: string): Promise<CachedSnapshot | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(Ledger.expand(file), 'utf8'))
    return isCachedSnapshot(parsed) ? parsed : undefined
  } catch { return undefined }
}

/**
 * Atomic: a unique temporary file next to the target, then a rename over it, so a reader (another DSH
 * process sharing the data directory) never sees a half-written cache. A failed write leaves the old cache.
 */
export async function writeCache(file: string, snapshot: BoardSnapshot): Promise<void> {
  const path = Ledger.expand(file)
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await writeFile(tmp, JSON.stringify({ savedAt: new Date().toISOString(), snapshot } satisfies CachedSnapshot, null, 1), 'utf8')
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

export interface LoadSnapshotResult {
  snapshot?: BoardSnapshot
  fromCache: boolean
  warnings: string[]
  /** Cache age in days when it was found older than maxAgeDays (refresh = 'if-stale'). */
  staleDays?: number
  /** A fetch was attempted and failed; any snapshot returned is the old cache. */
  refreshFailed?: boolean
  /** The warning written for that failure (language of the context), for the Host log. */
  refreshWarning?: string
}

/** Age of a cache entry in days (savedAt, else snapshot.fetchedAt); undefined when neither parses. */
export function cacheAgeDays(cached: CachedSnapshot, now: number = Date.now()): number | undefined {
  const at = Date.parse(cached.savedAt ?? '') || Date.parse(cached.snapshot?.fetchedAt ?? '')
  return Number.isFinite(at) && at > 0 ? (now - at) / 86_400_000 : undefined
}

/**
 * `refresh`:
 * - `true`: fetch, fall back to the cache on any failure;
 * - `false`: read the cache only;
 * - `'if-stale'`: read the cache; when there is none yet, or it is older than `maxAgeDays` (> 0), fetch once
 *   and fall back to the old cache on failure. Callers pass it only for an enabled source, which is the
 *   consent to fetch, so a first start does not wait for a manual refresh.
 */
export async function loadSnapshot(adapter: LeaderboardAdapter, ctx: AdapterContext, options: Record<string, unknown>, cacheFile: string, refresh: boolean | 'if-stale', staleness: { maxAgeDays?: number; now?: number; attention?: Set<string> } = {}): Promise<LoadSnapshotResult> {
  const L = tr(ctx.language ?? 'zh')
  const title = adapterTitle(adapter, ctx.language)
  const warnings: string[] = []
  const warn = (text: string, attention = false): void => { if (attention) staleness.attention?.add(text); warnings.push(text) }
  let refreshWarning: string | undefined
  let staleDays: number | undefined
  let cached: CachedSnapshot | undefined
  let cacheRead = false
  if (refresh === 'if-stale') {
    const max = staleness.maxAgeDays ?? 0
    cached = await readCache(cacheFile)
    cacheRead = true
    const age = cached && max > 0 ? cacheAgeDays(cached, staleness.now) : undefined
    if (age !== undefined && age > max) staleDays = Math.round(age * 10) / 10
  }
  const firstFetch = refresh === 'if-stale' && !cached
  const fetchNow = refresh === true || staleDays !== undefined || firstFetch
  let refreshFailed = false
  if (fetchNow) {
    if (staleDays !== undefined) warnings.push(L(`${title} 缓存已有 ${staleDays} 天（超过 maxAgeDays=${staleness.maxAgeDays}），自动重新拉取。`, `${title} cache is ${staleDays} days old (over maxAgeDays=${staleness.maxAgeDays}); refetching automatically.`))
    if (firstFetch) warn(L(`${title} 还没有本地缓存，首次自动拉取。`, `${title} has no local cache yet; fetching it for the first time.`), true)
    try {
      const snapshot = await adapter.fetchSnapshot(ctx, options)
      if (snapshot.rows.length === 0) throw new Error(L('榜单为空', 'the board is empty'))
      await writeCache(cacheFile, snapshot).catch((e: unknown) => warn(L(`缓存写入失败：${String(e)}`, `Cache write failed: ${String(e)}`), true))
      return { snapshot, fromCache: false, warnings, ...staleDays !== undefined ? { staleDays } : {} }
    } catch (error) {
      refreshFailed = true
      refreshWarning = staleDays !== undefined
        ? L(`${title} 自动重新拉取失败（${fetchErrorText(error)}），继续使用 ${staleDays} 天前的旧缓存；网络恢复后可用 /swarm-scores refresh 手动拉取。`, `${title} automatic refetch failed (${fetchErrorText(error)}); keeping the ${staleDays}-day-old cache. Once the network is back, run /swarm-scores refresh to fetch it by hand.`)
        : L(`${title} 拉取失败（${fetchErrorText(error)}），改用本地缓存。`, `${title} fetch failed (${fetchErrorText(error)}); using the local cache.`)
      warn(refreshWarning, true)
    }
  }
  if (!cacheRead) cached = await readCache(cacheFile)
  const extra = { ...staleDays !== undefined ? { staleDays } : {}, ...refreshFailed ? { refreshFailed, ...refreshWarning ? { refreshWarning } : {} } : {} }
  if (!cached) { warn(L(`${title} 没有本地缓存${refresh === true ? '' : '；用 /swarm-scores refresh 手动拉取'}。`, `${title} has no local cache${refresh === true ? '' : '; run /swarm-scores refresh to fetch it by hand'}.`), true); return { fromCache: true, warnings, ...extra } }
  warnings.push(L(`${title} 使用缓存：${cached.snapshot.release}，拉取于 ${cached.snapshot.fetchedAt}。`, `${title} using cache: ${cached.snapshot.release}, fetched at ${cached.snapshot.fetchedAt}.`))
  return { snapshot: cached.snapshot, fromCache: true, warnings, ...extra }
}

function stub(id: string, title: string, homepage: string): LeaderboardAdapter {
  return { id, title, homepage, license: 'unknown — check before use', implemented: false, fetchSnapshot: () => Promise.reject(new NotImplementedAdapterError(id)) }
}

/** Adapter registry. Epoch, Terminal-Bench, ARC Prize, lechmazur and OpenCompass are implemented. */
export const ADAPTERS: Record<string, LeaderboardAdapter> = {
  epoch: epochAdapter,
  terminalbench: terminalBenchAdapter,
  arcprize: arcPrizeAdapter,
  lechmazur: lechmazurAdapter,
  opencompass: openCompassAdapter,
  'aider-polyglot': stub('aider-polyglot', 'Aider polyglot', 'https://aider.chat/docs/leaderboards/'),
  lmarena: stub('lmarena', 'LMArena', 'https://lmarena.ai/leaderboard'),
  'swe-bench': stub('swe-bench', 'SWE-bench', 'https://www.swebench.com/'),
}
