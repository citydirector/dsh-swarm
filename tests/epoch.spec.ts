/**
 * Epoch AI adapter: ZIP reading, benchmark CSV rows, calibration, source order and the date-version
 * guard in matching. Fixtures are built in the test (zlib.deflateRawSync for the archive); no network.
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { crc32, EPOCH_DATA_URL, EPOCH_LICENSE, EPOCH_MAPPING, epochAdapter, parseCsvRecords, readZip, rowsFromEpoch, splitModelVersion, ZIP_MAX_BYTES } from '../src/leaderboard/epoch.ts'
import { ADAPTERS, calibrate, calibrateInOrder, matchProfiles, versionBase } from '../src/leaderboard/calibrate.ts'
import type { BoardRow, BoardSnapshot, FetchLike } from '../src/leaderboard/types.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { Config, DEFAULT_TASK_TYPES } from '../src/config.ts'
import { KNOWN_STRENGTHS } from '../src/types.ts'
import { Swarm } from '../src/swarm.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }

/** Minimal ZIP writer: local headers, central directory, end record; method 0 (stored) or 8 (deflate). */
function makeZip(entries: Array<{ name: string; text: string; method?: number }>): Uint8Array {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const e of entries) {
    const name = enc.encode(e.name)
    const data = enc.encode(e.text)
    const method = e.method ?? 8
    const body = method === 8 ? new Uint8Array(deflateRawSync(data)) : data
    const crc = crc32(data)
    const local = new Uint8Array(30 + name.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, method, true)
    lv.setUint32(14, crc, true); lv.setUint32(18, body.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, name.length, true)
    local.set(name, 30)
    const dir = new Uint8Array(46 + name.length)
    const dv = new DataView(dir.buffer)
    dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true); dv.setUint16(10, method, true)
    dv.setUint32(16, crc, true); dv.setUint32(20, body.length, true); dv.setUint32(24, data.length, true); dv.setUint16(28, name.length, true)
    dv.setUint32(42, offset, true)
    dir.set(name, 46)
    parts.push(local, body); central.push(dir)
    offset += local.length + body.length
  }
  const size = central.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true)
  ev.setUint32(12, size, true); ev.setUint32(16, offset, true)
  const all = [...parts, ...central, end]
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of all) { out.set(p, at); at += p.length }
  return out
}

const METADATA = [
  'benchmark,in_eci,source_file,score_column,scale,random_baseline,score_ceiling,release_date,superseded_by',
  'MirrorCode,True,mirrorcode.csv,Best score (across scorers),1.0,0.0,1.0,2026-06-26,',
  'FrontierMath-Tiers-1-3-v2-Private,True,frontiermath_tiers_1_3_v2.csv,Best score (across scorers),1.0,0.0,0.95,2026-06-12,',
  'ARC-AGI-2,True,arc_agi_2_external.csv,Score,1.0,0.0,1.0,2025-03-24,',
  'Furniture Assembly,True,,Best score (across scorers),1.0,0.3,1.0,2026-09-23,',
].join('\n')

// Quoted fields with commas and a line break, as in the published files; best effort not listed last.
const MIRRORCODE = [
  'Model version,mean_score,Best score (across scorers),Organization,Training compute notes,id',
  'alpha-1_high,0.5,0.5,"Org, Inc.","estimated from a, b',
  'and c",id1',
  'alpha-1_max,0.8,0.8,Org,,id2',
  'alpha-1_low,0.3,0.3,Org,,id3',
  'beta-2_max,0.6,0.6,Org,,id4',
  'deepseek-v4.1-flash-1017_high,0.45,0.45,Org,,id5',
  'deepseek-v4.1-flash-1017_max,0.4,0.4,Org,,id6',
  'deepseek-v4.1-flash_none,0.2,0.2,Org,,id7',
  'plain-model,0.1,0.1,Org,,id8',
  'empty-only_high,,,Org,,id9',
  'bad-only_high,n/a,n/a,Org,,id10',
].join('\n')

const ARC = ['Model version,Score,Notes', 'alpha-1_max,0.9,"x, y"', 'beta-2_xhigh,0.1,'].join('\n')

