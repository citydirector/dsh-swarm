/**
 * OpenCompass 司南 board: the official leaderboard JSON, per-model rows (language sub-scores and the overall
 * score), the adapter over a fake fetch (plain and gzip bodies), calibration order against earlier boards, the
 * date-version guard, the cache and the wiring in the swarm.
 * tests/fixtures/opencompass/data-lm-ability_official-excerpt.json holds 14 of the 27 models of
 * https://cdn.opencompass.org.cn/assets/lm/data-lm-ability_official.json (fetched 2026-12-15), with the fields the
 * adapter reads, unchanged. Cases the file has no example of are built in the test. No network.
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { OC_EXPRESSION, OC_LANGUAGE, OC_LICENSE, OC_MAPPING, OC_MAX_BYTES, OC_OVERALL, OC_URL, decodeBody, openCompassAdapter, parseOcScore, rowsFromOpenCompass } from '../src/leaderboard/opencompass.ts'
import { ADAPTERS, calibrate, calibrateInOrder, LEADERBOARD_ORDER, loadSnapshot, matchProfiles, versionBase } from '../src/leaderboard/calibrate.ts'
import { EPOCH_MAPPING } from '../src/leaderboard/epoch.ts'
import { LM_MAPPING } from '../src/leaderboard/lechmazur.ts'
import type { BoardRow, BoardSnapshot, FetchLike } from '../src/leaderboard/types.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const opts = { fillPrice: false, thresholds: policy.tierThresholds }

const FILE = readFileSync(join(import.meta.dirname, 'fixtures', 'opencompass', 'data-lm-ability_official-excerpt.json'), 'utf8')

type ModelSpec = { model: string; lu?: unknown; le?: unknown; avg?: unknown }
/** A file in the board's structure: modelBase plus the three tables the adapter reads, one table row per model. */
function file(models: Record<string, ModelSpec>, extra: Record<string, unknown> = {}): string {
  const entries = Object.entries(models)
  return JSON.stringify({
    modelBase: Object.fromEntries(entries.map(([key, m]) => [key, { model: m.model, model_link: `https://models.example/${key}` }])),
    OverallTable: entries.map(([key, m]) => ({ key, Average: m.avg })),
    AbstractionTable: entries.map(([key, m]) => ({ key, LanguageUnderstanding: m.lu })),
    InteractionTable: entries.map(([key, m]) => ({ key, LanguageExpressionAndPragmatics: m.le })),
    globalData: { commonTableMeta: { tableDesc: { 'zh-CN': '2026-12-01 更新 · 司南官方评测榜单V3.0' } } },
    ...extra,
  })
}

type FakeFetch = FetchLike & { calls: string[] }
function fakeFetch(map: Record<string, string>): FakeFetch {
  const calls: string[] = []
  const f = (async (url: string) => {
    calls.push(url)
    const body = map[url]
    return { ok: body !== undefined, status: body !== undefined ? 200 : 404, text: async () => body ?? '' }
  }) as FakeFetch
  f.calls = calls
  return f
}
/** A server that answers with bytes the way fetch hands them over; text() would be garbled, as for a body fetch did not decode. */
function binaryFetch(url: string, bytes: Uint8Array): FakeFetch {
  const calls: string[] = []
  const f = (async (u: string) => {
    calls.push(u)
    return { ok: u === url, status: u === url ? 200 : 404, text: async () => '\u001f\ufffd\b garbled', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }
  }) as FakeFetch
  f.calls = calls
  return f
}

const row = (model: string, scores: Record<string, number> = {}): BoardRow => ({ model, scores })
const prof = (id: string, model: string) => normalizeProfiles([{ id, route: { provider: 'p', model } }], policy).profiles[0]!
const snapshotOf = (rows: BoardRow[]): BoardSnapshot => ({ source: 'opencompass', release: '2026-11-20', fetchedAt: 't', urls: [], license: OC_LICENSE, rows, mapping: OC_MAPPING })
const triple = (rows: BoardRow[]) => Object.fromEntries(rows.map(r => [r.model, [r.scores[OC_LANGUAGE], r.scores[OC_EXPRESSION], r.scores[OC_OVERALL]]]))

