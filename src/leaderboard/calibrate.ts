/**
 * Shared leaderboard plumbing: name matching through an alias table (exact
 * normalized names only), percentile scaling to 0–5, calibration that never
 * overwrites user values, a timestamped disk cache with offline fallback, and
 * the adapter registry (LiveBench implemented; others are interface stubs).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Profile } from '../types.ts'
import { blendedPrice, tierFromPrice } from '../profiles.ts'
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
  warnings: string[]
}

export function matchProfiles(profiles: readonly Profile[], rows: readonly BoardRow[], aliases: Record<string, string[]>, source: string): MatchResult {
  const index = new Map<string, BoardRow[]>()
  for (const row of rows) {
    const key = normalizeName(row.model)
    index.set(key, [...index.get(key) ?? [], row])
  }
  const matches = new Map<string, BoardRow>()
  const warnings: string[] = []
  for (const profile of profiles) {
    const names = aliases[profile.id]?.length ? aliases[profile.id]! : [profile.route.model]
    const found = new Map<string, BoardRow>()
    for (const name of names) for (const row of index.get(normalizeName(name)) ?? []) found.set(row.model, row)
    if (found.size === 1) { matches.set(profile.id, [...found.values()][0]!); continue }
    if (found.size > 1) { warnings.push(`${source}：档案 ${profile.id} 匹配到多个模型（${[...found.keys()].join('、')}），未采用。请在别名表里写准确的名字。`); continue }
    const head = normalizeName(names[0]!).split('-').slice(0, 2).join('-')
    const hints = rows.map(r => r.model).filter(m => normalizeName(m).startsWith(head)).slice(0, 3)
    warnings.push(`${source}：档案 ${profile.id}（${names.join('、')}）在榜单里没有完全同名的模型，未采用${hints.length ? `。相近的有 ${hints.join('、')}，确认后写进别名表` : ''}。`)
  }
  return { matches, warnings }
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
  applied: Array<{ profile: string; model: string; keys: string[] }>
  warnings: string[]
}

/** Write leaderboard-derived strengths (and optionally price) into profiles; user-written fields are untouched. */
export function calibrate(profiles: Profile[], snapshot: BoardSnapshot, aliases: Record<string, string[]>, opts: { fillPrice: boolean; thresholds: { standard: number; strong: number } }): CalibrationReport {
  const { matches, warnings } = matchProfiles(profiles, snapshot.rows, aliases, `${snapshot.source} ${snapshot.release}`)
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
    if (opts.fillPrice && !profile.price && row.price) {
      profile.price = row.price
      keys.push('price')
      if (profile.provenance.cost === 'default') { profile.cost = Math.max(0.1, Math.round(blendedPrice(row.price) * 10) / 10); profile.provenance.cost = 'leaderboard' }
      if (profile.provenance.tier === 'default') { profile.tier = tierFromPrice(row.price, opts.thresholds); profile.provenance.tier = 'leaderboard' }
    }
    applied.push({ profile: profile.id, model: row.model, keys })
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
 * - `'if-stale'`: read the cache; when it is older than `maxAgeDays` (> 0), fetch once and fall back to the old
 *   cache on failure. A missing cache is not stale: nothing is fetched (manual semantics stay).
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
  const fetchNow = refresh === true || staleDays !== undefined
  let refreshFailed = false
  if (fetchNow) {
    if (staleDays !== undefined) warnings.push(`${adapter.title} 缓存已有 ${staleDays} 天（超过 maxAgeDays=${staleness.maxAgeDays}），自动重新拉取。`)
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