const fixtureFiles = () => new Map([['benchmark_metadata.csv', METADATA], ['mirrorcode.csv', MIRRORCODE], ['arc_agi_2_external.csv', ARC]])
const fixtureZip = () => makeZip([...fixtureFiles()].map(([name, text]) => ({ name, text })))

function fakeFetch(map: Record<string, string | Uint8Array>, opts: { noArrayBuffer?: boolean } = {}): FetchLike & { calls: string[] } {
  const calls: string[] = []
  const f = (async (url: string) => {
    calls.push(url)
    const body = map[url]
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
    return {
      ok: body !== undefined, status: body !== undefined ? 200 : 404,
      text: async () => typeof body === 'string' ? body : '',
      ...opts.noArrayBuffer ? {} : { arrayBuffer: async () => (bytes ?? new Uint8Array()).slice().buffer as ArrayBuffer },
    }
  }) as FetchLike & { calls: string[] }
  f.calls = calls
  return f
}

const row = (model: string, scores: Record<string, number> = {}): BoardRow => ({ model, scores })

describe('readZip', () => {
  it('CRC-32 matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xCBF43926)
  })

  it('reads stored and deflate entries as UTF-8 text', () => {
    const files = readZip(makeZip([{ name: 'README.md', text: 'Epoch AI, ‘Capabilities & benchmarking’', method: 0 }, { name: 'a.csv', text: 'h\n"1,2\n3"\n', method: 8 }]))
    expect([...files]).toEqual([['README.md', 'Epoch AI, ‘Capabilities & benchmarking’'], ['a.csv', 'h\n"1,2\n3"\n']])
  })

  it('rejects truncated archives, damaged data and unsupported methods, naming the entry', () => {
    const zip = makeZip([{ name: 'a.txt', text: 'stored text', method: 0 }])
    expect(() => readZip(zip.subarray(0, zip.length - 10))).toThrow(/end of central directory/)
    expect(() => readZip(new TextEncoder().encode('not a zip archive, just some text'))).toThrow(/end of central directory/)
    const flipped = zip.slice()
    const at = 30 + 'a.txt'.length + 2 // a byte inside the stored data
    flipped[at] = flipped[at]! ^ 0xFF
    expect(() => readZip(flipped)).toThrow(/a\.txt: CRC mismatch/)
    const deflated = makeZip([{ name: 'b.txt', text: 'x'.repeat(200), method: 8 }]).slice()
    deflated[30 + 'b.txt'.length] = 0xFF // first deflate byte: reserved block type
    expect(() => readZip(deflated)).toThrow(/b\.txt: deflate data is damaged/)
    expect(() => readZip(makeZip([{ name: 'c.txt', text: 'x', method: 12 }]))).toThrow(/c\.txt: unsupported compression method 12/)
  })
})

