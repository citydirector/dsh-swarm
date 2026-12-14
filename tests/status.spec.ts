import { describe, expect, it } from 'vitest'
import { STATUS_RECORD, applyStatusEvent, duration, elapsed, formatStatus, isSwarmStatus, stateLabel, statusKey, statusProjection } from '../src/status.ts'
import { SAMPLE } from './fixtures/status-sample.ts'


describe('status record fold', () => {
  it('keeps the latest ignorable status record and the same reference for everything else', () => {
    const def = statusProjection()
    const s0 = def.init()
    expect(s0).toBeNull()
    expect(def.apply(s0, { type: 'turn/start' })).toBe(s0)
    expect(def.apply(s0, { type: STATUS_RECORD, data: SAMPLE })).toBe(s0) // not ignorable → not ours
    expect(def.apply(s0, { type: 'plugin:other/status', data: SAMPLE, ignorable: true })).toBe(s0)
    expect(def.apply(s0, { type: STATUS_RECORD, data: { v: 2 }, ignorable: true })).toBe(s0)
    const s1 = def.apply(s0, { type: STATUS_RECORD, data: SAMPLE, ignorable: true })
    expect(s1).toBe(SAMPLE)
    expect(def.wire.view(s1)).toBe(s1)
    expect(def.wire.summary).toBe(false)
    expect(def.stateSchema.parse(null)).toBeNull()
    expect(() => def.stateSchema.parse({})).toThrow()
    expect(applyStatusEvent(s1, null as never)).toBe(s1)
  })

  it('statusKey ignores only the timestamp', () => {
    expect(statusKey({ ...SAMPLE, at: 1 })).toBe(statusKey({ ...SAMPLE, at: 2 }))
    expect(statusKey(SAMPLE)).not.toBe(statusKey({ ...SAMPLE, runs: [] }))
    expect(isSwarmStatus(SAMPLE)).toBe(true)
    expect(isSwarmStatus({ ...SAMPLE, runs: undefined })).toBe(false)
  })
})

describe('text rendering', () => {
  it('formats durations and elapsed time per state', () => {
    expect(duration(undefined)).toBe('-')
    expect(duration(4_000)).toBe('4s')
    expect(duration(125_000)).toBe('2m5s')
    expect(duration(3_720_000)).toBe('1h2m')
    expect(elapsed(SAMPLE.runs[0]!, 1_000_000)).toBe(10_000)
    expect(elapsed(SAMPLE.runs[2]!, 1_000_000)).toBe(5_000)
    expect(elapsed(SAMPLE.runs[3]!, 1_000_000)).toBe(60_000)
    expect(stateLabel(SAMPLE.runs[1]!, 'zh')).toBe('运行·降档')
    expect(stateLabel(SAMPLE.runs[1]!, 'en')).toBe('running (downgraded)')
    expect(stateLabel(SAMPLE.runs[2]!, 'zh')).toBe('排队')
  })

  it('renders tiers, children, guard reminders and the recent ledger', () => {
    const text = formatStatus(SAMPLE, { now: 1_000_000 })
    expect(text).toContain('档位: cheap 1/6 · standard 1/4 · strong 2/2 排队1')
    expect(text).toContain('子代理树: 4/8，最大深度 2 · 高强度 1/3（≥high）')
    expect(text).toContain('- agent-2 「设计」 · 运行·降档 · flash (vendor-a/mid-1) · 强度 medium · strong→standard · 40s')
    expect(text).toContain('- q3 「排查」 · 排队 · - (-) · 强度 - · strong · 5s')
    expect(text).toContain('agent-4 · 结束 · lite (vendor-a/lite-1) · 强度 - · cheap · 1m0s · 原生 · completed')
    expect(text).toContain('原生守卫提醒：')
    expect(text).toContain('最近分派台账（2 条）：')
    expect(formatStatus(SAMPLE, { now: 1_000_000, recent: 1 })).toContain('最近分派台账（1 条）')
    expect(formatStatus({ ...SAMPLE, runs: [], warnings: [], ledger: [] }, { language: 'en' })).toContain('subagents: none')
  })
})
