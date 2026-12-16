/**
 * lechmazur writing board: the README table, per-model rows (best reasoning setting), the adapter over a fake
 * fetch, calibration order against earlier boards, the date-version guard, the cache and the wiring in the swarm.
 * tests/fixtures/lechmazur/README-excerpt.md holds 22 of the 68 rows of https://github.com/lechmazur/writing
 * (fetched 2026-12-15), copied unchanged. Cases the README has no example of are built in the test. No network.
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LM_CATEGORY, LM_LICENSE, LM_MAPPING, LM_SCORE_LIMIT, LM_URL, lechmazurAdapter, newestUpdate, parseScore, parseWritingTable, rowsFromLechmazur, splitRow, stripEffort } from '../src/leaderboard/lechmazur.ts'
import { ADAPTERS, calibrate, calibrateInOrder, LEADERBOARD_ORDER, loadSnapshot, matchProfiles, versionBase } from '../src/leaderboard/calibrate.ts'
import { EPOCH_MAPPING } from '../src/leaderboard/epoch.ts'
import type { BoardRow, BoardSnapshot, FetchLike } from '../src/leaderboard/types.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const opts = { fillPrice: false, thresholds: policy.tierThresholds }

const README = readFileSync(join(import.meta.dirname, 'fixtures', 'lechmazur', 'README-excerpt.md'), 'utf8')

/** A leaderboard table in the README's shape; each row is [model cell, score cell]. */
function table(rows: Array<[string, string]>, head = '| Rank | Model | Comparison score | Estimated win chance | 95% bootstrap interval |'): string {
  return [head, '| ---: | --- | ---: | ---: | --- |', ...rows.map(([model, score], i) => `| ${i + 1} | ${model} | ${score} | 50% | -1 to 1 |`)].join('\n')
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

const row = (model: string, scores: Record<string, number> = {}): BoardRow => ({ model, scores })
const prof = (id: string, model: string) => normalizeProfiles([{ id, route: { provider: 'p', model } }], policy).profiles[0]!
const snapshotOf = (rows: BoardRow[]): BoardSnapshot => ({ source: 'lechmazur', release: '2026-12-11', fetchedAt: 't', urls: [], license: LM_LICENSE, rows, mapping: LM_MAPPING })
const scoresOf = (rows: BoardRow[]) => Object.fromEntries(rows.map(r => [r.model, r.scores[LM_CATEGORY]]))

describe('cell text', () => {
  it('drops markdown, footnote marks and the reasoning setting from a model name', () => {
    expect(stripEffort('**GPT-6.3 Astra (high)**')).toEqual({ name: 'GPT-6.3 Astra', effort: 'high' })
    expect(stripEffort('Claude Opus 4.7 (high)†')).toEqual({ name: 'Claude Opus 4.7', effort: 'high' })
    expect(stripEffort('Qwen 4 Max (high)⁂')).toEqual({ name: 'Qwen 4 Max', effort: 'high' })
    expect(stripEffort('Xiaomi MiMo V2.6 Pro (thinking)※')).toEqual({ name: 'Xiaomi MiMo V2.6 Pro', effort: 'thinking' })
    expect(stripEffort('Qwen3.8-27B^')).toEqual({ name: 'Qwen3.8-27B' })
    expect(stripEffort('Claude Opus 5 (xhigh)')).toEqual({ name: 'Claude Opus 5', effort: 'xhigh' })
    expect(stripEffort('[GPT-5.5](https://x.example/a) (xhigh)')).toEqual({ name: 'GPT-5.5', effort: 'xhigh' })
  })

  it('keeps what is part of the name', () => {
    // A name without a parenthesis, a thinking budget written in the name, and a parenthesis that is no setting.
    expect(stripEffort('Claude Sonnet 4.6 Thinking 16K')).toEqual({ name: 'Claude Sonnet 4.6 Thinking 16K' })
    expect(stripEffort('Kimi K2.5 Thinking')).toEqual({ name: 'Kimi K2.5 Thinking' })
    expect(stripEffort('Foo (preview)')).toEqual({ name: 'Foo (preview)' })
    expect(stripEffort('Gemini 3 Deep Think (2/26)')).toEqual({ name: 'Gemini 3 Deep Think (2/26)' })
    // Only the setting at the end goes; a date version stays part of the name.
    expect(stripEffort('DeepSeek V4.1 Flash 1017 (max)')).toEqual({ name: 'DeepSeek V4.1 Flash 1017', effort: 'max' })
    expect(stripEffort('')).toEqual({ name: '' })
  })

  it('reads a number as a score, 0 and negative ones included, and nothing else', () => {
    expect(['4.254', '-0.019', '0.000', '**3.380**', ' -5.408 ', '+1.5', '\u22122.5', '50', '-50'].map(parseScore)).toEqual([4.254, -0.019, 0, 3.38, -5.408, 1.5, -2.5, 50, -50])
    // No result is not a score of 0.
    expect(['—', '', '-', 'n/a', 'N/A', 'abc', '1e2', '4.2%', '1,5', '4.2 to 5'].map(parseScore)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined])
    // A value beyond the sanity bound is dropped, not clamped.
    expect(LM_SCORE_LIMIT).toBe(50)
    expect(['50.01', '-50.01', '1500', '-1e9'].map(parseScore)).toEqual([undefined, undefined, undefined, undefined])
  })

  it('splits table lines', () => {
    expect(splitRow('| 1 | **A (high)** | 4.2 |')).toEqual(['1', '**A (high)**', '4.2'])
    expect(splitRow('  | a \\| b | c |  ')).toEqual(['a | b', 'c'])
    expect(splitRow('| ---: | --- |')).toEqual(['---:', '---'])
    expect(splitRow('plain text | with a pipe')).toBeUndefined()
    expect(splitRow('')).toBeUndefined()
  })
})

