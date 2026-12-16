/**
 * Batch 3 of the zh/en work: load warnings, rejection reasons and delegate notes follow config.language.
 * In English none of them may contain Chinese (except data that came from a profile or an external error);
 * in Chinese they stay as written.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Config, DEFAULT_TASK_TYPES, DEFAULT_TIERS, effectiveTaskTypes } from '../src/config.ts'
import { mapEffort } from '../src/effort.ts'
import { createWorktree, mergeSerial } from '../src/isolation.ts'
import type { GitRunner } from '../src/isolation.ts'
import { loadSnapshot } from '../src/leaderboard/calibrate.ts'
import type { FetchLike, LeaderboardAdapter } from '../src/leaderboard/types.ts'
import { defaultPriceLabels, scheduleFromInput } from '../src/pricing.ts'
import { autofillFromCatalog, coverageWarnings, defaultTierWarnings, normalizeProfiles } from '../src/profiles.ts'
import { formatScores } from '../src/scores-text.ts'
import { select } from '../src/select.ts'
import type { SelectContext } from '../src/select.ts'
import { Swarm } from '../src/swarm.ts'
import { loadVersions, parseModelsDev } from '../src/versions.ts'

const CJK = /[\u3400-\u9fff\uff00-\uffef]/
const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const ctxOf = (over: Partial<SelectContext> = {}): SelectContext => ({
  profiles: normalizeProfiles([{ id: 'c1', route: { provider: 'a', model: 'c1' }, tier: 'cheap', strengths: { coding: 2 } }], policy).profiles,
  taskTypes: DEFAULT_TASK_TYPES, tiers: DEFAULT_TIERS, policy, healthy: () => true, tierLoad: () => 0, profileLoad: () => 0, treeFree: 8, ...over,
})

describe('select reasons', () => {
  it('rejects an unknown task type in the configured language', () => {
    const zh = select({ taskType: 'nope', difficulty: 'medium', reason: 'x' }, ctxOf())
    expect(zh).toEqual({ kind: 'reject', notes: [`未知任务类型 nope。可选：${DEFAULT_TASK_TYPES.map(t => t.id).join(', ')}`] })
    const en = select({ taskType: 'nope', difficulty: 'medium', reason: 'x' }, ctxOf({ language: 'en' }))
    expect(en.kind).toBe('reject')
    expect(en.notes.join('\n')).toBe(`Unknown task type nope. Available: ${DEFAULT_TASK_TYPES.map(t => t.id).join(', ')}`)
  })

  it('words the queue, tier-full and downgrade notes in English', () => {
    const full = ctxOf({ language: 'en', tierLoad: () => 99, policy: { ...policy, onTierFull: 'queue' } })
    const queued = select({ taskType: 'search', difficulty: 'medium', reason: 'x' }, full)
    expect(queued.kind).toBe('queue')
    expect(queued.notes.join('\n')).toBe('The cheap tier is full (limit 6); queued.')
    const low = select({ taskType: 'design', difficulty: 'medium', reason: 'hard' }, ctxOf({ language: 'en' }))
    expect(low.notes.join('\n')).not.toMatch(CJK)
    expect(low.notes.join('\n')).toContain('The strong tier (≈Pro) needs a reason of at least 12 characters')
    const zh = select({ taskType: 'design', difficulty: 'medium', reason: 'hard' }, ctxOf())
    expect(zh.notes.join('\n')).toContain('strong 档（≈Pro）需要至少 12 字的理由；已降到 standard（≈Flash）。')
  })
})

describe('effort notes', () => {
  const profile = { id: 'p', efforts: ['low', 'medium'] }
  it('says which effort was used instead', () => {
    const zh = mapEffort(profile, 'high', { tieBreak: 'down' })
    expect(zh.note).toBe('p 不支持 high，就近映射到 medium。支持：low/medium。')
    const en = mapEffort(profile, 'high', { tieBreak: 'down', language: 'en' })
    expect(en.note).toBe('p does not support high; mapped to the nearest, medium. Supported: low/medium.')
    expect(en.note).not.toMatch(CJK)
    expect(mapEffort({ id: 'p', pinnedEffort: 'low' }, 'high', { tieBreak: 'down', language: 'en' }).note).toBe('p pins reasoning effort low (route.reasoningEffort); high was not used.')
  })
})

describe('isolation errors', () => {
  it('reports a missing repository and a failed worktree add', async () => {
    const fail: GitRunner = async () => ({ code: 128, stdout: '', stderr: 'fatal: nope' })
    const base = { cwd: tmpdir(), root: '.wt', branchPrefix: 'swarm/', base: 'HEAD', run: 'r1', name: 'x', git: fail }
    await expect(createWorktree(base)).rejects.toThrow(`不是 git 仓库：${tmpdir()}（fatal: nope）`)
    await expect(createWorktree({ ...base, language: 'en' })).rejects.toThrow(`Not a git repository: ${tmpdir()} (fatal: nope)`)
    // Only `rev-parse --show-toplevel` and `worktree add` matter here; the exclude lookup fails quietly.
    const addFails: GitRunner = async (_cwd, args) => args.includes('--show-toplevel') ? { code: 0, stdout: tmpdir(), stderr: '' } : args[0] === 'worktree' ? { code: 1, stdout: '', stderr: 'boom' } : { code: 1, stdout: '', stderr: '' }
    await expect(createWorktree({ ...base, git: addFails })).rejects.toThrow('git worktree add 失败：boom')
    await expect(createWorktree({ ...base, git: addFails, language: 'en' })).rejects.toThrow('git worktree add failed: boom')
  })

  it('words the skipped reason of an already merged entry', async () => {
    const dir = tmpdir()
    const entry = { name: 'w', branch: 'swarm/r1/w', path: join(dir, 'w'), repo: dir, base: 'HEAD', createdAt: 0, merged: true }
    const clean: GitRunner = async () => ({ code: 0, stdout: '', stderr: '' })
    expect((await mergeSerial([{ ...entry }], { commitDirty: false, cleanup: false, git: clean })).skipped[0]!.why).toBe('已合并')
    expect((await mergeSerial([{ ...entry }], { commitDirty: false, cleanup: false, git: clean, language: 'en' })).skipped[0]!.why).toBe('already merged')
    const dirty: GitRunner = async () => ({ code: 0, stdout: ' M a.txt\n', stderr: '' })
    expect((await mergeSerial([{ ...entry }], { commitDirty: false, cleanup: false, git: dirty, language: 'en' })).error).toContain('uncommitted changes')
  })
})

describe('profile load warnings', () => {
  it('normalizeProfiles words its warnings per language', () => {
    const input = [{ id: 'a', route: { provider: 'p', model: 'm' } }, { id: 'a', route: { provider: 'p', model: 'm2' } }]
    const zh = normalizeProfiles(input, policy).warnings
    const en = normalizeProfiles(input, policy, { language: 'en' }).warnings
    expect(zh).toContain('档案 id 重复：a，只保留第一条。')
    expect(zh).toContain('档案 a 没有 tier、price、cost，暂按 standard 处理。请补上其中一项，或启用价格源按价格定档。')
    expect(en).toContain('Duplicate profile id: a; only the first is kept.')
    expect(en).toContain('Profile a has no tier, price or cost; treated as standard for now. Add one of them, or enable a price source to set the tier from the price.')
    expect(en.join('\n')).not.toMatch(CJK)
  })

  it('coverage and default-tier warnings follow the language', () => {
    const { profiles } = normalizeProfiles([{ id: 'a', route: { provider: 'p', model: 'm' }, tier: 'cheap' }], policy, { deferCoverage: true })
    expect(coverageWarnings(profiles, policy, { language: 'en' }).join('\n')).not.toMatch(CJK)
    expect(coverageWarnings(profiles, policy)[0]).toBe('档案 a 没有填擅长度（strengths），按中性值 2.5 计分。')
    expect(defaultTierWarnings([{ id: 'a', provenance: { tier: 'default' } }], new Set(), 'en')[0]).toContain('has no tier, price or cost')
  })

  it('a catalog failure is marked for attention in either language', async () => {
    const { profiles } = normalizeProfiles([{ id: 'a', route: { provider: 'p', model: 'm' }, tier: 'cheap' }], policy, { deferCoverage: true })
    const llm = { resolveModelInfo: async () => { throw new Error('offline') } }
    const attention = new Set<string>()
    const en = await autofillFromCatalog(profiles, llm, undefined, { priceWarning: false, language: 'en', attention })
    expect(en).toEqual(['Profile a (p/m) could not be resolved in the model catalog: offline'])
    expect([...attention]).toEqual(en)
    const zh = await autofillFromCatalog(profiles, llm, undefined, { priceWarning: false })
    expect(zh).toEqual(['档案 a（p/m）在模型目录里解析失败：offline'])
    expect(await autofillFromCatalog(profiles, undefined, undefined, { language: 'en' })).toEqual(['No llm service; skipping model catalog autofill.'])
  })
})

describe('leaderboard warnings', () => {
  const failing: LeaderboardAdapter = { id: 'x', title: 'X 榜', titleEn: 'X board', homepage: '', license: '', implemented: true, fetchSnapshot: async () => { throw new Error('GET x → 503') } }
  const noNet = { fetch: (async () => ({ ok: false, status: 503, text: async () => '' })) as FetchLike, timeoutMs: 1000 }
  const missing = join(tmpdir(), 'swarm-b3-no-such-cache', 'x.json')

  it('a failed fetch with no cache is worded and marked in English', async () => {
    const attention = new Set<string>()
    const res = await loadSnapshot(failing, { ...noNet, language: 'en' }, {}, missing, true, { attention })
    expect(res.warnings).toEqual([
      'X board fetch failed (GET x → 503); using the local cache.',
      'X board has no local cache.',
    ])
    expect(res.refreshWarning).toBe('X board fetch failed (GET x → 503); using the local cache.')
    expect([...attention]).toEqual(res.warnings)
  })

  it('keeps the Chinese text by default', async () => {
    const res = await loadSnapshot(failing, noNet, {}, missing, true)
    expect(res.warnings).toEqual(['X 榜 拉取失败（GET x → 503），改用本地缓存。', 'X 榜 没有本地缓存。'])
  })
})

describe('version watch notices', () => {
  const options = (attention?: Set<string>) => ({ sources: ['models.dev' as const], watch: { a: { modelsDev: 'p/m', family: 'm' }, b: { modelsDev: '', family: '' } }, cacheFile: join(mkdtempSync(join(tmpdir(), 'swarm-b3-ver-')), 'v.json'), maxAgeDays: 7, ...attention ? { attention } : {} })
  const down = { fetch: (async () => ({ ok: false, status: 503, text: async () => '' })) as FetchLike, timeoutMs: 1000 }

  it('words an unverified profile and an ignored watch entry in English', async () => {
    const attention = new Set<string>()
    const res = await loadVersions({ ...down, language: 'en' }, options(attention), true, Date.parse('2026-12-14T00:00:00Z'))
    expect(res.notices.join('\n')).not.toMatch(CJK)
    expect(res.notices).toContain('leaderboards.versions.watch.b has no family; ignored.')
    expect(res.notices.some(n => n.startsWith('The version of profile a is unverified (models.dev: HTTP 503)'))).toBe(true)
    expect(res.unverified.a).toBe('models.dev: HTTP 503')
    expect(attention.size).toBe(res.notices.length)
    const zh = await loadVersions(down, options(), true, Date.parse('2026-12-14T00:00:00Z'))
    expect(zh.notices).toContain('leaderboards.versions.watch.b 没有写 family，已忽略。')
  })

  it('words a malformed response in English', () => {
    expect(() => parseModelsDev(1, 'en')).toThrow('Unexpected response structure (not an object)')
    expect(() => parseModelsDev(1)).toThrow('返回结构不符合预期（不是对象）')
  })
})

describe('price period names', () => {
  const price = { input: 1, output: 2, periods: [{ input: 0.5, output: 1, windows: [{ from: '00:00', to: '06:00' }] }, { label: '夜间', input: 0.4, output: 0.8, windows: [{ from: '06:00', to: '08:00' }] }] }

  it('names the plugin-made defaults by language and keeps written labels', () => {
    const zh = scheduleFromInput(price)
    expect([zh.baseLabel, ...zh.periods.map(p => p.label)]).toEqual(['常规', '时段1', '夜间'])
    const en = scheduleFromInput(price, 'en')
    expect([en.baseLabel, ...en.periods.map(p => p.label)]).toEqual(['Regular', 'Period 1', '夜间'])
    expect(scheduleFromInput({ input: 1, output: 2 }, 'en').baseLabel).toBe('Flat')
    expect(scheduleFromInput({ input: 1, output: 2 }).baseLabel).toBe('固定')
    expect(defaultPriceLabels('en')).toMatchObject({ peak: 'Peak', offPeak: 'Off-peak' })
    expect(defaultPriceLabels().peak).toBe('高峰')
  })

  it('words a bad time in English', () => {
    const bad = { input: 1, output: 2, periods: [{ input: 1, output: 1, windows: [{ from: '9', to: '10:00' }] }] }
    expect(() => scheduleFromInput(bad)).toThrow('时间格式应为 HH:MM：9')
    expect(() => scheduleFromInput(bad, 'en')).toThrow('Time must be HH:MM: 9')
  })
})

describe('config hints', () => {
  it('names an unknown routing task type in the configured language', () => {
    const config = { taskTypes: [...DEFAULT_TASK_TYPES], routing: { ghost: { defaultTier: 'cheap' as const } } }
    expect(effectiveTaskTypes(config).warnings).toEqual(['routing 里的任务类型 ghost 不存在，已忽略。'])
    expect(effectiveTaskTypes({ ...config, language: 'en' }).warnings).toEqual(['The task type ghost in routing does not exist; ignored.'])
  })
})

describe('Swarm.loadProfiles', () => {
  const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
  const offline = (async () => ({ ok: false, status: 404, text: async () => '' })) as never
  const cfgOf = (over: Record<string, unknown>) => Config({ catalogAutofill: false, ledger: { file: '' }, log: { file: '' }, ...over } as never) as never

  it('words the no-profiles warning and the source-off warning in English, and marks the latter', async () => {
    const swarm = new Swarm(ctx, cfgOf({ language: 'en' }), offline)
    const warnings = await swarm.loadProfiles({ refreshLeaderboard: true })
    expect(warnings.join('\n')).not.toMatch(CJK)
    expect(warnings).toContain('No model profiles are configured and the Host allowlist is empty; swarm_delegate does not pick a model and subagents inherit the parent model.')
    const off = warnings.find(w => w.startsWith('The price source is not enabled'))
    expect(off).toBeDefined()
    expect(swarm.attention.has(off!)).toBe(true)
    expect(swarm.attention.has(warnings[0]!)).toBe(false)
    swarm.dispose()
  })

  it('keeps the Chinese warnings by default', async () => {
    const swarm = new Swarm(ctx, cfgOf({}), offline)
    const warnings = await swarm.loadProfiles({ refreshLeaderboard: true })
    expect(warnings).toContain('没有配置模型档案，Host 白名单也为空；swarm_delegate 不选模型，子代理继承父级模型。')
    expect(warnings.some(w => w.startsWith('价格源未启用（prices.litellm.enabled=false）'))).toBe(true)
    swarm.dispose()
  })

  it('clears the attention marks on a reload', async () => {
    const swarm = new Swarm(ctx, cfgOf({ language: 'en' }), offline)
    await swarm.loadProfiles({ refreshLeaderboard: true })
    expect(swarm.attention.size).toBeGreaterThan(0)
    await swarm.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })
    expect([...swarm.attention].every(w => swarm.warnings.includes(w))).toBe(true)
    swarm.dispose()
  })
})

describe('/swarm-scores grouping in English', () => {
  it('puts a failed-source warning under Needs attention through the marked set', () => {
    const failed = 'Terminal-Bench fetch failed (GET x → 503); using the local cache.'
    const record = 'Epoch using cache: r, fetched at t.'
    const text = formatScores({ profiles: [], origins: {}, warnings: [record, failed, failed], attention: new Set([failed]), language: 'en' })
    const lines = text.split('\n')
    expect(lines).toContain('## Needs attention (1)')
    expect(lines).toContain('## Load record (1)')
    expect(lines.slice(lines.indexOf('## Needs attention (1)'), lines.indexOf('## Load record (1)'))).toEqual(['## Needs attention (1)', '', `- ${failed}`, ''])
    expect(text).not.toMatch(CJK)
  })

  it('puts nothing under Needs attention when nothing is marked', () => {
    const text = formatScores({ profiles: [], origins: {}, warnings: ['cache missing 失败'], language: 'en' })
    expect(text).not.toContain('Needs attention')
    expect(text).toContain('## Load record (1)')
  })
})