describe('benchmark rows', () => {
  it('parses quoted fields that hold commas and line breaks', () => {
    const records = parseCsvRecords(MIRRORCODE)
    expect(records).toHaveLength(10)
    expect(records[0]).toMatchObject({ 'Model version': 'alpha-1_high', 'Organization': 'Org, Inc.', 'Training compute notes': 'estimated from a, b\nand c', 'id': 'id1' })
  })

  it('splits Model version at the last underscore only', () => {
    expect(splitModelVersion('deepseek-v4.1-flash-1017_max')).toEqual({ model: 'deepseek-v4.1-flash-1017', effort: 'max' })
    expect(splitModelVersion('claude-opus-5-5_max')).toEqual({ model: 'claude-opus-5-5', effort: 'max' })
    expect(splitModelVersion('a_b_high')).toEqual({ model: 'a_b', effort: 'high' })
    expect(splitModelVersion('qwen3.7-max')).toEqual({ model: 'qwen3.7-max' })
    expect(splitModelVersion('_x')).toEqual({ model: '_x' })
    expect(splitModelVersion('x_')).toEqual({ model: 'x_' })
  })

  it('takes the best effort per model, keeps date versions apart, drops empty or non-numeric scores', () => {
    const { rows, skipped, release } = rowsFromEpoch(fixtureFiles(), EPOCH_MAPPING)
    const by = Object.fromEntries(rows.map(r => [r.model, r.scores]))
    expect(by['alpha-1']).toEqual({ 'MirrorCode': 80, 'ARC-AGI-2': 90 })
    expect(by['beta-2']).toEqual({ 'MirrorCode': 60, 'ARC-AGI-2': 10 })
    // Same prefix before `_effort`: merged (best of high 0.45 / max 0.4); a different date version is its own row.
    expect(by['deepseek-v4.1-flash-1017']).toEqual({ 'MirrorCode': 45 })
    expect(by['deepseek-v4.1-flash']).toEqual({ 'MirrorCode': 20 })
    expect(by['plain-model']).toEqual({ 'MirrorCode': 10 })
    // An empty cell is not a zero score.
    expect(by['empty-only']).toBeUndefined()
    expect(by['bad-only']).toBeUndefined()
    expect(skipped).toEqual([
      'FrontierMath-Tiers-1-3-v2-Private: frontiermath_tiers_1_3_v2.csv is not in the archive',
      'Furniture Assembly: no source_file or score_column in benchmark_metadata.csv',
      'SimpleQA Verified: not in benchmark_metadata.csv',
    ])
    // Newest release date among the benchmarks actually used (Furniture Assembly was skipped).
    expect(release).toBe('2026-06-26')
  })

  it('throws only when no mapped benchmark is usable', () => {
    expect(() => rowsFromEpoch(fixtureFiles(), { 'SimpleQA Verified': { knowledge: 1 }, 'Nope': { x: 1 } })).toThrow(/none of the mapped Epoch benchmarks is usable/)
    expect(() => rowsFromEpoch(new Map([['mirrorcode.csv', MIRRORCODE]]), EPOCH_MAPPING)).toThrow(/benchmark_metadata\.csv/)
    const wrongColumn = new Map(fixtureFiles()).set('arc_agi_2_external.csv', 'Model version,Other\nalpha-1_max,0.9')
    const r = rowsFromEpoch(wrongColumn, { 'ARC-AGI-2': { reasoning: 1 }, 'MirrorCode': { coding: 1 } })
    expect(r.skipped).toEqual(['ARC-AGI-2: arc_agi_2_external.csv has no rows or lacks the "Model version" / "Score" column'])
  })
})

describe('calibration from Epoch', () => {
  it('coding and agentic both come from MirrorCode; user-written strengths stay', () => {
    const { rows, skipped } = rowsFromEpoch(fixtureFiles(), EPOCH_MAPPING)
    const snap: BoardSnapshot = { source: 'epoch', release: '2026-06-26', fetchedAt: 't', urls: [], license: EPOCH_LICENSE, rows, mapping: EPOCH_MAPPING, skipped }
    const { profiles } = normalizeProfiles([
      { id: 'a', route: { provider: 'p', model: 'alpha-1' } },
      { id: 'b', route: { provider: 'p', model: 'beta-2' }, strengths: { coding: 1 } },
    ], policy)
    const report = calibrate(profiles, snap, {}, {})
    const [a, b] = profiles
    // MirrorCode values 10, 20, 45, 60, 80: alpha-1 is top (5), beta-2 is at the 75th percentile (3.8).
    expect([a!.strengths.coding, a!.strengths.agentic, a!.strengths.reasoning]).toEqual([5, 5, 5])
    expect(a!.provenance['strengths.coding']).toBe('leaderboard')
    expect(b!.strengths.coding).toBe(1)
    expect(b!.provenance['strengths.coding']).toBe('user')
    expect([b!.strengths.agentic, b!.strengths.reasoning]).toEqual([3.8, 0])
    expect(a!.strengths.knowledge).toBeUndefined()
    expect(report.applied.map(x => x.profile)).toEqual(['a', 'b'])
  })

  it('a later source wins a shared key regardless of the order given; user values are never overwritten', () => {
    const { profiles } = normalizeProfiles([
      { id: 'm', route: { provider: 'p', model: 'model-x' } },
      { id: 'u', route: { provider: 'p', model: 'model-x' }, strengths: { coding: 4 } },
    ], policy)
    // model-x is top on Epoch MirrorCode (5) and bottom on the Terminal-Bench column (0); Terminal-Bench applies later.
    const tb: BoardSnapshot = { source: 'terminalbench', release: 't', fetchedAt: 't', urls: [], license: '', rows: [row('model-x', { T: 10 }), row('model-y', { T: 90 })], mapping: { T: { coding: 1 } } }
    const epoch: BoardSnapshot = { source: 'epoch', release: 'e', fetchedAt: 't', urls: [], license: '', rows: [row('model-x', { MirrorCode: 90 }), row('model-y', { MirrorCode: 10 })], mapping: { MirrorCode: { coding: 1 } } }
    const opts = {}
    const out = calibrateInOrder(profiles, [{ id: 'terminalbench', snapshot: tb, aliases: {}, opts }, { id: 'epoch', snapshot: epoch, aliases: {}, opts }])
    expect(out.map(o => o.source.id)).toEqual(['epoch', 'terminalbench'])
    expect(profiles[0]!.strengths.coding).toBe(0)
    expect(profiles[1]!.strengths.coding).toBe(4)
    // Only Epoch: its value stays.
    const solo = normalizeProfiles([{ id: 'm', route: { provider: 'p', model: 'model-x' } }], policy).profiles
    calibrateInOrder(solo, [{ id: 'epoch', snapshot: epoch, aliases: {}, opts }])
    expect(solo[0]!.strengths.coding).toBe(5)
  })
})

