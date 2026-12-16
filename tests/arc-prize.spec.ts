/**
 * ARC Prize adapter: the leaderboard page's cards, per-model rows, the adapter over a fake fetch,
 * calibration order against Epoch, the date-version guard, the cache and the wiring in the swarm.
 * tests/fixtures/arc-prize/leaderboard.html holds 13 cards of https://arcprize.org/leaderboard (fetched
 * 2026-12-15) with `class` and `style` attributes and inline SVG removed; the rest of the markup is as
 * served. Cases the page has no example of are built from the same card structure in the test. No network.
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ARC_CATEGORY, ARC_COLUMN, ARC_LICENSE, ARC_MAPPING, ARC_URL, arcModelName, arcPrizeAdapter, decodeEntities, isExcludedGroup, parseArcCards, parsePercent, resultPage, rowsFromArc } from '../src/leaderboard/arc-prize.ts'
import { ADAPTERS, calibrate, calibrateInOrder, loadSnapshot, matchProfiles, versionBase } from '../src/leaderboard/calibrate.ts'
import { EPOCH_MAPPING } from '../src/leaderboard/epoch.ts'
import { TB_MAPPING } from '../src/leaderboard/terminal-bench.ts'
import type { BoardRow, BoardSnapshot, FetchLike } from '../src/leaderboard/types.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const opts = { fillPrice: false, thresholds: policy.tierThresholds }

const PAGE = readFileSync(join(import.meta.dirname, 'fixtures', 'arc-prize', 'leaderboard.html'), 'utf8')

/** One card in the page's structure: a summary row with the two ARC-AGI-3 columns, optionally followed by effort rows. */
function card(group: string, name: string, date: string | null, standard: string, more: { adapter?: string; href?: string; efforts?: string[] } = {}): string {
  const key = JSON.stringify([group, name, date === null ? null : `${date}T00:00:00.000Z`]).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const cell = (column: string, text: string): string => `<td data-effort-column="${column}"><span>${more.href ? `<a href="${more.href}">` : ''}<span data-result-text="true">${text}</span>${more.href ? '</a>' : ''}</span></td>`
  const efforts = (more.efforts ?? []).map(text => `<tr>${cell('v3_Semi_Private', text)}</tr>`).join('')
  return `<div data-model-key="${key}" data-expanded="false"><table><tbody><tr data-summary="true">${cell('v3_Semi_Private', standard)}${cell('adapter', more.adapter ?? '—')}</tr>${efforts}</tbody></table></div>`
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
const snapshotOf = (rows: BoardRow[]): BoardSnapshot => ({ source: 'arcprize', release: '2026-11-17', fetchedAt: 't', urls: [], license: ARC_LICENSE, rows, mapping: ARC_MAPPING })

describe('cell text', () => {
  it('decodes character references and keeps unknown ones', () => {
    expect(decodeEntities('[&quot;A&amp;B&quot;,&#x27;x&#39;,&lt;&gt;]')).toBe('["A&B",\'x\',<>]')
    expect(decodeEntities('&bogus; &#0; plain')).toBe('&bogus; &#0; plain')
  })

  it('reads a percentage, and nothing else, as a score', () => {
    expect(['0.2%', '100.0%', ' 7 %', '0%', '0.0%'].map(parsePercent)).toEqual([0.2, 100, 7, 0, 0])
    // No result is not a score of 0.
    expect(['—', '', '12', '101%', '-1%', '1e2%', 'n/a', '$1.0K'].map(parsePercent)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined])
  })
})

