/**
 * Regression tests for the leaderboard layer: version-served matching across years, name prefixes, cache shape
 * checks, mapping validation, Terminal-Bench case folding and request cancellation, ARC Prize release dates,
 * lechmazur month and header parsing, and the OpenCompass body limit. No network.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSnapshot, matchProfiles, nameTokens, normalizeName, readCache } from '../src/leaderboard/calibrate.ts'
import type { ServedVersion } from '../src/leaderboard/calibrate.ts'
import { mappingOption, requireMappedRows } from '../src/leaderboard/epoch.ts'
import { ARC_URL, arcPrizeAdapter, rowsFromArc } from '../src/leaderboard/arc-prize.ts'
import { LM_URL, lechmazurAdapter, newestUpdate, parseWritingTable } from '../src/leaderboard/lechmazur.ts'
import { TB_CATEGORY, TB_LIST_URL, TB_RAW_BASE, listSubmissionFiles, rowsFromSubmissions, terminalBenchAdapter } from '../src/leaderboard/terminal-bench.ts'
import { OC_MAX_BYTES, decodeBody } from '../src/leaderboard/opencompass.ts'
import type { BoardRow, FetchLike, LeaderboardAdapter } from '../src/leaderboard/types.ts'
import { normalizeProfiles } from '../src/profiles.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const prof = (id: string, model: string) => normalizeProfiles([{ id, route: { provider: 'p', model } }], policy).profiles[0]!
const row = (model: string, scores: Record<string, number> = {}): BoardRow => ({ model, scores })
const served = (patch: Partial<ServedVersion>): ServedVersion => ({ base: 'foo', source: 'src', inferred: false, ...patch })

const ok = (body: string) => ({ ok: true, status: 200, text: async () => body })
const fetchOf = (map: Record<string, string>): FetchLike => (async (url: string) => map[url] === undefined ? { ok: false, status: 404, text: async () => '' } : ok(map[url]!)) as FetchLike

describe('provider prefixes', () => {
  it('drops every provider prefix, not only the first', () => {
    expect(normalizeName('OpenRouter/DeepSeek/DeepSeek-V4-Pro-0813')).toBe('deepseek-v4-pro-0813')
    expect(normalizeName('deepseek/deepseek-flash')).toBe('deepseek-flash')
    // No prefix: only case and separators change.
    expect(normalizeName('DeepSeek V4_pro')).toBe('deepseek-v4-pro')
    // The prefix is not left behind as a duplicate token.
    expect(nameTokens('openrouter/deepseek/deepseek-flash')).toEqual(['deepseek', 'flash'])
  })

  it('matches a multi-level alias to the row that carries only the model name', () => {
    const res = matchProfiles([prof('p', 'whatever')], [row('deepseek-v4-pro-0813')], { p: ['openrouter/deepseek/deepseek-v4-pro-0813'] }, 'src')
    expect(res.matches.get('p')?.model).toBe('deepseek-v4-pro-0813')
    // A different model name behind the same prefixes does not match.
    const other = matchProfiles([prof('p', 'whatever')], [row('deepseek-v4-pro-0813')], { p: ['openrouter/deepseek/deepseek-v4-flash'] }, 'src')
    expect(other.matches.size).toBe(0)
  })
})

describe('version watch: served release', () => {
  const rows = [row('foo-0324')]
  const bind = (s: ServedVersion, dates?: Record<string, Record<string, string>>, board: BoardRow[] = rows, attention?: Set<string>) =>
    matchProfiles([prof('p', 'foo')], board, {}, 'src', { served: { p: s }, ...dates ? { versionDates: dates } : {}, ...attention ? { attention } : {} })

  it('does not bind an old-year row of the same MMDD token when the dates differ', () => {
    // The table dates foo-0324 to 2025; the source says the API serves the 2026 release with the same token.
    const res = bind(served({ version: '0324', date: '2026-03-24' }), { foo: { '0324': '2025-03-24' } })
    expect(res.matches.size).toBe(0)
  })

  it('binds when the dates agree, and by version token when a date is missing', () => {
    expect(bind(served({ version: '0324', date: '2025-03-24' }), { foo: { '0324': '2025-03-24' } }).matches.get('p')?.model).toBe('foo-0324')
    expect(bind(served({ version: '0324' })).matches.get('p')?.model).toBe('foo-0324')
    expect(bind(served({ version: '0324', date: '2026-03-24' })).matches.get('p')?.model).toBe('foo-0324')
  })

  it('takes the row of the served version among several, and the unsuffixed row for a first release', () => {
    const board = [row('foo'), row('foo-0324'), row('foo-0401')]
    expect(bind(served({ version: '0401' }), undefined, board).matches.get('p')?.model).toBe('foo-0401')
    expect(bind(served({}), undefined, board).matches.get('p')?.model).toBe('foo')
  })

  it('asks for a look when several rows match the served release, not when one does', () => {
    const many = new Set<string>()
    const res = bind(served({ version: '0324' }), undefined, [row('foo-0324'), row('x/foo-0324')], many)
    expect(res.matches.size).toBe(0)
    expect([...many]).toHaveLength(1)
    expect(res.warnings).toContain([...many][0])
    const single = new Set<string>()
    expect(bind(served({ version: '0324' }), undefined, rows, single).matches.size).toBe(1)
    expect(single.size).toBe(0)
  })
})

describe('close-name hints', () => {
  it('lists no unrelated rows when the alias is blank', () => {
    const board = [row('model-a'), row('model-b'), row('model-c')]
    const blank = matchProfiles([prof('p', 'x')], board, { p: ['  '] }, 'src', { language: 'en' })
    expect(blank.matches.size).toBe(0)
    expect(blank.warnings.join('\n')).not.toMatch(/model-[abc]/)
    // A real name still gets its close names.
    const named = matchProfiles([prof('p', 'x')], [...board, row('model-d-2')], { p: ['model-d-1'] }, 'src', { language: 'en' })
    expect(named.warnings.join('\n')).toContain('model-d-2')
  })
})

describe('cache file shape', () => {
  const write = (text: string): string => {
    const file = join(mkdtempSync(join(tmpdir(), 'swarm-cache-shape-')), 'c.json')
    writeFileSync(file, text, 'utf8')
    return file
  }
  const snap = (extra: Record<string, unknown> = {}) => ({ source: 'x', release: 'r', fetchedAt: '2026-12-01T00:00:00.000Z', urls: [], license: '', rows: [row('m', { s: 1 })], mapping: {}, ...extra })

  it('treats a file that is not shaped like a snapshot as no cache', async () => {
    const bad = [
      'null', '[]', '{}', '"x"',
      JSON.stringify({ savedAt: 't', snapshot: null }),
      JSON.stringify({ savedAt: 't', snapshot: snap({ rows: 'no' }) }),
      JSON.stringify({ savedAt: 't', snapshot: snap({ mapping: undefined }) }),
      JSON.stringify({ savedAt: 't', snapshot: snap({ rows: [{ model: 1, scores: {} }] }) }),
      JSON.stringify({ savedAt: 't', snapshot: snap({ rows: [{ model: 'm' }] }) }),
    ]
    for (const text of bad) expect(await readCache(write(text)), text).toBeUndefined()
  })

  it('reads a well-formed cache, including an empty board', async () => {
    expect((await readCache(write(JSON.stringify({ savedAt: 't', snapshot: snap() }))))?.snapshot.rows).toHaveLength(1)
    expect((await readCache(write(JSON.stringify({ savedAt: 't', snapshot: snap({ rows: [] }) }))))?.snapshot.rows).toEqual([])
  })

  it('loadSnapshot reports a missing cache instead of throwing on a damaged one', async () => {
    const adapter: LeaderboardAdapter = { id: 'x', title: 'X', homepage: '', license: '', implemented: true, fetchSnapshot: async () => { throw new Error('unused') } }
    const ctx = { fetch: fetchOf({}), timeoutMs: 1000 }
    for (const text of ['[]', '{}', '{"snapshot":[]}']) {
      const res = await loadSnapshot(adapter, ctx, {}, write(text), false)
      expect(res.snapshot).toBeUndefined()
      expect(res.warnings.length).toBeGreaterThan(0)
    }
  })
})

describe('mapping checks', () => {
  it('rejects a category with no weights or only zero weights', () => {
    expect(mappingOption({ A: {} })).toBeUndefined()
    expect(mappingOption({ A: { x: 0 } })).toBeUndefined()
    expect(mappingOption({ A: { x: 1 }, B: {} })).toBeUndefined()
    // A zero next to a positive weight is a valid mapping.
    expect(mappingOption({ A: { x: 0, y: 1 } })).toEqual({ A: { x: 0, y: 1 } })
    expect(mappingOption({ A: { x: -1 } })).toBeUndefined()
  })

  it('requires at least one row with a mapped category', () => {
    const rows = [row('m', { A: 1 })]
    expect(() => requireMappedRows('S', { B: { x: 1 } }, rows)).toThrow(/none of the mapped categories \(B\)/)
    expect(() => requireMappedRows('S', { A: { x: 1 } }, rows)).not.toThrow()
    expect(() => requireMappedRows('S', { B: { x: 1 }, A: { y: 1 } }, rows)).not.toThrow()
    expect(() => requireMappedRows('S', { A: { x: 1 } }, [row('m')])).toThrow()
  })

  it('makes the ARC Prize, lechmazur and Terminal-Bench adapters fail on a category the rows do not have', async () => {
    const arcHtml = arcCard('OpenAI', 'Alpha', '2026-01-01', '50%')
    await expect(arcPrizeAdapter.fetchSnapshot({ fetch: fetchOf({ [ARC_URL]: arcHtml }), timeoutMs: 1000 }, { mapping: { Nope: { reasoning: 1 } } })).rejects.toThrow(/none of the mapped categories/)
    await expect(arcPrizeAdapter.fetchSnapshot({ fetch: fetchOf({ [ARC_URL]: arcHtml }), timeoutMs: 1000 }, {})).resolves.toMatchObject({ source: 'arcprize' })

    const readme = ['| Rank | Model | Comparison score |', '| --- | --- | --- |', '| 1 | A | 1.5 |'].join('\n')
    await expect(lechmazurAdapter.fetchSnapshot({ fetch: fetchOf({ [LM_URL]: readme }), timeoutMs: 1000 }, { mapping: { Nope: { writing: 1 } } })).rejects.toThrow(/none of the mapped categories/)
    await expect(lechmazurAdapter.fetchSnapshot({ fetch: fetchOf({ [LM_URL]: readme }), timeoutMs: 1000 }, {})).resolves.toMatchObject({ source: 'lechmazur' })

    await expect(terminalBenchAdapter.fetchSnapshot({ fetch: fetchOf(tbNet()), timeoutMs: 1000 }, { mapping: { Nope: { agentic: 1 } } })).rejects.toThrow(/none of the mapped categories/)
  })
})

// ── Terminal-Bench ──────────────────────────────────────────────────────────

const TB_FIXTURES = join(import.meta.dirname, 'fixtures', 'terminal-bench')
const tbFile = (name: string): string => readFileSync(join(TB_FIXTURES, name), 'utf8')
const ASTRA = '2026-12-12-4-1-0-openai-gpt-6-3-astra-max-codex.json'
const tbNames = (): string[] => listSubmissionFiles(tbFile('listing.json'))
function tbNet(): Record<string, string> {
  return { [TB_LIST_URL]: tbFile('listing.json'), ...Object.fromEntries(tbNames().map(n => [TB_RAW_BASE + n, tbFile(n)])) }
}
function derive(file: string, patch: (submission: any) => void): string {
  const submission = JSON.parse(tbFile(file))
  patch(submission)
  return JSON.stringify(submission)
}

describe('Terminal-Bench', () => {
  it('folds submissions of one model that differ only in case into one row, keeping the best', () => {
    const low = derive(ASTRA, s => { s.source_filter.model_name = 'openai/GPT-Astra'; s.metrics.accuracy = 10 })
    const high = derive(ASTRA, s => { s.source_filter.model_name = 'openai/gpt-astra'; s.metrics.accuracy = 20 })
    expect(rowsFromSubmissions(new Map([['a.json', low], ['b.json', high]])).rows).toEqual([{ model: 'gpt-astra', scores: { [TB_CATEGORY]: 20 }, source: 'b.json' }])
    expect(rowsFromSubmissions(new Map([['a.json', high], ['b.json', low]])).rows).toEqual([{ model: 'gpt-astra', scores: { [TB_CATEGORY]: 20 }, source: 'a.json' }])
    // Different names stay different rows.
    const other = derive(ASTRA, s => { s.source_filter.model_name = 'openai/gpt-astra-2'; s.metrics.accuracy = 30 })
    expect(rowsFromSubmissions(new Map([['a.json', high], ['c.json', other]])).rows.map(r => r.model).sort()).toEqual(['gpt-astra', 'gpt-astra-2'])
  })

  it('aborts the requests still in flight when one file fails', async () => {
    const names = tbNames()
    const started: string[] = []
    const aborted: string[] = []
    const fetch = (async (url: string, init?: { signal?: AbortSignal }) => {
      if (url === TB_LIST_URL) return ok(tbFile('listing.json'))
      started.push(url)
      if (url === TB_RAW_BASE + names[0]) return { ok: false, status: 500, text: async () => '' }
      return new Promise<never>((_, reject) => init!.signal!.addEventListener('abort', () => { aborted.push(url); reject(new Error('aborted')) }))
    }) as FetchLike
    await expect(terminalBenchAdapter.fetchSnapshot({ fetch, timeoutMs: 10_000 }, {})).rejects.toThrow(/500/)
    expect(started.length).toBeGreaterThan(1)
    expect(aborted).toHaveLength(started.length - 1)
  })

  it('leaves the requests alone when every file loads', async () => {
    const signals: Array<AbortSignal | undefined> = []
    const base = fetchOf(tbNet())
    const fetch = (async (url: string, init?: { signal?: AbortSignal }) => { signals.push(init?.signal); return base(url, init) }) as FetchLike
    await terminalBenchAdapter.fetchSnapshot({ fetch, timeoutMs: 10_000 }, {})
    expect(signals.length).toBeGreaterThan(1)
    expect(signals.every(s => s?.aborted === false)).toBe(true)
  })
})

// ── ARC Prize ───────────────────────────────────────────────────────────────

/** One card in the page's structure: a summary row with the Standard column. */
function arcCard(group: string, name: string, date: string | null, standard: string): string {
  const key = JSON.stringify([group, name, date === null ? null : `${date}T00:00:00.000Z`]).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return `<div data-model-key="${key}"><table><tbody><tr data-summary="true"><td data-effort-column="v3_Semi_Private"><span data-result-text="true">${standard}</span></td></tr></tbody></table></div>`
}

