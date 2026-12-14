/**
 * Startup loading: an enabled price source fetches on first start, a disabled one never does;
 * the two sources load at the same time; a delegation does not wait on them without bound.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import type { FetchLike } from '../src/leaderboard/types.ts'
import { Swarm } from '../src/swarm.ts'

const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
const PRICES = 'https://prices.example/litellm.json'
const table = JSON.stringify({ 'm-1': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, mode: 'chat' } })
const tmp = () => mkdtempSync(join(tmpdir(), 'swarm-start-'))
const cfg = (extra: Record<string, unknown>) => Config({ catalogAutofill: false, ledger: { file: '' }, profiles: [{ id: 'm', route: { provider: 'p', model: 'm-1' } }], ...extra } as never) as never

function recorder(gate?: Promise<void>) {
  const calls: string[] = []
  const fetch = (async (url: string) => {
    calls.push(url)
    if (url === PRICES) { await gate; return { ok: true, status: 200, text: async () => table } }
    return { ok: false, status: 503, text: async () => '' }
  }) as FetchLike
  return { calls, fetch }
}

describe('startup loading', () => {
  it('prices: first start fetches when enabled, never when disabled; startup mode always fetches', async () => {
    const on = recorder()
    const s = new Swarm(ctx, cfg({ prices: { litellm: { enabled: true, url: PRICES, cacheFile: join(tmp(), 'p.json') } } }), on.fetch)
    expect(s.priceStartupRefresh()).toBe('if-stale')
    const w = await s.loadProfiles({ refreshLeaderboard: s.startupRefresh(), refreshPrices: s.priceStartupRefresh() })
    expect(on.calls).toEqual([PRICES])
    expect(w.join('\n')).toContain('首次自动拉取')
    expect(s.profiles[0]).toMatchObject({ price: { input: 1, output: 2 }, provenance: { price: 'online' } })
    // Second start: the cache is fresh, nothing is fetched.
    await s.loadProfiles({ refreshPrices: s.priceStartupRefresh() })
    expect(on.calls).toHaveLength(1)
    s.dispose()

    const off = recorder()
    const d = new Swarm(ctx, cfg({ prices: { litellm: { enabled: false, url: PRICES, cacheFile: join(tmp(), 'p.json') } } }), off.fetch)
    await d.loadProfiles({ refreshLeaderboard: d.startupRefresh(), refreshPrices: d.priceStartupRefresh() })
    expect(off.calls).toHaveLength(0)
    d.dispose()

    const always = new Swarm(ctx, cfg({ prices: { litellm: { enabled: true, refresh: 'startup' } } }), recorder().fetch)
    expect(always.priceStartupRefresh()).toBe(true)
    always.dispose()
  })

  it('starts the price table and LiveBench together', async () => {
    let open = () => {}
    const gate = new Promise<void>(r => { open = r })
    const rec = recorder(gate)
    const dir = tmp()
    const s = new Swarm(ctx, cfg({
      prices: { litellm: { enabled: true, url: PRICES, cacheFile: join(dir, 'p.json') } },
      leaderboards: { livebench: { enabled: true, cacheFile: join(dir, 'lb.json') } },
    }), rec.fetch)
    const loading = s.loadProfiles({ refreshLeaderboard: true, refreshPrices: true })
    // The price fetch is held open; LiveBench must already be on its way.
    for (let i = 0; i < 100 && !rec.calls.some(u => u !== PRICES); i++) await new Promise(r => setTimeout(r, 5))
    const lbStartedWhilePricesPending = rec.calls.some(u => u !== PRICES)
    open()
    await loading
    expect(lbStartedWhilePricesPending).toBe(true)
    s.dispose()
  })

  it('a delegation waits for the load at most the given time', async () => {
    const s = new Swarm(ctx, cfg({}), recorder().fetch)
    ;(s as unknown as { ready: Promise<void> }).ready = new Promise<void>(() => {})
    const t0 = Date.now()
    expect(await s.waitReady(30)).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1000)
    ;(s as unknown as { ready: Promise<void> }).ready = Promise.resolve()
    expect(await s.waitReady(30)).toBe(true)
    s.dispose()
  })
})
