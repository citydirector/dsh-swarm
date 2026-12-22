/**
 * Renamed models: a gateway name leads to the canonical model, the maker's price and the dated release, and a name
 * that is not certain leads nowhere. Also the GitHub mirror those sources fall back to. No network.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { fetchErrorText, mirrorOf, textFetcher } from '../src/fetch-text.ts'
import { identifier, rowsFromModelsDev, servedOf } from '../src/identity.ts'
import { rowsFromSite, TB_CATEGORY, TB_HOMEPAGE, TB_LIST_URL } from '../src/leaderboard/terminal-bench.ts'
import type { FetchLike } from '../src/leaderboard/types.ts'
import { LITELLM_URL } from '../src/pricing.ts'
import { Swarm } from '../src/swarm.ts'
import { MODELS_DEV_URL } from '../src/versions.ts'

const m = (name: string, canonical: string, input: number, date = '2026-01-01') => ({ name, canonical_model_id: canonical, release_date: date, cost: { input, output: input * 4 } })
const CATALOG = {
  acme: { models: {
    'acme-flash': m('Acme V4.1 Flash 1214', 'acme/acme-v4.1-flash-1214', 0.15, '2026-12-14'),
    'brand-opus-5-5': m('Brand Opus 5.5', 'acme/brand-opus-5-5', 4),
  } },
  reseller: { models: {
    'x/acme-v4.1-flash-1214': m('Acme V4.1 Flash 1214', 'acme/acme-v4.1-flash-1214', 0.09),
    'acme-v4.1-flash': m('Acme V4.1 Flash', 'acme/acme-v4.1-flash', 0.2),
    'acme-flash': m('Acme Flash', 'acme/acme-v4.1-flash', 0.2),
    'brand-opus-5-5-mini': m('Brand Opus 5.5 Mini', 'acme/brand-opus-5-5-mini', 0.3),
    'fast': m('Fast', 'acme/brand-opus-5-5', 9),
    'shared-7': m('Shared 7', 'acme/brand-opus-5-5', 9),
    'other-3': m('Other 3', 'nobody/other-3', 7),
  } },
  second: { models: { 'shared-7': m('Shared 7', 'acme/acme-v4.1-flash', 9) } },
}
const rows = rowsFromModelsDev(CATALOG)
const identify = identifier(rows)

describe('identity of a renamed model', () => {
  it.each([
    ['openkodo/acme-v4.1-flash-1214', 'acme/acme-v4.1-flash-1214'],
    ['acme-flash', 'acme/acme-v4.1-flash-1214'],
    ['group/ACME_v4.1 flash', 'acme/acme-v4.1-flash'],
    ['group/opus-5.5', 'acme/brand-opus-5-5'],
  ])('%s is %s', (name, canonical) => { expect(identify([name])?.model).toBe(canonical) })

  it.each(['my-model', 'group/fast', 'flash', 'opus', 'shared-7', 'acme-v4.1-flash-0101', 'opus-5', 'brand-opus-5.5-pro', '模型', ''])('%s stays unidentified', (name) => {
    expect(identify([name])).toBeUndefined()
  })

  it('falls back to the display name, without the note a gateway appends', () => {
    expect(identify(['gw/a1', 'Acme V4.1 Flash 1214 · Gateway'])?.model).toBe('acme/acme-v4.1-flash-1214')
  })

  it('offers the price of the maker only, for an older release that of its current one', () => {
    const by = (model: string) => rows.find(r => r.model === model)
    expect(by('acme/acme-v4.1-flash-1214')).toMatchObject({ source: 'acme/acme-flash', price: { input: 0.15 } })
    expect(by('acme/acme-v4.1-flash')).toMatchObject({ source: 'acme/acme-flash' })
    expect(by('nobody/other-3')?.price).toBeUndefined()
  })

  it('names the release only when the canonical id is dated', () => {
    expect(servedOf(identify(['acme-flash'])!)).toMatchObject({ base: 'acme-v4-1-flash', version: '1214', date: '2026-12-14' })
    expect(servedOf(identify(['opus-5.5'])!)).toBeUndefined()
  })
})

const ok = (body: unknown) => ({ ok: true, status: 200, text: async () => typeof body === 'string' ? body : JSON.stringify(body) })
const unreachable = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }) }

describe('GitHub mirror', () => {
  const RAW = 'https://raw.githubusercontent.com/o/r/main/dir/f.json'
  const reader = (answer: (url: string) => ReturnType<typeof ok>) => {
    const calls: string[] = []
    const fetch = (async (url: string) => { calls.push(url); return answer(url) }) as FetchLike
    return { calls, read: textFetcher({ fetch, timeoutMs: 1000 }) }
  }

  it('takes over when GitHub is unreachable, and serves the later files directly', async () => {
    const { calls, read } = reader(url => url.includes('raw.') ? unreachable() : ok('x'))
    expect([await read(RAW), await read(RAW)]).toEqual(['x', 'x'])
    expect(calls).toEqual([RAW, mirrorOf(RAW), mirrorOf(RAW)])
  })

  it('is not asked about a missing file or for another host', async () => {
    const { calls, read } = reader(() => ({ ...ok(''), ok: false, status: 404 }))
    await expect(read(RAW)).rejects.toThrow('404')
    await expect(read('https://example.com/f')).rejects.toThrow('404')
    expect(calls).toHaveLength(2)
  })

  it('gets its turn within the deadline when GitHub hangs', async () => {
    const fetch = ((url: string, init?: { signal?: AbortSignal }) => url.includes('raw.')
      ? new Promise((_, reject) => { init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)) })
      : Promise.resolve(ok('x'))) as FetchLike
    expect(await textFetcher({ fetch, timeoutMs: 400 })(RAW)).toBe('x')
  })

  it('reports both failures with their codes', async () => {
    const { read } = reader(() => unreachable())
    const error = await read(RAW).catch((e: unknown) => e)
    expect(fetchErrorText(error).match(/ECONNRESET/g)).toHaveLength(2)
  })
})

/** The home page as tbench.ai embeds its board: escaped JSON split over several script chunks. */
function site(rows: Array<[label: string, org: string, accuracy: number]>): string {
  const data = `7:[${rows.map(([label, org, accuracy], i) => JSON.stringify({ id: `r${i}`, leaderboard_id: 'b', rank: i, metadata: { model_org: { label: org }, model_display: { url: 'u', label } }, metrics: { accuracy, n_trials: 10, note: 'a "}" inside' }, status: 'display' })).join(',')}]`
  const cut = Math.floor(data.length / 2)
  return `<p>${TB_CATEGORY}</p>${[data.slice(0, cut), data.slice(cut)].map(s => `<script>self.__next_f.push(${JSON.stringify([1, s])})</script>`).join('')}`
}