describe('cell values', () => {
  it('reads a number within 0–100 as a score, 0 and 100 included, and nothing else', () => {
    expect([60, 77.78, 0, 100, 0.01, '70', ' 66.67 '].map(parseOcScore)).toEqual([60, 77.78, 0, 100, 0.01, 70, 66.67])
    // No result is not a score of 0.
    expect([null, undefined, '', '—', 'n/a', 'abc', '1e2', '-5', {}, [], true].map(parseOcScore)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined])
    expect([100.01, 101, -0.01, -1, 1e9, Number.NaN, Number.POSITIVE_INFINITY, '101'].map(parseOcScore)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined])
  })

  it('inflates a gzip body and leaves any other body as UTF-8 text', () => {
    const json = JSON.stringify({ 模型: 'Claude Opus 5.5', n: 1 })
    expect(decodeBody(gzipSync(Buffer.from(json, 'utf8')))).toBe(json)
    expect(decodeBody(new TextEncoder().encode(json))).toBe(json)
    expect(decodeBody(new Uint8Array([0x1f]))).toBe('\u001f')
    expect(decodeBody(new Uint8Array())).toBe('')
    // A body that claims to be gzip but is not, or inflates past the bound, is an error, not text.
    expect(() => decodeBody(new Uint8Array([0x1f, 0x8b, 0, 1, 2, 3]))).toThrow()
    expect(() => decodeBody(gzipSync(Buffer.alloc(OC_MAX_BYTES + 1024, 0x20)))).toThrow()
  })
})

