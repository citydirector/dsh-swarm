/**
 * Terminal-Bench adapter: submission listing, per-model rows, the adapter over a fake fetch, calibration
 * order against Epoch, the date-version guard, the cache and the wiring in the swarm.
 * Fixtures under tests/fixtures/terminal-bench are submission files of harbor-framework/terminal-bench
 * (fetched 2026-12-15) with the `trials` list cut to its first two ids; listing.json holds the matching
 * entries of the GitHub contents listing with a subset of their keys. Cases the board has no example of
 * (two submissions of one model, a missing score) are derived from a fixture in the test. No network.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listSubmissionFiles, rowsFromSubmissions, submissionModel, TB_BOARD, TB_CATEGORY, TB_DROP_REASONS, TB_LICENSE, TB_LIST_URL, TB_MAPPING, TB_RAW_BASE, terminalBenchAdapter } from '../src/leaderboard/terminal-bench.ts'
import { ADAPTERS, calibrate, calibrateInOrder, LEADERBOARD_ORDER, loadSnapshot, matchProfiles, versionBase } from '../src/leaderboard/calibrate.ts'
import { EPOCH_MAPPING } from '../src/leaderboard/epoch.ts'
import type { BoardRow, BoardSnapshot, FetchLike } from '../src/leaderboard/types.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const opts = { fillPrice: false, thresholds: policy.tierThresholds }

const FIXTURES = join(import.meta.dirname, 'fixtures', 'terminal-bench')
const fx = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8')
const NAMES = readdirSync(FIXTURES).filter(n => n !== 'listing.json').sort()
const submissions = (): Map<string, string> => new Map(NAMES.map(n => [n, fx(n)]))

const DS_1017_ON_40 = '2026-10-31-deepseek-v4-1-flash-1017-max-claude-code.json'
const FABLE = '2026-11-10-anthropic-claude-fable-5-2-max-claude-code.json'
const HY4_ON_40 = '2026-11-12-4-0-0-openrouter-tencent-hy4-preview-max-claude-code.json'
const DS_1017 = '2026-11-12-4-1-0-deepseek-v4-1-flash-1017-max-claude-code-regrade.json'
const DS_PRO = '2026-11-12-4-1-0-deepseek-v4-pro-0813-max-claude-code-regrade.json'
const GLM = '2026-11-12-4-1-0-glm-5-3-flash-max-claude-code-regrade.json'
const HY4 = '2026-11-15-4-1-0-hy4-preview-regrade.json'
const ERGO = '2026-12-03-4-1-0-bedrock-global-amazon-ergo-1-0-max-mini-swe-agent.json'
const ASTRA = '2026-12-12-4-1-0-openai-gpt-6-3-astra-max-codex.json'

/** A fixture submission with fields changed, as JSON text. */
function derive(file: string, patch: (submission: any) => void): string {
  const submission = JSON.parse(fx(file))
  patch(submission)
  return JSON.stringify(submission)
}

type FakeFetch = FetchLike & { calls: string[]; signals: Array<AbortSignal | undefined> }
function fakeFetch(map: Record<string, string>): FakeFetch {
  const calls: string[] = []
  const signals: Array<AbortSignal | undefined> = []
  const f = (async (url: string, init?: { signal?: AbortSignal }) => {
    calls.push(url)
    signals.push(init?.signal)
    const body = map[url]
    return { ok: body !== undefined, status: body !== undefined ? 200 : 404, text: async () => body ?? '' }
  }) as FakeFetch
  f.calls = calls
  f.signals = signals
  return f
}
const net = (): Record<string, string> => ({ [TB_LIST_URL]: fx('listing.json'), ...Object.fromEntries(NAMES.map(n => [TB_RAW_BASE + n, fx(n)])) })

const row = (model: string, scores: Record<string, number> = {}): BoardRow => ({ model, scores })
const prof = (id: string, model: string) => normalizeProfiles([{ id, route: { provider: 'p', model } }], policy).profiles[0]!
const snapshotOf = (rows: BoardRow[]): BoardSnapshot => ({ source: 'terminalbench', release: TB_BOARD, fetchedAt: 't', urls: [], license: TB_LICENSE, rows, mapping: TB_MAPPING })