describe('Terminal-Bench board on tbench.ai', () => {
  it('keeps the best row per model, under the names the submissions use', () => {
    const rows = rowsFromSite(site([['Opus 5.5', 'Anthropic', 60], ['Opus 5.5', 'Anthropic', 65.8], ['Acme V4.1 Flash 1214', 'Acme', 57]]))
    expect(rows).toEqual([
      { model: 'claude-opus-5.5', scores: { [TB_CATEGORY]: 65.8 } },
      { model: 'acme-v4.1-flash-1214', scores: { [TB_CATEGORY]: 57 } },
    ])
  })

  it('refuses a page of another board or without rows', () => {
    expect(() => rowsFromSite(site([['X 1', 'X', 1]]).replace(TB_CATEGORY, 'Terminal-Bench 9'))).toThrow()
    expect(() => rowsFromSite(site([]))).toThrow()
  })
})

describe('identity in the swarm', () => {
  const TABLE = {
    'acme/acme-flash': { input_cost_per_token: 3e-7, output_cost_per_token: 12e-7, off_peak_pricing: { input_cost_per_token: 1.5e-7, output_cost_per_token: 6e-7, hours_utc: '10:00-00:00' } },
    'r1/acme-v4.1-flash-1214': { input_cost_per_token: 1e-7, output_cost_per_token: 4e-7 },
    'r2/acme-v4.1-flash-1214': { input_cost_per_token: 2e-7, output_cost_per_token: 8e-7 },
  }
  const submission = (model: string, accuracy: number) => ({ leaderboard: '4-1-0', source_filter: { model_name: model }, metrics: { accuracy, n_trials: 10 } })
  const load = async (models: string[], answer: (url: string) => ReturnType<typeof ok>, extra: Record<string, unknown> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-identity-'))
    const warn: string[] = []
    const calls: string[] = []
    const fetch = (async (url: string) => { calls.push(url); return answer(url) }) as FetchLike
    const s = new Swarm({ logger: { info: () => {}, warn: (t: string) => { warn.push(t) } }, get: () => undefined } as never, Config({
      catalogAutofill: false, ledger: { file: '' }, log: { file: '' }, profiles: models.map((model, i) => ({ id: `p${i}`, route: { provider: 'gw', model } })),
      prices: { litellm: { enabled: true, cacheFile: join(dir, 'l.json') }, identity: { cacheFile: join(dir, 'i.json') } },
      leaderboards: { terminalbench: { enabled: true, cacheFile: join(dir, 't.json') }, versions: { enabled: true } }, ...extra,
    } as never) as never, fetch)
    const warnings = await s.refresh()
    s.dispose()
    return { s, warn, warnings, calls }
  }
  const online = (url: string) => {
    if (url === MODELS_DEV_URL) return ok(CATALOG)
    if (url === LITELLM_URL || url === mirrorOf(LITELLM_URL)) return ok(TABLE)
    if (url === TB_LIST_URL) return ok([{ type: 'file', name: 'a.json' }, { type: 'file', name: 'b.json' }])
    return ok(url.endsWith('a.json') ? submission('x/acme-v4.1-flash-1214', 61) : submission('x/acme-v4.1-flash-1017', 39))
  }

  it('prices a renamed model from the row of its maker, off-peak windows included, and scores its release', async () => {
    const { s, warn, warnings } = await load(['openkodo/acme-v4.1-flash-1214', 'acme-flash', 'my-model'], online)
    for (const p of s.profiles.slice(0, 2)) {
      expect(p.schedule).toMatchObject({ base: { input: 0.3, output: 1.2 }, origin: 'acme/acme-flash' })
      expect(p.schedule!.periods).toHaveLength(1)
      expect(p.strengths.agentic).toBe(5)
    }
    expect(s.profiles[2]!.price).toBeUndefined()
    // A match found on its own is not worth a warning.
    expect(warn).toEqual([])
    expect(warnings.filter(w => w.includes('LiteLLM') && w.includes('未采用')).every(w => w.includes('p2'))).toBe(true)
  })

  it('works without GitHub: the mirror for the price table, tbench.ai for the board', async () => {
    const page = site([['Acme V4.1 Flash 1214', 'Acme', 61], ['Acme V4.1 Flash 1017', 'Acme', 39]])
    const { s, warn } = await load(['openkodo/acme-v4.1-flash-1214'], url => url === TB_HOMEPAGE ? ok(page) : /raw\.githubusercontent|api\.github/.test(url) ? unreachable() : online(url))
    expect(s.profiles[0]!.price).toBeDefined()
    expect(s.profiles[0]!.strengths.agentic).toBe(5)
    expect(warn.filter(w => w.includes('拉取失败'))).toEqual([])
  })

  it('uses the price of the maker on models.dev when the price table is out of reach, and logs that as a warning', async () => {
    const { s, warn } = await load(['openkodo/acme-v4.1-flash-1214'], url => url === MODELS_DEV_URL ? ok(CATALOG) : unreachable())
    expect(s.profiles[0]!.price).toMatchObject({ input: 0.15, output: 0.6 })
    expect(s.boardOrigins.p0?.price).toEqual({ source: 'modelsdev', model: 'acme/acme-flash' })
    expect(warn.filter(w => w.includes('LiteLLM') && w.includes('ECONNRESET'))).toHaveLength(1)
  })

  it('finds a model its maker no longer lists by the canonical id', async () => {
    const { s } = await load(['auto/other-3'], url => url === LITELLM_URL ? ok({ 'other-3': { input_cost_per_token: 5e-6, output_cost_per_token: 25e-6 }, 'r1/other-3': { input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 }, 'r2/other.3': { input_cost_per_token: 2e-6, output_cost_per_token: 2e-6 } }) : online(url))
    expect(s.profiles[0]!.price).toMatchObject({ input: 5, output: 25 })
  })

  it('leaves a written price and a price alias alone', async () => {
    const route = { provider: 'gw', model: 'openkodo/acme-v4.1-flash-1214' }
    const { s } = await load([], online, { profiles: [{ id: 'own', route, price: { input: 9, output: 9 } }] })
    expect(s.profiles[0]!.price).toMatchObject({ input: 9 })
    const alias = await load(['openkodo/acme-v4.1-flash-1214'], online, { prices: { litellm: { enabled: true, aliases: { p0: ['r2/acme-v4.1-flash-1214'] }, cacheFile: join(mkdtempSync(join(tmpdir(), 'swarm-identity-')), 'l.json') } } })
    expect(alias.s.profiles[0]!.price).toMatchObject({ input: 0.2 })
  })

  it('is not requested while nothing that reads it is on', async () => {
    const off = await load(['acme-flash'], online, { prices: { litellm: { enabled: false }, identity: { enabled: true } }, leaderboards: {} })
    expect(off.calls).toEqual([])
  })
})
