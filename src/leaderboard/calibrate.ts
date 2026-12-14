/**
 * Shared leaderboard plumbing: name matching through an alias table (exact
 * normalized names only), percentile scaling to 0–5, calibration that never
 * overwrites user values, a timestamped disk cache with offline fallback, and
 * the adapter registry (LiveBench implemented; others are interface stubs).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Profile } from '../types.ts'
import { costFromPrice, tierFromPrice } from '../price-tier.ts'
import type { AdapterContext, BoardRow, BoardSnapshot, LeaderboardAdapter } from './types.ts'
import { NotImplementedAdapterError } from './types.ts'
import { liveBenchAdapter } from './livebench.ts'
import { Ledger } from '../state.ts'

/** Lowercase, drop a `provider/` prefix, unify separators. No other rewriting: no guessing. */
export function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/^[^/]+\//, '').replace(/[_\s]+/g, '-')
}

export interface MatchResult {
  matches: Map<string, BoardRow>
  /** How each match was made: `exact`, `alias` or `segment`. */
  how: Map<string, 'exact' | 'alias' | 'segment'>
  warnings: string[]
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
  const index = new Map<string, BoardRow[]>()
  const full = new Map<string, BoardRow[]>()
  for (const row of rows) {
    const key = normalizeName(row.model)
    index.set(key, [...index.get(key) ?? [], row])
    const whole = row.model.trim().toLowerCase()
    full.set(whole, [...full.get(whole) ?? [], row])
  }
  const matches = new Map<string, BoardRow>()
  const how = new Map<string, 'exact' | 'alias' | 'segment'>()
  const warnings: string[] = []
  const tokenized = opts.segment ? rows.map(r => ({ row: r, tokens: nameTokens(r.model) })) : []
  for (const profile of profiles) {
    const aliased = Boolean(aliases[profile.id]?.length)
    const names = aliased ? aliases[profile.id]! : [profile.route.model]
    const found = new Map<string, BoardRow>()
    // The full name first: an alias like `deepseek/deepseek-flash` must not collide with `x/deepseek-flash`
    // once the provider prefix is stripped.
    for (const name of names) for (const row of full.get(name.trim().toLowerCase()) ?? []) found.set(row.model, row)
    if (found.size === 0) for (const name of names) for (const row of index.get(normalizeName(name)) ?? []) found.set(row.model, row)
    const exact = resolve(found, opts.equivalent)
    if (exact && exact !== 'many') { matches.set(profile.id, exact); how.set(profile.id, aliased ? 'alias' : 'exact'); continue }
    if (exact === 'many') { warnings.push(`${source}：档案 ${profile.id} 匹配到多个模型（${[...found.keys()].slice(0, 6).join('、')}），未采用。请在别名表里写准确的名字。`); continue }
    const needle = nameTokens(names[0]!)
    if (opts.segment && !aliased && needle.length >= 2) {
      const seg = new Map<string, BoardRow>()
      for (const t of tokenized) if (containsRun(t.tokens, needle)) seg.set(t.row.model, t.row)
      const picked = resolve(closest(seg, needle), opts.equivalent)
      if (picked && picked !== 'many') { matches.set(profile.id, picked); how.set(profile.id, 'segment'); continue }
      if (picked === 'many') { const near = [...closest(seg, needle).keys()]; warnings.push(`${source}：档案 ${profile.id}（${names[0]}）按名字片段匹配到多个同样接近、价格或分数不同的模型（${near.slice(0, 6).join('、')}${near.length > 6 ? ' 等' : ''}），未采用。请在别名表里写准确的名字。`); continue }
    }
    const head = normalizeName(names[0]!).split('-').slice(0, 2).join('-')
    const hints = [...new Set([
      ...rows.map(r => r.model).filter(m => normalizeName(m).startsWith(head)),
      ...needle.length ? rows.map(r => r.model).filter(m => nameTokens(m).includes(needle[0]!)) : [],
    ])].slice(0, 3)
    warnings.push(`${source}：档案 ${profile.id}（${names.join('、')}）在榜单里没有${opts.segment && !aliased ? '同名或唯一片段匹配' : '完全同名'}的模型，未采用${hints.length ? `。相近的有 ${hints.join('、')}，确认后写进别名表` : ''}。`)
  }
  return { matches, how, warnings }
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
}

