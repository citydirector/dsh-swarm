/**
 * Measured usage: folding session events (messages and retried attempts), dropping
 * malformed records, pricing without estimating unpriced models, the rolling hit
 * window, the hit-ratio source order, incremental folding and the persisted store.
 */
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HitWindow, UsageBook, UsageStore, chooseHitRatio, foldUsage, hitRatio, priceRoutes, spend } from '../src/usage.ts'
import type { EventLike, SessionLike } from '../src/usage.ts'

type U = { inputTokens: unknown; outputTokens: unknown; cacheReadTokens?: unknown; cacheWriteTokens?: unknown; reasoningTokens?: unknown }
const msg = (usage: U | undefined, route = 'v/m'): [string, unknown] => {
  const [provider, model] = route.split('/')
  return ['assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [], source: { provider, model } }, stream: [], ...usage ? { usage } : {} }]
}
const attempt = (usage: U): [string, unknown] => ['assistant/attempt', { turn: 1, step: 1, stream: [{ type: 'text-chunks', time0: 0, index: 0, dt: [0], texts: ['x'] }, { type: 'chunk', time: 1, chunk: { type: 'usage', usage } }] }]

class FakeSession implements SessionLike {
  readonly events: EventLike[] = []
  readonly froms: number[] = []
  push(...items: Array<[string, unknown]>): this { for (const [type, data] of items) this.events.push({ type, seq: this.events.length, data }); return this }
  /** When set, reads wait for it after capturing their range (a read in flight). */
  gate?: Promise<void>
  // Same contract as Session.readEvents: the range is captured when the call starts.
  async readEvents(from = 0): Promise<readonly EventLike[]> {
    this.froms.push(from)
    const range = this.events.filter(e => (e.seq ?? 0) >= from)
    if (this.gate) await this.gate
    return range
  }
}
const ev = (items: Array<[string, unknown]>) => new FakeSession().push(...items).events

describe('foldUsage', () => {
  it('sums message usage and retried attempts per route; attempts take the last message route', () => {
    const r = foldUsage(ev([
      attempt({ inputTokens: 50, outputTokens: 0 }),
      msg({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 900, cacheWriteTokens: 10, reasoningTokens: 5 }),
      attempt({ inputTokens: 7, outputTokens: 3 }),
      msg({ inputTokens: 1, outputTokens: 1 }, 'w/x'),
      ['tool/call', { name: 'x' }],
    ]), { defaultRoute: 'v/m' })
    expect(r.byRoute['v/m']).toEqual({ calls: 3, inputTokens: 157, outputTokens: 23, cacheReadTokens: 900, cacheWriteTokens: 10, reasoningTokens: 5 })
    expect(r.byRoute['w/x']).toEqual({ calls: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 })
    expect([r.skipped, r.nextSeq, r.lastRoute, r.calls.length]).toEqual([0, 5, 'w/x', 4])
  })

  it('ignores messages without usage; drops a whole record with a negative, fractional or non-number count and counts it', () => {
    const r = foldUsage(ev([
      msg(undefined),
      msg({ inputTokens: -1, outputTokens: 5 }),
      msg({ inputTokens: 1.5, outputTokens: 5 }),
      msg({ inputTokens: 10, outputTokens: '5' }),
      msg({ inputTokens: 10, outputTokens: 5, cacheReadTokens: -3 }),
      attempt({ inputTokens: 10, outputTokens: Number.NaN }),
      msg({ inputTokens: 10, outputTokens: 5 }),
    ]))
    expect(r.skipped).toBe(5)
    expect(r.byRoute['v/m']).toEqual({ calls: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 })
  })

  it('skips the fork-inherited prefix', () => {
    const r = foldUsage(ev([msg({ inputTokens: 999, outputTokens: 9 }), msg({ inputTokens: 1, outputTokens: 1 })]), { isOwn: seq => seq >= 1 })
    expect(r.byRoute['v/m']!.inputTokens).toBe(1)
  })
})

describe('pricing measured usage', () => {
  it('bills cache reads/writes at their prices, falls back to input, and never estimates an unpriced route', () => {
    const t = { inputTokens: 1_000_000, cacheReadTokens: 2_000_000, cacheWriteTokens: 1_000_000, outputTokens: 500_000, reasoningTokens: 0 }
    expect(spend(t, { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 })).toBeCloseTo(1 + 0.2 + 1.25 + 2, 10)
    expect(spend(t, { input: 1, output: 4 })).toBeCloseTo(1 + 2 + 1 + 2, 10)
    const r = priceRoutes({ 'v/m': { calls: 1, ...t }, 'x/unknown': { calls: 3, ...t } }, route => (route === 'v/m' ? { input: 1, output: 4 } : undefined))
    expect(r.unpriced).toEqual(['x/unknown'])
    expect(Object.keys(r.perRoute)).toEqual(['v/m'])
    expect(r.cost).toBeCloseTo(6, 10)
    expect(hitRatio({ inputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 100 })).toBe(0.6)
    expect(hitRatio({ inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeUndefined()
  })
})

describe('HitWindow', () => {
  it('keeps the last N calls and weights by tokens, not by call', () => {
    const w = new HitWindow(3)
    w.push({ inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 })
    w.push({ inputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0 })
    // Token-weighted: 90 / 1100, not the per-call mean (0 + 0.9) / 2.
    expect(w.ratio()).toBeCloseTo(90 / 1100, 12)
    w.push({ inputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0 })
    w.push({ inputTokens: 10, cacheReadTokens: 80, cacheWriteTokens: 10 })
    // The 1000-token call is pushed out; the window holds the last 3.
    expect(w.calls).toBe(3)
    expect(w.totals()).toEqual({ inputTokens: 30, cacheReadTokens: 260, cacheWriteTokens: 10 })
    expect(w.ratio()).toBeCloseTo(260 / 300, 12)
  })
})

describe('chooseHitRatio (hand-written first, then measured, then 0)', () => {
  const enough = { calls: 25, ratio: 0.8 }
  it('each of the five sources wins in its turn', () => {
    expect(chooseHitRatio({ profile: 0.4, global: 0.2, session: enough, measured: enough, minCalls: 20 })).toEqual({ ratio: 0.4, source: 'user-profile' })
    expect(chooseHitRatio({ global: 0.2, session: enough, measured: enough, minCalls: 20 })).toEqual({ ratio: 0.2, source: 'user-global' })
    expect(chooseHitRatio({ session: { calls: 30, ratio: 0.7 }, measured: enough, minCalls: 20 })).toEqual({ ratio: 0.7, source: 'session', calls: 30 })
    expect(chooseHitRatio({ measured: { calls: 40, ratio: 0.6 }, minCalls: 20 })).toEqual({ ratio: 0.6, source: 'global', calls: 40 })
    expect(chooseHitRatio({ minCalls: 20 })).toEqual({ ratio: 0, source: 'default' })
  })
  it('a written 0 beats a high measured ratio; unset falls through to measurements', () => {
    expect(chooseHitRatio({ global: 0, session: { calls: 50, ratio: 0.95 }, minCalls: 20 })).toEqual({ ratio: 0, source: 'user-global' })
    expect(chooseHitRatio({ profile: 0, global: 0.5, minCalls: 20 })).toEqual({ ratio: 0, source: 'user-profile' })
    expect(chooseHitRatio({ global: undefined, session: { calls: 50, ratio: 0.95 }, minCalls: 20 })).toMatchObject({ source: 'session' })
  })
  it('a session window below minCalls is not used (falls to the global total, else default)', () => {
    expect(chooseHitRatio({ session: { calls: 19, ratio: 0.9 }, measured: { calls: 100, ratio: 0.3 }, minCalls: 20 })).toEqual({ ratio: 0.3, source: 'global', calls: 100 })
    expect(chooseHitRatio({ session: { calls: 19, ratio: 0.9 }, measured: { calls: 5, ratio: 0.3 }, minCalls: 20 })).toEqual({ ratio: 0, source: 'default' })
    // Enough calls but no input tokens at all: no ratio to use.
    expect(chooseHitRatio({ session: { calls: 30, ratio: undefined }, minCalls: 20 })).toEqual({ ratio: 0, source: 'default' })
  })
})

describe('UsageBook', () => {
  const make = (sessions: Map<string, FakeSession>, windowCalls = 50) => {
    const store = new UsageStore('')
    const book = new UsageBook({ windowCalls, store, profileOf: r => (r === 'v/m' ? 'lite' : undefined), sessionOf: id => sessions.get(id) })
    return { store, book }
  }

  it('folds incrementally: a second fold of the same session counts nothing, new events count once', async () => {
    const s = new FakeSession().push(msg({ inputTokens: 10, outputTokens: 1, cacheReadTokens: 90 }), attempt({ inputTokens: 5, outputTokens: 0 }))
    const { store, book } = make(new Map([['c1', s]]))
    book.track('root', 'c1', { name: 'one', profileId: 'lite', defaultRoute: 'v/m' })
    expect(await book.refresh('root')).toBe(true)
    const once = JSON.stringify([book.children('root'), store.get('lite'), book.window('root', 'lite')!.totals()])
    expect(await book.refresh('root')).toBe(false)
    expect(JSON.stringify([book.children('root'), store.get('lite'), book.window('root', 'lite')!.totals()])).toBe(once)
    expect(store.get('lite')!.calls).toBe(2)
    s.push(msg({ inputTokens: 1, outputTokens: 1 }))
    await book.refresh('root')
    expect([store.get('lite')!.calls, book.window('root', 'lite')!.calls, book.children('root')[0]!.byRoute['v/m']!.calls]).toEqual([3, 3, 3])
    // Reads after the first start at the cursor (O(new events)): 0, then 2, then 2 again (one new event).
    expect(s.froms).toEqual([0, 2, 2])
  })

  it('end() folds the rest and stops following; a child without a readable session is unknown', async () => {
    const s = new FakeSession().push(msg({ inputTokens: 4, outputTokens: 2 }))
    const { book } = make(new Map([['c1', s]]))
    book.track('root', 'c1', { name: 'one', profileId: 'lite' })
    book.track('root', 'ext', { name: 'ext' })
    expect(await book.end('c1')).toBe(true)
    await book.end('ext')
    const rows = Object.fromEntries(book.children('root').map(c => [c.id, c]))
    expect([rows.c1!.ended, rows.c1!.unknown, rows.c1!.byRoute['v/m']!.inputTokens]).toEqual([true, false, 4])
    expect([rows.ext!.ended, rows.ext!.unknown]).toEqual([true, true])
    s.push(msg({ inputTokens: 100, outputTokens: 1 }))
    expect(await book.refresh('root')).toBe(false)
    expect(book.following()).toBe(0)
  })

  it('keeps one window per root × profile and releases a root on forgetRoot (global totals stay)', async () => {
    const a = new FakeSession().push(msg({ inputTokens: 10, outputTokens: 1, cacheReadTokens: 90 }))
    const b = new FakeSession().push(msg({ inputTokens: 100, outputTokens: 1 }))
    const { store, book } = make(new Map([['ca', a], ['cb', b]]))
    book.track('r1', 'ca', { name: 'a', profileId: 'lite' })
    book.track('r2', 'cb', { name: 'b', profileId: 'lite' })
    await book.refresh('r1'); await book.refresh('r2')
    expect([book.window('r1', 'lite')!.ratio(), book.window('r2', 'lite')!.ratio()]).toEqual([0.9, 0])
    book.forgetRoot('r1')
    expect([book.window('r1', 'lite'), book.children('r1').length, book.following('r1')]).toEqual([undefined, 0, 0])
    expect(book.window('r2', 'lite')!.calls).toBe(1)
    expect(store.get('lite')!.calls).toBe(2)
  })

  it('the window evicts the oldest calls past windowCalls', async () => {
    const s = new FakeSession()
    for (let i = 0; i < 5; i++) s.push(msg({ inputTokens: 100, outputTokens: 1 }))
    for (let i = 0; i < 3; i++) s.push(msg({ inputTokens: 0, outputTokens: 1, cacheReadTokens: 100 }))
    const { book } = make(new Map([['c', s]]), 3)
    book.track('r', 'c', { name: 'c', profileId: 'lite' })
    await book.refresh('r')
    expect([book.window('r', 'lite')!.calls, book.window('r', 'lite')!.ratio()]).toEqual([3, 1])
  })

  it('two concurrent refreshes count every event once (folds of one child are serialized)', async () => {
    const s = new FakeSession().push(msg({ inputTokens: 10, outputTokens: 1, cacheReadTokens: 90 }), msg({ inputTokens: 5, outputTokens: 1 }))
    let open!: () => void
    s.gate = new Promise<void>(r => { open = r })
    const { store, book } = make(new Map([['c1', s]]))
    book.track('root', 'c1', { name: 'one', profileId: 'lite' })
    const both = Promise.all([book.refresh('root'), book.refresh('root')])
    await Promise.resolve()
    // The second read has not started: it waits for the first to move the cursor.
    expect(s.froms).toEqual([0])
    open()
    expect(await both).toEqual([true, false])
    expect(s.froms).toEqual([0, 2])
    expect([store.get('lite')!.calls, book.window('root', 'lite')!.calls, book.children('root')[0]!.byRoute['v/m']!.calls]).toEqual([2, 2, 2])
  })

  it('a root released while a read is in flight counts nothing from that read', async () => {
    const s = new FakeSession().push(msg({ inputTokens: 10, outputTokens: 1 }))
    let open!: () => void
    s.gate = new Promise<void>(r => { open = r })
    const { store, book } = make(new Map([['c1', s]]))
    book.track('root', 'c1', { name: 'one', profileId: 'lite' })
    const pending = book.refresh('root')
    await Promise.resolve()
    book.forgetRoot('root')
    open()
    expect(await pending).toBe(false)
    expect([store.get('lite'), book.children('root').length, book.window('root', 'lite')]).toEqual([undefined, 0, undefined])
  })

  it('end() waits for a fold in flight, then folds what came after it, then marks the child ended', async () => {
    const s = new FakeSession().push(msg({ inputTokens: 10, outputTokens: 1 }))
    let open!: () => void
    s.gate = new Promise<void>(r => { open = r })
    const { store, book } = make(new Map([['c1', s]]))
    book.track('root', 'c1', { name: 'one', profileId: 'lite' })
    const running = book.refresh('root')
    await Promise.resolve()
    s.push(msg({ inputTokens: 1, outputTokens: 1 }))
    const ended = book.end('c1')
    expect(book.children('root')[0]!.ended).toBe(false)
    open()
    await running
    expect(await ended).toBe(true)
    expect([store.get('lite')!.calls, book.children('root')[0]!.ended, book.following()]).toEqual([2, true, 0])
  })
})

describe('UsageBook log fallback (child Agent already left the registry)', () => {
  const setup = (live: Map<string, SessionLike>, readLog: (id: string) => Promise<{ inheritedEventCount: number; events: readonly EventLike[] } | undefined>) => {
    const store = new UsageStore('')
    const warnings: string[] = []
    const book = new UsageBook({ windowCalls: 50, store, profileOf: r => (r === 'v/m' ? 'lite' : undefined), sessionOf: id => live.get(id), readLog, warn: m => warnings.push(m) })
    return { store, book, warnings }
  }

  it('end() with no live session reads the log by id, counts it once and skips the inherited prefix', async () => {
    const log = new FakeSession().push(msg({ inputTokens: 999, outputTokens: 9 }), msg({ inputTokens: 4, outputTokens: 2, cacheReadTokens: 36 }), msg({ inputTokens: 6, outputTokens: 1 }))
    const reads: string[] = []
    const { store, book, warnings } = setup(new Map(), async id => { reads.push(id); return { inheritedEventCount: 1, events: log.events } })
    book.track('root', 'c1', { name: 'one', profileId: 'lite' })
    expect(await book.end('c1')).toBe(true)
    const row = book.children('root')[0]!
    expect([row.ended, row.unknown, store.get('lite')!.calls, store.get('lite')!.inputTokens, store.get('lite')!.cacheReadTokens]).toEqual([true, false, 2, 10, 36])
    expect([reads, warnings]).toEqual([['c1'], []])
  })

  it('a live session that folded earlier and then fails hands over at the cursor: only new events count', async () => {
    const s = new FakeSession().push(msg({ inputTokens: 1, outputTokens: 1 }), msg({ inputTokens: 2, outputTokens: 1 }))
    const live = new Map<string, SessionLike>([['c1', s]])
    const { store, book, warnings } = setup(live, async () => ({ inheritedEventCount: 0, events: s.events }))
    book.track('root', 'c1', { name: 'one', profileId: 'lite' })
    await book.refresh('root')
    expect(store.get('lite')!.calls).toBe(2)
    s.push(msg({ inputTokens: 3, outputTokens: 1 }))
    s.readEvents = async () => { throw new Error('session detached') }
    expect(await book.end('c1')).toBe(true)
    expect([store.get('lite')!.calls, store.get('lite')!.inputTokens]).toEqual([3, 6])
    expect(warnings).toEqual([])
  })

  it('neither source readable: counted as unknown, one warning per child even across folds', async () => {
    const live = new Map<string, SessionLike>([['c1', { readEvents: async () => { throw new Error('closed') } }]])
    const { store, book, warnings } = setup(live, async () => { throw new Error('SESSION_QUERY_SESSION_NOT_FOUND') })
    book.track('root', 'c1', { name: 'one', profileId: 'lite' })
    expect(await book.refresh('root')).toBe(false)
    expect(await book.end('c1')).toBe(false)
    expect([book.children('root')[0]!.unknown, store.get('lite')]).toEqual([true, undefined])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('c1')
    expect(warnings[0]).toContain('closed')
    expect(warnings[0]).toContain('SESSION_QUERY_SESSION_NOT_FOUND')
  })

  it('no fallback configured and no live session: unknown without a warning (external backend)', async () => {
    const store = new UsageStore('')
    const warnings: string[] = []
    const book = new UsageBook({ windowCalls: 50, store, profileOf: () => 'lite', sessionOf: () => undefined, warn: m => warnings.push(m) })
    book.track('root', 'ext', { name: 'ext' })
    expect(await book.end('ext')).toBe(false)
    expect([book.children('root')[0]!.unknown, warnings]).toEqual([true, []])
  })
})

describe('UsageStore', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'swarm-usage-'))
  const t = (calls: number) => ({ calls, inputTokens: calls * 10, cacheReadTokens: calls * 90, cacheWriteTokens: 0, outputTokens: calls, reasoningTokens: 0 })

  it('writes atomically (no temp file left) and reloads the totals, adding to increments made during the load', async () => {
    const d = dir(); const file = join(d, 'nested', 'usage.json')
    const a = new UsageStore(file)
    a.add('lite', t(3))
    await a.persist()
    a.add('lite', t(2))
    await a.persist()
    expect(a.saves).toBe(2)
    expect(readdirSync(join(d, 'nested'))).toEqual(['usage.json'])
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect([saved.v, saved.profiles.lite]).toEqual([1, t(5)])
    const b = new UsageStore(file)
    b.add('lite', t(1))
    await b.ready()
    expect(b.get('lite')).toEqual(t(6))
  })

  it('a corrupt file starts empty with a warning and is replaced on the next save; malformed entries are dropped', async () => {
    const d = dir(); const file = join(d, 'usage.json')
    writeFileSync(file, '{ not json', 'utf8')
    const warnings: string[] = []
    const s = new UsageStore(file, m => warnings.push(m))
    await s.ready()
    expect(s.totals.size).toBe(0)
    expect(warnings.join('\n')).toContain('corrupt')
    s.add('x', t(1))
    await s.persist()
    expect(JSON.parse(readFileSync(file, 'utf8')).profiles.x).toEqual(t(1))
    writeFileSync(file, JSON.stringify({ v: 1, updatedAt: '', profiles: { ok: t(2), bad: { calls: -1 } } }), 'utf8')
    const w2: string[] = []
    const r = new UsageStore(file, m => w2.push(m))
    await r.ready()
    expect([r.get('ok'), r.get('bad')]).toEqual([t(2), undefined])
    expect(w2.join('\n')).toContain('bad')
  })

  it('a missing file starts empty silently; a throwing logger never rejects', async () => {
    const s = new UsageStore(join(dir(), 'none.json'), () => { throw new Error('logger down') })
    await expect(s.ready()).resolves.toBeUndefined()
    const bad = join(dir(), 'usage.json')
    writeFileSync(bad, '[', 'utf8')
    await expect(new UsageStore(bad, () => { throw new Error('logger down') }).ready()).resolves.toBeUndefined()
  })
})
