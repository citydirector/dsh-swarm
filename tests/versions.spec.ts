/**
 * Upstream version watch: source parsing, resolving the served release with fallback, the cache, and
 * how a known served release decides which board row applies. Fixtures follow the real response
 * shapes in small; the network is a fake fetch.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { calibrate, compareVersions, matchProfiles, tokenDate } from '../src/leaderboard/calibrate.ts'
import type { ServedVersion, VersionDates } from '../src/leaderboard/calibrate.ts'
import { EPOCH_MAPPING } from '../src/leaderboard/epoch.ts'
import type { BoardRow, BoardSnapshot, FetchLike } from '../src/leaderboard/types.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'
import { formatStatus } from '../src/status.ts'
import type { SwarmStatus } from '../src/status.ts'
import { SETTING_FIELDS } from '../src/settings-fields.ts'
import { parseText } from '../client-src/settings-model.ts'
import { panelView } from '../client-src/model.ts'
import { SAMPLE } from './fixtures/status-sample.ts'
import { MODELS_DEV_URL, OPENROUTER_MODELS_URL, fetchSources, huggingFaceUrl, loadVersions, parseHuggingFace, parseModelsDev, parseOpenRouter, readVersionCache, releaseDates, resolveServed } from '../src/versions.ts'
import type { SourceData, VersionSourceId, WatchSpec } from '../src/versions.ts'

type Catalog = Record<string, { id: string; models: Record<string, Record<string, unknown>> }>

/** models.dev: the provider's own API name is one entry; gateways list the dated releases. */
function modelsDev(flash: Record<string, unknown> = { name: 'DeepSeek V4.1 Flash 1214', release_date: '2026-12-14' }): Catalog {
  return {
    deepseek: { id: 'deepseek', models: {
      'deepseek-flash': { id: 'deepseek-flash', family: 'deepseek-flash', last_updated: '2026-12-14', open_weights: true, ...flash },
      'deepseek-pro': { id: 'deepseek-pro', name: 'DeepSeek V4.1 Pro' },
    } },
    openrouter: { id: 'openrouter', models: {
      'deepseek/deepseek-v4.1-flash-1214': { id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214', release_date: '2026-12-14' },
      'deepseek/deepseek-v4.1-flash-1017': { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017', release_date: '2026-10-17' },
      'deepseek/deepseek-v4.1-flash': { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', release_date: '2026-09-10' },
    } },
    huggingface: { id: 'huggingface', models: {
      'deepseek-ai/DeepSeek-V4.1-Flash-1214': { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', name: 'DeepSeek V4.1 Flash 1214', release_date: '2026-12-14' },
    } },
    anthropic: { id: 'anthropic', models: {
      'claude-opus-5-5': { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', family: 'claude-opus', release_date: '2026-09-22' },
    } },
  }
}

/** OpenRouter: oldest first, a variant listed before its plain id, one floating alias. */
const OPENROUTER = { data: [
  { id: 'deepseek/deepseek-v4.1-flash', canonical_slug: 'deepseek/deepseek-v4.1-flash-20260910', created: 1789000000, name: 'DeepSeek: V4.1 Flash' },
  { id: 'deepseek/deepseek-v4.1-flash:tee', canonical_slug: 'deepseek/deepseek-v4.1-flash-20260910', created: 1789000000, name: 'DeepSeek: V4.1 Flash (tee)' },
  { id: 'deepseek/deepseek-v4.1-flash-1017', canonical_slug: 'deepseek/deepseek-v4.1-flash-20261017', created: 1792200000, name: 'DeepSeek: V4.1 Flash 1017' },
  { id: 'deepseek/deepseek-v4.1-flash-1214:batch', canonical_slug: 'deepseek/deepseek-v4.1-flash-20261214', created: 1797206400, name: 'DeepSeek: V4.1 Flash 1214 (batch)' },
  { id: 'deepseek/deepseek-v4.1-flash-1214', canonical_slug: 'deepseek/deepseek-v4.1-flash-20261214', created: 1797206400, name: 'DeepSeek: V4.1 Flash 1214', hugging_face_id: 'deepseek-ai/DeepSeek-V4.1-Flash-1214' },
  { id: '~deepseek/deepseek-flash-latest', canonical_slug: 'deepseek/deepseek-v4.1-flash-20261214', created: 1797206400, name: 'DeepSeek: Flash (latest)' },
  { id: 'anthropic/claude-opus-5.5', canonical_slug: 'anthropic/claude-5.5-opus-20260922', created: 1790035200, name: 'Anthropic: Claude Opus 5.5' },
] }

const HUGGINGFACE = [
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', createdAt: '2026-12-14T03:00:00.000Z' },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', createdAt: '2026-10-17T03:00:00.000Z' },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash', createdAt: '2026-09-10T03:00:00.000Z' },
]

const FAMILY = 'deepseek-v4-1-flash'
const FAMILY_DATES = { '': '2026-09-10', '1017': '2026-10-17', '1214': '2026-12-14' }
const WATCH: WatchSpec = { modelsDev: 'deepseek/deepseek-flash', family: 'deepseek-v4.1-flash' }
const HF_QUERY = { author: 'deepseek-ai', search: 'DeepSeek-V4.1-Flash' }
const STATED: ServedVersion = { base: FAMILY, version: '1214', date: '2026-12-14', source: 'models.dev', inferred: false }

type Reply = string | { status: number } | Error

function fakeFetch(map: Record<string, Reply>): FetchLike & { calls: string[] } {
  const calls: string[] = []
  const f = (async (url: string) => {
    calls.push(url)
    const reply = map[url]
    if (reply instanceof Error) throw reply
    if (reply === undefined) return { ok: false, status: 404, text: async () => '' }
    if (typeof reply !== 'string') return { ok: false, status: reply.status, text: async () => '' }
    return { ok: true, status: 200, text: async () => reply }
  }) as FetchLike & { calls: string[] }
  f.calls = calls
  return f
}

const net = (over: Record<string, Reply> = {}): Record<string, Reply> => ({ [MODELS_DEV_URL]: JSON.stringify(modelsDev()), [OPENROUTER_MODELS_URL]: JSON.stringify(OPENROUTER), ...over })
const DOWN: Record<string, Reply> = { [MODELS_DEV_URL]: { status: 503 }, [OPENROUTER_MODELS_URL]: { status: 500 } }

const md = (catalog: Catalog = modelsDev()): SourceData => { const c = parseModelsDev(catalog); return { id: 'models.dev', ok: true, releases: c.releases, entries: c.entries } }
const or = (): SourceData => ({ id: 'openrouter', ok: true, releases: parseOpenRouter(OPENROUTER) })
const down = (id: VersionSourceId, reason: string): SourceData => ({ id, ok: false, reason })
const byVersion = (list: Array<{ base: string; version?: string; date: string }>, base: string) => Object.fromEntries(list.filter(r => r.base === base).map(r => [r.version ?? '', r.date]))

describe('source parsing', () => {
  it('models.dev: an entry per provider API name, and the dated releases gateways list', () => {
    const c = parseModelsDev(modelsDev())
    expect(c.entries.get('deepseek/deepseek-flash')).toEqual({ name: 'DeepSeek V4.1 Flash 1214', date: '2026-12-14' })
    expect(byVersion(c.releases, FAMILY)).toEqual(FAMILY_DATES)
    // The provider's own API name is a base of its own, not a release of the family.
    const own = c.releases.find(r => r.id === 'deepseek/deepseek-flash')
    expect(own).toMatchObject({ base: 'deepseek-flash', date: '2026-12-14', source: 'models.dev' })
    expect(own).not.toHaveProperty('version')
    // No release date: known as an entry, not a release.
    expect(c.entries.get('deepseek/deepseek-pro')).toEqual({ name: 'DeepSeek V4.1 Pro' })
    expect(c.releases.some(r => r.id === 'deepseek/deepseek-pro')).toBe(false)
    expect(() => parseModelsDev([])).toThrow(/不符合预期/)
    expect(() => parseModelsDev({ x: { models: {} } })).toThrow(/没有模型条目/)
  })

  it('OpenRouter: date from canonical_slug, variants are one release, floating aliases are none', () => {
    const list = parseOpenRouter(OPENROUTER)
    expect(list.map(r => r.id).sort()).toEqual(['anthropic/claude-opus-5.5', 'deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash-1017', 'deepseek/deepseek-v4.1-flash-1214'])
    expect(byVersion(list, FAMILY)).toEqual(FAMILY_DATES)
    expect(list.find(r => r.id === 'anthropic/claude-opus-5.5')).toEqual({ base: 'claude-opus-5-5', date: '2026-09-22', source: 'openrouter', id: 'anthropic/claude-opus-5.5' })
    // A slug without a date falls back to the created day; with neither the entry is skipped.
    expect(parseOpenRouter({ data: [{ id: 'x/model-a', canonical_slug: 'x/model-a', created: 1797206400 }, { id: 'x/model-b' }] }))
      .toEqual([{ base: 'model-a', date: '2026-12-14', source: 'openrouter', id: 'x/model-a' }])
    expect(() => parseOpenRouter({ models: [] })).toThrow(/data/)
  })

  it('Hugging Face: repository names and creation days', () => {
    expect(parseHuggingFace(HUGGINGFACE).map(r => [r.base, r.version ?? '', r.date])).toEqual([[FAMILY, '1214', '2026-12-14'], [FAMILY, '1017', '2026-10-17'], [FAMILY, '', '2026-09-10']])
    expect(() => parseHuggingFace({})).toThrow(/不是数组/)
  })

  it('release dates of the watched bases only, the first source winning', () => {
    expect(releaseDates([md(), or()], [FAMILY])).toEqual({ [FAMILY]: FAMILY_DATES })
    const moved: SourceData = { id: 'huggingface', ok: true, releases: [{ base: FAMILY, version: '1214', date: '2026-12-15', source: 'huggingface', id: 'a/b-1214' }] }
    expect(releaseDates([moved, or()], [FAMILY])[FAMILY]!['1214']).toBe('2026-12-15')
    expect(releaseDates([or(), moved], [FAMILY])[FAMILY]!['1214']).toBe('2026-12-14')
    expect(releaseDates([down('models.dev', 'HTTP 503')], [FAMILY])).toEqual({})
  })
})

describe('resolving the served release', () => {
  it('models.dev states the version behind the API name', () => {
    expect(resolveServed(WATCH, [md(), or()])).toEqual({ served: STATED, failures: [], notes: [] })
  })

  it('an entry whose name has no version is placed by its release date, or not at all', () => {
    const r = resolveServed({ modelsDev: 'anthropic/claude-opus-5-5', family: 'claude-opus-5-5' }, [md(), or()])
    expect(r.served).toEqual({ base: 'claude-opus-5-5', date: '2026-09-22', source: 'models.dev', inferred: false })
    expect(r.served).not.toHaveProperty('version')
    // A date that matches no release of the family is not forced onto one: the next source answers.
    const vague = resolveServed(WATCH, [md(modelsDev({ name: 'DeepSeek Flash', release_date: '2026-11-01' })), or()])
    expect(vague.failures).toEqual([{ source: 'models.dev', reason: 'deepseek/deepseek-flash 的发布日期 2026-11-01 对不上 deepseek-v4.1-flash 的任何已知发布', unavailable: false }])
    expect(vague.served).toMatchObject({ version: '1214', source: 'OpenRouter', inferred: true })
  })

  it('falls back in the given order and records why', () => {
    const r = resolveServed(WATCH, [down('models.dev', 'HTTP 503'), or()])
    expect(r.served).toEqual({ base: FAMILY, version: '1214', date: '2026-12-14', source: 'OpenRouter', inferred: true })
    expect(r.failures).toEqual([{ source: 'models.dev', reason: 'HTTP 503', unavailable: true }])
    const missing = resolveServed({ ...WATCH, modelsDev: 'deepseek/absent' }, [md(), or()])
    expect(missing.failures).toEqual([{ source: 'models.dev', reason: '没有 deepseek/absent 这一条', unavailable: false }])
    expect(missing.served?.inferred).toBe(true)
    // The list order is the order of trust: OpenRouter first means its inference is taken.
    expect(resolveServed(WATCH, [or(), md()]).served).toMatchObject({ source: 'OpenRouter', inferred: true })
    const none = resolveServed(WATCH, [down('models.dev', 'HTTP 503'), down('openrouter', '请求超时')])
    expect(none.served).toBeUndefined()
    expect(none.failures.map(f => [f.source, f.reason])).toEqual([['models.dev', 'HTTP 503'], ['openrouter', '请求超时']])
    expect(resolveServed({ family: 'unknown-model' }, [or()])).toEqual({ failures: [{ source: 'openrouter', reason: '没有 unknown-model 的发布记录', unavailable: false }], notes: [] })
  })

  it('the newest release is the one with the latest date, whatever its token', () => {
    const listed = parseOpenRouter({ data: [
      { id: 'x/m-1214', canonical_slug: 'x/m-20261214' },
      { id: 'x/m-0105', canonical_slug: 'x/m-20270105' },
      { id: 'x/m-1017', canonical_slug: 'x/m-20261017' },
    ] })
    expect(resolveServed({ family: 'm' }, [{ id: 'openrouter', ok: true, releases: listed }]).served).toEqual({ base: 'm', version: '0105', date: '2027-01-05', source: 'OpenRouter', inferred: true })
  })

  it('a stated version older than a release another source lists is flagged; agreement is silent', () => {
    const r = resolveServed(WATCH, [md(modelsDev({ name: 'DeepSeek V4.1 Flash 1017', release_date: '2026-10-17' })), or()])
    expect(r.served).toMatchObject({ version: '1017', date: '2026-10-17', source: 'models.dev', inferred: false })
    expect(r.notes).toEqual(['models.dev 给出的当前版本是 1017（2026-10-17 发布），OpenRouter 上同型号最新发布是 1214（2026-12-14 发布）；models.dev 可能还没更新。'])
    expect(resolveServed(WATCH, [md(), or()]).notes).toEqual([])
    // An inference is already the newest release: nothing to compare it with.
    expect(resolveServed(WATCH, [or(), md(modelsDev({ name: 'DeepSeek V4.1 Flash 1017', release_date: '2026-10-17' }))]).notes).toEqual([])
  })

  it('a name of another family is reported, not forced into the watched one', () => {
    const r = resolveServed(WATCH, [md(modelsDev({ name: 'DeepSeek V4.2 Flash 0110', release_date: '2027-01-10' })), or()])
    expect(r.served).toEqual({ base: 'deepseek-v4-2-flash', version: '0110', date: '2027-01-10', source: 'models.dev', inferred: false })
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]).toContain('不属于 watch 里写的 deepseek-v4.1-flash')
  })

  it('Hugging Face answers only for a profile that names a listing', () => {
    const hf: SourceData = { id: 'huggingface', ok: true, releases: parseHuggingFace(HUGGINGFACE) }
    expect(resolveServed({ family: 'deepseek-v4.1-flash', huggingface: HF_QUERY }, [hf]).served).toEqual({ base: FAMILY, version: '1214', date: '2026-12-14', source: 'Hugging Face', inferred: true })
    expect(resolveServed({ family: 'deepseek-v4.1-flash' }, [hf])).toEqual({ failures: [], notes: [] })
  })
})

describe('loading with the cache', () => {
  const NOW = Date.parse('2026-12-15T08:00:00Z')
  const DAY = 86_400_000
  const dir = () => mkdtempSync(join(tmpdir(), 'swarm-versions-'))
  const opts = (cacheFile: string, over: Partial<Parameters<typeof loadVersions>[1]> = {}) => ({ sources: ['models.dev', 'openrouter'] as VersionSourceId[], watch: { flash: WATCH } as Record<string, WatchSpec>, cacheFile, maxAgeDays: 1, ...over })
  const ctx = (map: Record<string, Reply>) => { const fetch = fakeFetch(map); return { fetch, timeoutMs: 1000 } }

  it('requests each source once for all profiles and writes the cache through a rename', async () => {
    const d = dir()
    const file = join(d, 'versions.json')
    const c = ctx(net())
    const res = await loadVersions(c, opts(file, { watch: { flash: WATCH, second: WATCH } }), true, NOW)
    expect([...c.fetch.calls].sort()).toEqual([MODELS_DEV_URL, OPENROUTER_MODELS_URL].sort())
    expect(res.served).toEqual({ flash: STATED, second: STATED })
    expect(res.notices).toEqual([])
    expect(res.unverified).toEqual({})
    expect(res.dates).toEqual({ [FAMILY]: FAMILY_DATES })
    expect(readdirSync(d)).toEqual(['versions.json'])
    const cache = await readVersionCache(file)
    expect(cache?.entries.flash).toMatchObject({ served: STATED, at: new Date(NOW).toISOString() })
    expect(cache?.dates).toEqual({ [FAMILY]: FAMILY_DATES })
  })

  it('models.dev down: OpenRouter answers, and one notice gives the reason and says it is inferred', async () => {
    const file = join(dir(), 'versions.json')
    const res = await loadVersions(ctx(net({ [MODELS_DEV_URL]: { status: 503 } })), opts(file, { watch: { flash: WATCH, second: WATCH } }), true, NOW)
    expect(res.served.flash).toEqual({ base: FAMILY, version: '1214', date: '2026-12-14', source: 'OpenRouter', inferred: true })
    expect(res.served.second).toEqual(res.served.flash)
    // Two profiles hit the same failure: reported once.
    expect(res.notices).toEqual(['models.dev 不可用（HTTP 503），已改用 OpenRouter 的版本数据；当前版本按最新发布推断，未直接核实。'])
    const html = await loadVersions(ctx(net({ [MODELS_DEV_URL]: '<html>busy</html>' })), opts(join(dir(), 'v.json')), true, NOW)
    expect(html.notices).toEqual(['models.dev 不可用（返回内容不是合法的 JSON），已改用 OpenRouter 的版本数据；当前版本按最新发布推断，未直接核实。'])
    const offline = await loadVersions(ctx(net({ [MODELS_DEV_URL]: new Error('getaddrinfo ENOTFOUND models.dev') })), opts(join(dir(), 'v.json')), true, NOW)
    expect(offline.notices[0]).toContain('models.dev 不可用（getaddrinfo ENOTFOUND models.dev）')
    // A profile the source simply does not list is named, since the source itself is fine.
    const absent = await loadVersions(ctx(net()), opts(join(dir(), 'v.json'), { watch: { flash: { ...WATCH, modelsDev: 'deepseek/absent' } } }), true, NOW)
    expect(absent.notices).toEqual(['档案 flash：models.dev 没有 deepseek/absent 这一条，已改用 OpenRouter 的版本数据；当前版本按最新发布推断，未直接核实。'])
  })

  it('every source down: the cached answer is used with its date, and the cache file is left as it was', async () => {
    const d = dir()
    const file = join(d, 'versions.json')
    await loadVersions(ctx(net()), opts(file), true, NOW)
    const before = readFileSync(file, 'utf8')
    const res = await loadVersions(ctx(DOWN), opts(file), true, NOW + 3 * DAY)
    expect(res.served.flash).toEqual({ ...STATED, cachedAt: '2026-12-15' })
    expect(res.unverified).toEqual({})
    expect(res.notices).toEqual(['档案 flash 的版本这次没取到（models.dev：HTTP 503；OpenRouter：HTTP 500），沿用 2026-12-15 的缓存：当前为 1214（2026-12-14 发布，来源 models.dev）。'])
    expect(res.dates).toEqual({ [FAMILY]: FAMILY_DATES })
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(readdirSync(d)).toEqual(['versions.json'])
  })

  it('every source down and no cache: unverified, and nothing is cached', async () => {
    const d = dir()
    const file = join(d, 'versions.json')
    const res = await loadVersions(ctx(DOWN), opts(file), true, NOW)
    expect(res.served).toEqual({})
    expect(res.unverified).toEqual({ flash: 'models.dev：HTTP 503；OpenRouter：HTTP 500' })
    expect(res.notices).toEqual(['档案 flash 的版本未核实（models.dev：HTTP 503；OpenRouter：HTTP 500），也没有本地缓存；按原有的版本守卫处理。'])
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(d)).toEqual([])
  })

  it('only resolved answers are stored', async () => {
    const file = join(dir(), 'versions.json')
    const res = await loadVersions(ctx(net()), opts(file, { watch: { flash: WATCH, ghost: { family: 'unknown-model' } } }), true, NOW)
    expect(Object.keys(res.served)).toEqual(['flash'])
    expect(res.unverified).toEqual({ ghost: 'OpenRouter：没有 unknown-model 的发布记录' })
    expect(Object.keys((await readVersionCache(file))!.entries)).toEqual(['flash'])
  })

  it('a fresh cache answers without the network; an expired one or a changed watch is resolved again', async () => {
    const file = join(dir(), 'versions.json')
    await loadVersions(ctx(net()), opts(file), true, NOW)
    const fresh = ctx(net())
    const a = await loadVersions(fresh, opts(file), 'if-stale', NOW + DAY / 2)
    expect(fresh.fetch.calls).toEqual([])
    expect(a.fetched).toBe(false)
    expect(a.served.flash).toEqual(STATED)
    expect(a.notices).toEqual([])
    expect(a.info).toEqual(['上游版本：档案 flash 当前为 1214（2026-12-14 发布，来源 models.dev），取自 2026-12-15 的缓存。'])
    // maxAgeDays = 0 never expires.
    const never = ctx(net())
    await loadVersions(never, opts(file, { maxAgeDays: 0 }), 'if-stale', NOW + 400 * DAY)
    expect(never.fetch.calls).toEqual([])
    const expired = ctx(net())
    const b = await loadVersions(expired, opts(file), 'if-stale', NOW + 2 * DAY)
    expect(expired.fetch.calls).toHaveLength(2)
    expect(b.fetched).toBe(true)
    // Another watch for the same profile id does not reuse the old answer.
    const changed = ctx(net())
    const c = await loadVersions(changed, opts(file, { watch: { flash: { modelsDev: 'anthropic/claude-opus-5-5', family: 'claude-opus-5-5' } } }), 'if-stale', NOW + 2 * DAY)
    expect(changed.fetch.calls).toHaveLength(2)
    expect(c.served.flash).toMatchObject({ base: 'claude-opus-5-5', date: '2026-09-22' })
    // refresh = false reads the cache only.
    const offline = ctx(net())
    const e = await loadVersions(offline, opts(join(dir(), 'none.json')), false, NOW)
    expect(offline.fetch.calls).toEqual([])
    expect(e.unverified).toEqual({ flash: '没有本地缓存' })
    expect(e.notices[0]).toContain('/swarm-scores refresh')
  })

  it('a source no watched profile can use is not requested; one Hugging Face query per listing', async () => {
    const plain = ctx(net())
    const got = await fetchSources(plain, ['models.dev', 'openrouter'], [{ family: 'deepseek-v4.1-flash' }])
    expect(plain.fetch.calls).toEqual([OPENROUTER_MODELS_URL])
    expect(got.map(s => [s.id, s.ok])).toEqual([['models.dev', true], ['openrouter', true]])
    const url = huggingFaceUrl(HF_QUERY)
    expect(url).toBe('https://huggingface.co/api/models?author=deepseek-ai&search=DeepSeek-V4.1-Flash&sort=createdAt&direction=-1')
    const hf = ctx({ [url]: JSON.stringify(HUGGINGFACE) })
    const w: WatchSpec = { family: 'deepseek-v4.1-flash', huggingface: HF_QUERY }
    const res = await loadVersions(hf, { sources: ['huggingface'], watch: { a: w, b: w }, cacheFile: join(dir(), 'v.json'), maxAgeDays: 1 }, true, NOW)
    expect(hf.fetch.calls).toEqual([url])
    expect(res.served.a).toMatchObject({ version: '1214', source: 'Hugging Face', inferred: true })
    // The listing is down: that is the source failing, reported as such.
    const dead = await loadVersions(ctx({ [url]: { status: 502 } }), { sources: ['huggingface'], watch: { a: w }, cacheFile: join(dir(), 'v.json'), maxAgeDays: 1 }, true, NOW)
    expect(dead.unverified).toEqual({ a: 'Hugging Face：HTTP 502' })
  })
})

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const prof = (id: string, model: string) => normalizeProfiles([{ id, route: { provider: 'p', model } }], policy).profiles[0]!
const row = (model: string, scores: Record<string, number> = {}): BoardRow => ({ model, scores })

describe('board rows of a known served release', () => {
  const DATES: VersionDates = { [FAMILY]: FAMILY_DATES }
  const board = [row('deepseek-v4.1-flash'), row('deepseek-v4.1-flash-1017'), row('deepseek-v4.1-flash-1214'), row('other-model')]
  const old = [row('deepseek-v4.1-flash'), row('deepseek-v4.1-flash-1017'), row('other-model')]

  it('binds the row of the served release like an alias and names the source', () => {
    // Without version watch this profile name matches nothing.
    expect(matchProfiles([prof('flash', 'gateway-flash')], board, {}, 's', { segment: true }).matches.size).toBe(0)
    const r = matchProfiles([prof('flash', 'gateway-flash')], board, {}, 'epoch 2026-12-01', { segment: true, served: { flash: STATED }, versionDates: DATES })
    expect(r.matches.get('flash')?.model).toBe('deepseek-v4.1-flash-1214')
    expect(r.how.get('flash')).toBe('alias')
    expect(r.notices).toEqual(['epoch 2026-12-01：档案 flash 按 models.dev 确认当前为 1214（2026-12-14 发布），已对上榜上的 deepseek-v4.1-flash-1214。'])
    expect(r.warnings).toEqual(r.notices)
    const inferred = matchProfiles([prof('flash', 'gateway-flash')], board, {}, 'epoch 2026-12-01', { served: { flash: { ...STATED, source: 'OpenRouter', inferred: true } }, versionDates: DATES })
    expect(inferred.matches.get('flash')?.model).toBe('deepseek-v4.1-flash-1214')
    expect(inferred.notices).toEqual(['epoch 2026-12-01：档案 flash 当前为 1214（2026-12-14 发布，来源 OpenRouter，按最新发布推断，未直接核实），已对上榜上的 deepseek-v4.1-flash-1214。'])
    // A profile that is not watched is matched as before.
    const other = matchProfiles([prof('flash', 'gateway-flash'), prof('o', 'other-model')], board, {}, 's', { served: { flash: STATED }, versionDates: DATES })
    expect(other.matches.get('o')?.model).toBe('other-model')
    expect(other.how.get('o')).toBe('exact')
  })

  it('the unsuffixed row stands for the first release, found by its release date', () => {
    const first: ServedVersion = { base: FAMILY, date: '2026-09-10', source: 'models.dev', inferred: false }
    const r = matchProfiles([prof('flash', 'gw')], board, {}, 's', { served: { flash: first }, versionDates: DATES })
    expect(r.matches.get('flash')?.model).toBe('deepseek-v4.1-flash')
    // The board lists newer releases than the one reported as current: applied, with a caution.
    expect(r.notices.join('\n')).toContain('榜上还有更新的 deepseek-v4.1-flash-1214；版本数据可能滞后')
    const byDate: ServedVersion = { base: FAMILY, date: '2026-10-17', source: 'models.dev', inferred: false }
    expect(matchProfiles([prof('flash', 'gw')], board, {}, 's', { served: { flash: byDate }, versionDates: DATES }).matches.get('flash')?.model).toBe('deepseek-v4.1-flash-1017')
    // The unsuffixed row is not the 1214 release, with or without dates.
    expect(matchProfiles([prof('flash', 'gw')], [row('deepseek-v4.1-flash')], {}, 's', { served: { flash: STATED }, versionDates: DATES }).matches.size).toBe(0)
    expect(matchProfiles([prof('flash', 'gw')], [row('deepseek-v4.1-flash')], {}, 's', { served: { flash: STATED } }).matches.size).toBe(0)
  })

  it('no row of the served release: no row of that board is applied', () => {
    // Without version watch the profile takes the 1017 row by its own name.
    expect(matchProfiles([prof('flash', 'deepseek-v4.1-flash-1017')], old, {}, 's', {}).matches.get('flash')?.model).toBe('deepseek-v4.1-flash-1017')
    const r = matchProfiles([prof('flash', 'deepseek-v4.1-flash-1017')], old, {}, 'epoch 2026-12-01', { segment: true, served: { flash: STATED }, versionDates: DATES })
    expect(r.matches.size).toBe(0)
    expect(r.notices).toEqual(['epoch 2026-12-01：档案 flash 当前为 1214（2026-12-14 发布，来源 models.dev），榜上还没有 1214 的成绩，保持原值。'])
  })

  it('a user alias decides the row, but another release than the served one is applied only when pinned', () => {
    const aliases = { flash: ['deepseek-v4.1-flash-1017'] }
    const o = { served: { flash: STATED }, versionDates: DATES, configKey: 'leaderboards.epoch' }
    const blocked = matchProfiles([prof('flash', 'gw')], board, aliases, 's', o)
    expect(blocked.matches.size).toBe(0)
    expect(blocked.notices).toHaveLength(1)
    expect(blocked.notices[0]).toContain('别名 deepseek-v4.1-flash-1017 不是当前版本 1214（2026-12-14 发布，来源 models.dev），这次不套用')
    expect(blocked.notices[0]).toContain('leaderboards.epoch.pinned')
    const pinned = matchProfiles([prof('flash', 'gw')], board, aliases, 's', { ...o, pinned: ['flash'] })
    expect(pinned.matches.get('flash')?.model).toBe('deepseek-v4.1-flash-1017')
    expect(pinned.how.get('flash')).toBe('alias')
    expect(pinned.notices[0]).toContain('leaderboards.epoch.pinned 里，照常套用')
    // An alias that names the served release applies silently.
    const agree = matchProfiles([prof('flash', 'gw')], board, { flash: ['deepseek-v4.1-flash-1214'] }, 's', o)
    expect(agree.matches.get('flash')?.model).toBe('deepseek-v4.1-flash-1214')
    expect(agree.warnings).toEqual([])
  })

  it('versions are ordered by release date when it is known, so MMDD holds across a year boundary', () => {
    const rows = [row('m-1214'), row('m-0105')]
    const dates: VersionDates = { m: { '1214': '2026-12-14', '0105': '2027-01-05' } }
    const newer = matchProfiles([prof('x', 'gw')], rows, { x: ['m-0105'] }, 's', { versionDates: dates })
    expect(newer.matches.get('x')?.model).toBe('m-0105')
    expect(newer.warnings).toEqual([])
    const older = matchProfiles([prof('x', 'gw')], rows, { x: ['m-1214'] }, 's', { versionDates: dates, configKey: 'leaderboards.epoch' })
    expect(older.matches.size).toBe(0)
    expect(older.warnings.join('\n')).toContain('绑定 m-1214，榜上已有更新的 m-0105')
    // Without dates only the tokens can be compared, and they read this pair the wrong way round.
    expect(matchProfiles([prof('x', 'gw')], rows, { x: ['m-0105'] }, 's', {}).matches.size).toBe(0)
    expect(matchProfiles([prof('x', 'gw')], rows, { x: ['m-1214'] }, 's', {}).matches.get('x')?.model).toBe('m-1214')
    // Dates also order tokens of different length, which tokens alone cannot.
    const mixed = matchProfiles([prof('x', 'gw')], [row('m-1017'), row('m-20261214')], { x: ['m-1017'] }, 's', { versionDates: { m: { '1017': '2026-10-17' } } })
    expect(mixed.matches.size).toBe(0)
    expect(mixed.warnings.join('\n')).not.toContain('位数不同')
    expect(compareVersions({ version: '0105', date: '2027-01-05' }, { version: '1214', date: '2026-12-14' })).toBe(1)
    expect(compareVersions({ version: '0105' }, { version: '1214' })).toBe(-1)
    expect(compareVersions({ version: '1017' }, { version: '20261214' })).toBeUndefined()
    expect(compareVersions({ date: '2026-09-10' }, { version: '1214', date: '2026-12-14' })).toBe(-1)
    expect(tokenDate('20261214')).toBe('2026-12-14')
    expect(tokenDate('1214')).toBeUndefined()
    expect(tokenDate('20261341')).toBeUndefined()
  })

  it('calibrate writes the served release\'s scores, or none, and returns the notices', () => {
    const snap: BoardSnapshot = { source: 'epoch', release: 'e', fetchedAt: 't', urls: [], license: '', rows: [row('deepseek-v4.1-flash-1017', { B: 10 }), row('deepseek-v4.1-flash-1214', { B: 90 })], mapping: { B: { coding: 1 } } }
    const o = { fillPrice: false, thresholds: policy.tierThresholds, served: { flash: STATED }, versionDates: DATES }
    const p = [prof('flash', 'gw')]
    const report = calibrate(p, snap, {}, o)
    expect(report.applied.map(a => [a.profile, a.model, a.how])).toEqual([['flash', 'deepseek-v4.1-flash-1214', 'alias']])
    expect(p[0]!.strengths.coding).toBe(5)
    expect(report.versionNotices).toHaveLength(1)
    const q = [prof('flash', 'gw')]
    const none = calibrate(q, { ...snap, rows: [row('deepseek-v4.1-flash-1017', { B: 10 }), row('other-model', { B: 90 })] }, {}, o)
    expect(none.applied).toEqual([])
    expect(q[0]!.strengths.coding).toBeUndefined()
    expect(none.versionNotices[0]).toContain('保持原值')
    // Without version watch nothing is reported under that heading.
    expect(calibrate([prof('flash', 'gw')], snap, {}, { fillPrice: false, thresholds: policy.tierThresholds }).versionNotices).toEqual([])
  })
})

describe('config, settings and wiring', () => {
  type Cfg = import('../src/config.ts').Config
  const dir = () => mkdtempSync(join(tmpdir(), 'swarm-versions-host-'))
  const LOAD = { refreshLeaderboard: false, refreshPrices: false, refreshVersions: true } as const
  const MISSING = 'epoch 2026-12-01：档案 flash 当前为 1214（2026-12-14 发布，来源 models.dev），榜上还没有 1214 的成绩，保持原值。'

  /** An Epoch cache on disk, so calibration needs no archive: one MirrorCode score per listed model. */
  function epochCache(d: string, models: string[]): void {
    const snapshot: BoardSnapshot = { source: 'epoch', release: '2026-12-01', fetchedAt: '2026-12-01T00:00:00.000Z', urls: [], license: '', rows: models.map((m, i) => row(m, { MirrorCode: 10 + i * 30 })), mapping: EPOCH_MAPPING }
    writeFileSync(join(d, 'epoch.json'), JSON.stringify({ savedAt: '2026-12-01T00:00:00.000Z', snapshot }), 'utf8')
  }

  function swarmIn(d: string, fetch: FetchLike, versions: Record<string, unknown>) {
    const logged: string[] = []
    const ctx = { logger: { info: () => {}, warn: (m: string) => { logged.push(m) } }, get: () => undefined } as never
    const config = Config({
      catalogAutofill: false, ledger: { file: '' },
      profiles: [{ id: 'flash', route: { provider: 'p', model: 'deepseek-v4.1-flash-1017' } }],
      leaderboards: { epoch: { enabled: true, cacheFile: join(d, 'epoch.json') }, versions: { cacheFile: join(d, 'versions.json'), watch: { flash: WATCH }, ...versions } },
    } as never) as never
    return { swarm: new Swarm(ctx, config, fetch), logged }
  }

  it('defaults: off, models.dev then OpenRouter, a one-day cache under $DSH_HOME', () => {
    const c = Config({} as never) as unknown as Cfg
    expect(c.leaderboards.versions).toMatchObject({ enabled: false, sources: ['models.dev', 'openrouter'], watch: {}, cacheFile: '$DSH_HOME/.dsh-swarm/cache/versions.json', maxAgeDays: 1, timeoutMs: 15000 })
    const w = (Config({ leaderboards: { versions: { watch: { flash: { ...WATCH, huggingface: HF_QUERY } } } } } as never) as unknown as Cfg).leaderboards.versions.watch
    expect(w.flash).toMatchObject({ modelsDev: 'deepseek/deepseek-flash', family: 'deepseek-v4.1-flash', huggingface: HF_QUERY })
    expect(() => Config({ leaderboards: { versions: { sources: ['somewhere-else'] } } } as never)).toThrow()
  })

  it('the settings page edits the source list as a JSON array of the known sources', () => {
    const field = SETTING_FIELDS.find(f => f.path.join('.') === 'leaderboards.versions.sources')!
    expect(parseText(field, '["openrouter", "models.dev", "huggingface"]')).toEqual({ value: ['openrouter', 'models.dev', 'huggingface'] })
    expect(parseText(field, '["somewhere-else"]')).toBeUndefined()
    expect(parseText(field, '{"a": ["models.dev"]}')).toBeUndefined()
    expect(parseText(field, '[1]')).toBeUndefined()
    expect(parseText(field, '')).toBe('clear')
    // Alias tables still take an object of string arrays, not a list.
    const aliases = SETTING_FIELDS.find(f => f.path.join('.') === 'leaderboards.livebench.aliases')!
    expect(parseText(aliases, '["models.dev"]')).toBeUndefined()
    expect(parseText(aliases, '{"a": ["x"]}')).toEqual({ value: { a: ['x'] } })
  })

  it('swarm: off by default, nothing is requested and matching is as before', async () => {
    const d = dir()
    epochCache(d, ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017', 'other-model'])
    const fetch = fakeFetch(net())
    const { swarm, logged } = swarmIn(d, fetch, {})
    const warnings = await swarm.loadProfiles(LOAD)
    expect(fetch.calls).toEqual([])
    expect(warnings.some(w => w.startsWith('Epoch 2026-12-01：flash ← deepseek-v4.1-flash-1017'))).toBe(true)
    expect(swarm.profiles[0]!.provenance['strengths.coding']).toBe('leaderboard')
    expect(swarm.versionNotices).toEqual([])
    expect(logged.filter(m => m.includes('档案 flash'))).toEqual([])
    swarm.dispose()
  })

  it('swarm: the board lacks the served release, so nothing is applied; the notice reaches warnings, the log and the panel', async () => {
    const d = dir()
    epochCache(d, ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017', 'other-model'])
    const fetch = fakeFetch(net())
    const { swarm, logged } = swarmIn(d, fetch, { enabled: true })
    const warnings = await swarm.loadProfiles(LOAD)
    expect([...fetch.calls].sort()).toEqual([MODELS_DEV_URL, OPENROUTER_MODELS_URL].sort())
    expect(warnings).toContain(MISSING)
    expect(warnings.some(w => w.startsWith('Epoch 2026-12-01：flash ←'))).toBe(false)
    expect(swarm.profiles[0]!.provenance['strengths.coding']).not.toBe('leaderboard')
    expect(logged.filter(m => m.includes('档案 flash'))).toEqual(['dsh-swarm: ' + MISSING])
    expect(swarm.versionNotices.map(n => [n.outcome, n.text])).toEqual([['version', MISSING]])
    expect(swarm.status('root-x').warnings.map(w => [w.outcome, w.text])).toEqual([['version', MISSING]])
    // A reload with the same outcome keeps the same panel rows (nothing new to publish) and uses the fresh cache.
    const rows = swarm.versionNotices
    await swarm.loadProfiles({ ...LOAD, refreshVersions: 'if-stale' })
    expect(fetch.calls).toHaveLength(2)
    expect(swarm.versionNotices).toBe(rows)
    swarm.dispose()
  })

  it('swarm: the board has the served release, so its row is applied instead of the one the profile name matches', async () => {
    const d = dir()
    epochCache(d, ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214', 'other-model'])
    const { swarm } = swarmIn(d, fakeFetch(net()), { enabled: true })
    const warnings = await swarm.loadProfiles(LOAD)
    expect(warnings).toContain('epoch 2026-12-01：档案 flash 按 models.dev 确认当前为 1214（2026-12-14 发布），已对上榜上的 deepseek-v4.1-flash-1214。')
    expect(warnings.some(w => w.startsWith('Epoch 2026-12-01：flash ← deepseek-v4.1-flash-1214'))).toBe(true)
    expect(swarm.profiles[0]!.provenance['strengths.coding']).toBe('leaderboard')
    swarm.dispose()
  })

  it('swarm: a fallback is announced once; with every source down the profile is unverified and not blocked', async () => {
    const d = dir()
    epochCache(d, ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash-1214', 'other-model'])
    const fallback = swarmIn(d, fakeFetch(net({ [MODELS_DEV_URL]: { status: 503 } })), { enabled: true })
    const w1 = await fallback.swarm.loadProfiles(LOAD)
    const notice = 'models.dev 不可用（HTTP 503），已改用 OpenRouter 的版本数据；当前版本按最新发布推断，未直接核实。'
    expect(w1.filter(w => w === notice)).toHaveLength(1)
    expect(fallback.logged.filter(m => m === 'dsh-swarm: ' + notice)).toHaveLength(1)
    expect(fallback.swarm.versionNotices.map(n => n.text)).toContain(notice)
    expect(w1.some(w => w.includes('按最新发布推断，未直接核实），已对上榜上的 deepseek-v4.1-flash-1214'))).toBe(true)
    fallback.swarm.dispose()
    const d2 = dir()
    epochCache(d2, ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017', 'other-model'])
    const dead = swarmIn(d2, fakeFetch(DOWN), { enabled: true })
    const w2 = await dead.swarm.loadProfiles(LOAD)
    expect(w2).toContain('档案 flash 的版本未核实（models.dev：HTTP 503；OpenRouter：HTTP 500），也没有本地缓存；按原有的版本守卫处理。')
    // Unverified does not block: the ordinary matching applies the row the profile name states.
    expect(w2.some(w => w.startsWith('Epoch 2026-12-01：flash ← deepseek-v4.1-flash-1017'))).toBe(true)
    expect(existsSync(join(d2, 'versions.json'))).toBe(false)
    dead.swarm.dispose()
  })

  it('the panel and /swarm-status list version notices apart from the guard reminders', () => {
    const text = 'models.dev 不可用（HTTP 503），已改用 OpenRouter 的版本数据；当前版本按最新发布推断，未直接核实。'
    const status: SwarmStatus = { ...SAMPLE, warnings: [...SAMPLE.warnings, { at: '2026-12-15T08:00:00.000Z', outcome: 'version', text }] }
    const out = formatStatus(status, { now: 1_000_000 })
    expect(out).toContain('上游版本提醒：\n- 2026-12-15T08:00:00.000Z ' + text)
    expect(out.slice(out.indexOf('原生守卫提醒：'), out.indexOf('上游版本提醒：'))).not.toContain('HTTP 503')
    expect(formatStatus(SAMPLE, { now: 1_000_000 })).not.toContain('上游版本提醒')
    const view = panelView(status, 1_000_000, 'zh')
    expect(view.warnings).toHaveLength(1)
    expect(view.warnings[0]).toContain('native-warned')
    expect(view.versions).toEqual([text])
    expect(panelView(SAMPLE, 1_000_000, 'zh').versions).toEqual([])
    // Version notices alone make the panel non-empty.
    expect(panelView({ ...SAMPLE, runs: [], ledger: [], warnings: [{ at: '2026-12-15T08:00:00.000Z', outcome: 'version', text }] }, 1_000_000, 'zh').empty).toBe(false)
  })
})
