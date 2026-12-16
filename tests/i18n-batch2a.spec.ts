/** Batch 2a: text that lands in the conversation (notices, guard reasons, slash commands) follows config.language. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { apply, statusCommand } from '../src/index.ts'
import { tr } from '../src/i18n.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { formatScores } from '../src/scores-text.ts'
import { formatStatus } from '../src/status.ts'
import type { SwarmStatus } from '../src/status.ts'
import { Swarm } from '../src/swarm.ts'

const CJK = /[\u4e00-\u9fff]/
const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const cfgOf = (over: Record<string, unknown> = {}) => Config({ catalogAutofill: false, ledger: { file: '' }, ...over } as never) as never
const offline = (async () => ({ ok: false, status: 404, text: async () => '' })) as never
const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never

describe('tr', () => {
  it('picks the wording of the bound language', () => {
    expect(tr('zh')('中', 'en')).toBe('中')
    expect(tr('en')('中', 'en')).toBe('en')
  })
})

describe('/swarm-scores in English', () => {
  const profiles = () => {
    const ps = normalizeProfiles([
      { id: 'opus', route: { provider: 'p', model: 'claude-opus-5-5' }, price: { input: 4, output: 20, cacheRead: 0.2 }, strengths: { toolUse: 3 } },
      { id: 'flash', route: { provider: 'p', model: 'flash' }, tier: 'cheap' },
    ], policy).profiles
    const opus = ps[0]!
    for (const [k, v] of Object.entries({ coding: 4.8, writing: 4.5, chinese: 4.8 })) { opus.strengths[k] = v; opus.provenance[`strengths.${k}`] = 'leaderboard' }
    return ps
  }
  const origins = {
    opus: {
      'strengths.coding': { source: 'epoch', model: 'claude-opus-5-5' },
      'strengths.writing': { source: 'lechmazur', model: 'Claude Opus 5.5' },
      'strengths.chinese': { source: 'opencompass', model: 'Claude Opus 5.5' },
    },
  }

  it('has no Chinese, with the load notes kept as given', () => {
    const ps = profiles()
    const folded = [{ ...ps[0]!, cost: ps[0]!.cost + 1 }, ps[1]!]
    const text = formatScores({ profiles: ps, folded, origins, warnings: [], language: 'en' })
    expect(text).not.toMatch(CJK)
    expect(text).toContain('## Model profiles (2)')
    expect(text).toContain('- Price: input 4 / output 20 USD per million tokens')
    expect(text).toContain('- Price: unknown')
    expect(text).toContain('- Used for routing:')
    expect(text).toContain('- Capability scores:')
    const withNotes = formatScores({ profiles: [], origins: {}, warnings: ['cache missing 失败', 'loaded ok'], attention: new Set(['cache missing 失败']), language: 'en' })
    expect(withNotes).toContain('## Needs attention (1)')
    expect(withNotes).toContain('## Load record (1)')
    expect(withNotes).toContain('- No model profiles.')
  })

  it('stays the Chinese text by default and with language zh', () => {
    const attention = new Set(['x 失败'])
    const a = formatScores({ profiles: profiles(), origins, warnings: ['x 失败'], attention })
    expect(a).toBe(formatScores({ profiles: profiles(), origins, warnings: ['x 失败'], attention, language: 'zh' }))
    expect(a).toContain('## 模型档案（2 个）')
    expect(a).toContain('- 价格：输入 4 / 输出 20 美元/百万 token')
    expect(a).toContain('- 价格：未知')
    expect(a).toContain('## 需要注意（1 条）')
  })
})

describe('/swarm-status in English', () => {
  const status: SwarmStatus = {
    v: 1, root: 'r', at: 0,
    tiers: [{ tier: 'cheap', running: 1, max: 6, queued: 0 }],
    high: { running: 1, max: 3, threshold: 'high' },
    tree: { running: 1, limit: 8 },
    runs: [{ id: 'c1', name: 'a-1', description: 'scan', source: 'swarm', state: 'running', tier: 'cheap', startedAt: 0 }],
    warnings: [], ledger: [],
  }

  it('uses half-width punctuation in English and keeps the Chinese text unchanged', () => {
    const en = formatStatus(status, { language: 'en', now: 1000 })
    expect(en).toContain('high effort 1/3 (≥high)')
    expect(en).toContain('- a-1 "scan" · running')
    expect(en).not.toMatch(/[（）「」，：]/)
    const zh = formatStatus(status, { language: 'zh', now: 1000 })
    expect(zh).toContain('高强度 1/3（≥high）')
    expect(zh).toContain('- a-1 「scan」 · 运行')
  })

  it('the command reports its errors in the configured language', () => {
    const fake = (language: 'zh' | 'en') => ({ config: { language }, rootId: () => 'r', status: () => status, publisher: undefined }) as never
    const agent = { id: 'a' } as never
    expect(statusCommand(fake('en'), { rawInput: '' })).toEqual({ kind: 'error', text: 'dsh-swarm: this command must run inside a session.' })
    expect(statusCommand(fake('zh'), { rawInput: '' })).toEqual({ kind: 'error', text: 'dsh-swarm：这个命令需要在会话里执行。' })
    expect(statusCommand(fake('en'), { rawInput: 'bad', agent })).toEqual({ kind: 'error', text: 'Usage: /swarm-status [json]' })
    expect(statusCommand(fake('zh'), { rawInput: 'bad', agent })).toEqual({ kind: 'error', text: '用法：/swarm-status [json]' })
  })
})

describe('native subagent guard reasons', () => {
  const agent = { id: 'a1', options: {} } as never
  const build = async (language: 'zh' | 'en', nativeSubagent: string) => {
    const s = new Swarm(ctx, cfgOf({
      language, nativeSubagent,
      profiles: [
        { id: 'cheapone', route: { provider: 'p', model: 'a' }, tier: 'cheap' },
        { id: 'big', route: { provider: 'p', model: 's' }, tier: 'strong' },
      ],
    }), offline)
    await s.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })
    return s
  }

  it('takeover, unknown route and strong tier read in English without Chinese', async () => {
    const s = await build('en', 'guard')
    const t = await build('en', 'takeover')
    const reasons = [
      t.guardNative('subagent', {}, agent),
      s.guardNative('subagent', { provider: 'p', model: 'zzz' }, agent),
      s.guardNative('subagent', { provider: 'p', model: 's' }, agent),
    ]
    for (const r of reasons) { expect(r).toMatch(/^dsh-swarm: /); expect(r).not.toMatch(CJK) }
    expect(reasons[0]).toContain('every native subagent call is denied')
    expect(reasons[1]).toContain('route p/zzz is not in the model profiles')
    expect(reasons[2]).toContain('big is in the strong tier')
    s.dispose(); t.dispose()
  })

  it('the Chinese reasons are unchanged', async () => {
    const s = await build('zh', 'guard')
    const t = await build('zh', 'takeover')
    expect(t.guardNative('subagent', {}, agent)).toBe('dsh-swarm：子代理已由 dsh-swarm 接管（nativeSubagent=takeover），原生 subagent 调用一律拒绝。请改用 `swarm_delegate`：填 task_type、difficulty、reason，由插件选模型和思考强度。')
    expect(s.guardNative('subagent', { provider: 'p', model: 's' }, agent)).toBe('dsh-swarm：big 属于 strong 档（≈Pro），需要写理由。请改用 `swarm_delegate` 并在 reason 里说明为什么便宜档做不好。')
    s.dispose(); t.dispose()
  })
})

describe('plugin wiring', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  const mount = (language: 'zh' | 'en') => {
    vi.stubGlobal('fetch', async () => { throw new Error('offline') })
    const routes: Array<{ path: string; fetch: (r: Request) => Promise<Response> }> = []
    const commands: Array<{ name: string; description: string }> = []
    const scope = (extra: Record<string, unknown>) => ({ effect: (fn: () => unknown) => { fn() }, ...extra })
    const root: Record<string, unknown> = {
      logger: { info: () => {}, warn: () => {}, debug: () => {} },
      get: () => undefined,
      fiber: {},
      effect: (fn: () => unknown) => { fn() },
      on: () => () => {},
      systemPrompt: { section: () => {}, context: () => {}, getContextOrder: () => 1 },
      tools: { register: () => () => {} },
      subagents: {},
      inject: (deps: string[], cb: (child: unknown) => void) => {
        if (deps[0] === 'connection') cb(scope({ connection: { fetch: { register: (route: never) => { routes.push(route); return () => {} } } } }))
        if (deps[0] === 'commands') cb(scope({ commands: { register: (def: never) => { commands.push(def); return () => {} } } }))
      },
    }
    const swarm = apply(root as never, cfgOf({ language, panel: { enabled: false } }))
    return { swarm, routes, commands }
  }

  it('a save request that is not JSON answers with the bad-json code and the original text', async () => {
    const { swarm, routes } = mount('en')
    const save = routes.find(r => r.path === '/api/dsh-swarm/settings/save')!
    const res = await save.fetch(new Request('http://localhost/x', { method: 'POST', body: 'not json' }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ ok: false, error: '请求体不是 JSON。', code: 'bad-json' })
    swarm?.dispose()
  })

  it('slash command descriptions follow the language', () => {
    const en = mount('en')
    expect(en.commands.map(c => c.name)).toEqual(['swarm-scores', 'swarm-status'])
    for (const c of en.commands) { expect(c.description).toMatch(/^dsh-swarm: /); expect(c.description).not.toMatch(CJK) }
    en.swarm?.dispose()
    const zh = mount('zh')
    expect(zh.commands[0]!.description).toBe('dsh-swarm：查看模型档案（档位来源、当前价格与下次峰谷切换）；refresh 拉取价格表、能力榜单和上游版本并重新校准')
    expect(zh.commands[1]!.description).toBe('dsh-swarm：本会话子代理树的状态（子代理、档位占用与排队、原生守卫提醒、最近分派台账）；json 输出原始数据')
    zh.swarm?.dispose()
  })
})