describe('rows from the file', () => {
  it('one row per model, the reasoning setting dropped, the three scores as published', () => {
    const { rows, skipped, release } = rowsFromOpenCompass(FILE)
    expect(triple(rows)).toEqual({
      'Claude Opus 5.5': [60, 77.78, 78.25],
      'Claude Sonnet 5.5': [70, 75, 75.56],
      'GPT-6.2 Astra': [70, 88.89, 76.01],
      'GPT-6 Astra': [80, 66.67, 74.3],
      'DeepSeek-V4.1-Flash-1017': [80, 77.78, 70.4],
      'DeepSeek-V4-Pro-0813': [70, 77.78, 66.38],
      'Kimi K3.1 Pro': [70, 77.78, 78.47],
      'Qwen4-Max': [70, 88.89, 71.82],
      'Hy4': [60, 88.89, 70.65],
      'Hy4 preview': [60, 77.78, 68.63],
      'MiniMax-M3': [50, 66.67, 60.4],
      'Ling-3.1-flash': [60, 66.67, 63.17],
      'Gemini 4 Argon': [70, 100, 72.52],
      'Step 5 Preview': [80, 75, 64.72],
    })
    expect(rows).toHaveLength(14)
    expect(skipped).toEqual([])
    expect(release).toBe('2026-11-20')
    expect(rows.some(r => /[()]/.test(r.model))).toBe(false)
    expect(rows.find(r => r.model === 'Claude Opus 5.5')?.source).toBe('https://www.anthropic.com/claude-opus-5-5')
    // The categories the rows carry are the ones the mapping and the config name.
    expect([OC_LANGUAGE, OC_EXPRESSION, OC_OVERALL]).toEqual(['Language Understanding', 'Language Expression and Pragmatics', 'Overall'])
    expect(Object.keys(rows[0]!.scores).sort()).toEqual([OC_EXPRESSION, OC_LANGUAGE, OC_OVERALL].sort())
  })

  it('keeps dated releases apart under names the version guard reads', () => {
    const { rows } = rowsFromOpenCompass(FILE)
    expect(rows.filter(r => /^DeepSeek/.test(r.model)).map(r => versionBase(r.model))).toEqual([
      { base: 'deepseek-v4.1-flash', version: '1017' },
      { base: 'deepseek-v4-pro', version: '0813' },
    ])
    // The setting is dropped but a version token before it stays part of the name.
    const one = rowsFromOpenCompass(file({ a: { model: 'DeepSeek-V4.1-Flash-1017 (max)', lu: 80 }, b: { model: 'DeepSeek-V4.1-Flash-1214 (high)', lu: 70 } })).rows
    expect(one.map(r => r.model)).toEqual(['DeepSeek-V4.1-Flash-1017', 'DeepSeek-V4.1-Flash-1214'])
  })

  it('a missing score is no score and never 0, while 0 and the bounds are scores', () => {
    const { rows, skipped } = rowsFromOpenCompass(file({
      a: { model: 'A (max)', lu: 60, le: 80, avg: 70 },
      b: { model: 'B', lu: null, le: 90, avg: 50 },
      c: { model: 'C (high)', lu: '—', le: 'n/a' },
      d: { model: 'D', lu: 101, le: -1, avg: 100 },
      e: { model: 'E', lu: 0, le: 0 },
    }, { AbstractionTable: [{ key: 'a', LanguageUnderstanding: 60 }, { key: 'b', LanguageUnderstanding: null }, { key: 'c', LanguageUnderstanding: '—' }, { key: 'd', LanguageUnderstanding: 101 }, { key: 'e', LanguageUnderstanding: 0 }, { key: 'ghost', LanguageUnderstanding: 55 }] }))
    expect(triple(rows)).toEqual({ A: [60, 80, 70], B: [undefined, 90, 50], D: [undefined, undefined, 100], E: [0, 0, undefined] })
    // B has no language-understanding score at all: the key is absent, not 0.
    expect('Language Understanding' in rows.find(r => r.model === 'B')!.scores).toBe(false)
    expect(rows.some(r => ['C', 'ghost'].includes(r.model))).toBe(false)
    expect(skipped).toHaveLength(2)
    expect(skipped.join('\n')).toMatch(/ghost: no modelBase entry[\s\S]*C: no score in any of/)
  })

  it('two keys with one name keep the higher value of each category, in either order', () => {
    const hi = { model: 'X (high)', lu: 80, le: 70, avg: 40 }
    const max = { model: 'X (max)', lu: 60, le: 90, avg: 50 }
    for (const models of [{ a: max, b: hi }, { b: hi, a: max }]) {
      expect(triple(rowsFromOpenCompass(file(models)).rows)).toEqual({ X: [80, 90, 50] })
    }
    // Different names stay different rows.
    expect(rowsFromOpenCompass(file({ a: { model: 'Y (max)', lu: 60 }, b: { model: 'Y Pro (max)', lu: 90 } })).rows.map(r => r.model)).toEqual(['Y', 'Y Pro'])
  })

  it('reads a file without one of the tables, and takes the release from either description', () => {
    const noInteraction = JSON.parse(file({ a: { model: 'A', lu: 60, le: 80, avg: 70 } })) as Record<string, unknown>
    delete noInteraction.InteractionTable
    expect(triple(rowsFromOpenCompass(JSON.stringify(noInteraction)).rows)).toEqual({ A: [60, undefined, 70] })
    const en = JSON.parse(file({ a: { model: 'A', lu: 60 } })) as { globalData: { commonTableMeta: { tableDesc: Record<string, string> } } }
    en.globalData.commonTableMeta.tableDesc = { 'en-US': 'Updated 2026-12-10 · Leaderboard' }
    expect(rowsFromOpenCompass(JSON.stringify(en)).release).toBe('2026-12-10')
    expect(rowsFromOpenCompass(JSON.stringify({ ...en, globalData: {} })).release).toBeUndefined()
  })

  it('throws when the file no longer matches', () => {
    expect(() => rowsFromOpenCompass('<html>moved</html>')).toThrow(/not JSON/)
    expect(() => rowsFromOpenCompass('[]')).toThrow(/no modelBase object/)
    expect(() => rowsFromOpenCompass(JSON.stringify({ modelBase: {} }))).toThrow(/none of the expected tables/)
    expect(() => rowsFromOpenCompass(file({ a: { model: 'A', lu: null, le: '—', avg: 120 } }))).toThrow(/no model with a score among 1/)
    expect(() => rowsFromOpenCompass(file({}))).toThrow(/no model with a score among 0/)
  })
})