describe('ARC Prize release date', () => {
  it('ignores the date of a card dropped for a name scored under several groups', () => {
    const page = [arcCard('OpenAI', 'Alpha', '2026-01-01', '50%'), arcCard('OpenAI', 'Dup', '2026-02-01', '10%'), arcCard('Google', 'Dup', '2026-09-09', '20%')].join('')
    const { rows, release } = rowsFromArc(page)
    expect(rows.map(r => r.model)).toEqual(['Alpha'])
    expect(release).toBe('2026-01-01')
  })

  it('still takes the newest date among the cards that became rows', () => {
    const page = [arcCard('OpenAI', 'Alpha', '2026-01-01', '50%'), arcCard('Google', 'Beta', '2026-09-09', '20%'), arcCard('ARC Prize 2026', 'Entry', '2026-12-04', '30%')].join('')
    expect(rowsFromArc(page).release).toBe('2026-09-09')
  })

  it('counts the dates of duplicate cards that merge into one row', () => {
    const page = [arcCard('OpenAI', 'Alpha', '2026-01-01', '50%'), arcCard('OpenAI', 'Alpha', '2026-03-01', '40%')].join('')
    const { rows, release } = rowsFromArc(page)
    expect(rows).toHaveLength(1)
    expect(release).toBe('2026-03-01')
  })
})