/** Write leaderboard-derived strengths (and optionally price) into profiles; user-written fields are untouched. */
export function calibrate(profiles: Profile[], snapshot: BoardSnapshot, aliases: Record<string, string[]>, opts: { fillPrice: boolean; thresholds: { standard: number; strong: number }; segment?: boolean }): CalibrationReport {
  const { matches, how, warnings } = matchProfiles(profiles, snapshot.rows, aliases, `${snapshot.source} ${snapshot.release}`, { segment: opts.segment ?? false })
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
    if (opts.fillPrice && !profile.price && !profile.schedule && row.price) {
      profile.price = row.price
      profile.provenance.price = 'leaderboard'
      keys.push('price')
      if (profile.provenance.cost === 'default') { profile.cost = costFromPrice(row.price); profile.provenance.cost = 'leaderboard' }
      if (profile.provenance.tier === 'default') { profile.tier = tierFromPrice(row.price, opts.thresholds); profile.provenance.tier = 'leaderboard' }
    }
    applied.push({ profile: profile.id, model: row.model, keys, how: how.get(profile.id) ?? 'exact' })
  }
  return { applied, warnings }
}

export interface CachedSnapshot { savedAt: string; snapshot: BoardSnapshot }

export async function readCache(file: string): Promise<CachedSnapshot | undefined> {
  try { return JSON.parse(await readFile(Ledger.expand(file), 'utf8')) as CachedSnapshot } catch { return undefined }
}

export async function writeCache(file: string, snapshot: BoardSnapshot): Promise<void> {
  const path = Ledger.expand(file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify({ savedAt: new Date().toISOString(), snapshot } satisfies CachedSnapshot, null, 1), 'utf8')
}

export interface LoadSnapshotResult {
  snapshot?: BoardSnapshot
  fromCache: boolean
  warnings: string[]
  /** Cache age in days when it was found older than maxAgeDays (refresh = 'if-stale'). */
  staleDays?: number
  /** A fetch was attempted and failed; any snapshot returned is the old cache. */
  refreshFailed?: boolean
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
export async function loadSnapshot(adapter: LeaderboardAdapter, ctx: AdapterContext, options: Record<string, unknown>, cacheFile: string, refresh: boolean | 'if-stale', staleness: { maxAgeDays?: number; now?: number } = {}): Promise<LoadSnapshotResult> {
  const warnings: string[] = []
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
    if (staleDays !== undefined) warnings.push(`${adapter.title} 缓存已有 ${staleDays} 天（超过 maxAgeDays=${staleness.maxAgeDays}），自动重新拉取。`)
    if (firstFetch) warnings.push(`${adapter.title} 还没有本地缓存，首次自动拉取。`)
    try {
      const snapshot = await adapter.fetchSnapshot(ctx, options)
      if (snapshot.rows.length === 0) throw new Error('榜单为空')
      await writeCache(cacheFile, snapshot).catch((e: unknown) => warnings.push(`缓存写入失败：${String(e)}`))
      return { snapshot, fromCache: false, warnings, ...staleDays !== undefined ? { staleDays } : {} }
    } catch (error) {
      refreshFailed = true
      warnings.push(staleDays !== undefined
        ? `${adapter.title} 自动重新拉取失败（${(error as Error).message}），继续使用 ${staleDays} 天前的旧缓存；网络恢复后可用 /swarm-scores refresh 手动拉取。`
        : `${adapter.title} 拉取失败（${(error as Error).message}），改用本地缓存。`)
    }
  }
  if (!cacheRead) cached = await readCache(cacheFile)
  const extra = { ...staleDays !== undefined ? { staleDays } : {}, ...refreshFailed ? { refreshFailed } : {} }
  if (!cached) { warnings.push(`${adapter.title} 没有本地缓存${refresh === true ? '' : '；用 /swarm-scores refresh 手动拉取'}。`); return { fromCache: true, warnings, ...extra } }
  warnings.push(`${adapter.title} 使用缓存：${cached.snapshot.release}，拉取于 ${cached.snapshot.fetchedAt}。`)
  return { snapshot: cached.snapshot, fromCache: true, warnings, ...extra }
}

function stub(id: string, title: string, homepage: string): LeaderboardAdapter {
  return { id, title, homepage, license: 'unknown — check before use', implemented: false, fetchSnapshot: () => Promise.reject(new NotImplementedAdapterError(id)) }
}

/** Adapter registry. Only LiveBench is implemented. */
export const ADAPTERS: Record<string, LeaderboardAdapter> = {
  livebench: liveBenchAdapter,
  'aider-polyglot': stub('aider-polyglot', 'Aider polyglot', 'https://aider.chat/docs/leaderboards/'),
  lmarena: stub('lmarena', 'LMArena', 'https://lmarena.ai/leaderboard'),
  'swe-bench': stub('swe-bench', 'SWE-bench', 'https://www.swebench.com/'),
}