describe('rows from the README', () => {
  it('one row per model, the reasoning setting dropped, scores as published', () => {
    const { rows, skipped, release } = rowsFromLechmazur(README)
    expect(scoresOf(rows)).toEqual({
      'GPT-6.3 Astra': 4.254, 'GPT-6.2 Astra': 4.222, 'Claude Fable 5.2': 3.477, 'Qwen 4 Max': 3.45, 'Claude Opus 5': 3.38, 'Claude Opus 5.5': 3.259,
      'GPT-6 Astra': 3.088, 'Claude Fable 5': 2.526, 'GPT-5.4': 1.63, 'Claude Opus 4.7': 1.437, 'Claude Sonnet 4.6 Thinking 16K': 1.325,
      'Xiaomi MiMo V2.6 Pro': 1.115, 'DeepSeek V4 Pro': 0.074, 'MiniMax-M3': -0.448, 'DeepSeek V4.1 Flash': -0.861, 'DeepSeek V4 Pro Preview': -0.874,
      'Qwen3.8-27B': -1.006, 'GLM-5.1': -1.361, 'Gemma 4 31B Reasoning': -2.092, 'Grok 4.5': -5.408,
    })
    // 22 table rows, two models listed under two settings each.
    expect(rows).toHaveLength(20)
    expect(skipped).toEqual([])
    expect(release).toBe('2026-12-11')
    // The rows carry no setting and no footnote mark.
    expect(rows.some(r => /[()†‡§¶※⁂^*]/.test(r.model))).toBe(false)
  })

  it('takes the highest score over a model\'s reasoning settings, wherever it is listed', () => {
    const { rows } = rowsFromLechmazur(README)
    // Opus 5: xhigh 3.380 and high 2.978; GPT-5.4: medium 1.630 and xhigh 1.625.
    expect(scoresOf(rows)['Claude Opus 5']).toBe(3.38)
    expect(scoresOf(rows)['GPT-5.4']).toBe(1.63)
    // The README is sorted by score, so the best setting is also the first; unsorted input must give the same.
    for (const order of [[['M (low)', '1.0'], ['M (high)', '2.0'], ['M (medium)', '1.5']], [['M (high)', '2.0'], ['M (low)', '1.0']], [['M (medium)', '1.5'], ['M (high)', '2.0'], ['M (low)', '1.0']]] as Array<Array<[string, string]>>) {
      expect(rowsFromLechmazur(table(order)).rows).toEqual([{ model: 'M', scores: { [LM_CATEGORY]: 2 } }])
    }
    // A negative best score is still the best: -0.5 beats -3.
    expect(rowsFromLechmazur(table([['N (low)', '-3.0'], ['N (high)', '-0.5']])).rows[0]!.scores[LM_CATEGORY]).toBe(-0.5)
    // Settings and footnote marks do not split a model; a different name does.
    const split = rowsFromLechmazur(table([['K (high)†', '1.0'], ['K (max)', '2.0'], ['K Pro (high)', '9.0']]))
    expect(scoresOf(split.rows)).toEqual({ K: 2, 'K Pro': 9 })
  })

  it('a missing score is no row and never 0, while 0 and negative scores are rows', () => {
    const { rows, skipped } = rowsFromLechmazur(table([['A (high)', '1.0'], ['B', '—'], ['C', 'n/a'], ['D', ''], ['E', 'abc'], ['F', '0.000'], ['G', '**-0.5**'], ['H', '99.0'], ['I', '\u22122.5']]))
    expect(scoresOf(rows)).toEqual({ A: 1, F: 0, G: -0.5, I: -2.5 })
    expect(rows.some(r => ['B', 'C', 'D', 'E', 'H'].includes(r.model))).toBe(false)
    expect(skipped).toHaveLength(5)
    expect(skipped[0]).toContain('B (line 4)')
    expect(skipped[4]).toContain('H (line 10)')
    expect(skipped[4]).toContain('"99.0"')
    // A model whose only setting has no score is absent, even though another model has one.
    expect(rowsFromLechmazur(table([['X (high)', '—'], ['X (low)', ''], ['Y', '1']])).rows.map(r => r.model)).toEqual(['Y'])
    // A row cut short and a row without a model name are reported, not read.
    const short = rowsFromLechmazur(table([['Y', '1']]) + '\n| 2 | Z |\n|  | ')
    expect(short.rows.map(r => r.model)).toEqual(['Y'])
    expect(short.skipped).toHaveLength(2)
  })

  it('finds the table by its header, whatever the column order, and passes over other tables', () => {
    const other = '| Name | Value |\n| --- | --- |\n| a | 1 |\n\ntext in between\n\n'
    expect(scoresOf(rowsFromLechmazur(other + table([['A', '1.5']])).rows)).toEqual({ A: 1.5 })
    expect(scoresOf(rowsFromLechmazur('| Model | Rating | Rank |\n| --- | ---: | ---: |\n| A (high) | 2.5 | 1 |\n| B | -1 | 2 |').rows)).toEqual({ A: 2.5, B: -1 })
    // Rows end with the table: a later table of the README is not read into this one.
    expect(rowsFromLechmazur(table([['A', '1.0']]) + '\n\n' + table([['B', '2.0']])).rows.map(r => r.model)).toEqual(['A'])
    expect(parseWritingTable(README)).toHaveLength(22)
  })

  it('reads the release from the update list, newest first or not', () => {
    expect(newestUpdate('- November 17, 2026: x\n- December 11, 2026: y\n- Apr 29, 2026: z')).toBe('2026-12-11')
    expect(newestUpdate('- Sept 3, 2026: x\n- Apr 29, 2026: z')).toBe('2026-09-03')
    expect(newestUpdate('- Added a model\n- Dec 40, 2026: bad day\nDecember 11, 2026 without a bullet')).toBeUndefined()
    expect(newestUpdate(README)).toBe('2026-12-11')
  })

  it('throws when the README layout no longer matches', () => {
    expect(() => rowsFromLechmazur('# Benchmark\n\nmaintenance')).toThrow(/no table with a Model and a score column/)
    expect(() => rowsFromLechmazur(table([['A', '1.0']], '| Rank | Model | Wins |'))).toThrow(/no table with a Model and a score column/)
    expect(() => rowsFromLechmazur(table([['A', '1.0']], '| Rank | Writer | Comparison score |'))).toThrow(/no table with a Model and a score column/)
    expect(() => rowsFromLechmazur(table([]))).toThrow(/no usable row among 0/)
    expect(() => rowsFromLechmazur(table([['A', '—'], ['B', '4200']]))).toThrow(/no usable row among 2: A \(line 3\)/)
  })
})