describe('openCompassAdapter', () => {
  it('is registered and reads the file through fetch', async () => {
    expect(ADAPTERS.opencompass).toBe(openCompassAdapter)
    expect(openCompassAdapter).toMatchObject({ id: 'opencompass', implemented: true, license: OC_LICENSE })
    const fetch = fakeFetch({ [OC_URL]: FILE })
    const snap = await openCompassAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, {})
    expect(fetch.calls).toEqual([OC_URL])
    expect(snap).toMatchObject({ source: 'opencompass', release: '2026-11-20', urls: [OC_URL], license: OC_LICENSE, mapping: OC_MAPPING })
    expect(snap.license).toContain('not stated')
    expect(snap.rows).toHaveLength(14)
    expect(snap.skipped).toBeUndefined()
    expect(OC_MAPPING).toEqual({ 'Language Understanding': { chinese: 1 }, 'Language Expression and Pragmatics': { chinese: 1 } })
    const custom = await openCompassAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { Overall: { chinese: 1 } } })
    expect(custom.mapping).toEqual({ Overall: { chinese: 1 } })
    // A malformed mapping falls back to the default rather than failing.
    expect((await openCompassAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { x: { y: 'a' } } })).mapping).toBe(OC_MAPPING)
    // Models left out are listed in the snapshot.
    const partial = await openCompassAdapter.fetchSnapshot({ fetch: fakeFetch({ [OC_URL]: file({ a: { model: 'A', lu: 60 }, b: { model: 'B' } }) }), timeoutMs: 1000 }, {})
    expect(partial.rows.map(r => r.model)).toEqual(['A'])
    expect(partial.skipped).toHaveLength(1)
  })

  it('inflates a gzip body that fetch did not decode, and reads a plain one from the bytes too', async () => {
    const gz = binaryFetch(OC_URL, gzipSync(Buffer.from(FILE, 'utf8')))
    expect((await openCompassAdapter.fetchSnapshot({ fetch: gz, timeoutMs: 1000 }, {})).rows).toHaveLength(14)
    const plain = binaryFetch(OC_URL, new TextEncoder().encode(FILE))
    expect((await openCompassAdapter.fetchSnapshot({ fetch: plain, timeoutMs: 1000 }, {})).rows).toHaveLength(14)
    // Bytes that are neither JSON nor gzip fail; they are not cached as an empty board.
    await expect(openCompassAdapter.fetchSnapshot({ fetch: binaryFetch(OC_URL, new Uint8Array([1, 2, 3])), timeoutMs: 1000 }, {})).rejects.toThrow(/not JSON/)
  })

  it('rejects a non-200 response, a file that changed, and a request that runs past its time limit', async () => {
    await expect(openCompassAdapter.fetchSnapshot({ fetch: fakeFetch({}), timeoutMs: 1000 }, {})).rejects.toThrow(/data-lm-ability_official\.json → 404/)
    await expect(openCompassAdapter.fetchSnapshot({ fetch: fakeFetch({ [OC_URL]: '<html></html>' }), timeoutMs: 1000 }, {})).rejects.toThrow(/not JSON/)
    await expect(openCompassAdapter.fetchSnapshot({ fetch: fakeFetch({ [OC_URL]: '{}' }), timeoutMs: 1000 }, {})).rejects.toThrow(/no modelBase/)
    const hang: FetchLike = (_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(init!.signal!.reason)) })
    await expect(openCompassAdapter.fetchSnapshot({ fetch: hang, timeoutMs: 30 }, {})).rejects.toThrow()
    await expect(openCompassAdapter.fetchSnapshot({ fetch: fakeFetch({ [OC_URL]: FILE }), timeoutMs: 30 }, {})).resolves.toMatchObject({ source: 'opencompass' })
  })

  it('fails when no row has a category the mapping names, instead of calibrating nothing', async () => {
    const renamed = FILE.replaceAll('LanguageUnderstanding', 'LangU').replaceAll('LanguageExpressionAndPragmatics', 'LangE')
    // The language dimensions are gone: the built-in mapping would calibrate nothing, so the refresh fails (cache stays).
    await expect(openCompassAdapter.fetchSnapshot({ fetch: fakeFetch({ [OC_URL]: renamed }), timeoutMs: 1000 }, {})).rejects.toThrow(/none of the mapped categories \(Language Understanding, Language Expression and Pragmatics\)/)
    // A mapping on a category that is still there works, and so does the same file with the language dimensions.
    const overall = await openCompassAdapter.fetchSnapshot({ fetch: fakeFetch({ [OC_URL]: renamed }), timeoutMs: 1000 }, { mapping: { Overall: { chinese: 1 } } })
    expect(overall.rows).toHaveLength(14)
    await expect(openCompassAdapter.fetchSnapshot({ fetch: fakeFetch({ [OC_URL]: FILE }), timeoutMs: 1000 }, { mapping: { Nonexistent: { chinese: 1 } } })).rejects.toThrow(/none of the mapped categories \(Nonexistent\)/)
  })
})

