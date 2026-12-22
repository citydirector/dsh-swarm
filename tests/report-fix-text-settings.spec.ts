/**
 * Text and settings fixes: root policy and depth text parity between languages, the tier source on the scores
 * line, the escalation fallback count, report-file reading and outlines, disabled-card periods and help text.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Config, DEFAULT_TASK_TYPES, DEFAULT_TIERS } from '../src/config.ts'
import { depthContext, rootPolicy } from '../src/prompt.ts'
import { formatScores } from '../src/scores-text.ts'
import { countEscalations } from '../src/escalation.ts'
import { OUTLINE_MAX_BYTES, outlineOf, readReport } from '../src/report-file.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { profileRows } from '../src/settings-data.ts'
import { FIELD_HELP } from '../src/settings-help.ts'
import type { HelpNode } from '../src/settings-help.ts'
import { VALUE_HINTS } from '../src/settings-fields.ts'
import { SOURCE_LEGEND } from '../src/settings-layout.ts'
import type { ProfileInput } from '../src/types.ts'
import type { HitChoice } from '../src/usage.ts'

const CJK = /[\u4e00-\u9fff]/
const defaults = (): Config => Config({} as never) as unknown as Config
const selection = defaults().selection
const { profiles } = normalizeProfiles([{ id: 'fake-a', route: { provider: 'p', model: 'a' }, tier: 'cheap' }], selection)

describe('root policy parity between languages', () => {
  const base = { toolName: 'swarm_delegate', tiers: DEFAULT_TIERS, taskTypes: DEFAULT_TASK_TYPES, profiles, minStrongReasonChars: 12 }

  it.each(['zh', 'en'] as const)('%s: the worktree paragraph names isolation and swarm_merge only when isolation is on', (language) => {
    const on = rootPolicy({ ...base, language, isolation: true })
    const off = rootPolicy({ ...base, language, isolation: false })
    expect(on).toContain('isolation=worktree')
    expect(on).toContain('swarm_merge')
    expect(off).not.toContain('isolation=worktree')
    expect(off).not.toContain('swarm_merge')
    if (language === 'en') expect(on).not.toMatch(CJK)
  })
})

describe('depth text carries the tier occupancy in both languages', () => {
  const di = { toolName: 'swarm_delegate', running: 3, limit: 8, load: { cheap: 1, standard: 2, strong: 0 }, tiers: DEFAULT_TIERS }
  const slots = (t: 'cheap' | 'standard' | 'strong') => `${di.load[t]}/${DEFAULT_TIERS[t].maxConcurrent}`

  // Every branch that mentions concurrency: the lead with room below, the lead with none, a mid-level agent, no depth limit.
  it.each([
    ['lead, two levels', 0, 2],
    ['lead, one level', 0, 1],
    ['lead, none allowed', 0, 0],
    ['mid-level agent', 1, 3],
    ['limit managed by the backend', 1, undefined],
  ] as const)('en: %s lists strong, standard and cheap load like zh', (_name, depth, maxDepth) => {
    const en = depthContext({ ...di, depth, maxDepth, language: 'en' })
    const zh = depthContext({ ...di, depth, maxDepth, language: 'zh' })
    for (const t of ['cheap', 'standard', 'strong'] as const) {
      expect(en).toContain(`${t} ${slots(t)}`)
      expect(zh).toContain(`${t} ${slots(t)}`)
    }
    expect(en).not.toMatch(CJK)
  })

  it('a level at its limit gets no occupancy: it cannot delegate', () => {
    const en = depthContext({ ...di, depth: 2, maxDepth: 2, language: 'en' })
    expect(en).not.toContain(`strong ${slots('strong')}`)
    expect(en).toMatch(/do not delegate/i)
  })
})

describe('scores line names the source of tier and of cost', () => {
  const line = (input: ProfileInput, language?: 'en') => {
    const ps = normalizeProfiles([input], selection, { deferCoverage: true }).profiles
    return formatScores({ profiles: ps, origins: {}, warnings: [], ...language ? { language } : {} }).split('\n').find(l => /档位与成本|Tier and cost/.test(l))!
  }
  const route = { provider: 'p', model: 'm' }
  const priced = { input: 4, output: 20 }

  it('a written tier next to a cost derived from the price shows both sources, tier first', () => {
    const l = line({ id: 'a', route, tier: 'cheap', price: priced })
    expect(l).toMatch(/cheap（手写）.*（推导）/)
    expect(line({ id: 'a', route, tier: 'cheap', price: priced }, 'en')).toMatch(/cheap \(Hand-written\).*\(Derived\)/)
  })

  it('a tier derived from the price next to a written cost shows both sources', () => {
    expect(line({ id: 'a', route, cost: 3, price: priced })).toMatch(/（推导）.*（手写）/)
  })

  it('one source for both is named once', () => {
    const derived = line({ id: 'a', route, price: priced })
    expect(derived.match(/（/g)).toHaveLength(1)
    expect(derived).toContain('（推导）')
    const written = line({ id: 'a', route, tier: 'strong', cost: 6 })
    expect(written.match(/（/g)).toHaveLength(1)
    expect(written).toContain('（手写）')
  })
})

describe('escalation fallback count', () => {
  it('items that say there is none under the heading do not count', () => {
    for (const none of ['- 无', '- None', '- 无，都在权限内', '- 暂无需要提权的操作', '1. n/a', '- 没有']) {
      expect([none, countEscalations(`## 提权申请\n${none}`)]).toEqual([none, 0])
    }
    expect(countEscalations('## 提权申请\n- 无\n- git push origin main')).toBe(1)
  })

  it('the inline form with a trailing explanation is none; a request that merely starts with 无 or 没有 is not', () => {
    expect(countEscalations('提权申请：无，都在权限内')).toBe(0)
    expect(countEscalations('提权申请：暂无需要提权的操作')).toBe(0)
    expect(countEscalations('Escalation requests: none needed')).toBe(0)
    // The closest wrong answers: "无法…" and "没有权限…" describe an operation.
    expect(countEscalations('提权申请：无法写入 /etc；git push')).toBe(2)
    expect(countEscalations('## 提权申请\n- 无法写入 /etc\n- 没有权限的目录需要 sudo')).toBe(2)
  })

  it('list items and headings inside a code fence are not the report\'s own', () => {
    expect(countEscalations('## 提权申请\n- a\n```\n- b\n- c\n```\n- d')).toBe(2)
    expect(countEscalations('```\n## 提权申请\n- a\n```')).toBe(0)
    expect(countEscalations('```\n提权申请：x；y\n```')).toBe(0)
    // An unrelated fence before the section does not hide it.
    expect(countEscalations('```\ncode\n```\n## 提权申请\n- a\n- b')).toBe(2)
  })
})

describe('report outline fences', () => {
  const titles = (text: string) => outlineOf(text).map(h => [h.line, h.title])

  it('a fence of the other kind or a shorter one inside a block does not close it', () => {
    expect(titles('```\n~~~\n# in\n```\n# out')).toEqual([[5, 'out']])
    expect(titles('~~~\n```\n# in\n~~~\n# out')).toEqual([[5, 'out']])
    expect(titles('````\n```\n# in\n````\n# out')).toEqual([[5, 'out']])
  })

  it('a closing fence carries no text; a backtick fence with a backtick in its info line is not a fence', () => {
    expect(titles('```\n``` x\n# in\n```\n# out')).toEqual([[5, 'out']])
    expect(titles('```a`b\n# head')).toEqual([[2, 'head']])
    expect(titles('# a\n```\n# b\n```\n# c')).toEqual([[1, 'a'], [5, 'c']])
  })
})

describe('readReport size', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
  const write = (text: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-read-report-'))
    dirs.push(dir)
    const path = join(dir, 'r.md')
    writeFileSync(path, text, 'utf8')
    return path
  }

  it('a small file gets its line count and headings', async () => {
    expect(await readReport(write('# A\ntext\n## B\n'))).toEqual({ lines: 3, outline: [{ line: 1, title: 'A' }, { line: 3, title: 'B' }] })
    expect((await readReport(write('# A\nno final newline')))?.lines).toBe(2)
  })

  it('a missing or empty file is undefined', async () => {
    expect(await readReport(join(tmpdir(), 'swarm-read-report-missing', 'none.md'))).toBeUndefined()
    expect(await readReport(write(''))).toBeUndefined()
  })

  it('a file past the outline limit is counted but not parsed', async () => {
    const row = `${'x'.repeat(1023)}\n`
    const rows = Math.ceil(OUTLINE_MAX_BYTES / row.length) + 2
    const big = await readReport(write(`# Title\n${row.repeat(rows)}`))
    expect(big?.lines).toBe(rows + 1)
    expect(big?.outline).toEqual([])
    // Just under the limit is still parsed.
    expect((await readReport(write(`# Title\n${row.repeat(10)}`)))?.outline).toEqual([{ line: 1, title: 'Title' }])
  })
})

describe('a disabled card keeps its hand-written periods', () => {
  const price = { input: 1, output: 2, label: 'peak', periods: [{ label: 'night', input: 0.5, output: 1, windows: [{ from: '16:30', to: '00:30', timezone: 'UTC' }] }] }
  const hit = (): HitChoice => ({ ratio: 0, source: 'default' })
  const rows = (inputs: ProfileInput[]) => {
    const config = { ...defaults(), profiles: inputs }
    const loaded = normalizeProfiles(inputs, config.selection, { deferCoverage: true }).profiles
    return profileRows({ config, profiles: loaded, boardOrigins: {}, globalHit: hit })
  }
  const route = { provider: 'p', model: 'm' }

  it('periods and the editable price come from the config when the entry is not loaded', () => {
    const [off] = rows([{ id: 'off', route, enabled: false, price }])
    expect(off!.periods).toHaveLength(1)
    expect(off!.periods[0]!.label).toBe('night')
    expect(off!.baseLabel).toBe('peak')
    expect(off!.priceInput?.periods).toHaveLength(1)
    // The same entry enabled shows the same periods: disabling does not change what the card lists.
    const [on] = rows([{ id: 'off', route, price }])
    expect(on!.periods).toEqual(off!.periods)
  })

  it('periods that do not parse, or no price at all, leave a disabled card without a schedule', () => {
    const bad = { ...price, periods: [{ label: 'x', input: 1, output: 1, windows: [{ from: 'nope', to: '00:30' }] }] }
    const [broken] = rows([{ id: 'off', route, enabled: false, price: bad }])
    expect(broken!.periods).toEqual([])
    expect(broken!.priceInput).toBeUndefined()
    const [bare] = rows([{ id: 'off', route, enabled: false }])
    expect(bare!.periods).toEqual([])
    expect(bare!.baseLabel).toBeUndefined()
  })
})

describe('settings text matches what the plugin does', () => {
  const flat = (nodes: readonly HelpNode[]): string => nodes.map(n => typeof n === 'string' ? n : flat(n[1])).join('\n')

  it('the master switch help and hints name every tool that is not registered when it is off', () => {
    const help = FIELD_HELP['enabled']!
    for (const text of [flat(help.zh), flat(help.en), ...VALUE_HINTS['enabled']!['false']!]) {
      for (const tool of ['swarm_delegate', 'swarm_merge', 'swarm_escalate']) expect([tool, text.includes(tool)]).toEqual([tool, true])
    }
  })

  it('the whitelist source legend says that the written profile overrides one route and the rest keeps following', () => {
    for (const text of [...SOURCE_LEGEND.whitelist.edit, ...SOURCE_LEGEND.whitelist.meaning]) expect(text.length).toBeGreaterThan(0)
    for (const text of SOURCE_LEGEND.whitelist.edit) expect(text).toContain('followHost')
    expect(SOURCE_LEGEND.whitelist.edit[0]).toMatch(/离线/)
    expect(SOURCE_LEGEND.whitelist.edit[1]).toMatch(/offline/i)
  })

  it('the depth-context help no longer says the English text omits tier occupancy', () => {
    expect(flat(FIELD_HELP['depthContext']!.en)).not.toMatch(/omits tier occupancy/)
    expect(flat(FIELD_HELP['depthContext']!.zh)).not.toContain('不含档位占用')
  })
})