describe('cards of the page', () => {
  it('reads group, name, date and the ARC-AGI-3 Standard cell of every card', () => {
    const cards = parseArcCards(PAGE)
    expect(cards).toHaveLength(13)
    expect(cards.every(c => c.hasColumn)).toBe(true)
    expect(cards.find(c => c.name === 'DeepSeek V4.1 Flash 1017')).toEqual({ group: 'DeepSeek', name: 'DeepSeek V4.1 Flash 1017', date: '2026-10-17', hasColumn: true, score: 0.2, href: '/results/deepseek-v4-1-flash-1017' })
    // "—": the cell is there, the score is not.
    expect(cards.find(c => c.name === 'Claude Opus 5.5')).toEqual({ group: 'Anthropic', name: 'Claude Opus 5.5', date: '2026-09-22', hasColumn: true, href: '/results/anthropic-claude-opus-5-5' })
    // Older cards carry a score without a link; a key may have no date.
    expect(cards.filter(c => c.name === 'GPT-5.5')).toEqual([
      { group: 'OpenAI', name: 'GPT-5.5', date: '2026-04-23', hasColumn: true, score: 0.4 },
      { group: 'OpenAI', name: 'GPT-5.5', date: '2026-04-22', hasColumn: true },
    ])
    expect(cards.find(c => c.name === 'Human Panel')).toEqual({ group: 'Human', name: 'Human Panel', hasColumn: true })
    expect(ARC_COLUMN).toBe('v3_Semi_Private')
  })

  it('reads only the named column and only the summary row', () => {
    // Gemini 4 Neon has a Provider-adapter score (98.3) and none under the Standard harness.
    expect(parseArcCards(PAGE).find(c => c.name === 'Gemini 4 Neon')?.score).toBeUndefined()
    expect(parseArcCards(PAGE, 'adapter').find(c => c.name === 'Gemini 4 Neon')?.score).toBe(98.3)
    // An expanded card lists per-effort rows after the summary; they are not the best result.
    const expanded = parseArcCards(card('A', 'M', '2026-01-01', '—', { efforts: ['99%', '50%'] }))
    expect(expanded).toEqual([{ group: 'A', name: 'M', date: '2026-01-01', hasColumn: true }])
    expect(parseArcCards(card('A', 'M', '2026-01-01', '12.5%', { efforts: ['99%'] }))[0]?.score).toBe(12.5)
    // A card without a summary row, and keys that are not [group, name, …].
    expect(parseArcCards('<div data-model-key="[&quot;A&quot;,&quot;M&quot;,null]"><table><tbody><tr><td data-effort-column="v3_Semi_Private"><span data-result-text="true">9%</span></td></tr></tbody></table></div>')).toEqual([{ group: 'A', name: 'M', hasColumn: false }])
    expect(parseArcCards('<div data-model-key="not json"></div><div data-model-key="[&quot;only-group&quot;]"></div><div data-model-key="[1,2,3]"></div>')).toEqual([])
  })
})