describe('submission listing', () => {
  it('keeps the .json file names of the listing, sorted', () => {
    expect(listSubmissionFiles(fx('listing.json'))).toEqual(NAMES)
    expect(NAMES).toHaveLength(9)
    const mixed = JSON.stringify([{ name: 'b.json', type: 'file' }, { name: 'a.json', type: 'file' }, { name: 'a.json', type: 'file' }, { name: 'runs', type: 'dir' }, { name: 'notes.md', type: 'file' }])
    expect(listSubmissionFiles(mixed)).toEqual(['a.json', 'b.json'])
  })

  it('rejects an API error object, text that is not JSON, and a listing without usable names', () => {
    expect(() => listSubmissionFiles('{"message":"API rate limit exceeded for 203.0.113.7."}')).toThrow(/not an array: API rate limit exceeded/)
    expect(() => listSubmissionFiles('<html>')).toThrow(/not JSON/)
    expect(() => listSubmissionFiles('[]')).toThrow(/no \.json files/)
    // A directory named like a file, and names that would leave the submissions directory.
    const unsafe = JSON.stringify([{ name: 'x.json', type: 'dir' }, { name: '../x.json', type: 'file' }, { name: 'a/b.json', type: 'file' }, { name: '.json', type: 'file' }, { name: 7, type: 'file' }])
    expect(() => listSubmissionFiles(unsafe)).toThrow(/no \.json files/)
  })
})

describe('model name of a submission', () => {
  it('takes the API id without provider prefixes, else the display name in lower case with hyphens', () => {
    expect(submissionModel({ source_filter: { model_name: 'openrouter/deepseek/deepseek-v4-pro-0813' } })).toBe('deepseek-v4-pro-0813')
    expect(submissionModel({ source_filter: { model_name: 'anthropic/claude-opus-5-5' }, metadata: { model_display: { label: 'Opus 5.5' } } })).toBe('claude-opus-5-5')
    expect(submissionModel({ source_filter: { model_name: 'fusion' } })).toBe('fusion')
    expect(submissionModel({ source_filter: { model_name: null }, metadata: { model_display: { label: 'DeepSeek V4.1 Flash 1017' } } })).toBe('deepseek-v4.1-flash-1017')
    expect(submissionModel({ source_filter: { model_name: ' / ' }, metadata: { model_display: { label: ' Opus  5.5 ' } } })).toBe('opus-5.5')
    expect(submissionModel({})).toBeUndefined()
    expect(submissionModel({ source_filter: { model_name: 42 }, metadata: { model_display: { label: '  ' } } })).toBeUndefined()
  })
})

