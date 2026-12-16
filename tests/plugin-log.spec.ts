/**
 * The plugin log: every info and warn goes to the Host logger and, as one JSON line, to the log file; the file
 * is rolled over to `<file>.1` before it passes maxBytes; the page reads the last 200 entries of both files;
 * a failing disk or a damaged line never reaches the plugin or the page.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { MAX_LOG_TEXT, PluginLog, logView, parseLog, readLog } from '../src/plugin-log.ts'
import { LOG_LIMIT } from '../src/profile-fields.ts'
import { Swarm } from '../src/swarm.ts'

const dir = (): string => mkdtempSync(join(tmpdir(), 'swarm-log-'))
const NOON = Date.UTC(2026, 11, 15, 12, 0, 0)
const HOUR = 3_600_000

function host() {
  const calls: Array<[string, string]> = []
  return { calls, logger: { info: (m: string) => { calls.push(['info', m]) }, warn: (m: string) => { calls.push(['warn', m]) } } }
}
const entryLine = (at: number, level: 'info' | 'warn', text: string): string => `${JSON.stringify({ at: new Date(at).toISOString(), level, text })}\n`
const fileLines = (file: string): Array<{ at: string; level: string; text: string }> =>
  readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { at: string; level: string; text: string })

describe('writing', () => {
  it('sends info and warn to the Host logger and appends each as one JSON line, creating the directory', async () => {
    const h = host()
    const file = join(dir(), 'nested', 'plugin.log.jsonl')
    const log = new PluginLog(() => h.logger, { file, now: () => NOON })
    log.info('first')
    log.warn('second 第二条')
    await log.flush()
    expect(h.calls).toEqual([['info', 'first'], ['warn', 'second 第二条']])
    expect(fileLines(file)).toEqual([
      { at: '2026-12-15T12:00:00.000Z', level: 'info', text: 'first' },
      { at: '2026-12-15T12:00:00.000Z', level: 'warn', text: 'second 第二条' },
    ])
    // Appended, not rewritten: a second logger on the same file adds to it.
    const again = new PluginLog(() => h.logger, { file, now: () => NOON + 1000 })
    again.warn('third')
    await again.flush()
    expect(fileLines(file).map(e => e.text)).toEqual(['first', 'second 第二条', 'third'])
  })

  it('forwards to the logger it is given instead of the default, and still writes the file', async () => {
    const main = host()
    const child = host()
    const file = join(dir(), 'p.jsonl')
    const log = new PluginLog(() => main.logger, { file })
    log.warn('from a child context', child.logger)
    await log.flush()
    expect([main.calls, child.calls]).toEqual([[], [['warn', 'from a child context']]])
    expect(fileLines(file)).toMatchObject([{ level: 'warn', text: 'from a child context' }])
  })

  it('cuts a very long message, and writes no file when the path is empty', async () => {
    const h = host()
    const file = join(dir(), 'p.jsonl')
    const log = new PluginLog(() => h.logger, { file })
    log.info('y'.repeat(MAX_LOG_TEXT + 500))
    await log.flush()
    expect(h.calls[0]![1]).toHaveLength(MAX_LOG_TEXT + 500)
    expect(fileLines(file)[0]!.text).toBe(`${'y'.repeat(MAX_LOG_TEXT)}…`)

    const empty = dir()
    const off = new PluginLog(() => h.logger, { file: '' })
    off.warn('kept in the Host log only')
    await off.flush()
    expect(readdirSync(empty)).toEqual([])
    expect(h.calls.at(-1)).toEqual(['warn', 'kept in the Host log only'])
  })

  it('a Host logger that throws still lets the entry be written, and the error reaches the caller as before', async () => {
    const file = join(dir(), 'p.jsonl')
    const log = new PluginLog(() => ({ info: () => { throw new Error('host down') }, warn: () => {} }), { file })
    expect(() => log.info('lost to the Host')).toThrow('host down')
    await log.flush()
    expect(fileLines(file).map(e => e.text)).toEqual(['lost to the Host'])
  })

  it('writes the same warning once per 24 hours, keeps every info, and still forwards each warning to the Host', async () => {
    const h = host()
    const file = join(dir(), 'p.jsonl')
    const clock = { t: NOON }
    const log = new PluginLog(() => h.logger, { file, now: () => clock.t })
    log.warn('board lacks 1214'); log.info('loaded'); log.warn('other')
    clock.t = NOON + 23 * HOUR
    log.warn('board lacks 1214'); log.info('loaded')
    clock.t = NOON + 24 * HOUR
    log.warn('board lacks 1214')
    await log.flush()
    expect(fileLines(file).map(e => [e.at.slice(8, 16), e.level, e.text])).toEqual([
      ['15T12:00', 'warn', 'board lacks 1214'], ['15T12:00', 'info', 'loaded'], ['15T12:00', 'warn', 'other'],
      ['16T11:00', 'info', 'loaded'],
      ['16T12:00', 'warn', 'board lacks 1214'],
    ])
    expect(h.calls.filter(c => c[1] === 'board lacks 1214')).toHaveLength(3)
  })

  it('after a restart, reads the recent warnings of both files before writing one again', async () => {
    const file = join(dir(), 'p.jsonl')
    writeFileSync(`${file}.1`, entryLine(NOON - 2 * HOUR, 'warn', 'in the old file'), 'utf8')
    writeFileSync(file, entryLine(NOON - 25 * HOUR, 'warn', 'a day old') + entryLine(NOON - HOUR, 'warn', 'an hour old') + entryLine(NOON - HOUR, 'info', 'info only'), 'utf8')
    const log = new PluginLog(() => host().logger, { file, now: () => NOON })
    for (const t of ['in the old file', 'a day old', 'an hour old', 'info only', 'new']) log.warn(t)
    await log.flush()
    expect(fileLines(file).slice(3).map(e => e.text)).toEqual(['a day old', 'info only', 'new'])
  })
})

describe('rollover', () => {
  // One line is 159 bytes with a 100-character text, so 200 holds one line and not two.
  const text = (n: number): string => `${n}`.padEnd(100, '.')

  it('moves the full file to <file>.1 before a write would pass maxBytes, and the new file starts with that line only', async () => {
    const d = dir()
    const file = join(d, 'p.jsonl')
    const log = new PluginLog(() => host().logger, { file, maxBytes: 200, now: () => NOON })
    log.info(text(1))
    await log.flush()
    expect(readdirSync(d)).toEqual(['p.jsonl'])
    log.info(text(2))
    await log.flush()
    expect(readdirSync(d).sort()).toEqual(['p.jsonl', 'p.jsonl.1'])
    expect(fileLines(`${file}.1`).map(e => e.text)).toEqual([text(1)])
    expect(fileLines(file).map(e => e.text)).toEqual([text(2)])
  })

  it('keeps only one old file: the previous .1 is replaced', async () => {
    const d = dir()
    const file = join(d, 'p.jsonl')
    const log = new PluginLog(() => host().logger, { file, maxBytes: 200, now: () => NOON })
    for (let i = 1; i <= 5; i++) log.info(text(i))
    await log.flush()
    expect(readdirSync(d).sort()).toEqual(['p.jsonl', 'p.jsonl.1'])
    expect(fileLines(`${file}.1`).map(e => e.text)).toEqual([text(4)])
    expect(fileLines(file).map(e => e.text)).toEqual([text(5)])
    expect(readLog(file).entries.map(e => e.text)).toEqual([text(4), text(5)])
  })

  it('does not roll over while the file stays under maxBytes, and rolls an already oversized file on the first write', async () => {
    const d = dir()
    const small = join(d, 'small.jsonl')
    const roomy = new PluginLog(() => host().logger, { file: small, maxBytes: 10_000 })
    for (let i = 1; i <= 5; i++) roomy.info(text(i))
    await roomy.flush()
    expect(readdirSync(d)).toEqual(['small.jsonl'])
    expect(fileLines(small)).toHaveLength(5)

    const big = join(d, 'big.jsonl')
    writeFileSync(big, entryLine(NOON, 'info', 'x'.repeat(500)), 'utf8')
    const log = new PluginLog(() => host().logger, { file: big, maxBytes: 200 })
    log.warn('after')
    await log.flush()
    expect(fileLines(`${big}.1`)[0]!.text).toBe('x'.repeat(500))
    expect(fileLines(big).map(e => e.text)).toEqual(['after'])
  })
})

describe('reading', () => {
  const numbered = (from: number, to: number): string => Array.from({ length: to - from + 1 }, (_, i) => entryLine(NOON + (from + i) * 1000, 'info', `e${from + i}`)).join('')

  it('takes the last 200 entries across <file>.1 and <file>, oldest first', () => {
    const file = join(dir(), 'p.jsonl')
    writeFileSync(`${file}.1`, numbered(1, 150), 'utf8')
    writeFileSync(file, numbered(151, 300), 'utf8')
    const { entries } = readLog(file)
    expect(entries).toHaveLength(LOG_LIMIT)
    expect([entries[0]!.text, entries[1]!.text, entries.at(-1)!.text]).toEqual(['e101', 'e102', 'e300'])
    // Order is file order: every entry is later than the one before it.
    expect(entries.map(e => Date.parse(e.at))).toEqual([...entries.map(e => Date.parse(e.at))].sort((a, b) => a - b))
    // The page gets the same entries newest first.
    const view = logView(file, 1024, { now: NOON })
    expect([view.entries[0]!.text, view.entries.at(-1)!.text, view.entries]).toEqual(['e300', 'e101', [...entries].reverse()])
  })

  it('reads only the old file when the current one does not exist yet, and nothing when neither does', () => {
    const file = join(dir(), 'p.jsonl')
    expect(readLog(file)).toEqual({ entries: [], recentWarnings: 0 })
    writeFileSync(`${file}.1`, numbered(1, 3), 'utf8')
    expect(readLog(file).entries.map(e => e.text)).toEqual(['e1', 'e2', 'e3'])
    expect(readLog(file, { limit: 2 }).entries.map(e => e.text)).toEqual(['e2', 'e3'])
  })

  it('skips damaged lines and keeps the rest, so one bad line never fails the page', () => {
    const good = (n: number): string => entryLine(NOON + n, 'warn', `good ${n}`)
    const text = [
      good(1), 'not json at all\n', '\n', 'null\n', '[]\n', '"a string"\n',
      '{"at":"yesterday","level":"info","text":"bad time"}\n',
      '{"at":"2026-12-15T12:00:00.000Z","level":"debug","text":"bad level"}\n',
      '{"at":"2026-12-15T12:00:00.000Z","level":"warn","text":5}\n',
      '{"level":"warn","text":"no time"}\n',
      good(2),
      '{"at":"2026-12-15T12:0', // the last line cut off, no newline
    ].join('')
    expect(parseLog(text).map(e => e.text)).toEqual(['good 1', 'good 2'])
    const file = join(dir(), 'p.jsonl')
    writeFileSync(file, text, 'utf8')
    writeFileSync(`${file}.1`, 'garbage\n', 'utf8')
    expect(logView(file, 1024, { now: NOON }).entries.map(e => e.text)).toEqual(['good 2', 'good 1'])
  })

  it('counts the warnings of the last 24 hours among every line read, not only the entries shown', () => {
    const file = join(dir(), 'p.jsonl')
    writeFileSync(`${file}.1`, entryLine(NOON - 25 * HOUR, 'warn', 'too old') + entryLine(NOON - 23 * HOUR, 'warn', 'recent in the old file'), 'utf8')
    writeFileSync(file, entryLine(NOON - 2 * HOUR, 'info', 'info does not count') + entryLine(NOON - HOUR, 'warn', 'recent'), 'utf8')
    expect(logView(file, 1024, { now: NOON }).recentWarnings).toBe(2)
    // With one entry shown, the count still covers all four lines.
    const view = logView(file, 1024, { now: NOON, limit: 1 })
    expect([view.entries.map(e => e.text), view.recentWarnings]).toEqual([['recent'], 2])
    // A day later none of them is recent.
    expect(logView(file, 1024, { now: NOON + 30 * HOUR }).recentWarnings).toBe(0)
  })

  it('counts a warning repeated in the last 24 hours once', () => {
    const file = join(dir(), 'p.jsonl')
    writeFileSync(`${file}.1`, entryLine(NOON - 20 * HOUR, 'warn', 'same'), 'utf8')
    writeFileSync(file, entryLine(NOON - 2 * HOUR, 'warn', 'same') + entryLine(NOON - HOUR, 'warn', 'same') + entryLine(NOON - HOUR, 'warn', 'other'), 'utf8')
    expect(logView(file, 1024, { now: NOON }).recentWarnings).toBe(2)
  })

  it('shows nothing, with no path, when the file is switched off', () => {
    expect(logView('', 2048, { now: NOON })).toEqual({ file: '', maxBytes: 2048, entries: [], recentWarnings: 0 })
  })
})

describe('a failing disk', () => {
  it('never throws into the caller, warns the Host once, and keeps forwarding every message', async () => {
    const h = host()
    // A directory cannot be created below a regular file.
    const blocker = join(dir(), 'blocker')
    writeFileSync(blocker, 'a file', 'utf8')
    const log = new PluginLog(() => h.logger, { file: join(blocker, 'sub', 'p.jsonl') })
    expect(() => { log.info('one'); log.warn('two'); log.info('three') }).not.toThrow()
    await expect(log.flush()).resolves.toBeUndefined()
    log.warn('four')
    await log.flush()
    const failures = h.calls.filter(([, m]) => m.includes('插件日志写入失败'))
    expect(failures).toHaveLength(1)
    expect(failures[0]![0]).toBe('warn')
    // The four messages still reached the Host, in order, and the failure notice is the only addition.
    expect(h.calls.filter(([, m]) => !m.includes('插件日志写入失败')).map(([, m]) => m)).toEqual(['one', 'two', 'three', 'four'])
  })

  it('recovers by itself: a later write succeeds once the path works, without a second notice', async () => {
    const h = host()
    const parent = join(dir(), 'late')
    const file = join(parent, 'p.jsonl')
    writeFileSync(parent, 'blocks the directory', 'utf8')
    const log = new PluginLog(() => h.logger, { file })
    log.info('lost')
    await log.flush()
    expect(h.calls.filter(([, m]) => m.includes('插件日志写入失败'))).toHaveLength(1)
    // The blocker goes away; the next message creates the directory and lands in the file.
    rmSync(parent)
    log.warn('kept')
    log.warn('also kept')
    await log.flush()
    expect(fileLines(file).map(e => e.text)).toEqual(['kept', 'also kept'])
    expect(h.calls.filter(([, m]) => m.includes('插件日志写入失败'))).toHaveLength(1)
  })
})

describe('the plugin writes its messages to the log', () => {
  it('a Swarm message reaches the Host logger and the file, with the configured path', async () => {
    const h = host()
    const file = join(dir(), 'plugin.log.jsonl')
    const ctx = { logger: h.logger, get: () => undefined } as never
    const config = Config({ catalogAutofill: false, ledger: { file: '' }, usage: { file: '' }, log: { file } } as never) as never
    const swarm = new Swarm(ctx, config)
    await swarm.loadProfiles({})
    await swarm.log.flush()
    const text = h.calls.map(([, m]) => m).find(m => m.includes('没有配置模型档案'))
    expect(text).toBeDefined()
    expect(fileLines(file).map(e => e.text)).toContain(text)
    expect(fileLines(file).every(e => e.level === 'info' || e.level === 'warn')).toBe(true)
    swarm.dispose()
  })

  it('the config has the documented defaults', () => {
    const c = Config({} as never) as unknown as { log: { file: string; maxBytes: number } }
    expect(c.log).toEqual({ file: '$DSH_HOME/.dsh-swarm/plugin.log.jsonl', maxBytes: 262144 })
  })
})
