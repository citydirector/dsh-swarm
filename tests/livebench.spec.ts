/**
 * LiveBench adapter on offline fixtures fetched 2026-12-14 UTC from
 * livebench.ai/data/20261106/ and the livebench.github.io repository
 * (LiveBench results, CC BY 4.0, https://livebench.ai).
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { attachPrices, discoverV2Releases, liveBenchAdapter, parseCsv, rowsFromTable, V1_MAPPING, V2_MAPPING } from '../src/leaderboard/livebench.ts'
import { ADAPTERS, calibrate, loadSnapshot, matchProfiles, normalizeName, percentileScale } from '../src/leaderboard/calibrate.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import type { FetchLike } from '../src/leaderboard/types.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'

const fx = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', 'livebench', name), 'utf8')
const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }

function fakeFetch(map: Record<string, string>): FetchLike & { calls: string[] } {
  const calls: string[] = []
  const f = (async (url: string) => {
    calls.push(url)
    const body = map[url]
    return { ok: body !== undefined, status: body !== undefined ? 200 : 404, text: async () => body ?? '' }
  }) as FetchLike & { calls: string[] }
  f.calls = calls
  return f
}

describe('LiveBench data', () => {
  it('parses the 2.0 table, categories and cost', () => {
    const rows = rowsFromTable(parseCsv(fx('v2-20261106-table.csv')), JSON.parse(fx('v2-20261106-categories.json')))
    expect(rows.length).toBeGreaterThan(40)
    const fable = rows.find(r => r.model === 'claude-fable-5.2')!
    expect(Object.keys(fable.scores).sort()).toEqual(['Browser', 'Coding', 'Data Analysis', 'Design', 'Long Agentic', 'Reasoning', 'Research'])
    expect(fable.scores.Coding).toBeCloseTo(79.2)
    attachPrices(rows, parseCsv(fx('v2-20261106-cost.csv')))
    expect(rows.filter(r => r.price).length).toBeGreaterThan(30)
    expect(Object.keys(V2_MAPPING).sort()).toEqual(Object.keys(fable.scores).sort())
  })

  it('parses the 1.0 table as category means over task columns', () => {
    const cats = JSON.parse(fx('v1-2026_06_25-categories.json'))
    expect(Object.keys(cats).sort()).toEqual(Object.keys(V1_MAPPING).sort())
    const rows = rowsFromTable(parseCsv(fx('v1-2026_06_25-table.csv')), cats)
    const r = rows[0]!
    const table = parseCsv(fx('v1-2026_06_25-table.csv'))[0]!
    const expected = (Number(table.javascript) + Number(table.typescript) + Number(table.python)) / 3
    expect(r.scores['Agentic Coding']).toBeCloseTo(expected, 1)
  })

  it('discovers 2.0 release ids from the site bundle text', () => {
    expect(discoverV2Releases('x,Yt=["20261014","20261025","20261106"],Jt=1;["20240624"]')).toEqual(['20261014', '20261025', '20261106'])
  })

  it('fetches through the adapter with a fake network', async () => {
    const base = 'https://livebench.ai/data/20261106'
    const fetch = fakeFetch({ [`${base}/table.csv`]: fx('v2-20261106-table.csv'), [`${base}/categories.json`]: fx('v2-20261106-categories.json'), [`${base}/cost.csv`]: fx('v2-20261106-cost.csv') })
    const snap = await liveBenchAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { generation: 'v2', release: '20261106' })
    expect(snap.release).toBe('v2-20261106')
    expect(snap.license).toContain('CC BY 4.0')
    expect(snap.rows.find(r => r.model === 'glm-5.4')?.price).toBeDefined()
  })
})

describe('matching and calibration', () => {
  const rows = rowsFromTable(parseCsv(fx('v2-20261106-table.csv')), JSON.parse(fx('v2-20261106-categories.json')))

  it('matches exact normalized names or aliases only, and warns otherwise', () => {
    expect(normalizeName('Anthropic/Claude_Fable 5.2')).toBe('claude-fable-5.2')
    const { profiles } = normalizeProfiles([
      { id: 'fable', route: { provider: 'anthropic', model: 'claude-fable-5.2' }, tier: 'strong' },
      { id: 'flash', route: { provider: 'deepseek', model: 'deepseek-v4.1-flash' }, tier: 'cheap' },
      { id: 'glm', route: { provider: 'zhipu', model: 'glm-5.4-air' }, tier: 'standard' },
    ], policy)
    const r = matchProfiles(profiles, rows, { flash: ['deepseek-v4.1-flash-1017'] }, 'livebench')
    expect(r.matches.get('fable')?.model).toBe('claude-fable-5.2')
    expect(r.matches.get('flash')?.model).toBe('deepseek-v4.1-flash-1017')
    expect(r.matches.has('glm')).toBe(false)
    expect(r.warnings.join('\n')).toContain('glm-5.4')
  })

  it('does not pick when an alias list hits several rows', () => {
    const { profiles } = normalizeProfiles([{ id: 'x', route: { provider: 'p', model: 'q' }, tier: 'cheap' }], policy)
    const r = matchProfiles(profiles, rows, { x: ['glm-5.4', 'glm-5.3-flash'] }, 'livebench')
    expect(r.matches.size).toBe(0)
    expect(r.warnings[0]).toContain('多个')
  })

  it('scales by percentile and never overwrites user strengths or price', () => {
    const scaled = percentileScale(rows)
    const values = [...scaled.values()].map(v => v.Reasoning).filter((v): v is number => v !== undefined)
    expect(Math.max(...values)).toBe(5)
    expect(Math.min(...values)).toBe(0)
    const { profiles } = normalizeProfiles([
      { id: 'fable', route: { provider: 'a', model: 'claude-fable-5.2' }, strengths: { coding: 1 } },
      { id: 'flash', route: { provider: 'd', model: 'deepseek-v4.1-flash-1017' } },
    ], policy)
    const snap = { source: 'livebench', release: 'v2-20261106', fetchedAt: 't', urls: [], license: '', rows: rows.map(r => ({ ...r })), mapping: V2_MAPPING }
    attachPrices(snap.rows, parseCsv(fx('v2-20261106-cost.csv')))
    const report = calibrate(profiles, snap, {}, { fillPrice: true, thresholds: policy.tierThresholds })
    const fable = profiles[0]!
    expect(fable.strengths.coding).toBe(1)
    expect(fable.provenance['strengths.coding']).toBe('user')
    expect(fable.provenance['strengths.reasoning']).toBe('leaderboard')
    const flash = profiles[1]!
    expect(flash.price).toBeDefined()
    expect(flash.provenance.tier).toBe('leaderboard')
    expect(report.applied.map(a => a.profile).sort()).toEqual(['fable', 'flash'])
  })
})

describe('cache and offline fallback', () => {
  it('writes a timestamped cache, then serves it when the network fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-lb-'))
    const cacheFile = join(dir, 'lb.json')
    const base = 'https://livebench.ai/data/20261106'
    const online = fakeFetch({ [`${base}/table.csv`]: fx('v2-20261106-table.csv'), [`${base}/categories.json`]: fx('v2-20261106-categories.json') })
    const first = await loadSnapshot(liveBenchAdapter, { fetch: online, timeoutMs: 1000 }, { generation: 'v2', release: '20261106' }, cacheFile, true)
    expect(first.fromCache).toBe(false)
    const cached = JSON.parse(readFileSync(cacheFile, 'utf8'))
    expect(cached.savedAt).toMatch(/^\d{4}-/)
    const offline = fakeFetch({})
    const second = await loadSnapshot(liveBenchAdapter, { fetch: offline, timeoutMs: 1000 }, { generation: 'v2', release: '20261106' }, cacheFile, true)
    expect(second.fromCache).toBe(true)
    expect(second.snapshot?.rows.length).toBe(first.snapshot?.rows.length)
    expect(second.warnings.join('\n')).toContain('拉取失败')
    const manual = await loadSnapshot(liveBenchAdapter, { fetch: offline, timeoutMs: 1000 }, {}, cacheFile, false)
    expect(offline.calls.length).toBeGreaterThan(0)
    expect(manual.snapshot).toBeDefined()
  })

  it('maxAgeDays: re-fetches a stale cache once, keeps the old cache when that fails, leaves a fresh or missing cache alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-lb-age-'))
    const cacheFile = join(dir, 'lb.json')
    const base = 'https://livebench.ai/data/20261106'
    const opts = { generation: 'v2', release: '20261106' }
    const online = () => fakeFetch({ [`${base}/table.csv`]: fx('v2-20261106-table.csv'), [`${base}/categories.json`]: fx('v2-20261106-categories.json') })
    const DAY = 86_400_000
    // Missing cache + if-stale: an enabled source fetches once, without waiting for a manual refresh.
    const none = online()
    const missing = await loadSnapshot(liveBenchAdapter, { fetch: none, timeoutMs: 1000 }, opts, cacheFile, 'if-stale', { maxAgeDays: 7 })
    expect(none.calls.length).toBeGreaterThan(0)
    expect(missing).toMatchObject({ fromCache: false })
    expect(missing.warnings.join('\n')).toContain('首次自动拉取')
    // Missing cache and offline: one attempt, no snapshot, no crash.
    const offFirst = fakeFetch({})
    const noCache = await loadSnapshot(liveBenchAdapter, { fetch: offFirst, timeoutMs: 1000 }, opts, join(dir, 'none.json'), 'if-stale', { maxAgeDays: 0 })
    expect(offFirst.calls.length).toBeGreaterThan(0)
    expect(noCache.snapshot).toBeUndefined()
    // Seed the cache.
    await loadSnapshot(liveBenchAdapter, { fetch: online(), timeoutMs: 1000 }, opts, cacheFile, true)
    const savedAt = Date.parse(JSON.parse(readFileSync(cacheFile, 'utf8')).savedAt)
    // Fresh (3 days): no fetch.
    const f1 = online()
    const fresh = await loadSnapshot(liveBenchAdapter, { fetch: f1, timeoutMs: 1000 }, opts, cacheFile, 'if-stale', { maxAgeDays: 7, now: savedAt + 3 * DAY })
    expect(f1.calls).toHaveLength(0)
    expect(fresh.fromCache).toBe(true)
    expect(fresh.staleDays).toBeUndefined()
    // maxAgeDays = 0: never expires, even after a year.
    const f0 = online()
    await loadSnapshot(liveBenchAdapter, { fetch: f0, timeoutMs: 1000 }, opts, cacheFile, 'if-stale', { maxAgeDays: 0, now: savedAt + 365 * DAY })
    expect(f0.calls).toHaveLength(0)
    // Stale (8 days) and offline: one attempt, old cache kept, warning says so.
    const off = fakeFetch({})
    const stale = await loadSnapshot(liveBenchAdapter, { fetch: off, timeoutMs: 1000 }, opts, cacheFile, 'if-stale', { maxAgeDays: 7, now: savedAt + 8 * DAY })
    expect(off.calls.length).toBeGreaterThan(0)
    expect(stale).toMatchObject({ fromCache: true, refreshFailed: true, staleDays: 8 })
    expect(stale.snapshot?.rows.length).toBeGreaterThan(40)
    expect(stale.warnings.join('\n')).toContain('继续使用 8 天前的旧缓存')
    expect(Date.parse(JSON.parse(readFileSync(cacheFile, 'utf8')).savedAt)).toBe(savedAt)
    // Stale and online: re-fetched, cache rewritten.
    const on = online()
    const renewed = await loadSnapshot(liveBenchAdapter, { fetch: on, timeoutMs: 1000 }, opts, cacheFile, 'if-stale', { maxAgeDays: 7, now: savedAt + 8 * DAY })
    expect(renewed.fromCache).toBe(false)
    expect(renewed.warnings.join('\n')).toContain('自动重新拉取')
    expect(Date.parse(JSON.parse(readFileSync(cacheFile, 'utf8')).savedAt)).toBeGreaterThanOrEqual(savedAt)
  })

  it('startup: maxAgeDays applies only when LiveBench is enabled; manual/startup semantics unchanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-lb-start-'))
    const cacheFile = join(dir, 'lb.json')
    const base = 'https://livebench.ai/data/20261106'
    const old = { savedAt: '2026-01-01T00:00:00.000Z', snapshot: { source: 'LiveBench', release: '20261106', fetchedAt: '2026-01-01T00:00:00.000Z', urls: [], license: 'CC BY 4.0', rows: [{ model: 'm', scores: { Coding: 50 } }], mapping: {} } }
    writeFileSync(cacheFile, JSON.stringify(old))
    const logger = { info: () => {}, warn: (m: string) => { warned.push(m) } }
    const warned: string[] = []
    const ctx = { logger, get: () => undefined } as never
    const make = (lb: Record<string, unknown>) => Config({ catalogAutofill: false, ledger: { file: '' }, leaderboards: { livebench: { cacheFile, release: '20261106', ...lb } } } as never) as never
    // Disabled: no fetch at all, however old the cache.
    const f1 = fakeFetch({})
    const off = new Swarm(ctx, make({ enabled: false }), f1)
    expect(off.startupRefresh()).toBe('if-stale')
    await off.loadProfiles({ refreshLeaderboard: off.startupRefresh() })
    expect(f1.calls).toHaveLength(0)
    // Enabled + manual + stale + offline: one attempt, old cache kept, Host warning.
    const f2 = fakeFetch({})
    const on = new Swarm(ctx, make({ enabled: true }), f2)
    const w = await on.loadProfiles({ refreshLeaderboard: on.startupRefresh() })
    expect(f2.calls.length).toBeGreaterThan(0)
    expect(w.join('\n')).toContain('旧缓存')
    expect(warned.join('\n')).toContain('自动重新拉取失败')
    // Enabled + manual + maxAgeDays 0: cache only.
    const f3 = fakeFetch({})
    const never = new Swarm(ctx, make({ enabled: true, maxAgeDays: 0 }), f3)
    expect(never.startupRefresh()).toBe('if-stale')
    await never.loadProfiles({ refreshLeaderboard: never.startupRefresh() })
    expect(f3.calls).toHaveLength(0)
    // startup: always fetches, as before.
    const f4 = fakeFetch({ [`${base}/table.csv`]: fx('v2-20261106-table.csv'), [`${base}/categories.json`]: fx('v2-20261106-categories.json') })
    const st = new Swarm(ctx, make({ enabled: true, refresh: 'startup' }), f4)
    expect(st.startupRefresh()).toBe(true)
    await st.loadProfiles({ refreshLeaderboard: st.startupRefresh() })
    expect(f4.calls.length).toBeGreaterThan(0)
  })

  it('keeps other boards as interface stubs', async () => {
    for (const id of ['aider-polyglot', 'lmarena', 'swe-bench']) {
      expect(ADAPTERS[id]!.implemented).toBe(false)
      await expect(ADAPTERS[id]!.fetchSnapshot({ fetch: fakeFetch({}), timeoutMs: 1 }, {})).rejects.toThrow(/stub/)
    }
  })
})