describe('rows from submissions', () => {
  it('reads the 4.1 board by the leaderboard field, one row per model', () => {
    const { rows, skipped, otherBoards } = rowsFromSubmissions(submissions())
    expect(Object.fromEntries(rows.map(r => [r.model, r.scores[TB_CATEGORY]]))).toEqual({
      'claude-fable-5-2': 65.76,
      'deepseek-v4.1-flash-1017': 38.48,
      'deepseek-v4-pro-0813': 6.67,
      'glm-5.3-flash': 36.97,
      'hy4-preview': 19.09,
      'gpt-6.3-astra': 68.18,
    })
    // The field decides, not the file name: this 4.1 file has no `4-1-0` in its name.
    expect(FABLE).not.toContain('4-1-0')
    expect(rows.find(r => r.model === 'claude-fable-5-2')?.source).toBe(FABLE)
    // The same model scores higher on 4.0 (40 and 19.39); those files are another board, not a better result.
    expect(JSON.parse(fx(DS_1017_ON_40)).metrics.accuracy).toBe(40)
    expect(rows.find(r => r.model === 'deepseek-v4.1-flash-1017')?.source).toBe(DS_1017)
    expect(otherBoards).toBe(2)
    expect(skipped).toEqual([`${ERGO}: 1 trial(s) disqualified for harness_cheating; the submission is not used`])
  })

  it('drops a submission with a harness_cheating trial and keeps one with reward_hacking trials', () => {
    expect(TB_DROP_REASONS).toEqual(['harness_cheating'])
    const reasons = (file: string): string[] => (JSON.parse(fx(file)).disqualified_trials as Array<{ reason: string }>).map(d => d.reason)
    expect(reasons(ERGO)).toEqual(['harness_cheating', 'reward_hacking', 'reward_hacking'])
    expect(reasons(DS_PRO)).toEqual(['reward_hacking', 'reward_hacking'])
    const { rows, skipped } = rowsFromSubmissions(new Map([[ERGO, fx(ERGO)], [DS_PRO, fx(DS_PRO)]]))
    expect(rows.map(r => r.model)).toEqual(['deepseek-v4-pro-0813'])
    expect(skipped).toHaveLength(1)
    // Without the harness finding the same file is an ordinary row.
    const cleared = derive(ERGO, (s) => { s.disqualified_trials = s.disqualified_trials.filter((d: { reason: string }) => d.reason !== 'harness_cheating') })
    expect(rowsFromSubmissions(new Map([[ERGO, cleared]])).rows).toEqual([{ model: 'global.amazon.ergo-1.0', scores: { [TB_CATEGORY]: 33.94 }, source: ERGO }])
    // Only dropped submissions: nothing usable.
    expect(() => rowsFromSubmissions(new Map([[ERGO, fx(ERGO)]]))).toThrow(/no usable Terminal-Bench 4-1-0 submission among 1 file\(s\): .*harness_cheating/)
  })

  it('keeps the best accuracy over several submissions of one model, wherever it is listed', () => {
    const files = new Map([
      ['a-max.json', fx(GLM)],
      ['b-high.json', derive(GLM, (s) => { s.metadata.reasoning_effort = 'high'; s.metrics.accuracy = 41.5 })],
      ['c-none.json', derive(GLM, (s) => { s.metadata.reasoning_effort = 'none'; s.metadata.agent_display.label = 'mini-swe-agent'; s.metrics.accuracy = 35.76 })],
    ])
    expect(rowsFromSubmissions(files).rows).toEqual([{ model: 'glm-5.3-flash', scores: { [TB_CATEGORY]: 41.5 }, source: 'b-high.json' }])
  })

  it('keeps dated releases of one model apart, under names the version guard reads', () => {
    const later = derive(DS_1017, (s) => { s.metadata.model_display.label = 'DeepSeek V4.1 Flash 1214'; s.metadata.date = '2026-12-14'; s.metrics.accuracy = 45.15 })
    const { rows } = rowsFromSubmissions(new Map([[DS_1017, fx(DS_1017)], ['later.json', later], [DS_PRO, fx(DS_PRO)]]))
    expect(rows.map(r => [r.model, r.scores[TB_CATEGORY]])).toEqual([['deepseek-v4.1-flash-1017', 38.48], ['deepseek-v4.1-flash-1214', 45.15], ['deepseek-v4-pro-0813', 6.67]])
    expect(rows.map(r => versionBase(r.model))).toEqual([
      { base: 'deepseek-v4.1-flash', version: '1017' },
      { base: 'deepseek-v4.1-flash', version: '1214' },
      { base: 'deepseek-v4-pro', version: '0813' },
    ])
  })

  it('never reads a missing or malformed score as 0, and keeps a real 0', () => {
    const broken: Array<[string, (s: any) => void]> = [
      ['missing', (s) => { delete s.metrics.accuracy }],
      ['null', (s) => { s.metrics.accuracy = null }],
      ['empty', (s) => { s.metrics.accuracy = '' }],
      ['text', (s) => { s.metrics.accuracy = '40' }],
      ['above', (s) => { s.metrics.accuracy = 100.5 }],
      ['negative', (s) => { s.metrics.accuracy = -1 }],
      ['no-metrics', (s) => { delete s.metrics }],
      ['no-trials', (s) => { s.metrics.accuracy = 0; s.metrics.n_trials = 0 }],
      ['no-model', (s) => { s.source_filter.model_name = null; delete s.metadata.model_display }],
    ]
    for (const [name, patch] of broken) {
      const { rows, skipped } = rowsFromSubmissions(new Map([[`${name}.json`, derive(GLM, patch)], [FABLE, fx(FABLE)]]))
      expect([name, rows.map(r => r.model)]).toEqual([name, ['claude-fable-5-2']])
      expect([name, skipped.length, skipped[0]?.startsWith(`${name}.json: `)]).toEqual([name, 1, true])
    }
    const zero = rowsFromSubmissions(new Map([['zero.json', derive(GLM, (s) => { s.metrics.accuracy = 0 })]]))
    expect(zero.rows).toEqual([{ model: 'glm-5.3-flash', scores: { [TB_CATEGORY]: 0 }, source: 'zero.json' }])
    expect(zero.skipped).toEqual([])
  })

  it('reports unreadable files and throws when the board has no usable submission', () => {
    const { rows, skipped } = rowsFromSubmissions(new Map([['bad.json', '{"metrics":'], ['list.json', '[]'], [ASTRA, fx(ASTRA)]]))
    expect(rows.map(r => r.model)).toEqual(['gpt-6.3-astra'])
    expect(skipped).toEqual(['bad.json: not valid JSON', 'list.json: not a JSON object'])
    expect(() => rowsFromSubmissions(new Map([[HY4_ON_40, fx(HY4_ON_40)], [DS_1017_ON_40, fx(DS_1017_ON_40)]]))).toThrow(/no usable Terminal-Bench 4-1-0 submission among 2 file\(s\)$/)
    // Another board is selected by the same field; a file without the field belongs to none.
    const old = rowsFromSubmissions(submissions(), '4-0-0')
    expect(old.rows).toEqual([{ model: 'hy4-preview', scores: { [TB_CATEGORY]: 19.39 }, source: HY4_ON_40 }])
    expect(old.otherBoards).toBe(8)
    expect(rowsFromSubmissions(submissions()).rows.find(r => r.model === 'hy4-preview')?.source).toBe(HY4)
  })
})

