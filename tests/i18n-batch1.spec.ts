/** English text for what the agents read every turn: tool schemas, delegate results, policy lines, depth and price context. */
import { describe, expect, it } from 'vitest'
import { Config, DEFAULT_TASK_TYPES, DEFAULT_TIERS, effectivePolicy } from '../src/config.ts'
import { delegateDefinition, escalateDefinition, mergeDefinition, renderDelegate } from '../src/index.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { depthContext, profileLine, rootPolicy } from '../src/prompt.ts'
import { Swarm } from '../src/swarm.ts'

const CJK = /[\u4e00-\u9fff]/
const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const cfgOf = (over: Record<string, unknown> = {}) => Config({ catalogAutofill: false, ledger: { file: '' }, ...over } as never) as never

describe('profile lines and policy in English', () => {
  const { profiles } = normalizeProfiles([
    { id: 'ds', route: { provider: 'p', model: 'a' }, tier: 'cheap', efforts: ['off', 'low', 'high'], defaultEffort: 'low', strengths: { coding: 5 }, weaknesses: ['slow'] },
    { id: 'fixed', route: { provider: 'p', model: 'b', reasoningEffort: 'high' }, tier: 'standard' },
    { id: 'none', route: { provider: 'p', model: 'c' }, tier: 'strong', efforts: [] },
    { id: 'unknown', route: { provider: 'p', model: 'd' }, tier: 'standard' },
  ], policy)
  const effort = effectivePolicy(Config({} as never) as never)

  it('profile lines carry no Chinese in English, with and without effort', () => {
    for (const p of profiles) {
      expect(profileLine(p, effort, 'en')).not.toMatch(CJK)
      expect(profileLine(p, undefined, 'en')).not.toMatch(CJK)
    }
    expect(profileLine(profiles[0]!, effort, 'en')).toContain('- ds: cheap, relative cost')
    expect(profileLine(profiles[0]!, effort, 'en')).toContain('effort off/low/high (model default low), effective cost')
    expect(profileLine(profiles[0]!, undefined, 'en')).toContain('strong at coding, weaknesses: slow')
  })

  it('the Chinese line is unchanged by default', () => {
    expect(profileLine(profiles[0]!, effort)).toContain('- ds：cheap，相对成本')
  })

  it('the English root policy has no Chinese, with effort guidance on', () => {
    const text = rootPolicy({ toolName: 'swarm_delegate', tiers: DEFAULT_TIERS, taskTypes: DEFAULT_TASK_TYPES, profiles, minStrongReasonChars: 12, isolation: true, language: 'en', effort })
    expect(text).toContain('Pin a profile only with a stated reason:')
    expect(text).not.toMatch(CJK)
  })
})

describe('depth context in English', () => {
  const base = { toolName: 'swarm_delegate', running: 1, limit: 8, load: { cheap: 1, standard: 0, strong: 0 }, tiers: DEFAULT_TIERS, language: 'en' as const }
  const effort = { own: 'high', offered: ['low', 'medium'], ceiling: { id: 'medium', why: 'depth 2 ceiling' }, highLoad: 1, highCap: 3, highThreshold: 'high' }

  it('an unmanaged limit reads in English, with tier load and effort', () => {
    const t = depthContext({ ...base, depth: 1, maxDepth: undefined, effort })
    expect(t).toContain('the limit is managed by the backend')
    expect(t).toContain('tier load strong 0/2, standard 0/4, cheap 1/6')
    expect(t).toContain('Your own reasoning effort is high.')
    expect(t).toContain('reasoning_effort may be low/medium, at most medium (depth 2 ceiling); high-effort (≥high) concurrency 1/3.')
    expect(t).not.toMatch(CJK)
    expect(depthContext({ ...base, depth: 1, maxDepth: undefined })).not.toMatch(CJK)
  })

  it('every bounded case reads in English and states the effort range only when it may delegate', () => {
    for (const [depth, maxDepth] of [[0, 0], [0, 1], [0, 2], [1, 3], [1, 2], [1, 1], [2, 2]] as const) {
      const t = depthContext({ ...base, depth, maxDepth, effort })
      expect(t).not.toMatch(CJK)
      expect(t.includes('When delegating, reasoning_effort')).toBe(depth < maxDepth)
    }
  })

  it('the Chinese text is unchanged', () => {
    const t = depthContext({ ...base, language: 'zh', depth: 1, maxDepth: undefined })
    expect(t).toBe('委派深度：你在第 1 层，上限由后端管理。子代理树并发 1/8；档位占用 strong 0/2、standard 0/4、cheap 1/6。')
  })
})