describe('calibration from OpenCompass', () => {
  const models = ['claude-opus-5.5', 'gemini-4-argon', 'minimax-m3', 'kimi-k3.1-pro', 'gpt-6.2-astra']

  it('scales each language sub-score to 0–5 by percentile rank, averages them and writes chinese only', () => {
    const snap = snapshotOf(rowsFromOpenCompass(FILE).rows)
    const { profiles } = normalizeProfiles(models.map((model, i) => ({ id: `p${i}`, route: { provider: 'p', model } })), policy)
    const report = calibrate(profiles, snap, {}, opts)
    // 14 rows. Understanding: 60 → 1.0, 70 → 2.9, 50 → 0; expression: 77.78 → 2.7, 100 → 5, 66.67 → 0.4, 88.89 → 4.2. Each is the mean of the two.
    expect(profiles.map(p => p.strengths.chinese)).toEqual([1.9, 4, 0.2, 2.8, 3.6])
    expect(profiles.every(p => p.provenance['strengths.chinese'] === 'leaderboard')).toBe(true)
    // The overall score is in the rows but not in the mapping: no other key is written.
    expect(profiles.flatMap(p => Object.keys(p.strengths).filter(k => k !== 'chinese' && p.provenance[`strengths.${k}`] === 'leaderboard'))).toEqual([])
    expect(report.applied.map(a => [a.model, a.keys])).toEqual([['Claude Opus 5.5', ['chinese']], ['Gemini 4 Argon', ['chinese']], ['MiniMax-M3', ['chinese']], ['Kimi K3.1 Pro', ['chinese']], ['GPT-6.2 Astra', ['chinese']]])
  })

  it('a mapping on the overall score uses it instead, and a model with one sub-score uses that one', () => {
    const { rows } = rowsFromOpenCompass(FILE)
    const { profiles } = normalizeProfiles(models.map((model, i) => ({ id: `p${i}`, route: { provider: 'p', model } })), policy)
    calibrate(profiles, { ...snapshotOf(rows), mapping: { [OC_OVERALL]: { chinese: 1 } } }, {}, opts)
    expect(profiles.map(p => p.strengths.chinese)).toEqual([4.6, 3.1, 0, 5, 4.2])
    // Without the understanding score the expression score alone decides (4.2), not half of it.
    const partial = rows.map(r => r.model === 'GPT-6.2 Astra' ? { ...r, scores: { [OC_EXPRESSION]: r.scores[OC_EXPRESSION]! } } : r)
    const p2 = normalizeProfiles([{ id: 'g', route: { provider: 'p', model: 'gpt-6.2-astra' } }], policy).profiles
    calibrate(p2, snapshotOf(partial), {}, opts)
    expect(p2[0]!.strengths.chinese).toBe(4.2)
  })

  it('calibrates last, so chinese comes from OpenCompass and the rest stays with the earlier boards', () => {
    expect(LEADERBOARD_ORDER.at(-1)).toBe('opencompass')
    expect(LEADERBOARD_ORDER.indexOf('opencompass')).toBeGreaterThan(LEADERBOARD_ORDER.indexOf('lechmazur'))
    const make = () => normalizeProfiles([
      { id: 'm', route: { provider: 'p', model: 'gemini-4-argon' } },
      { id: 'u', route: { provider: 'p', model: 'gemini-4-argon' }, strengths: { chinese: 1 } },
    ], policy).profiles
    // gemini-4-argon is bottom on the earlier board's chinese (0) and writing (0), and 4.0 on OpenCompass.
    const early: BoardSnapshot = { source: 'epoch', release: 'e', fetchedAt: 't', urls: [], license: '', rows: [row('gemini-4-argon', { C: 10, W: 10 }), row('other-model', { C: 90, W: 90 })], mapping: { C: { chinese: 1 }, W: { writing: 1 } } }
    const writing: BoardSnapshot = { source: 'lechmazur', release: 'l', fetchedAt: 't', urls: [], license: '', rows: [row('gemini-4-argon', { 'Creative Writing': 5 }), row('other-model', { 'Creative Writing': 1 })], mapping: LM_MAPPING }
    const oc = snapshotOf(rowsFromOpenCompass(FILE).rows)
    const profiles = make()
    const out = calibrateInOrder(profiles, [{ id: 'opencompass', snapshot: oc, aliases: {}, opts }, { id: 'lechmazur', snapshot: writing, aliases: {}, opts }, { id: 'epoch', snapshot: early, aliases: {}, opts }])
    expect(out.map(o => o.source.id)).toEqual(['epoch', 'lechmazur', 'opencompass'])
    expect([profiles[0]!.strengths.chinese, profiles[0]!.strengths.writing]).toEqual([4, 5])
    // A user-written value is never overwritten, by any board.
    expect([profiles[1]!.strengths.chinese, profiles[1]!.strengths.writing]).toEqual([1, 5])
    expect(profiles[1]!.provenance['strengths.chinese']).toBe('user')
    // Without OpenCompass the earlier board's chinese stays.
    const solo = make()
    calibrateInOrder(solo, [{ id: 'epoch', snapshot: early, aliases: {}, opts }])
    expect(solo[0]!.strengths.chinese).toBe(0)
    // A model OpenCompass does not list keeps the earlier board's chinese.
    const other = normalizeProfiles([{ id: 'o', route: { provider: 'p', model: 'other-model' } }], policy).profiles
    calibrateInOrder(other, [{ id: 'opencompass', snapshot: oc, aliases: {}, opts }, { id: 'epoch', snapshot: early, aliases: {}, opts }])
    expect(other[0]!.strengths.chinese).toBe(5)
  })

  it('applies the date-version guard, pinned and version watch to its rows', () => {
    const rows = rowsFromOpenCompass(FILE).rows
    // The board lists DeepSeek-V4.1-Flash-1017 only: an undated name takes neither it nor anything else.
    for (const segment of [true, false]) {
      const r = matchProfiles([prof('flash', 'deepseek-v4.1-flash')], rows, {}, 's', { segment })
      expect(r.matches.size).toBe(0)
      expect(r.warnings[0]).toContain(segment ? 'DeepSeek-V4.1-Flash-1017' : '没有完全同名')
    }
    expect(matchProfiles([prof('pro', 'deepseek-v4-pro')], rows, {}, 's', { segment: true }).matches.size).toBe(0)
    // A name or alias that states the version takes exactly that row.
    expect(matchProfiles([prof('flash', 'deepseek-v4.1-flash-1017')], rows, {}, 's', {}).matches.get('flash')?.model).toBe('DeepSeek-V4.1-Flash-1017')
    expect(matchProfiles([prof('pro', 'deepseek-v4-pro-0813')], rows, {}, 's', {}).matches.get('pro')?.model).toBe('DeepSeek-V4-Pro-0813')
    // Undated names take their own row only: Hy4 is not Hy4 preview, and a dotted name matches a hyphenated profile.
    expect(matchProfiles([prof('h', 'hy4')], rows, {}, 's', { segment: true }).matches.get('h')?.model).toBe('Hy4')
    expect(matchProfiles([prof('o', 'claude-opus-5-5')], rows, {}, 's', { segment: true }).matches.get('o')?.model).toBe('Claude Opus 5.5')
    expect(matchProfiles([prof('s', 'claude-sonnet-5-5')], rows, {}, 's', { segment: true }).matches.get('s')?.model).toBe('Claude Sonnet 5.5')
    const later = [...rows, row('DeepSeek-V4.1-Flash-1214', { [OC_LANGUAGE]: 80 })]
    expect(matchProfiles([prof('flash', 'deepseek-v4.1-flash-1017')], later, {}, 's', {}).matches.size).toBe(0)
    const blocked = calibrate([prof('flash', 'gw-flash')], snapshotOf(later), { flash: ['DeepSeek-V4.1-Flash-1017'] }, opts)
    expect(blocked.applied).toEqual([])
    expect(blocked.warnings.join('\n')).toMatch(/绑定 DeepSeek-V4\.1-Flash-1017，榜上已有更新的 DeepSeek-V4\.1-Flash-1214[\s\S]*leaderboards\.opencompass\.pinned/)
    const kept = calibrate([prof('flash', 'gw-flash')], snapshotOf(later), { flash: ['DeepSeek-V4.1-Flash-1017'] }, { ...opts, pinned: ['flash'] })
    expect(kept.applied.map(a => a.model)).toEqual(['DeepSeek-V4.1-Flash-1017'])
    // Version watch binds the profile to the row of the release served now.
    const served = { flash: { base: 'deepseek-v4-1-flash', version: '1214', date: '2026-12-14', source: 'models.dev', inferred: false } }
    const watched = calibrate([prof('flash', 'gw-flash')], snapshotOf(later), {}, { ...opts, served })
    expect(watched.applied.map(a => a.model)).toEqual(['DeepSeek-V4.1-Flash-1214'])
    const missing = calibrate([prof('flash', 'gw-flash')], snapshotOf(rows), {}, { ...opts, served })
    expect(missing.applied).toEqual([])
    expect(missing.versionNotices.join('\n')).toContain('榜上还没有 1214 的成绩')
  })
})