describe('epochAdapter', () => {
  it('is registered and reads the package through fetch', async () => {
    expect(ADAPTERS.epoch).toBe(epochAdapter)
    const fetch = fakeFetch({ [EPOCH_DATA_URL]: fixtureZip() })
    const snap = await epochAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, {})
    expect(fetch.calls).toEqual([EPOCH_DATA_URL])
    expect(snap).toMatchObject({ source: 'epoch', release: '2026-06-26', urls: [EPOCH_DATA_URL], license: EPOCH_LICENSE, mapping: EPOCH_MAPPING })
    expect(snap.license).toContain('CC BY 4.0')
    expect(snap.rows.find(r => r.model === 'alpha-1')?.scores.MirrorCode).toBe(80)
    expect(snap.skipped).toHaveLength(3)
    const custom = await epochAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { 'ARC-AGI-2': { reasoning: 2 } } })
    expect(custom.mapping).toEqual({ 'ARC-AGI-2': { reasoning: 2 } })
    expect(custom.rows.every(r => Object.keys(r.scores).every(k => k === 'ARC-AGI-2'))).toBe(true)
    // A malformed mapping falls back to the default rather than failing.
    expect((await epochAdapter.fetchSnapshot({ fetch, timeoutMs: 1000 }, { mapping: { x: { y: 'a' } } })).mapping).toBe(EPOCH_MAPPING)
  })

  it('rejects a non-200 response and a fetch without arrayBuffer', async () => {
    await expect(epochAdapter.fetchSnapshot({ fetch: fakeFetch({}), timeoutMs: 1000 }, {})).rejects.toThrow(/→ 404/)
    await expect(epochAdapter.fetchSnapshot({ fetch: fakeFetch({ [EPOCH_DATA_URL]: fixtureZip() }, { noArrayBuffer: true }), timeoutMs: 1000 }, {})).rejects.toThrow(/arrayBuffer/)
  })
})