describe('lechmazurAdapter', () => {
  it('is registered and reads the README through fetch', async () => {
    expect(ADAPTERS.lechmazur).toBe(lechmazurAdapter)
    expect(lechmazurAdapter).toMatchObject({ id: 'lechmazur', implemented: true, license: LM_LICENSE })
    const fetch = fakeFetch({ [LM_URL]: README })
    const snap = await lechmazurAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, {})
    expect(fetch.calls).toEqual([LM_URL])
    expect(snap).toMatchObject({ source: 'lechmazur', release: '2026-12-11', urls: [LM_URL], license: LM_LICENSE, mapping: LM_MAPPING })
    expect(snap.license).toContain('未声明')
    expect(snap.rows).toHaveLength(20)
    expect(snap.skipped).toBeUndefined()
    expect(LM_MAPPING).toEqual({ 'Creative Writing': { writing: 1 } })
    const custom = await lechmazurAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { 'Creative Writing': { writing: 1, chinese: 0.5 } } })
    expect(custom.mapping).toEqual({ 'Creative Writing': { writing: 1, chinese: 0.5 } })
    // A malformed mapping falls back to the default rather than failing.
    expect((await lechmazurAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { x: { y: 'a' } } })).mapping).toBe(LM_MAPPING)
    // Rows left out are listed in the snapshot; without an update list the release is the fetch day.
    const partial = await lechmazurAdapter.fetchSnapshot({ fetch: fakeFetch({ [LM_URL]: table([['A', '1.0'], ['B', '—']]) }), timeoutMs: 1000 }, {})
    expect(partial.rows.map(r => r.model)).toEqual(['A'])
    expect(partial.skipped).toHaveLength(1)
    expect(partial.release).toBe(partial.fetchedAt.slice(0, 10))
  })

  it('rejects a non-200 response, a README without the table, and a request that runs past its time limit', async () => {
    await expect(lechmazurAdapter.fetchSnapshot({ fetch: fakeFetch({}), timeoutMs: 1000 }, {})).rejects.toThrow(/README\.md → 404/)
    await expect(lechmazurAdapter.fetchSnapshot({ fetch: fakeFetch({ [LM_URL]: '# moved' }), timeoutMs: 1000 }, {})).rejects.toThrow(/layout changed/)
    await expect(lechmazurAdapter.fetchSnapshot({ fetch: fakeFetch({ [LM_URL]: table([['A', '—']]) }), timeoutMs: 1000 }, {})).rejects.toThrow(/no usable row/)
    const hang: FetchLike = (_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(init!.signal!.reason)) })
    await expect(lechmazurAdapter.fetchSnapshot({ fetch: hang, timeoutMs: 30 }, {})).rejects.toThrow()
    // A fast answer inside the limit is fine.
    await expect(lechmazurAdapter.fetchSnapshot({ fetch: fakeFetch({ [LM_URL]: README }), timeoutMs: 30 }, {})).resolves.toMatchObject({ source: 'lechmazur' })
  })
})