describe('cache', () => {
  it('writes the cache only after a usable file, atomically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-oc-cache-'))
    const cacheFile = join(dir, 'opencompass.json')
    const down = await loadSnapshot(openCompassAdapter, { fetch: fakeFetch({}), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(down.snapshot).toBeUndefined()
    expect(down.warnings.join('\n')).toMatch(/OpenCompass 拉取失败（GET .*official\.json → 404），改用本地缓存。/)
    // A file that loads but is not the board, has no scores, or lost the language dimensions is a failure too.
    const bad = ['<html>moved</html>', '{"modelBase":{}}', file({ a: { model: 'A', avg: '—' } }), FILE.replaceAll('LanguageUnderstanding', 'LangU').replaceAll('LanguageExpressionAndPragmatics', 'LangE')]
    for (const body of bad) {
      const changed = await loadSnapshot(openCompassAdapter, { fetch: fakeFetch({ [OC_URL]: body }), timeoutMs: 1000 }, {}, cacheFile, true)
      expect(changed.snapshot).toBeUndefined()
      expect(changed.refreshFailed).toBe(true)
    }
    // A request that never answers is a failure inside its time limit.
    const hang: FetchLike = (_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(init!.signal!.reason)) })
    expect((await loadSnapshot(openCompassAdapter, { fetch: hang, timeoutMs: 30 }, {}, cacheFile, true)).refreshFailed).toBe(true)
    expect(readdirSync(dir)).toEqual([])
    const ok = await loadSnapshot(openCompassAdapter, { fetch: fakeFetch({ [OC_URL]: FILE }), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(ok).toMatchObject({ fromCache: false })
    expect(readdirSync(dir)).toEqual(['opencompass.json'])
    const saved = readFileSync(cacheFile, 'utf8')
    expect(JSON.parse(saved).snapshot).toMatchObject({ source: 'opencompass', release: '2026-11-20' })
    // A later failure keeps the old cache byte for byte and serves it.
    const again = await loadSnapshot(openCompassAdapter, { fetch: fakeFetch({ [OC_URL]: '<html></html>' }), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(again).toMatchObject({ fromCache: true, refreshFailed: true })
    expect(again.snapshot?.rows).toHaveLength(14)
    expect(readFileSync(cacheFile, 'utf8')).toBe(saved)
    expect(readdirSync(dir)).toEqual(['opencompass.json'])
  })
})

describe('config and wiring', () => {
  const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
  // The earlier board fills chinese too (through a configured mapping), so the order decides which one wins.
  const epochCache = (dir: string): void => {
    const snapshot: BoardSnapshot = { source: 'epoch', release: '2026-12-01', fetchedAt: '2026-12-01T00:00:00.000Z', urls: [], license: '', rows: [row('claude-opus-5.5', { 'ARC-AGI-2': 10, 'MirrorCode': 10 }), row('other-model', { 'ARC-AGI-2': 90, 'MirrorCode': 90 })], mapping: EPOCH_MAPPING }
    writeFileSync(join(dir, 'epoch.json'), JSON.stringify({ savedAt: '2026-12-01T00:00:00.000Z', snapshot }), 'utf8')
  }
  const make = (dir: string, oc: Record<string, unknown>, epoch: boolean) => Config({
    catalogAutofill: false, ledger: { file: '' },
    profiles: [
      { id: 'opus', route: { provider: 'p', model: 'claude-opus-5.5' } },
      { id: 'mine', route: { provider: 'p', model: 'claude-opus-5.5' }, strengths: { chinese: 1 } },
    ],
    leaderboards: { epoch: { enabled: epoch, cacheFile: join(dir, 'epoch.json'), mapping: { 'ARC-AGI-2': { chinese: 1 }, 'MirrorCode': { coding: 1 } } }, opencompass: { cacheFile: join(dir, 'oc.json'), ...oc } },
  } as never) as never
  const byId = (swarm: Swarm, id: string) => swarm.profiles.find(p => p.id === id)!

  it('defaults: off, shaped like the Epoch source', () => {
    const c = Config({} as never) as unknown as import('../src/config.ts').Config
    expect(c.leaderboards.opencompass).toMatchObject({ enabled: false, refresh: 'manual', maxAgeDays: 7, cacheFile: '$DSH_HOME/.dsh-swarm/cache/opencompass.json', aliases: {}, match: 'segment', pinned: [], timeoutMs: 30_000 })
    expect(Object.keys(c.leaderboards.opencompass).sort()).toEqual(Object.keys(c.leaderboards.epoch).sort())
  })

  it('makes no request while disabled, on a refresh or at startup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-oc-off-'))
    epochCache(dir)
    const fetch = fakeFetch({ [OC_URL]: FILE })
    const off = new Swarm(ctx, make(dir, {}, false), fetch)
    expect(off.boardStartupRefresh('opencompass')).toBe('if-stale')
    await off.loadProfiles({ refreshLeaderboard: true, refreshPrices: true })
    await off.loadProfiles({ refreshLeaderboard: off.startupRefresh(), refreshEpoch: off.epochStartupRefresh(), refreshBoards: { lechmazur: true, opencompass: true }, refreshVersions: 'if-stale' })
    expect(fetch.calls).toEqual([])
    expect(readdirSync(dir)).toEqual(['epoch.json'])
    expect(byId(off, 'opus').strengths.chinese).toBeUndefined()
    off.dispose()
    // With Epoch on (cache only here) chinese is Epoch's, and still nothing is requested for OpenCompass.
    const epochOnly = new Swarm(ctx, make(dir, {}, true), fetch)
    await epochOnly.loadProfiles({ refreshBoards: { opencompass: true } })
    expect(fetch.calls).toEqual([])
    expect(byId(epochOnly, 'opus').strengths.chinese).toBe(0)
    epochOnly.dispose()
  })

  it('enabled: chinese comes from OpenCompass over Epoch, user values stay, the cache is written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-oc-on-'))
    epochCache(dir)
    const fetch = fakeFetch({ [OC_URL]: FILE })
    const on = new Swarm(ctx, make(dir, { enabled: true }, true), fetch)
    const warnings = await on.loadProfiles({ refreshBoards: { opencompass: true } })
    expect(fetch.calls).toEqual([OC_URL])
    expect([byId(on, 'opus').strengths.chinese, byId(on, 'opus').strengths.coding]).toEqual([1.9, 0])
    expect(byId(on, 'mine').strengths.chinese).toBe(1)
    expect(on.boardOrigins.opus).toMatchObject({ 'strengths.coding': { source: 'epoch', model: 'claude-opus-5.5' }, 'strengths.chinese': { source: 'opencompass', model: 'Claude Opus 5.5' } })
    expect(warnings).toContain('OpenCompass 2026-11-20：opus ← Claude Opus 5.5（chinese）')
    expect(readdirSync(dir).sort()).toEqual(['epoch.json', 'oc.json'])
    on.dispose()
    // Next start with a fresh cache: no request, same result.
    const offline = fakeFetch({})
    const cached = new Swarm(ctx, make(dir, { enabled: true }, true), offline)
    await cached.loadProfiles({ refreshEpoch: false, refreshBoards: { opencompass: cached.boardStartupRefresh('opencompass') } })
    expect(offline.calls).toEqual([])
    expect(byId(cached, 'opus').strengths.chinese).toBe(1.9)
    cached.dispose()
    // The configured mapping applies to the cached snapshot too: the overall score instead of the language sub-scores.
    const remapped = new Swarm(ctx, make(dir, { enabled: true, mapping: { Overall: { chinese: 1 } } }, true), offline)
    await remapped.loadProfiles({})
    expect(byId(remapped, 'opus').strengths.chinese).toBe(4.6)
    remapped.dispose()
  })

  it('models without a usable score are reported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-oc-skip-'))
    const fetch = fakeFetch({ [OC_URL]: file({ a: { model: 'Claude Opus 5.5 (max)', lu: 70, le: 80, avg: 70 }, b: { model: 'Other', lu: 50, le: 60, avg: 50 }, c: { model: 'Broken' } }) })
    const swarm = new Swarm(ctx, make(dir, { enabled: true }, false), fetch)
    const warnings = await swarm.loadProfiles({ refreshBoards: { opencompass: true } })
    expect(warnings.join('\n')).toContain('OpenCompass 榜单有 1 个模型没有采用：Broken: no score in any of')
    expect(byId(swarm, 'opus').strengths.chinese).toBe(5)
    swarm.dispose()
  })

  it('a failed fetch leaves the profiles on Epoch and writes no cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-oc-fail-'))
    epochCache(dir)
    const fetch = fakeFetch({})
    const swarm = new Swarm(ctx, make(dir, { enabled: true }, true), fetch)
    const warnings = await swarm.loadProfiles({ refreshBoards: { opencompass: true } })
    expect(fetch.calls).toEqual([OC_URL])
    expect(warnings.join('\n')).toContain('OpenCompass 拉取失败')
    expect(warnings).toContain('OpenCompass 没有本地缓存。')
    expect(byId(swarm, 'opus').strengths.chinese).toBe(0)
    expect(readdirSync(dir)).toEqual(['epoch.json'])
    swarm.dispose()
  })
})
