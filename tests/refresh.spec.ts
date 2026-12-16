/**
 * `/swarm-scores refresh` (Swarm.refresh): every enabled source is fetched now, whatever its cache age or
 * startup setting; a disabled source makes no request. Sources: the LiteLLM price table, the five score
 * boards and the version watch. The fake fetch answers 404, so nothing is cached and only the requests count.
 */
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'
import type { FetchLike } from '../src/leaderboard/types.ts'

const BOARDS = ['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass'] as const
/** How each source's request is recognised: a stable part of its URL. */
const HOSTS: Record<string, string> = {
  litellm: 'BerriAI/litellm',
  epoch: 'epoch.ai/',
  terminalbench: 'harbor-framework/terminal-bench',
  arcprize: 'arcprize.org/',
  lechmazur: 'lechmazur/writing',
  opencompass: 'opencompass.org.cn/',
  versions: 'models.dev/',
}

type FakeFetch = FetchLike & { calls: string[] }
function notFound(): FakeFetch {
  const calls: string[] = []
  const f = (async (url: string) => { calls.push(url); return { ok: false, status: 404, text: async () => '' } }) as FakeFetch
  f.calls = calls
  return f
}
const requested = (f: FakeFetch) => Object.keys(HOSTS).filter(k => f.calls.some(u => u.includes(HOSTS[k]!))).sort()

const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never

function make(dir: string, on: { prices?: boolean; versions?: boolean; boards?: readonly string[] }) {
  const boards = Object.fromEntries(BOARDS.map(id => [id, { enabled: on.boards?.includes(id) ?? false, cacheFile: join(dir, `${id}.json`) }]))
  return Config({
    catalogAutofill: false, ledger: { file: '' },
    profiles: [{ id: 'p', route: { provider: 'x', model: 'm' }, tier: 'standard' }],
    prices: { litellm: { enabled: on.prices ?? false, cacheFile: join(dir, 'litellm.json') } },
    leaderboards: { ...boards, versions: { enabled: on.versions ?? false, sources: ['models.dev'], watch: { p: { modelsDev: 'x/m', family: 'm' } }, cacheFile: join(dir, 'versions.json') } },
  } as never) as never
}

/** A cache saved just now, so a startup load ('if-stale') would not fetch. */
function freshCache(file: string, source: string): void {
  const now = new Date().toISOString()
  writeFileSync(file, JSON.stringify({ savedAt: now, snapshot: { source, release: 'r', fetchedAt: now, urls: [], license: '', rows: [{ model: 'unrelated-model', scores: {} }], mapping: {} } }), 'utf8')
}

describe('/swarm-scores refresh', () => {
  it('with every source on, fetches all of them, even over fresh caches', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-refresh-all-'))
    for (const id of BOARDS) freshCache(join(dir, `${id}.json`), id)
    freshCache(join(dir, 'litellm.json'), 'litellm')
    const config = make(dir, { prices: true, versions: true, boards: BOARDS })
    // A startup load leaves fresh caches alone (the version watch has no cache, so it is asked once).
    const startup = notFound()
    const s1 = new Swarm(ctx, config, startup)
    await s1.loadProfiles({ refreshLeaderboard: 'if-stale', refreshPrices: 'if-stale' })
    expect(requested(startup)).toEqual(['versions'])
    s1.dispose()
    const f = notFound()
    const s = new Swarm(ctx, config, f)
    await s.refresh()
    expect(requested(f)).toEqual(Object.keys(HOSTS).sort())
    s.dispose()
  })

  it('fetches only what is on, and says which kinds are off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-refresh-some-'))
    const f = notFound()
    const s = new Swarm(ctx, make(dir, { boards: ['epoch', 'lechmazur'] }), f)
    const warnings = (await s.refresh()).join('\n')
    expect(requested(f)).toEqual(['epoch', 'lechmazur'])
    expect(warnings).toContain('价格源未启用')
    expect(warnings).not.toContain('能力分来源都未启用')
    s.dispose()
    // Each board on its own is fetched by itself.
    for (const id of BOARDS) {
      const one = notFound()
      const sw = new Swarm(ctx, make(mkdtempSync(join(tmpdir(), `swarm-refresh-${id}-`)), { boards: [id] }), one)
      await sw.refresh()
      expect([id, requested(one)]).toEqual([id, [id]])
      sw.dispose()
    }
  })

  it('with everything off, makes no request and says so; the version watch needs a board', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-refresh-none-'))
    const f = notFound()
    const s = new Swarm(ctx, make(dir, { versions: true }), f)
    const warnings = (await s.refresh()).join('\n')
    expect(f.calls).toEqual([])
    expect(warnings).toContain('能力分来源都未启用')
    expect(warnings).toContain('价格源未启用')
    expect(readdirSync(dir)).toEqual([])
    s.dispose()
  })
})