describe('date-version guard in matching', () => {
  const three = [row('deepseek-v4.1-flash'), row('deepseek-v4.1-flash-1017'), row('deepseek-v4.1-flash-1214'), row('claude-opus-5-5')]
  const prof = (id: string, model: string) => normalizeProfiles([{ id, route: { provider: 'p', model } }], policy).profiles[0]!

  it('versionBase splits 4, 6 or 8 digit suffixes only', () => {
    expect(versionBase('deepseek/deepseek-v4.1-flash-1017')).toEqual({ base: 'deepseek-v4.1-flash', version: '1017' })
    expect(versionBase('claude-opus-4-5-20251101')).toEqual({ base: 'claude-opus-4-5', version: '20251101' })
    expect(versionBase('model-250731')).toEqual({ base: 'model', version: '250731' })
    expect(versionBase('glm-5.4')).toEqual({ base: 'glm-5.4' })
    expect(versionBase('x-12345')).toEqual({ base: 'x-12345' })
    expect(versionBase('1017')).toEqual({ base: '1017' })
  })

  it('several versions on the board: an undated name matches none and the warning lists them', () => {
    for (const segment of [true, false]) {
      const r = matchProfiles([prof('a', 'deepseek-v4.1-flash'), prof('b', 'deepseek/deepseek-flash'), prof('c', 'claude-opus-5-5')], three, {}, 's', { segment })
      expect([...r.matches.keys()]).toEqual(['c'])
      const wa = r.warnings.find(w => w.includes('档案 a'))!
      expect(wa).toContain('deepseek-v4.1-flash-1017')
      expect(wa).toContain('deepseek-v4.1-flash-1214')
      expect(r.warnings.some(w => w.includes('档案 b'))).toBe(true)
    }
  })

  it('an alias matches only its exact version', () => {
    const r = matchProfiles([prof('a', 'gateway-name')], three, { a: ['deepseek-v4.1-flash-1214'] }, 's', { segment: true })
    expect(r.matches.get('a')?.model).toBe('deepseek-v4.1-flash-1214')
    expect(r.how.get('a')).toBe('alias')
  })

  it('segment never takes a dated row for an undated name', () => {
    const r = matchProfiles([prof('a', 'deepseek-v4.1-flash')], [row('deepseek-v4.1-flash-1017'), row('other')], {}, 's', { segment: true })
    expect(r.matches.size).toBe(0)
    expect(r.warnings[0]).toContain('只有带日期版本的 deepseek-v4.1-flash-1017')
    // An undated row is still found by segment.
    const ok = matchProfiles([prof('a', 'opus-5-5')], [row('claude-opus-5-5')], {}, 's', { segment: true })
    expect(ok.matches.get('a')?.model).toBe('claude-opus-5-5')
  })

  it('a newer date version on the board blocks an older binding unless pinned', () => {
    const two = [row('deepseek-v4.1-flash-1017'), row('deepseek-v4.1-flash-1214')]
    const old = matchProfiles([prof('x', 'gw')], two, { x: ['deepseek-v4.1-flash-1017'] }, 's', { configKey: 'leaderboards.epoch' })
    expect(old.matches.size).toBe(0)
    expect(old.warnings.join('\n')).toMatch(/绑定 deepseek-v4\.1-flash-1017，榜上已有更新的 deepseek-v4\.1-flash-1214[\s\S]*leaderboards\.epoch\.pinned/)
    const pinned = matchProfiles([prof('x', 'gw')], two, { x: ['deepseek-v4.1-flash-1017'] }, 's', { pinned: ['x'], configKey: 'leaderboards.epoch' })
    expect(pinned.matches.get('x')?.model).toBe('deepseek-v4.1-flash-1017')
    expect(pinned.warnings.join('\n')).toContain('pinned 里，照常套用')
    const newest = matchProfiles([prof('x', 'gw')], two, { x: ['deepseek-v4.1-flash-1214'] }, 's', {})
    expect(newest.matches.get('x')?.model).toBe('deepseek-v4.1-flash-1214')
    expect(newest.warnings).toEqual([])
    // Version numbers of different length are not compared; the row applies with a warning.
    const mixed = matchProfiles([prof('x', 'gw')], [row('m-1017'), row('m-20261214')], { x: ['m-1017'] }, 's', {})
    expect(mixed.matches.get('x')?.model).toBe('m-1017')
    expect(mixed.warnings.join('\n')).toContain('位数不同')
  })

  it('calibrate passes pinned and names the source in the warning', () => {
    const snap: BoardSnapshot = { source: 'epoch', release: 'e', fetchedAt: 't', urls: [], license: '', rows: [row('m-1017', { B: 1 }), row('m-1214', { B: 2 })], mapping: { B: { coding: 1 } } }
    const p = [prof('x', 'gw')]
    const blocked = calibrate(p, snap, { x: ['m-1017'] }, {})
    expect(blocked.applied).toEqual([])
    expect(blocked.warnings.join('\n')).toContain('leaderboards.epoch.pinned')
    expect(p[0]!.strengths.coding).toBeUndefined()
    const kept = calibrate(p, snap, { x: ['m-1017'] }, { pinned: ['x'] })
    expect(kept.applied.map(a => a.model)).toEqual(['m-1017'])
  })
})