describe('terminalBenchAdapter', () => {
  it('is registered and reads the listing, then every file, under one deadline', async () => {
    expect(ADAPTERS.terminalbench).toBe(terminalBenchAdapter)
    expect(terminalBenchAdapter).toMatchObject({ id: 'terminalbench', implemented: true, license: TB_LICENSE })
    const fetch = fakeFetch(net())
    const snap = await terminalBenchAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, {})
    expect(fetch.calls[0]).toBe(TB_LIST_URL)
    expect(fetch.calls.slice(1).sort()).toEqual(NAMES.map(n => TB_RAW_BASE + n))
    expect(new Set(fetch.signals).size).toBe(1)
    expect(fetch.signals[0]).toBeInstanceOf(AbortSignal)
    expect(snap).toMatchObject({ source: 'terminalbench', release: '4-1-0', urls: [TB_LIST_URL, TB_RAW_BASE], license: TB_LICENSE, mapping: TB_MAPPING })
    expect(snap.license).toContain('Apache-2.0')
    expect(snap.rows).toHaveLength(6)
    expect(snap.rows.find(r => r.model === 'gpt-6.3-astra')?.scores).toEqual({ 'Terminal-Bench 4.1': 68.18 })
    expect(snap.skipped).toHaveLength(1)
    const custom = await terminalBenchAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { 'Terminal-Bench 4.1': { agentic: 1, coding: 0.5 } } })
    expect(custom.mapping).toEqual({ 'Terminal-Bench 4.1': { agentic: 1, coding: 0.5 } })
    // A malformed mapping falls back to the default rather than failing.
    expect((await terminalBenchAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { x: { y: 'a' } } })).mapping).toBe(TB_MAPPING)
  })

  it('fetches at most 8 files at a time', async () => {
    const map = net()
    let inFlight = 0
    let peak = 0
    const fetch: FetchLike = async (url) => {
      if (url !== TB_LIST_URL) {
        inFlight++
        peak = Math.max(peak, inFlight)
        await new Promise(resolve => setTimeout(resolve, 5))
        inFlight--
      }
      return { ok: true, status: 200, text: async () => map[url]! }
    }
    const snap = await terminalBenchAdapter.fetchSnapshot({ fetch, timeoutMs: 5000 }, {})
    expect(snap.rows).toHaveLength(6)
    expect(peak).toBe(8)
  })

  it('fails as a whole on a failed listing or a single missing file, and stops starting requests', async () => {
    const none = fakeFetch({})
    await expect(terminalBenchAdapter.fetchSnapshot({ fetch: none, timeoutMs: 1000 }, {})).rejects.toThrow(/contents\/leaderboard\/submissions → 404/)
    expect(none.calls).toEqual([TB_LIST_URL])
    const partial = net()
    delete partial[TB_RAW_BASE + NAMES[0]!]
    const fetch = fakeFetch(partial)
    await expect(terminalBenchAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, {})).rejects.toThrow(new RegExp(`${NAMES[0]!.replaceAll('.', '\\.')} → 404`))
    // The ninth file waits for a free slot and is never requested after the failure.
    expect(fetch.calls).toHaveLength(9)
    const rateLimited = fakeFetch({ [TB_LIST_URL]: '{"message":"API rate limit exceeded"}' })
    await expect(terminalBenchAdapter.fetchSnapshot({ fetch: rateLimited, timeoutMs: 1000 }, {})).rejects.toThrow(/API rate limit exceeded/)
  })
})

