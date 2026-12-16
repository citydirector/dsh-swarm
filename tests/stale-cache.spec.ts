/**
 * A cache older than maxAgeDays: the next 'if-stale' load fetches once; when that fails the old cache stays
 * in use, byte for byte, with a notice that says how old it is, and the Host log gets a warning. A fresh
 * cache and maxAgeDays 0 fetch nothing. Covered for loadSnapshot itself and for both callers in the swarm
 * (the price table and the score boards). No network.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSnapshot } from '../src/leaderboard/calibrate.ts'
import { LM_CATEGORY } from '../src/leaderboard/lechmazur.ts'
import type { BoardRow, BoardSnapshot, FetchLike, LeaderboardAdapter } from '../src/leaderboard/types.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-15T12:00:00.000Z')
const iso = (t: number) => new Date(t).toISOString()

function snapshot(source: string, rows: BoardRow[], at: number): BoardSnapshot {
  return { source, release: iso(at).slice(0, 10), fetchedAt: iso(at), urls: [], license: '', rows, mapping: {} }
}
function writeCache(file: string, snap: BoardSnapshot, savedAt: number): string {
  const text = JSON.stringify({ savedAt: iso(savedAt), snapshot: snap })
  writeFileSync(file, text, 'utf8')
  return text
}
function adapter(result: () => Promise<BoardSnapshot>): LeaderboardAdapter & { calls: number } {
  const a = { id: 'x', title: 'X 榜', homepage: '', license: '', implemented: true, calls: 0, fetchSnapshot: async () => { a.calls++; return result() } }
  return a
}
const down = () => Promise.reject(new Error('GET x → 503'))
const ctx = { fetch: (async () => ({ ok: false, status: 503, text: async () => '' })) as FetchLike, timeoutMs: 1000 }

describe('stale cache, loadSnapshot', () => {
  it('a stale cache is fetched once; on failure the old one stays in use, unchanged, with its age', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'swarm-stale-')), 'x.json')
    const before = writeCache(file, snapshot('x', [{ model: 'old', scores: { s: 1 } }], NOW - 10 * DAY), NOW - 10 * DAY)
    const a = adapter(down)
    const res = await loadSnapshot(a, ctx, {}, file, 'if-stale', { maxAgeDays: 7, now: NOW })
    expect(a.calls).toBe(1)
    expect(res).toMatchObject({ fromCache: true, staleDays: 10, refreshFailed: true })
    expect(res.snapshot?.rows.map(r => r.model)).toEqual(['old'])
    expect(res.warnings.join('\n')).toContain('X 榜 缓存已有 10 天（超过 maxAgeDays=7），自动重新拉取。')
    expect(res.warnings.join('\n')).toContain('X 榜 自动重新拉取失败（GET x → 503），继续使用 10 天前的旧缓存；网络恢复后可用 /swarm-scores refresh 手动拉取。')
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('a stale cache replaced by a successful fetch; an empty board counts as a failure', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'swarm-stale-ok-')), 'x.json')
    writeCache(file, snapshot('x', [{ model: 'old', scores: {} }], NOW - 8 * DAY), NOW - 8 * DAY)
    const empty = await loadSnapshot(adapter(async () => snapshot('x', [], NOW)), ctx, {}, file, 'if-stale', { maxAgeDays: 7, now: NOW })
    expect(empty).toMatchObject({ refreshFailed: true, staleDays: 8 })
    expect(empty.snapshot?.rows.map(r => r.model)).toEqual(['old'])
    const ok = await loadSnapshot(adapter(async () => snapshot('x', [{ model: 'new', scores: {} }], NOW)), ctx, {}, file, 'if-stale', { maxAgeDays: 7, now: NOW })
    expect(ok).toMatchObject({ fromCache: false, staleDays: 8 })
    expect(ok.refreshFailed).toBeUndefined()
    expect(JSON.parse(readFileSync(file, 'utf8')).snapshot.rows[0].model).toBe('new')
  })

  it('a cache within maxAgeDays, or any cache with maxAgeDays 0, is used without a request', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-fresh-'))
    const fresh = join(dir, 'fresh.json')
    writeCache(fresh, snapshot('x', [{ model: 'm', scores: {} }], NOW - 6 * DAY), NOW - 6 * DAY)
    const a = adapter(down)
    const res = await loadSnapshot(a, ctx, {}, fresh, 'if-stale', { maxAgeDays: 7, now: NOW })
    expect([a.calls, res.fromCache, res.staleDays, res.refreshFailed]).toEqual([0, true, undefined, undefined])
    const old = join(dir, 'old.json')
    writeCache(old, snapshot('x', [{ model: 'm', scores: {} }], NOW - 400 * DAY), NOW - 400 * DAY)
    const never = adapter(down)
    expect((await loadSnapshot(never, ctx, {}, old, 'if-stale', { maxAgeDays: 0, now: NOW })).snapshot?.rows).toHaveLength(1)
    expect(never.calls).toBe(0)
  })
})

describe('stale cache, in the swarm', () => {
  function logger() {
    const warn: string[] = []
    return { warn, ctx: { logger: { info: () => {}, warn: (m: string) => { warn.push(m) } }, get: () => undefined } as never }
  }
  const fail = (async () => ({ ok: false, status: 503, text: async () => '' })) as FetchLike
  const old = Date.now() - 10 * DAY

  it('a score board keeps its old scores and warns in the Host log', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-stale-board-'))
    writeCache(join(dir, 'lm.json'), snapshot('lechmazur', [{ model: 'Claude Opus 5.5', scores: { [LM_CATEGORY]: 3 } }, { model: 'Other', scores: { [LM_CATEGORY]: 1 } }], old), old)
    const log = logger()
    const s = new Swarm(log.ctx, Config({ catalogAutofill: false, ledger: { file: '' }, profiles: [{ id: 'opus', route: { provider: 'p', model: 'claude-opus-5.5' }, tier: 'standard' }], leaderboards: { lechmazur: { enabled: true, cacheFile: join(dir, 'lm.json') } } } as never) as never, fail)
    const warnings = (await s.loadProfiles({ refreshBoards: { lechmazur: s.boardStartupRefresh('lechmazur') } })).join('\n')
    expect(warnings).toContain('继续使用 10 天前的旧缓存')
    expect(s.profiles[0]!.strengths.writing).toBe(5)
    expect(log.warn.filter(w => w.includes('lechmazur') && w.includes('自动重新拉取失败'))).toHaveLength(1)
    s.dispose()
  })

  it('the price table keeps its old prices and warns in the Host log', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-stale-price-'))
    writeCache(join(dir, 'p.json'), snapshot('litellm', [{ model: 'vendor/m-1', scores: {}, price: { input: 1, output: 2 } }], old), old)
    const log = logger()
    const s = new Swarm(log.ctx, Config({ catalogAutofill: false, ledger: { file: '' }, profiles: [{ id: 'm', route: { provider: 'p', model: 'm-1' } }], prices: { litellm: { enabled: true, cacheFile: join(dir, 'p.json') } } } as never) as never, fail)
    const warnings = (await s.loadProfiles({ refreshPrices: s.priceStartupRefresh() })).join('\n')
    expect(warnings).toContain('继续使用 10 天前的旧缓存')
    expect(s.profiles[0]!.price).toMatchObject({ input: 1, output: 2 })
    expect(log.warn.filter(w => w.includes('自动重新拉取失败'))).toHaveLength(1)
    s.dispose()
  })
})
