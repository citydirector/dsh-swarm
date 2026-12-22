/**
 * Regression tests for the usage / versions review items: positional cursors for seq-less logs, end()
 * racing a re-track, cursor refresh on repeated track, temp-file cleanup, and the version watch edge cases
 * (token years, same-day preference, huge timestamps, cache validation, cancellation, attention).
 */
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { FetchLike } from '../src/leaderboard/types.ts'
import { UNKNOWN_ROUTE, UsageBook, UsageStore } from '../src/usage.ts'
import type { EventLike, SessionLike } from '../src/usage.ts'
import { MODELS_DEV_URL, fetchSources, loadVersions, parseOpenRouter, readVersionCache, resolveServed, writeVersionCache } from '../src/versions.ts'
import type { Release, SourceData, WatchSpec } from '../src/versions.ts'

const dir = () => mkdtempSync(join(tmpdir(), 'swarm-report-fix-'))
const USAGE = { inputTokens: 10, outputTokens: 1 }
const message = (route = 'v/m'): Omit<EventLike, 'seq'> => {
  const [provider, model] = route.split('/')
  return { type: 'assistant/message', data: { message: { role: 'assistant', content: [], source: { provider, model } }, usage: USAGE } }
}
const attempt = (): Omit<EventLike, 'seq'> => ({ type: 'assistant/attempt', data: { stream: [{ type: 'chunk', chunk: { type: 'usage', usage: USAGE } }] } })
/** A session whose events carry their index as `seq`. */
const session = (...items: Array<Omit<EventLike, 'seq'>>): SessionLike => {
  const events = items.map((e, seq) => ({ ...e, seq }))
  return { readEvents: async (from = 0) => events.filter(e => e.seq >= from) }
}

describe('usage: cursors and re-tracking', () => {
  it('a log whose events carry no seq counts each event once across folds, and still picks up appended ones', async () => {
    const events: EventLike[] = [message(), message()]
    const store = new UsageStore('')
    const book = new UsageBook({ windowCalls: 5, store, profileOf: () => undefined, sessionOf: () => undefined, readLog: async () => ({ inheritedEventCount: 0, events }) })
    book.track('root', 'c1', { name: 'one' })
    expect(await book.refresh('root')).toBe(true)
    expect(await book.refresh('root')).toBe(false)
    expect(store.get('v/m')!.calls).toBe(2)
    events.push(message())
    expect(await book.refresh('root')).toBe(true)
    expect(store.get('v/m')!.calls).toBe(3)
  })

  it('end() of an old cursor does not finish the entry that was tracked again while it waited', async () => {
    const book = new UsageBook({ windowCalls: 5, store: new UsageStore(''), profileOf: () => undefined, sessionOf: () => session() })
    book.track('root', 'c1', { name: 'old' })
    const ending = book.end('c1')
    book.markUnknown('root', 'c1', 'x')
    book.track('root', 'c1', { name: 'new', profileId: 'lite' })
    await ending
    const row = book.children('root')[0]!
    expect([row.name, row.ended, row.unknown]).toEqual(['new', false, false])
    expect(book.following()).toBe(1)
    // The ordinary path still finishes the entry.
    await book.end('c1')
    expect([book.children('root')[0]!.ended, book.following()]).toEqual([true, 0])
  })

  it('a repeated track() hands the cursor the profile and route the first call lacked; an empty one keeps them', async () => {
    const make = () => {
      const store = new UsageStore('')
      const book = new UsageBook({ windowCalls: 5, store, profileOf: r => (r === 'v/m' ? 'lite' : undefined), sessionOf: () => session(attempt()) })
      return { store, book }
    }
    const late = make()
    late.book.track('root', 'c1', { name: 'c' })
    late.book.track('root', 'c1', { name: 'c', profileId: 'lite', defaultRoute: 'v/m' })
    await late.book.refresh('root')
    expect([late.store.get('lite')?.calls, late.store.get(UNKNOWN_ROUTE)]).toEqual([1, undefined])
    const kept = make()
    kept.book.track('root', 'c1', { name: 'c', profileId: 'lite', defaultRoute: 'v/m' })
    kept.book.track('root', 'c1', { name: 'c' })
    await kept.book.refresh('root')
    expect([kept.store.get('lite')?.calls, kept.store.get(UNKNOWN_ROUTE)]).toEqual([1, undefined])
  })
})