describe('calibration from Terminal-Bench', () => {
  it('scales accuracy to 0–5 by percentile rank within the board and writes agentic only', () => {
    const snap = snapshotOf(rowsFromSubmissions(submissions()).rows)
    const { profiles } = normalizeProfiles(['gpt-6.3-astra', 'claude-fable-5-2', 'deepseek-v4.1-flash-1017', 'glm-5.3-flash', 'hy4-preview', 'deepseek-v4-pro-0813']
      .map((model, i) => ({ id: `p${i}`, route: { provider: 'p', model } })), policy)
    const report = calibrate(profiles, snap, {}, opts)
    // Accuracies 6.67, 19.09, 36.97, 38.48, 65.76, 68.18: rank / 5 × 5.
    expect(profiles.map(p => p.strengths.agentic)).toEqual([5, 4, 3, 2, 1, 0])
    expect(profiles.every(p => p.provenance['strengths.agentic'] === 'leaderboard')).toBe(true)
    expect(profiles.map(p => p.strengths.coding)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined])
    expect(report.applied.map(a => a.keys)).toEqual([['agentic'], ['agentic'], ['agentic'], ['agentic'], ['agentic'], ['agentic']])
  })

  it('calibrates after Epoch, so agentic comes from Terminal-Bench and the rest stays Epoch\'s', () => {
    expect(LEADERBOARD_ORDER).toEqual(['livebench', 'epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass'])
    const make = () => normalizeProfiles([
      { id: 'm', route: { provider: 'p', model: 'gpt-6.3-astra' } },
      { id: 'u', route: { provider: 'p', model: 'gpt-6.3-astra' }, strengths: { agentic: 1 } },
    ], policy).profiles
    // gpt-6.3-astra is bottom on Epoch MirrorCode (0) and top on Terminal-Bench (5).
    const epoch: BoardSnapshot = { source: 'epoch', release: 'e', fetchedAt: 't', urls: [], license: '', rows: [row('gpt-6.3-astra', { MirrorCode: 10 }), row('other-model', { MirrorCode: 90 })], mapping: { MirrorCode: { coding: 1, agentic: 1 } } }
    const tb = snapshotOf(rowsFromSubmissions(submissions()).rows)
    const profiles = make()
    const out = calibrateInOrder(profiles, [{ id: 'terminalbench', snapshot: tb, aliases: {}, opts }, { id: 'epoch', snapshot: epoch, aliases: {}, opts }])
    expect(out.map(o => o.source.id)).toEqual(['epoch', 'terminalbench'])
    expect([profiles[0]!.strengths.coding, profiles[0]!.strengths.agentic]).toEqual([0, 5])
    // A user-written value is never overwritten, by either board.
    expect([profiles[1]!.strengths.coding, profiles[1]!.strengths.agentic]).toEqual([0, 1])
    expect(profiles[1]!.provenance['strengths.agentic']).toBe('user')
    // Epoch alone: its agentic value stays.
    const solo = make()
    calibrateInOrder(solo, [{ id: 'epoch', snapshot: epoch, aliases: {}, opts }])
    expect(solo[0]!.strengths.agentic).toBe(0)
    // A model Terminal-Bench does not list keeps Epoch's agentic.
    const other = normalizeProfiles([{ id: 'o', route: { provider: 'p', model: 'other-model' } }], policy).profiles
    calibrateInOrder(other, [{ id: 'terminalbench', snapshot: tb, aliases: {}, opts }, { id: 'epoch', snapshot: epoch, aliases: {}, opts }])
    expect(other[0]!.strengths.agentic).toBe(5)
  })

  it('applies the date-version guard, pinned and version watch to its rows', () => {
    const later = derive(DS_1017, (s) => { s.metadata.model_display.label = 'DeepSeek V4.1 Flash 1214'; s.metrics.accuracy = 45.15 })
    const one = rowsFromSubmissions(submissions()).rows
    const two = rowsFromSubmissions(new Map([...submissions(), ['later.json', later]])).rows
    // An undated profile name never takes the dated row, exact or by segment.
    for (const segment of [true, false]) {
      const r = matchProfiles([prof('flash', 'deepseek-v4.1-flash')], one, {}, 's', { segment })
      expect(r.matches.size).toBe(0)
    }
    expect(matchProfiles([prof('flash', 'deepseek-v4.1-flash')], one, {}, 's', { segment: true }).warnings[0]).toContain('只有带日期版本的 deepseek-v4.1-flash-1017')
    // An alias bound to the older release is not applied once the board lists a newer one, unless pinned.
    const blocked = calibrate([prof('flash', 'gw-flash')], snapshotOf(two), { flash: ['deepseek-v4.1-flash-1017'] }, opts)
    expect(blocked.applied).toEqual([])
    expect(blocked.warnings.join('\n')).toMatch(/绑定 deepseek-v4\.1-flash-1017，榜上已有更新的 deepseek-v4\.1-flash-1214[\s\S]*leaderboards\.terminalbench\.pinned/)
    const kept = calibrate([prof('flash', 'gw-flash')], snapshotOf(two), { flash: ['deepseek-v4.1-flash-1017'] }, { ...opts, pinned: ['flash'] })
    expect(kept.applied.map(a => a.model)).toEqual(['deepseek-v4.1-flash-1017'])
    // Version watch binds the profile to the row of the release served now.
    const served = { flash: { base: 'deepseek-v4-1-flash', version: '1214', date: '2026-12-14', source: 'models.dev', inferred: false } }
    const watched = calibrate([prof('flash', 'gw-flash')], snapshotOf(two), {}, { ...opts, served })
    expect(watched.applied.map(a => a.model)).toEqual(['deepseek-v4.1-flash-1214'])
    expect(watched.versionNotices.join('\n')).toContain('已对上榜上的 deepseek-v4.1-flash-1214')
    // The served release is not on the board yet: no row, the old one is not used instead.
    const missing = calibrate([prof('flash', 'gw-flash')], snapshotOf(one), {}, { ...opts, served })
    expect(missing.applied).toEqual([])
    expect(missing.versionNotices.join('\n')).toContain('榜上还没有 1214 的成绩')
  })
})