describe('config and wiring', () => {
  it('defaults: Epoch off, knowledge is a known strength used by web-research only', () => {
    const c = Config({} as never) as unknown as import('../src/config.ts').Config
    expect(c.leaderboards.epoch).toMatchObject({ enabled: false, refresh: 'manual', match: 'segment', maxAgeDays: 7, aliases: {}, pinned: [], cacheFile: '$DSH_HOME/.dsh-swarm/cache/epoch.json' })
    expect(KNOWN_STRENGTHS).toContain('knowledge')
    expect(DEFAULT_TASK_TYPES.filter(t => t.needs.knowledge).map(t => t.id)).toEqual(['web-research'])
    expect(DEFAULT_TASK_TYPES.find(t => t.id === 'web-research')!.needs.knowledge).toBe(1)
  })

  it('swarm: refresh loads Epoch, fills strengths and keeps hand-written ones', async () => {
    const zip = makeZip([
      { name: 'benchmark_metadata.csv', text: METADATA },
      { name: 'mirrorcode.csv', text: ['Model version,Best score (across scorers)', 'claude-opus-5.5_max,0.1', 'someone-else_max,0.9'].join('\n') },
    ])
    const net = { [EPOCH_DATA_URL]: zip }
    const dir = mkdtempSync(join(tmpdir(), 'swarm-epoch-'))
    const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
    const cfg = Config({
      catalogAutofill: false, ledger: { file: '' },
      profiles: [{ id: 'opus', route: { provider: 'p', model: 'claude-opus-5.5' }, strengths: { reasoning: 4 } }],
      leaderboards: { epoch: { enabled: true, cacheFile: join(dir, 'epoch.json') } },
    } as never) as never
    const fetch = fakeFetch(net)
    const swarm = new Swarm(ctx, cfg, fetch)
    const warnings = await swarm.loadProfiles({ refreshLeaderboard: true, refreshPrices: true })
    expect(fetch.calls).toContain(EPOCH_DATA_URL)
    const p = swarm.profiles[0]!
    expect(p.strengths.coding).toBe(0)
    expect(p.provenance['strengths.coding']).toBe('leaderboard')
    expect(p.strengths.reasoning).toBe(4)
    expect(warnings.some(w => w.startsWith('Epoch 2026-06-26：opus ← claude-opus-5.5'))).toBe(true)
    expect(warnings.join('\n')).toContain('Epoch 数据包里 4 个基准不可用')
    swarm.dispose()
  })
})

/** Overwrite a little-endian u32 of the first central directory entry, 'at' bytes from the entry start. */
function patchCentral(zip: Uint8Array, at: number, value: number): Uint8Array {
  const out = zip.slice()
  const view = new DataView(out.buffer)
  for (let i = 0; i + 4 <= out.length; i++) {
    if (view.getUint32(i, true) === 0x02014b50) { view.setUint32(i + at, value, true); return out }
  }
  throw new Error('no central directory entry')
}

describe('readZip decompression limits', () => {
  const big = 'a'.repeat(200_000)
  const honest = (): Uint8Array => makeZip([{ name: 'big.csv', text: big }])

  it('stops inflating at the size the directory declares', () => {
    // 24 = offset of the uncompressed size in a central directory entry.
    expect(() => readZip(patchCentral(honest(), 24, 1000))).toThrow(/deflate data is damaged/)
    expect(readZip(honest()).get('big.csv')).toBe(big)
  })

  it('rejects a declared size over the archive limit before inflating', () => {
    expect(() => readZip(patchCentral(honest(), 24, ZIP_MAX_BYTES + 1))).toThrow(/limit/)
  })

  it('reads an empty entry', () => {
    expect(readZip(makeZip([{ name: 'e.csv', text: '' }])).get('e.csv')).toBe('')
  })

  it('refuses a ZIP64 marker in the central directory size', () => {
    const zip = honest().slice()
    new DataView(zip.buffer).setUint32(zip.length - 22 + 12, 0xFFFFFFFF, true)
    expect(() => readZip(zip)).toThrow(/ZIP64/)
  })
})