describe('rows from the page', () => {
  it('one row per model with an ARC-AGI-3 Standard score', () => {
    const { rows, skipped, release } = rowsFromArc(PAGE)
    expect(Object.fromEntries(rows.map(r => [r.model, r.scores[ARC_CATEGORY]]))).toEqual({
      'GPT-6.2 Astra': 70.3,
      'Claude Fable 5.2': 81.2,
      'DeepSeek V4.1 Flash 1017': 0.2,
      'Claude Sonnet 5.5': 24.3,
      'DeepSeek V4.1 Flash': 0.9,
      'GPT-5.6 Luna': 0.2,
      'GPT-5.5': 0.4,
    })
    // No result (Claude Opus 5.5, Gemini 4 Neon, GPT-5.6 Luna 2026-07-30) is no row, not a row scoring 0.
    expect(rows).toHaveLength(7)
    // The competition entry shows 72.6% in the same column: a Kaggle score with its own harness.
    expect(parseArcCards(PAGE).find(c => c.name === 'Tufa Labs')).toMatchObject({ group: 'ARC Prize 2026', score: 72.6 })
    expect(skipped).toEqual(['Tufa Labs (ARC Prize 2026): competition entry or human baseline, not a model run under the Standard harness'])
    expect(rows.find(r => r.model === 'DeepSeek V4.1 Flash 1017')?.source).toBe('https://arcprize.org/results/deepseek-v4-1-flash-1017')
    expect(rows.find(r => r.model === 'GPT-5.5')).toEqual({ model: 'GPT-5.5', scores: { [ARC_CATEGORY]: 0.4 } })
    // Newest release date among the cards used (the competition entry of 2026-12-04 is not one).
    expect(release).toBe('2026-11-17')
  })

  it('keeps dated releases apart under names the version guard reads', () => {
    expect(rowsFromArc(PAGE).rows.filter(r => r.model.startsWith('DeepSeek V4.1 Flash')).map(r => versionBase(r.model))).toEqual([
      { base: 'deepseek-v4.1-flash', version: '1017' },
      { base: 'deepseek-v4.1-flash' },
    ])
    // A trailing ISO date becomes one 8-digit token, which the guard takes for a date version.
    expect(arcModelName('GPT-5.6 Luna 2026-07-30')).toBe('GPT-5.6 Luna 20260730')
    expect(versionBase(arcModelName('GPT-5.6 Luna 2026-07-30'))).toEqual({ base: 'gpt-5.6-luna', version: '20260730' })
    expect(versionBase('GPT-5.6 Luna 2026-07-30')).toEqual({ base: 'gpt-5.6-luna-2026-07-30' })
    // Other names are left as published.
    expect([' DeepSeek V4.1 Flash 1017 ', 'Gemini 3 Deep Think (2/26)', '2026-07-30'].map(arcModelName)).toEqual(['DeepSeek V4.1 Flash 1017', 'Gemini 3 Deep Think (2/26)', '2026-07-30'])
    const { rows } = rowsFromArc(card('OpenAI', 'GPT-5.6 Luna 2026-07-30', '2026-07-30', '3%') + card('OpenAI', 'GPT-5.6 Luna', '2026-07-09', '0.2%'))
    expect(rows.map(r => [r.model, r.scores[ARC_CATEGORY]])).toEqual([['GPT-5.6 Luna 20260730', 3], ['GPT-5.6 Luna', 0.2]])
  })

  it('merges cards of one group that share a name, best score kept wherever it is listed', () => {
    const page = card('A', 'M One', '2026-01-02', '10.0%') + card('A', 'M One', '2026-03-04', '30.5%') + card('A', 'M One', '2026-02-03', '20%') + card('A', 'Zero', '2026-01-01', '0%')
    const { rows, release } = rowsFromArc(page)
    expect(rows).toEqual([{ model: 'M One', scores: { [ARC_CATEGORY]: 30.5 } }, { model: 'Zero', scores: { [ARC_CATEGORY]: 0 } }])
    expect(release).toBe('2026-03-04')
  })

  it('leaves out competition entries, human baselines and names scored under several groups', () => {
    expect(['ARC Prize 2026', 'ARC Prize 2024', 'Human'].map(isExcludedGroup)).toEqual([true, true, true])
    expect(['OpenAI', 'ARC Prize', 'Human Labs', 'j_berman'].map(isExcludedGroup)).toEqual([false, false, false, false])
    const page = card('ARC Prize 2026', 'Winner', '2026-12-04', '72.6%', { href: 'https://www.kaggle.com/x' }) + card('Human', 'Human Panel', null, '100%')
      + card('j_berman', 'Grok 4 (Refinement)', '2025-08-07', '5%') + card('e_pang', 'Grok 4 (Refinement)', '2025-08-07', '7%') + card('xAI', 'Grok 4.7', '2026-09-21', '1.8%', { href: '/results/xai-grok-4-7' })
    const { rows, skipped } = rowsFromArc(page)
    expect(rows).toEqual([{ model: 'Grok 4.7', scores: { [ARC_CATEGORY]: 1.8 }, source: 'https://arcprize.org/results/xai-grok-4-7' }])
    expect(skipped).toEqual([
      'Winner (ARC Prize 2026): competition entry or human baseline, not a model run under the Standard harness',
      'Human Panel (Human): competition entry or human baseline, not a model run under the Standard harness',
      'Grok 4 (Refinement): scored under several groups (j_berman, e_pang); none is used',
    ])
    expect([resultPage('/results/x'), resultPage('https://arcprize.org/results/x'), resultPage('https://www.kaggle.com/results/x'), resultPage('/competitions/2026'), resultPage(undefined)])
      .toEqual(['https://arcprize.org/results/x', 'https://arcprize.org/results/x', undefined, undefined, undefined])
  })

  it('throws when the page layout no longer matches', () => {
    expect(() => rowsFromArc('<html><body>maintenance</body></html>')).toThrow(/no data-model-key cards/)
    expect(() => rowsFromArc(PAGE.replaceAll('v3_Semi_Private', 'v4_Semi_Private'))).toThrow(/no "v3_Semi_Private" column/)
    expect(() => rowsFromArc(PAGE.replaceAll('data-result-text', 'data-text'))).toThrow(/no usable score in "v3_Semi_Private" among 13 cards/)
    expect(() => rowsFromArc(card('Human', 'Human Panel', null, '100%'))).toThrow(/no usable score/)
    expect(() => rowsFromArc(card('A', 'M', null, '1%') + card('B', 'M', null, '2%'))).toThrow(/no usable score.*several groups/)
  })
})