describe('tool definitions and results in English', () => {
  const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
  type Def = { name: string; description: string; parameters: unknown; execute: (a: unknown, e: unknown) => Promise<unknown> }
  const build = (language: 'zh' | 'en') => {
    const s = new Swarm(ctx, cfgOf({ language, isolation: { enabled: true } }), (async () => ({ ok: false, status: 404, text: async () => '' })) as never)
    return { s, defs: [delegateDefinition(s), mergeDefinition(s), escalateDefinition(s)] as unknown as Def[] }
  }

  it('descriptions and parameter docs carry no Chinese in English', () => {
    const { s, defs } = build('en')
    for (const d of defs) {
      expect(d.description).not.toMatch(CJK)
      expect(JSON.stringify(d.parameters)).not.toMatch(CJK)
    }
    expect(defs[0]!.description).toContain('Delegate a self-contained task to a subagent')
    s.dispose()
  })

  it('the Chinese schema keeps its wording', () => {
    const { s, defs } = build('zh')
    expect(defs[0]!.description).toContain('派一个子代理（独立上下文）去做一项自包含的任务')
    expect(JSON.stringify(defs[0]!.parameters)).toContain('3–5 个词的任务标题')
    s.dispose()
  })

  it('tool errors without a calling agent are English', async () => {
    const { s, defs } = build('en')
    for (const d of defs) await expect(d.execute({}, {})).rejects.toThrow(/requires a calling agent$/)
    s.dispose()
  })

  it('delegate results render in English and stay Chinese by default', () => {
    const started = { kind: 'started', name: 'a-1', tier: 'cheap', requested_tier: 'standard', profile: 'ds', effort: 'high', requested_effort: 'medium', effort_source: 'explicit', effective_cost: 2.5, accounting_tier: 'standard', worktree: 'wt', branch: 'br', notes: ['note'] }
    const queued = { kind: 'queued', ticket: 'q1', position: 2, requested_tier: 'strong' }
    expect(renderDelegate(started, 'en')).toBe('Started subagent a-1: tier cheap (requested standard), profile ds, reasoning effort high (explicit medium), effective cost 2.5, counted against the standard tier by effective cost, worktree wt (br).\nnote')
    expect(renderDelegate(queued, 'en')).toBe('Queued q1 (position 2, requested tier strong).')
    expect(renderDelegate(started, 'en')).not.toMatch(CJK)
    expect(renderDelegate(queued)).toContain('已排队 q1（第 2 位，目标档 strong）')
    expect(renderDelegate(started)).toContain('已启动子代理 a-1')
  })
})

describe('price context in English', () => {
  const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
  const T = (d: number, h: number, m = 0) => Date.UTC(2026, 11, d, h, m)
  const run = async (language: 'zh' | 'en', clock: { t: number }) => {
    const cfg = cfgOf({ language, profiles: [
      { id: 'night', route: { provider: 'p', model: 'm' }, tier: 'cheap', price: { input: 1, output: 2, label: 'day', periods: [{ label: 'night', input: 0.5, output: 1, windows: [{ from: '22:00', to: '08:00', timezone: 'Asia/Shanghai' }] }] } },
    ] })
    const s = new Swarm(ctx, cfg, (async () => ({ ok: false, status: 404, text: async () => '' })) as never, { now: () => clock.t })
    await s.loadProfiles()
    return s
  }

  it('warns, announces and shows the status line with no Chinese outside period names', async () => {
    const clock = { t: T(14, 13, 50) }
    const s = await run('en', clock)
    const before = s.priceText()
    expect(before).toContain('Prices will switch at 14:00 UTC (Asia/Shanghai 22:00) (in about 10 min)')
    expect(before).toContain('Re-compare:')
    expect(before).not.toMatch(CJK)
    clock.t = T(14, 17)
    const after = s.priceText()
    expect(after).toContain('Prices switched at 14:00 UTC (Asia/Shanghai 22:00) (180 min ago)')
    expect(after).toContain('are now stale')
    expect(after).not.toMatch(CJK)
    clock.t = T(14, 20)
    const later = s.priceText()
    expect(later).toContain('Price periods (USD per million tokens, input/output): night is now night')
    expect(later).not.toMatch(CJK)
    s.dispose()
  })

  it('the Chinese text is unchanged', async () => {
    const clock = { t: T(14, 13, 50) }
    const s = await run('zh', clock)
    expect(s.priceText()).toContain('价格将在 14:00 UTC（Asia/Shanghai 22:00）（约 10 分钟后）切换')
    s.dispose()
  })
})