describe('usage: files', () => {
  it('a failed save leaves no temporary file next to the target', async () => {
    const d = dir()
    // A directory in the target's place makes the final rename fail.
    mkdirSync(join(d, 'usage.json'))
    const store = new UsageStore(join(d, 'usage.json'), () => {})
    store.add('lite', { calls: 1, inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: 0 })
    await store.persist()
    expect(store.saves).toBe(0)
    expect(readdirSync(d)).toEqual(['usage.json'])
  })

  it('profiles stored as an array are not loaded as entries named 0, 1, ...; an object still loads', async () => {
    const d = dir()
    const totals = { calls: 1, inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: 0 }
    writeFileSync(join(d, 'array.json'), JSON.stringify({ v: 1, updatedAt: 'x', profiles: [totals] }), 'utf8')
    writeFileSync(join(d, 'object.json'), JSON.stringify({ v: 1, updatedAt: 'x', profiles: { lite: totals } }), 'utf8')
    const warnings: string[] = []
    const bad = new UsageStore(join(d, 'array.json'), m => warnings.push(m))
    await bad.ready()
    expect([bad.totals.size, warnings.length]).toEqual([0, 1])
    const good = new UsageStore(join(d, 'object.json'), m => warnings.push(m))
    await good.ready()
    expect([[...good.totals.keys()], warnings.length]).toEqual([['lite'], 1])
  })
})

const rel = (base: string, version: string | undefined, date: string): Release => ({ base, ...version !== undefined ? { version } : {}, date, source: 'openrouter', id: `x/${base}${version ? `-${version}` : ''}` })
const listing = (...releases: Release[]): SourceData => ({ id: 'openrouter', ok: true, releases })
const stated = (name: string, date: string): SourceData => ({ id: 'models.dev', ok: true, releases: [], entries: new Map([['p/m', { name, date }]]) })

describe('versions: resolving', () => {
  const watch: WatchSpec = { modelsDev: 'p/m', family: 'foo-1' }
  const family = listing(rel('foo-1', '0324', '2025-03-24'))

  it('the same short token a year later is not bound to the family release; a name of the family itself still is', () => {
    const other = resolveServed(watch, [stated('Bar 2 0324', '2026-03-24'), family])
    expect(other.served?.base).not.toBe('foo-1')
    expect(other.notes).toHaveLength(1)
    // Same year: the release is placed on the family, as before.
    const same = resolveServed(watch, [stated('Bar 2 0324', '2025-03-24'), family])
    expect([same.served?.base, same.notes]).toEqual(['foo-1', []])
    // The family reusing the token in a later year is still the family.
    const again = resolveServed(watch, [stated('Foo 1 0324', '2026-03-24'), family])
    expect([again.served?.base, again.served?.date, again.notes]).toEqual(['foo-1', '2026-03-24', []])
  })

  it('on the newest day the dated release wins whatever the order; an older dated one does not beat a newer plain one', () => {
    const plain = rel('m', undefined, '2026-09-10')
    const dated = rel('m', '0910', '2026-09-10')
    for (const order of [[plain, dated], [dated, plain]]) {
      expect(resolveServed({ family: 'm' }, [listing(...order)]).served).toMatchObject({ version: '0910', date: '2026-09-10' })
    }
    const later = rel('m', undefined, '2026-10-01')
    const served = resolveServed({ family: 'm' }, [listing(dated, later)]).served
    expect(served).toMatchObject({ date: '2026-10-01' })
    expect(served).not.toHaveProperty('version')
  })

  it('an out-of-range created timestamp skips that item, not the whole source', () => {
    const list = parseOpenRouter({ data: [
      { id: 'x/a', created: 1e15 },
      { id: 'x/b-1214', canonical_slug: 'x/b-20261214', created: 1e15 },
      { id: 'x/c', created: 1797206400 },
      { id: 'x/d', created: -5 },
    ] })
    expect(list.map(r => r.id).sort()).toEqual(['x/b-1214', 'x/c'])
  })
})