// ── lechmazur ───────────────────────────────────────────────────────────────

describe('lechmazur README parsing', () => {
  it('reads a month only from a month name, never from a word that starts with one', () => {
    expect(newestUpdate('- Maybe 1, 2026: x\n- Marketing 3, 2026: y\n- Mar 3, 2026: z')).toBe('2026-03-03')
    expect(newestUpdate('- Mayor 9, 2026: x')).toBeUndefined()
    expect(newestUpdate('- May 4, 2026: x\n- December 11, 2026: y\n- Sept 3, 2026: z')).toBe('2026-12-11')
  })

  it('rejects a day the month does not have', () => {
    expect(newestUpdate('- Feb 31, 2026: x\n- Jan 5, 2026: y')).toBe('2026-01-05')
    expect(newestUpdate('- Feb 29, 2026: x')).toBeUndefined()
    expect(newestUpdate('- Feb 29, 2028: x')).toBe('2028-02-29')
    expect(newestUpdate('- Apr 31, 2026: x\n- Apr 30, 2026: y')).toBe('2026-04-30')
  })

  it('finds the columns of a table whose header text is bold', () => {
    const md = ['| **Rank** | **Model** | **Comparison score** |', '| --- | --- | --- |', '| 1 | A | 1.0 |'].join('\n')
    expect(parseWritingTable(md)).toEqual([{ cell: 'A', score: '1.0', line: 3 }])
    expect(() => parseWritingTable(['| **Rank** | **Name** | **Comparison score** |', '| --- | --- | --- |', '| 1 | A | 1.0 |'].join('\n'))).toThrow()
  })
})

// ── OpenCompass ─────────────────────────────────────────────────────────────

describe('OpenCompass body limit', () => {
  it('refuses an uncompressed body over the limit, and takes one at the limit', () => {
    expect(() => decodeBody(new Uint8Array(OC_MAX_BYTES + 1))).toThrow(/limit/)
    expect(decodeBody(new Uint8Array(OC_MAX_BYTES).fill(0x20))).toHaveLength(OC_MAX_BYTES)
  })
})