describe('calibration from lechmazur', () => {
  it('scales scores to 0–5 by percentile rank within the board and writes writing only', () => {
    const snap = snapshotOf(rowsFromLechmazur(README).rows)
    const models = ['gpt-6.3-astra', 'claude-fable-5.2', 'claude-opus-5.5', 'deepseek-v4.1-flash', 'grok-4.5']
    const { profiles } = normalizeProfiles(models.map((model, i) => ({ id: `p${i}`, route: { provider: 'p', model } })), policy)
    const report = calibrate(profiles, snap, {}, opts)
    // 20 rows: best 5, third from the top 17/19 × 5 = 4.5, sixth 14/19 × 5 = 3.7, 15th 5/19 × 5 = 1.3, last 0.
    expect(profiles.map(p => p.strengths.writing)).toEqual([5, 4.5, 3.7, 1.3, 0])
    expect(profiles.every(p => p.provenance['strengths.writing'] === 'leaderboard')).toBe(true)
    expect(profiles.map(p => p.strengths.chinese)).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect(report.applied.map(a => [a.model, a.keys])).toEqual(models.map((_, i) => [['GPT-6.3 Astra', 'Claude Fable 5.2', 'Claude Opus 5.5', 'DeepSeek V4.1 Flash', 'Grok 4.5'][i], ['writing']]))
  })

  it('calibrates last, so writing comes from lechmazur and the rest stays with the earlier boards', () => {
    expect(LEADERBOARD_ORDER).toEqual(['livebench', 'epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass'])
    const make = () => normalizeProfiles([
      { id: 'm', route: { provider: 'p', model: 'claude-fable-5.2' } },
      { id: 'u', route: { provider: 'p', model: 'claude-fable-5.2' }, strengths: { writing: 1 } },
    ], policy).profiles
    // claude-fable-5.2 is bottom on the earlier board's writing (0) and third of twenty here (4.5).
    const early: BoardSnapshot = { source: 'epoch', release: 'e', fetchedAt: 't', urls: [], license: '', rows: [row('claude-fable-5.2', { W: 10, C: 10 }), row('other-model', { W: 90, C: 90 })], mapping: { W: { writing: 1 }, C: { coding: 1 } } }
    const lm = snapshotOf(rowsFromLechmazur(README).rows)
    const profiles = make()
    const out = calibrateInOrder(profiles, [{ id: 'lechmazur', snapshot: lm, aliases: {}, opts }, { id: 'epoch', snapshot: early, aliases: {}, opts }])
    expect(out.map(o => o.source.id)).toEqual(['epoch', 'lechmazur'])
    expect([profiles[0]!.strengths.writing, profiles[0]!.strengths.coding]).toEqual([4.5, 0])
    // A user-written value is never overwritten, by either board.
    expect([profiles[1]!.strengths.writing, profiles[1]!.strengths.coding]).toEqual([1, 0])
    expect(profiles[1]!.provenance['strengths.writing']).toBe('user')
    // Without lechmazur the earlier board's writing stays.
    const solo = make()
    calibrateInOrder(solo, [{ id: 'epoch', snapshot: early, aliases: {}, opts }])
    expect(solo[0]!.strengths.writing).toBe(0)
    // A model lechmazur does not list keeps the earlier board's writing: no row is not a score of 0.
    const other = normalizeProfiles([{ id: 'o', route: { provider: 'p', model: 'other-model' } }], policy).profiles
    calibrateInOrder(other, [{ id: 'lechmazur', snapshot: lm, aliases: {}, opts }, { id: 'epoch', snapshot: early, aliases: {}, opts }])
    expect(other[0]!.strengths.writing).toBe(5)
  })

  it('applies the date-version guard, pinned and version watch to its rows', () => {
    const rows = rowsFromLechmazur(README).rows
    // The board's names carry no date: a profile that names a date version takes none of them, exact or by segment.
    for (const segment of [true, false]) {
      const r = matchProfiles([prof('flash', 'deepseek-v4.1-flash-1017')], rows, {}, 's', { segment })
      expect(r.matches.size).toBe(0)
      expect(r.warnings[0]).toMatch(/没有(?:完全同名|同名或唯一片段匹配)/)
    }
    // An undated name takes its own row, and only that one: V4 Pro is not V4 Pro Preview, Opus 5 is not Opus 5.5.
    expect(matchProfiles([prof('flash', 'deepseek-v4.1-flash')], rows, {}, 's', {}).matches.get('flash')?.model).toBe('DeepSeek V4.1 Flash')
    expect(matchProfiles([prof('pro', 'deepseek-v4-pro')], rows, {}, 's', { segment: true }).matches.get('pro')?.model).toBe('DeepSeek V4 Pro')
    expect(matchProfiles([prof('o5', 'claude-opus-5')], rows, {}, 's', { segment: true }).matches.get('o5')?.model).toBe('Claude Opus 5')
    expect(matchProfiles([prof('o55', 'claude-opus-5-5')], rows, {}, 's', { segment: true }).matches.get('o55')?.model).toBe('Claude Opus 5.5')
    // With dated releases of one model on the board, an undated name takes none of them (nor the undated row).
    const dated = [...rows, row('DeepSeek V4.1 Flash 1017', { [LM_CATEGORY]: 0.5 })]
    const later = [...dated, row('DeepSeek V4.1 Flash 1214', { [LM_CATEGORY]: 1.5 })]
    for (const segment of [true, false]) {
      const r = matchProfiles([prof('flash', 'deepseek-v4.1-flash')], later, {}, 's', { segment })
      expect(r.matches.size).toBe(0)
      expect(r.warnings[0]).toMatch(/有多个版本[\s\S]*DeepSeek V4\.1 Flash 1214/)
    }
    expect(versionBase('DeepSeek V4.1 Flash 1214')).toEqual({ base: 'deepseek-v4.1-flash', version: '1214' })
    // A name that states the version takes exactly that row, unless the board lists a newer one.
    expect(matchProfiles([prof('flash', 'deepseek-v4.1-flash-1017')], dated, {}, 's', {}).matches.get('flash')?.model).toBe('DeepSeek V4.1 Flash 1017')
    expect(matchProfiles([prof('flash', 'deepseek-v4.1-flash-1017')], later, {}, 's', {}).matches.size).toBe(0)
    const blocked = calibrate([prof('flash', 'gw-flash')], snapshotOf(later), { flash: ['DeepSeek V4.1 Flash 1017'] }, opts)
    expect(blocked.applied).toEqual([])
    expect(blocked.warnings.join('\n')).toMatch(/绑定 DeepSeek V4\.1 Flash 1017，榜上已有更新的 DeepSeek V4\.1 Flash 1214[\s\S]*leaderboards\.lechmazur\.pinned/)
    const kept = calibrate([prof('flash', 'gw-flash')], snapshotOf(later), { flash: ['DeepSeek V4.1 Flash 1017'] }, { ...opts, pinned: ['flash'] })
    expect(kept.applied.map(a => a.model)).toEqual(['DeepSeek V4.1 Flash 1017'])
    // Version watch binds the profile to the row of the release served now.
    const served = { flash: { base: 'deepseek-v4-1-flash', version: '1214', date: '2026-12-14', source: 'models.dev', inferred: false } }
    const watched = calibrate([prof('flash', 'gw-flash')], snapshotOf(later), {}, { ...opts, served })
    expect(watched.applied.map(a => a.model)).toEqual(['DeepSeek V4.1 Flash 1214'])
    const missing = calibrate([prof('flash', 'gw-flash')], snapshotOf(rows), {}, { ...opts, served })
    expect(missing.applied).toEqual([])
    expect(missing.versionNotices.join('\n')).toContain('榜上还没有 1214 的成绩')
  })
})