describe('versions: cache and fetching', () => {
  it('reading the cache drops entries and date tables with malformed fields and keeps the sound ones', async () => {
    const d = dir()
    const file = join(d, 'v.json')
    const served = { base: 'b', source: 'models.dev', inferred: false }
    writeFileSync(file, JSON.stringify({
      savedAt: '2026-12-15T00:00:00.000Z',
      entries: {
        good: { spec: 's', at: '2026-12-15T00:00:00.000Z', served: { ...served, version: '1214', date: '2026-12-14' } },
        badVersion: { spec: 's', at: '2026-12-15T00:00:00.000Z', served: { ...served, version: 1214 } },
        badDate: { spec: 's', at: '2026-12-15T00:00:00.000Z', served: { ...served, date: ['2026-12-14'] } },
      },
      dates: { text: 'abc', mixed: { '': '2026-01-01', x: 7 }, fine: { '1214': '2026-12-14' } },
    }), 'utf8')
    const cache = await readVersionCache(file)
    expect(Object.keys(cache!.entries)).toEqual(['good'])
    expect(cache!.dates).toEqual({ mixed: { '': '2026-01-01' }, fine: { '1214': '2026-12-14' } })
  })

  it('a failed cache write leaves no temporary file next to the target', async () => {
    const d = dir()
    mkdirSync(join(d, 'v.json'))
    await expect(writeVersionCache(join(d, 'v.json'), { savedAt: '', entries: {}, dates: {} })).rejects.toThrow()
    expect(readdirSync(d)).toEqual(['v.json'])
  })

  it('an abort caused by the caller is reported as cancelled, not as a timeout', async () => {
    const aborting = (async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }) }) as unknown as FetchLike
    const timing = (async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }) as unknown as FetchLike
    const reason = async (fetch: FetchLike, signal?: AbortSignal) => {
      const s = (await fetchSources({ fetch, timeoutMs: 1000, ...signal ? { signal } : {} }, ['openrouter'], [{ family: 'm' }]))[0]!
      return s.ok ? undefined : s.reason
    }
    const controller = new AbortController()
    controller.abort()
    const timedOut = await reason(timing)
    expect(timedOut).toBeDefined()
    // Without the caller's signal an AbortError is still the timeout.
    expect(await reason(aborting)).toBe(timedOut)
    const cancelled = await reason(aborting, controller.signal)
    expect(cancelled).toBeDefined()
    expect(cancelled).not.toBe(timedOut)
  })

  it('notes of the resolution (a name outside the family) ask for attention; a clean run marks nothing', async () => {
    const catalog = (name: string, date: string) => JSON.stringify({
      deepseek: { models: { 'deepseek-flash': { name, release_date: date } } },
      openrouter: { models: { 'deepseek/deepseek-v4.1-flash-1214': { name: 'x', release_date: '2026-12-14' } } },
    })
    const fetchOf = (body: string) => (async (url: string) => ({ ok: url === MODELS_DEV_URL, status: 200, text: async () => body })) as unknown as FetchLike
    const run = async (body: string) => {
      const attention = new Set<string>()
      const res = await loadVersions({ fetch: fetchOf(body), timeoutMs: 1000 }, {
        sources: ['models.dev'], watch: { flash: { modelsDev: 'deepseek/deepseek-flash', family: 'deepseek-v4.1-flash' } }, cacheFile: join(dir(), 'v.json'), maxAgeDays: 1, attention,
      }, true, Date.parse('2026-12-15T08:00:00Z'))
      return { attention, res }
    }
    const moved = await run(catalog('DeepSeek V4.2 Flash 0110', '2027-01-10'))
    expect(moved.res.notices).toHaveLength(1)
    expect([...moved.attention]).toEqual(moved.res.notices)
    const clean = await run(catalog('DeepSeek V4.1 Flash 1214', '2026-12-14'))
    expect([clean.res.notices, clean.attention.size]).toEqual([[], 0])
  })
})