describe('cache', () => {
  it('writes the cache only after a complete fetch, atomically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-tb-cache-'))
    const cacheFile = join(dir, 'terminalbench.json')
    // Listing fails: nothing is written.
    const down = await loadSnapshot(terminalBenchAdapter, { fetch: fakeFetch({}), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(down.snapshot).toBeUndefined()
    expect(down.warnings.join('\n')).toMatch(/Terminal-Bench 拉取失败（GET .*submissions → 404），改用本地缓存。/)
    expect(readdirSync(dir)).toEqual([])
    // One file fails: still nothing, although the listing and eight files were read.
    const partial = net()
    delete partial[TB_RAW_BASE + NAMES[8]!]
    const half = await loadSnapshot(terminalBenchAdapter, { fetch: fakeFetch(partial), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(half.snapshot).toBeUndefined()
    expect(readdirSync(dir)).toEqual([])
    // A complete fetch writes the cache and leaves no temporary file.
    const ok = await loadSnapshot(terminalBenchAdapter, { fetch: fakeFetch(net()), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(ok).toMatchObject({ fromCache: false })
    expect(readdirSync(dir)).toEqual(['terminalbench.json'])
    const saved = readFileSync(cacheFile, 'utf8')
    expect(JSON.parse(saved).snapshot).toMatchObject({ source: 'terminalbench', release: '4-1-0' })
    // A later failure keeps the old cache byte for byte and serves it.
    const again = await loadSnapshot(terminalBenchAdapter, { fetch: fakeFetch({}), timeoutMs: 1000 }, {}, cacheFile, true)
    expect(again).toMatchObject({ fromCache: true, refreshFailed: true })
    expect(again.snapshot?.rows).toHaveLength(6)
    expect(readFileSync(cacheFile, 'utf8')).toBe(saved)
    expect(readdirSync(dir)).toEqual(['terminalbench.json'])
  })
})

describe('config and wiring', () => {
  const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
  const epochCache = (dir: string): void => {
    const snapshot: BoardSnapshot = { source: 'epoch', release: '2026-12-01', fetchedAt: '2026-12-01T00:00:00.000Z', urls: [], license: '', rows: [row('gpt-6.3-astra', { MirrorCode: 10 }), row('other-model', { MirrorCode: 90 })], mapping: EPOCH_MAPPING }
    writeFileSync(join(dir, 'epoch.json'), JSON.stringify({ savedAt: '2026-12-01T00:00:00.000Z', snapshot }), 'utf8')
  }
  const make = (dir: string, tb: Record<string, unknown>, epoch: boolean) => Config({
    catalogAutofill: false, ledger: { file: '' },
    profiles: [
      { id: 'astra', route: { provider: 'p', model: 'gpt-6.3-astra' } },
      { id: 'mine', route: { provider: 'p', model: 'gpt-6.3-astra' }, strengths: { agentic: 1 } },
    ],
    leaderboards: { epoch: { enabled: epoch, cacheFile: join(dir, 'epoch.json') }, terminalbench: { cacheFile: join(dir, 'tb.json'), ...tb } },
  } as never) as never
  const byId = (swarm: Swarm, id: string) => swarm.profiles.find(p => p.id === id)!

  it('defaults: off, shaped like the Epoch source', () => {
    const c = Config({} as never) as unknown as import('../src/config.ts').Config
    expect(c.leaderboards.terminalbench).toMatchObject({ enabled: false, refresh: 'manual', maxAgeDays: 7, cacheFile: '$DSH_HOME/.dsh-swarm/cache/terminalbench.json', aliases: {}, match: 'segment', pinned: [], timeoutMs: 30_000 })
    expect(Object.keys(c.leaderboards.terminalbench).sort()).toEqual(Object.keys(c.leaderboards.epoch).sort())
  })

  it('makes no request while disabled, on a refresh or at startup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-tb-off-'))
    epochCache(dir)
    const fetch = fakeFetch(net())
    const off = new Swarm(ctx, make(dir, {}, false), fetch)
    expect(off.boardStartupRefresh('terminalbench')).toBe('if-stale')
    await off.loadProfiles({ refreshLeaderboard: true, refreshPrices: true })
    await off.loadProfiles({ refreshLeaderboard: off.startupRefresh(), refreshEpoch: off.epochStartupRefresh(), refreshBoards: { terminalbench: true, arcprize: true }, refreshVersions: 'if-stale' })
    expect(fetch.calls).toEqual([])
    expect(existsSync(join(dir, 'tb.json'))).toBe(false)
    expect(byId(off, 'astra').strengths.agentic).toBeUndefined()
    off.dispose()
    // With Epoch on (cache only here) agentic is Epoch's, and still nothing is requested for Terminal-Bench.
    const epochOnly = new Swarm(ctx, make(dir, {}, true), fetch)
    await epochOnly.loadProfiles({ refreshBoards: { terminalbench: true } })
    expect(fetch.calls).toEqual([])
    expect(byId(epochOnly, 'astra').strengths.agentic).toBe(0)
    epochOnly.dispose()
  })

  it('enabled: agentic comes from Terminal-Bench over Epoch, user values stay, the cache is written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-tb-on-'))
    epochCache(dir)
    const fetch = fakeFetch(net())
    const on = new Swarm(ctx, make(dir, { enabled: true }, true), fetch)
    expect(on.boardStartupRefresh('terminalbench')).toBe('if-stale')
    const warnings = await on.loadProfiles({ refreshBoards: { terminalbench: true } })
    expect(fetch.calls[0]).toBe(TB_LIST_URL)
    expect(fetch.calls).toHaveLength(10)
    expect([byId(on, 'astra').strengths.coding, byId(on, 'astra').strengths.agentic]).toEqual([0, 5])
    expect(byId(on, 'mine').strengths.agentic).toBe(1)
    expect(on.boardOrigins.astra).toMatchObject({ 'strengths.coding': { source: 'epoch', model: 'gpt-6.3-astra' }, 'strengths.agentic': { source: 'terminalbench', model: 'gpt-6.3-astra' } })
    expect(warnings).toContain('Terminal-Bench 4-1-0：astra ← gpt-6.3-astra（agentic）')
    expect(warnings.some(w => w.startsWith('Epoch 2026-12-01：astra ← gpt-6.3-astra（'))).toBe(true)
    expect(warnings.join('\n')).toContain(`Terminal-Bench 有 1 条提交没有采用：${ERGO}`)
    expect(readdirSync(dir).sort()).toEqual(['epoch.json', 'tb.json'])
    on.dispose()
    // Next start with a fresh cache: no request, same result.
    const offline = fakeFetch({})
    const cached = new Swarm(ctx, make(dir, { enabled: true }, true), offline)
    await cached.loadProfiles({ refreshEpoch: false, refreshBoards: { terminalbench: cached.boardStartupRefresh('terminalbench') } })
    expect(offline.calls).toEqual([])
    expect(byId(cached, 'astra').strengths.agentic).toBe(5)
    cached.dispose()
    // refresh: 'startup' fetches on every start.
    const eager = new Swarm(ctx, make(dir, { enabled: true, refresh: 'startup' }, true), offline)
    expect(eager.boardStartupRefresh('terminalbench')).toBe(true)
    eager.dispose()
  })

  it('a failed fetch leaves the profiles on Epoch and writes no cache', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-tb-fail-'))
    epochCache(dir)
    const fetch = fakeFetch({})
    const swarm = new Swarm(ctx, make(dir, { enabled: true }, true), fetch)
    const warnings = await swarm.loadProfiles({ refreshBoards: { terminalbench: true } })
    expect(fetch.calls).toEqual([TB_LIST_URL])
    expect(warnings.join('\n')).toContain('Terminal-Bench 拉取失败')
    expect(warnings).toContain('Terminal-Bench 没有本地缓存。')
    expect(byId(swarm, 'astra').strengths.agentic).toBe(0)
    expect(readdirSync(dir)).toEqual(['epoch.json'])
    swarm.dispose()
  })
})