describe('arcPrizeAdapter', () => {
  it('is registered and reads the page through fetch', async () => {
    expect(ADAPTERS.arcprize).toBe(arcPrizeAdapter)
    expect(arcPrizeAdapter).toMatchObject({ id: 'arcprize', implemented: true, license: ARC_LICENSE })
    const fetch = fakeFetch({ [ARC_URL]: PAGE })
    const snap = await arcPrizeAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, {})
    expect(fetch.calls).toEqual([ARC_URL])
    expect(snap).toMatchObject({ source: 'arcprize', release: '2026-11-17', urls: [ARC_URL], license: ARC_LICENSE, mapping: ARC_MAPPING })
    expect(snap.license).toContain('not stated')
    expect(snap.rows).toHaveLength(7)
    expect(snap.skipped).toHaveLength(1)
    const custom = await arcPrizeAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { 'ARC-AGI-3 Standard': { reasoning: 1, math: 0.5 } } })
    expect(custom.mapping).toEqual({ 'ARC-AGI-3 Standard': { reasoning: 1, math: 0.5 } })
    // A malformed mapping falls back to the default rather than failing.
    expect((await arcPrizeAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { x: { y: 'a' } } })).mapping).toBe(ARC_MAPPING)
  })

  it('rejects a non-200 response and a page without the table', async () => {
    await expect(arcPrizeAdapter.fetchSnapshot({ fetch: fakeFetch({}), timeoutMs: 1000 }, {})).rejects.toThrow(/leaderboard → 404/)
    await expect(arcPrizeAdapter.fetchSnapshot({ fetch: fakeFetch({ [ARC_URL]: '<html></html>' }), timeoutMs: 1000 }, {})).rejects.toThrow(/page layout changed/)
  })
})