describe('cache', () => {
  it('writes the cache only after a usable README, atomically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-lm-cache-'))
    const cacheFile = join(dir, 'lechmazur.json')
    const down = await loadSnapshot(lechmazurAdapter, { fetch: fakeFetch({}), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(down.snapshot).toBeUndefined()
    expect(down.warnings.join('\n')).toMatch(/lechmazur Writing 拉取失败（GET .*README\.md → 404），改用本地缓存。/)
    // A README that loads but has no table, or a table with no readable score, is a failure too, not an empty board.
    for (const body of ['# moved', table([]), table([['A', '—'], ['B', 'n/a']])]) {
      const changed = await loadSnapshot(lechmazurAdapter, { fetch: fakeFetch({ [LM_URL]: body }), timeoutMs: 1000 }, {}, cacheFile, true)
      expect(changed.snapshot).toBeUndefined()
      expect(changed.refreshFailed).toBe(true)
    }
    // A request that never answers is a failure inside its time limit.
    const hang: FetchLike = (_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(init!.signal!.reason)) })
    expect((await loadSnapshot(lechmazurAdapter, { fetch: hang, timeoutMs: 30 }, {}, cacheFile, true)).refreshFailed).toBe(true)
    expect(readdirSync(dir)).toEqual([])
    const ok = await loadSnapshot(lechmazurAdapter, { fetch: fakeFetch({ [LM_URL]: README }), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(ok).toMatchObject({ fromCache: false })
    expect(readdirSync(dir)).toEqual(['lechmazur.json'])
    const saved = readFileSync(cacheFile, 'utf8')
    expect(JSON.parse(saved).snapshot).toMatchObject({ source: 'lechmazur', release: '2026-12-11' })
    // A later failure keeps the old cache byte for byte and serves it.
    const again = await loadSnapshot(lechmazurAdapter, { fetch: fakeFetch({ [LM_URL]: '# moved' }), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(again).toMatchObject({ fromCache: true, refreshFailed: true })
    expect(again.snapshot?.rows).toHaveLength(20)
    expect(readFileSync(cacheFile, 'utf8')).toBe(saved)
    expect(readdirSync(dir)).toEqual(['lechmazur.json'])
  })
})

describe('config and wiring', () => {
  const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
  // The earlier board fills writing too (through a configured mapping), so the order decides which one wins.
  const epochCache = (dir: string): void => {
    const snapshot: BoardSnapshot = { source: 'epoch', release: '2026-12-01', fetchedAt: '2026-12-01T00:00:00.000Z', urls: [], license: '', rows: [row('claude-fable-5.2', { 'ARC-AGI-2': 10, 'MirrorCode': 10 }), row('other-model', { 'ARC-AGI-2': 90, 'MirrorCode': 90 })], mapping: EPOCH_MAPPING }
    writeFileSync(join(dir, 'epoch.json'), JSON.stringify({ savedAt: '2026-12-01T00:00:00.000Z', snapshot }), 'utf8')
  }
  const make = (dir: string, lm: Record<string, unknown>, epoch: boolean) => Config({
    catalogAutofill: false, ledger: { file: '' },
    profiles: [
      { id: 'fable', route: { provider: 'p', model: 'claude-fable-5.2' } },
      { id: 'mine', route: { provider: 'p', model: 'claude-fable-5.2' }, strengths: { writing: 1 } },
    ],
    leaderboards: { epoch: { enabled: epoch, cacheFile: join(dir, 'epoch.json'), mapping: { 'ARC-AGI-2': { writing: 1 }, 'MirrorCode': { coding: 1 } } }, lechmazur: { cacheFile: join(dir, 'lm.json'), ...lm } },
  } as never) as never
  const byId = (swarm: Swarm, id: string) => swarm.profiles.find(p => p.id === id)!

  it('defaults: off, shaped like the Epoch source', () => {
    const c = Config({} as never) as unknown as import('../src/config.ts').Config
    expect(c.leaderboards.lechmazur).toMatchObject({ enabled: false, refresh: 'manual', maxAgeDays: 7, cacheFile: '$DSH_HOME/.dsh-swarm/cache/lechmazur.json', aliases: {}, match: 'segment', pinned: [], timeoutMs: 30_000 })
    expect(Object.keys(c.leaderboards.lechmazur).sort()).toEqual(Object.keys(c.leaderboards.epoch).sort())
  })

  it('makes no request while disabled, on a refresh or at startup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-lm-off-'))
    epochCache(dir)
    const fetch = fakeFetch({ [LM_URL]: README })
    const off = new Swarm(ctx, make(dir, {}, false), fetch)
    expect(off.boardStartupRefresh('lechmazur')).toBe('if-stale')
    await off.loadProfiles({ refreshLeaderboard: true, refreshPrices: true })
    await off.loadProfiles({ refreshLeaderboard: off.startupRefresh(), refreshEpoch: off.epochStartupRefresh(), refreshBoards: { lechmazur: true, opencompass: true }, refreshVersions: 'if-stale' })
    expect(fetch.calls).toEqual([])
    expect(readdirSync(dir)).toEqual(['epoch.json'])
    expect(byId(off, 'fable').strengths.writing).toBeUndefined()
    off.dispose()
    // With Epoch on (cache only here) writing is Epoch's, and still nothing is requested for lechmazur.
    const epochOnly = new Swarm(ctx, make(dir, {}, true), fetch)
    await epochOnly.loadProfiles({ refreshBoards: { lechmazur: true } })
    expect(fetch.calls).toEqual([])
    expect(byId(epochOnly, 'fable').strengths.writing).toBe(0)
    epochOnly.dispose()
  })

  it('enabled: writing comes from lechmazur over Epoch, user values stay, the cache is written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-lm-on-'))
    epochCache(dir)
    const fetch = fakeFetch({ [LM_URL]: README })
    const on = new Swarm(ctx, make(dir, { enabled: true }, true), fetch)
    const warnings = await on.loadProfiles({ refreshBoards: { lechmazur: true } })
    expect(fetch.calls).toEqual([LM_URL])
    expect([byId(on, 'fable').strengths.writing, byId(on, 'fable').strengths.coding]).toEqual([4.5, 0])
    expect(byId(on, 'mine').strengths.writing).toBe(1)
    expect(on.boardOrigins.fable).toMatchObject({ 'strengths.coding': { source: 'epoch', model: 'claude-fable-5.2' }, 'strengths.writing': { source: 'lechmazur', model: 'Claude Fable 5.2' } })
    expect(warnings).toContain('lechmazur Writing 2026-12-11：fable ← Claude Fable 5.2（writing）')
    expect(readdirSync(dir).sort()).toEqual(['epoch.json', 'lm.json'])
    on.dispose()
    // Next start with a fresh cache: no request, same result.
    const offline = fakeFetch({})
    const cached = new Swarm(ctx, make(dir, { enabled: true }, true), offline)
    await cached.loadProfiles({ refreshEpoch: false, refreshBoards: { lechmazur: cached.boardStartupRefresh('lechmazur') } })
    expect(offline.calls).toEqual([])
    expect(byId(cached, 'fable').strengths.writing).toBe(4.5)
    cached.dispose()
    // The configured mapping applies to the cached snapshot too.
    const remapped = new Swarm(ctx, make(dir, { enabled: true, mapping: { 'Creative Writing': { chinese: 1 } } }, true), offline)
    await remapped.loadProfiles({})
    expect([byId(remapped, 'fable').strengths.writing, byId(remapped, 'fable').strengths.chinese]).toEqual([0, 4.5])
    remapped.dispose()
  })

  it('rows without a usable score are reported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-lm-skip-'))
    const fetch = fakeFetch({ [LM_URL]: table([['Claude Fable 5.2 (high)', '3.0'], ['Other', '1.0'], ['Broken', '—']]) })
    const swarm = new Swarm(ctx, make(dir, { enabled: true }, false), fetch)
    const warnings = await swarm.loadProfiles({ refreshBoards: { lechmazur: true } })
    expect(warnings.join('\n')).toContain('lechmazur Writing 榜单有 1 行没有采用：Broken (line 5)')
    expect(byId(swarm, 'fable').strengths.writing).toBe(5)
    swarm.dispose()
  })

  it('a failed fetch leaves the profiles on Epoch and writes no cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-lm-fail-'))
    epochCache(dir)
    const fetch = fakeFetch({})
    const swarm = new Swarm(ctx, make(dir, { enabled: true }, true), fetch)
    const warnings = await swarm.loadProfiles({ refreshBoards: { lechmazur: true } })
    expect(fetch.calls).toEqual([LM_URL])
    expect(warnings.join('\n')).toContain('lechmazur Writing 拉取失败')
    expect(warnings).toContain('lechmazur Writing 没有本地缓存。')
    expect(byId(swarm, 'fable').strengths.writing).toBe(0)
    expect(readdirSync(dir)).toEqual(['epoch.json'])
    swarm.dispose()
  })
})