describe('calibration from ARC Prize', () => {
  it('scales scores to 0–5 by percentile rank within the board and writes reasoning only', () => {
    const snap = snapshotOf(rowsFromArc(PAGE).rows)
    const { profiles } = normalizeProfiles(['claude-fable-5.2', 'gpt-6.2-astra', 'claude-sonnet-5.5', 'gpt-5.5', 'gpt-5.6-luna', 'deepseek-v4.1-flash-1017']
      .map((model, i) => ({ id: `p${i}`, route: { provider: 'p', model } })), policy)
    const report = calibrate(profiles, snap, {}, opts)
    // Scores 0.2, 0.2, 0.4, 0.9, 24.3, 70.3, 81.2: rank / 6 × 5, the two tied at 0.2 share rank 0.5.
    expect(profiles.map(p => p.strengths.reasoning)).toEqual([5, 4.2, 3.3, 1.7, 0.4, 0.4])
    expect(profiles.every(p => p.provenance['strengths.reasoning'] === 'leaderboard')).toBe(true)
    expect(report.applied.map(a => [a.model, a.keys])).toEqual([
      ['Claude Fable 5.2', ['reasoning']], ['GPT-6.2 Astra', ['reasoning']], ['Claude Sonnet 5.5', ['reasoning']],
      ['GPT-5.5', ['reasoning']], ['GPT-5.6 Luna', ['reasoning']], ['DeepSeek V4.1 Flash 1017', ['reasoning']],
    ])
  })

  it('calibrates last, so reasoning comes from ARC Prize and the rest stays with the earlier boards', () => {
    const make = () => normalizeProfiles([
      { id: 'm', route: { provider: 'p', model: 'claude-fable-5.2' } },
      { id: 'u', route: { provider: 'p', model: 'claude-fable-5.2' }, strengths: { reasoning: 1 } },
    ], policy).profiles
    // claude-fable-5.2 is bottom on both Epoch benchmarks (0) and top on ARC-AGI-3 Standard (5).
    const epoch: BoardSnapshot = { source: 'epoch', release: 'e', fetchedAt: 't', urls: [], license: '', rows: [row('claude-fable-5.2', { 'ARC-AGI-2': 10, 'MirrorCode': 10 }), row('other-model', { 'ARC-AGI-2': 90, 'MirrorCode': 90 })], mapping: { 'ARC-AGI-2': { reasoning: 1 }, 'MirrorCode': { coding: 1, agentic: 1 } } }
    const tb: BoardSnapshot = { source: 'terminalbench', release: '4-1-0', fetchedAt: 't', urls: [], license: '', rows: [row('claude-fable-5.2', { 'Terminal-Bench 4.1': 50 }), row('other-model', { 'Terminal-Bench 4.1': 10 })], mapping: TB_MAPPING }
    const live: BoardSnapshot = { source: 'livebench', release: 'v2', fetchedAt: 't', urls: [], license: '', rows: [row('claude-fable-5.2', { Reasoning: 10 }), row('other-model', { Reasoning: 90 })], mapping: { Reasoning: { reasoning: 1 } } }
    const arc = snapshotOf(rowsFromArc(PAGE).rows)
    const profiles = make()
    const out = calibrateInOrder(profiles, [{ id: 'arcprize', snapshot: arc, aliases: {}, opts }, { id: 'terminalbench', snapshot: tb, aliases: {}, opts }, { id: 'epoch', snapshot: epoch, aliases: {}, opts }, { id: 'livebench', snapshot: live, aliases: {}, opts }])
    expect(out.map(o => o.source.id)).toEqual(['livebench', 'epoch', 'terminalbench', 'arcprize'])
    expect([profiles[0]!.strengths.reasoning, profiles[0]!.strengths.agentic, profiles[0]!.strengths.coding]).toEqual([5, 5, 0])
    // A user-written value is never overwritten.
    expect([profiles[1]!.strengths.reasoning, profiles[1]!.strengths.agentic]).toEqual([1, 5])
    expect(profiles[1]!.provenance['strengths.reasoning']).toBe('user')
    // Without ARC Prize, Epoch's reasoning stays.
    const solo = make()
    calibrateInOrder(solo, [{ id: 'epoch', snapshot: epoch, aliases: {}, opts }, { id: 'livebench', snapshot: live, aliases: {}, opts }])
    expect(solo[0]!.strengths.reasoning).toBe(0)
    // A model without an ARC-AGI-3 Standard score keeps Epoch's reasoning: the missing score is not a 0.
    const opus = normalizeProfiles([{ id: 'o', route: { provider: 'p', model: 'claude-opus-5.5' } }], policy).profiles
    const epochOpus: BoardSnapshot = { ...epoch, rows: [row('claude-opus-5.5', { 'ARC-AGI-2': 90 }), row('other-model', { 'ARC-AGI-2': 10 })] }
    const reports = calibrateInOrder(opus, [{ id: 'arcprize', snapshot: arc, aliases: {}, opts }, { id: 'epoch', snapshot: epochOpus, aliases: {}, opts }])
    expect(opus[0]!.strengths.reasoning).toBe(5)
    expect(reports[1]!.report.applied).toEqual([])
  })

  it('applies the date-version guard, pinned and version watch to its rows', () => {
    const rows = rowsFromArc(PAGE).rows
    // The board lists DeepSeek V4.1 Flash and its 1017 release: an undated name takes neither.
    for (const segment of [true, false]) {
      const r = matchProfiles([prof('flash', 'deepseek-v4.1-flash')], rows, {}, 's', { segment })
      expect(r.matches.size).toBe(0)
      expect(r.warnings[0]).toContain('DeepSeek V4.1 Flash 1017')
    }
    // A name or alias that states the version takes exactly that row.
    expect(matchProfiles([prof('flash', 'deepseek-v4.1-flash-1017')], rows, {}, 's', {}).matches.get('flash')?.model).toBe('DeepSeek V4.1 Flash 1017')
    const later = [...rows, row('DeepSeek V4.1 Flash 1214', { [ARC_CATEGORY]: 12 })]
    const blocked = calibrate([prof('flash', 'gw-flash')], snapshotOf(later), { flash: ['DeepSeek V4.1 Flash 1017'] }, opts)
    expect(blocked.applied).toEqual([])
    expect(blocked.warnings.join('\n')).toMatch(/绑定 DeepSeek V4\.1 Flash 1017，榜上已有更新的 DeepSeek V4\.1 Flash 1214[\s\S]*leaderboards\.arcprize\.pinned/)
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
  it('writes the cache only after a usable page, atomically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-arc-cache-'))
    const cacheFile = join(dir, 'arcprize.json')
    const down = await loadSnapshot(arcPrizeAdapter, { fetch: fakeFetch({}), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(down.snapshot).toBeUndefined()
    expect(down.warnings.join('\n')).toMatch(/ARC Prize 拉取失败（GET .*leaderboard → 404），改用本地缓存。/)
    // A page that loads but has no table is a failure too, not an empty board.
    const changed = await loadSnapshot(arcPrizeAdapter, { fetch: fakeFetch({ [ARC_URL]: '<html><body>maintenance</body></html>' }), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(changed.snapshot).toBeUndefined()
    expect(changed.warnings.join('\n')).toContain('page layout changed')
    expect(readdirSync(dir)).toEqual([])
    const ok = await loadSnapshot(arcPrizeAdapter, { fetch: fakeFetch({ [ARC_URL]: PAGE }), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(ok).toMatchObject({ fromCache: false })
    expect(readdirSync(dir)).toEqual(['arcprize.json'])
    const saved = readFileSync(cacheFile, 'utf8')
    expect(JSON.parse(saved).snapshot).toMatchObject({ source: 'arcprize', release: '2026-11-17' })
    // A later failure keeps the old cache byte for byte and serves it.
    const again = await loadSnapshot(arcPrizeAdapter, { fetch: fakeFetch({ [ARC_URL]: '<html></html>' }), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(again).toMatchObject({ fromCache: true, refreshFailed: true })
    expect(again.snapshot?.rows).toHaveLength(7)
    expect(readFileSync(cacheFile, 'utf8')).toBe(saved)
    expect(readdirSync(dir)).toEqual(['arcprize.json'])
  })
})

describe('config and wiring', () => {
  const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
  const epochCache = (dir: string): void => {
    const snapshot: BoardSnapshot = { source: 'epoch', release: '2026-12-01', fetchedAt: '2026-12-01T00:00:00.000Z', urls: [], license: '', rows: [row('claude-fable-5.2', { 'ARC-AGI-2': 10, 'MirrorCode': 10 }), row('other-model', { 'ARC-AGI-2': 90, 'MirrorCode': 90 })], mapping: EPOCH_MAPPING }
    writeFileSync(join(dir, 'epoch.json'), JSON.stringify({ savedAt: '2026-12-01T00:00:00.000Z', snapshot }), 'utf8')
  }
  const make = (dir: string, arc: Record<string, unknown>, epoch: boolean) => Config({
    catalogAutofill: false, ledger: { file: '' },
    profiles: [
      { id: 'fable', route: { provider: 'p', model: 'claude-fable-5.2' } },
      { id: 'mine', route: { provider: 'p', model: 'claude-fable-5.2' }, strengths: { reasoning: 1 } },
    ],
    leaderboards: { epoch: { enabled: epoch, cacheFile: join(dir, 'epoch.json') }, arcprize: { cacheFile: join(dir, 'arc.json'), ...arc } },
  } as never) as never
  const byId = (swarm: Swarm, id: string) => swarm.profiles.find(p => p.id === id)!

  it('defaults: off, shaped like the Epoch source', () => {
    const c = Config({} as never) as unknown as import('../src/config.ts').Config
    expect(c.leaderboards.arcprize).toMatchObject({ enabled: false, refresh: 'manual', maxAgeDays: 7, cacheFile: '$DSH_HOME/.dsh-swarm/cache/arcprize.json', aliases: {}, match: 'segment', pinned: [], timeoutMs: 30_000 })
    expect(Object.keys(c.leaderboards.arcprize).sort()).toEqual(Object.keys(c.leaderboards.epoch).sort())
  })

  it('makes no request while disabled, on a refresh or at startup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-arc-off-'))
    epochCache(dir)
    const fetch = fakeFetch({ [ARC_URL]: PAGE })
    const off = new Swarm(ctx, make(dir, {}, false), fetch)
    expect(off.boardStartupRefresh('arcprize')).toBe('if-stale')
    await off.loadProfiles({ refreshLeaderboard: true, refreshPrices: true })
    await off.loadProfiles({ refreshLeaderboard: off.startupRefresh(), refreshEpoch: off.epochStartupRefresh(), refreshBoards: { terminalbench: true, arcprize: true }, refreshVersions: 'if-stale' })
    expect(fetch.calls).toEqual([])
    expect(readdirSync(dir)).toEqual(['epoch.json'])
    expect(byId(off, 'fable').strengths.reasoning).toBeUndefined()
    off.dispose()
    // With Epoch on (cache only here) reasoning is Epoch's, and still nothing is requested for ARC Prize.
    const epochOnly = new Swarm(ctx, make(dir, {}, true), fetch)
    await epochOnly.loadProfiles({ refreshBoards: { arcprize: true } })
    expect(fetch.calls).toEqual([])
    expect(byId(epochOnly, 'fable').strengths.reasoning).toBe(0)
    epochOnly.dispose()
  })

  it('enabled: reasoning comes from ARC Prize over Epoch, user values stay, the cache is written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-arc-on-'))
    epochCache(dir)
    const fetch = fakeFetch({ [ARC_URL]: PAGE })
    const on = new Swarm(ctx, make(dir, { enabled: true }, true), fetch)
    const warnings = await on.loadProfiles({ refreshBoards: { arcprize: true } })
    expect(fetch.calls).toEqual([ARC_URL])
    expect([byId(on, 'fable').strengths.reasoning, byId(on, 'fable').strengths.coding, byId(on, 'fable').strengths.agentic]).toEqual([5, 0, 0])
    expect(byId(on, 'mine').strengths.reasoning).toBe(1)
    expect(on.boardOrigins.fable).toMatchObject({ 'strengths.coding': { source: 'epoch', model: 'claude-fable-5.2' }, 'strengths.reasoning': { source: 'arcprize', model: 'Claude Fable 5.2' } })
    expect(warnings).toContain('ARC Prize 2026-11-17：fable ← Claude Fable 5.2（reasoning）')
    expect(warnings.some(w => w.startsWith('Epoch 2026-12-01：fable ← claude-fable-5.2（'))).toBe(true)
    expect(warnings.join('\n')).toContain('ARC Prize 榜单有 1 行没有采用：Tufa Labs (ARC Prize 2026)')
    expect(readdirSync(dir).sort()).toEqual(['arc.json', 'epoch.json'])
    on.dispose()
    // Next start with a fresh cache: no request, same result.
    const offline = fakeFetch({})
    const cached = new Swarm(ctx, make(dir, { enabled: true }, true), offline)
    await cached.loadProfiles({ refreshEpoch: false, refreshBoards: { arcprize: cached.boardStartupRefresh('arcprize') } })
    expect(offline.calls).toEqual([])
    expect(byId(cached, 'fable').strengths.reasoning).toBe(5)
    cached.dispose()
    // The configured mapping applies to the cached snapshot too.
    const remapped = new Swarm(ctx, make(dir, { enabled: true, mapping: { 'ARC-AGI-3 Standard': { math: 1 } } }, true), offline)
    await remapped.loadProfiles({})
    expect([byId(remapped, 'fable').strengths.reasoning, byId(remapped, 'fable').strengths.math]).toEqual([0, 5])
    remapped.dispose()
  })

  it('a failed fetch leaves the profiles on Epoch and writes no cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-arc-fail-'))
    epochCache(dir)
    const fetch = fakeFetch({})
    const swarm = new Swarm(ctx, make(dir, { enabled: true }, true), fetch)
    const warnings = await swarm.loadProfiles({ refreshBoards: { arcprize: true } })
    expect(fetch.calls).toEqual([ARC_URL])
    expect(warnings.join('\n')).toContain('ARC Prize 拉取失败')
    expect(warnings).toContain('ARC Prize 没有本地缓存。')
    expect(byId(swarm, 'fable').strengths.reasoning).toBe(0)
    expect(readdirSync(dir)).toEqual(['epoch.json'])
    swarm.dispose()
  })
})
