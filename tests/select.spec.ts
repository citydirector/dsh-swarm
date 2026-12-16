import { describe, expect, it } from 'vitest'
import { select, shiftTier, rankCandidates } from '../src/select.ts'
import type { SelectContext } from '../src/select.ts'
import { defaultTierWarnings, normalizeProfiles, tierFromPrice, profilesFromRoutes, autofillFromCatalog } from '../src/profiles.ts'
import { DEFAULT_TASK_TYPES, DEFAULT_TIERS, Config } from '../src/config.ts'
import type { ProfileInput, SelectionPolicy } from '../src/types.ts'

const policy: SelectionPolicy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade', defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const inputs: ProfileInput[] = [
  { id: 'c1', route: { provider: 'a', model: 'c1' }, tier: 'cheap', strengths: { coding: 2 } },
  { id: 'c2', route: { provider: 'b', model: 'c2' }, tier: 'cheap', strengths: { coding: 4 }, cost: 1.5 },
  { id: 's1', route: { provider: 'a', model: 's1' }, tier: 'standard', strengths: { coding: 4, chinese: 5, writing: 4 } },
  { id: 's2', route: { provider: 'c', model: 's2' }, tier: 'standard', strengths: { coding: 3, vision: 5 } },
  { id: 'p1', route: { provider: 'd', model: 'p1' }, tier: 'strong', strengths: { reasoning: 5 } },
]
const { profiles } = normalizeProfiles(inputs, policy)

function ctx(over: Partial<SelectContext> = {}): SelectContext {
  return { profiles, taskTypes: DEFAULT_TASK_TYPES, tiers: DEFAULT_TIERS, policy, healthy: () => true, tierLoad: () => 0, profileLoad: () => 0, treeFree: 8, ...over }
}

describe('select', () => {
  it('maps difficulty around the task default tier', () => {
    expect(shiftTier('standard', 'low')).toBe('cheap')
    expect(shiftTier('standard', 'high')).toBe('strong')
    expect(shiftTier('cheap', 'low')).toBe('cheap')
    expect(shiftTier('strong', 'high')).toBe('strong')
  })

  it('picks the best-scoring tier mate for the task needs', () => {
    const d = select({ taskType: 'chinese-writing', difficulty: 'medium', reason: 'x' }, ctx())
    expect(d.kind === 'start' && d.profile.id).toBe('s1')
    const v = select({ taskType: 'vision', difficulty: 'medium', reason: 'x' }, ctx())
    expect(v.kind === 'start' && v.profile.id).toBe('s2')
  })

  it('honors preferred and fallback lists before score', () => {
    const tasks = DEFAULT_TASK_TYPES.map(t => t.id === 'search' ? { ...t, preferred: ['c1'], fallback: ['c2'] } : t)
    const d = select({ taskType: 'search', difficulty: 'medium', reason: 'x' }, ctx({ taskTypes: tasks }))
    expect(d.kind === 'start' && d.profile.id).toBe('c1')
    const ranked = rankCandidates(tasks.find(t => t.id === 'search')!, 'cheap', profiles, 2.5)
    expect(ranked.map(c => c.profile.id).slice(0, 2)).toEqual(['c1', 'c2'])
  })

  it('downgrades strong without a sufficient reason', () => {
    const d = select({ taskType: 'design', difficulty: 'medium', reason: 'hard' }, ctx())
    expect(d.kind).toBe('start')
    if (d.kind === 'start') { expect(d.tier).toBe('standard'); expect(d.notes.join()).toContain('strong') }
  })

  it('allows a pinned profile only with a reason, and counts its tier', () => {
    const noReason = select({ taskType: 'search', difficulty: 'medium', reason: 'x', profile: 'p1' }, ctx())
    expect(noReason.kind === 'start' && noReason.profile.id).not.toBe('p1')
    const ok = select({ taskType: 'search', difficulty: 'medium', reason: '这个仓库的检索需要先理解复杂的宏展开规则', profile: 'p1' }, ctx())
    expect(ok.kind === 'start' && ok.profile.id).toBe('p1')
    const unknown = select({ taskType: 'search', difficulty: 'medium', reason: 'x', profile: 'nope' }, ctx())
    expect(unknown.kind).toBe('reject')
  })

  it('downgrades on a full tier, queues or rejects per policy', () => {
    const full = (t: string) => (t === 'standard' ? 4 : 0)
    const d = select({ taskType: 'code-edit', difficulty: 'medium', reason: 'x' }, ctx({ tierLoad: full as never }))
    expect(d.kind === 'start' && d.tier).toBe('cheap')
    const q = select({ taskType: 'code-edit', difficulty: 'medium', reason: 'x' }, ctx({ tierLoad: full as never, policy: { ...policy, onTierFull: 'queue' } }))
    expect(q.kind).toBe('queue')
    const r = select({ taskType: 'code-edit', difficulty: 'medium', reason: 'x' }, ctx({ tierLoad: full as never, policy: { ...policy, onTierFull: 'reject' } }))
    expect(r.kind).toBe('reject')
  })

  it('queue-then-downgrade: stays in the requested tier (queues) until allowed to downgrade', () => {
    const qd = { ...policy, onTierFull: 'queue-then-downgrade' as const }
    const full = (t: string) => (t === 'standard' ? 4 : 0)
    const held = select({ taskType: 'code-edit', difficulty: 'medium', reason: 'x' }, ctx({ tierLoad: full as never, policy: qd }))
    expect(held.kind).toBe('queue')
    expect(held.notes.join()).toContain('standard 档满额，先排队')
    const later = select({ taskType: 'code-edit', difficulty: 'medium', reason: 'x', allowDowngrade: true }, ctx({ tierLoad: full as never, policy: qd }))
    expect(later.kind === 'start' && later.tier).toBe('cheap')
    // A free tier mate in the requested tier still starts at once (only a full tier waits).
    const oneFull = select({ taskType: 'code-edit', difficulty: 'medium', reason: 'x' }, ctx({ policy: qd, profileLoad: ((id: string) => (id === 's1' ? 1 : 0)), profiles: profiles.map(p => p.id === 's1' ? { ...p, maxConcurrent: 1 } : p) }))
    expect(oneFull.kind === 'start' && oneFull.profile.id).toBe('s2')
    // Routes down (not full) in the requested tier: moving to another tier is not capacity-driven, so no wait.
    const down = select({ taskType: 'code-edit', difficulty: 'medium', reason: 'x' }, ctx({ policy: qd, healthy: p => p.tier !== 'standard' }))
    expect(down.kind === 'start' && down.tier).toBe('cheap')
  })

  it('never upgrades because of capacity, but may move up (not to strong) when cheaper routes are down', () => {
    const allCheapFull = select({ taskType: 'search', difficulty: 'medium', reason: 'x' }, ctx({ tierLoad: ((t: string) => (t === 'cheap' ? 6 : 0)) as never }))
    expect(allCheapFull.kind).toBe('queue')
    const cheapDown = select({ taskType: 'search', difficulty: 'medium', reason: 'x' }, ctx({ healthy: p => p.tier !== 'cheap' }))
    expect(cheapDown.kind === 'start' && cheapDown.tier).toBe('standard')
    // With cheap and standard both down, strong is never chosen on its own.
    const onlyStrongUp = select({ taskType: 'search', difficulty: 'medium', reason: 'x' }, ctx({ healthy: p => p.tier === 'strong' }))
    expect(onlyStrongUp.kind).toBe('reject')
  })

  it('breaks a score tie by the lower effective cost, not by id', () => {
    const twins = normalizeProfiles([
      { id: 'a-pricey', route: { provider: 'a', model: 'x' }, tier: 'cheap', strengths: { coding: 3 }, cost: 2 },
      { id: 'b-cheap', route: { provider: 'b', model: 'y' }, tier: 'cheap', strengths: { coding: 3 }, cost: 1 },
    ], policy).profiles
    const d = select({ taskType: 'search', difficulty: 'medium', reason: 'x' }, ctx({ profiles: twins }))
    expect(d.kind === 'start' && d.profile.id).toBe('b-cheap')
  })

  it('respects the Host whitelist and exclusions', () => {
    const d = select({ taskType: 'code-edit', difficulty: 'medium', reason: 'x' }, ctx({ allowed: r => r.model !== 's1', exclude: new Set(['s2']) }))
    expect(d.kind === 'start' && d.tier).toBe('cheap')
  })

  it('queues when the tree is full', () => {
    expect(select({ taskType: 'search', difficulty: 'low', reason: 'x' }, ctx({ treeFree: 0 })).kind).toBe('queue')
  })
})

describe('profiles', () => {
  it('derives tier from price or cost and warns when nothing is given', () => {
    expect(tierFromPrice({ input: 0.1, output: 0.4 }, policy.tierThresholds)).toBe('cheap')
    expect(tierFromPrice({ input: 2, output: 10 }, policy.tierThresholds)).toBe('standard')
    expect(tierFromPrice({ input: 10, output: 40 }, policy.tierThresholds)).toBe('strong')
    const r = normalizeProfiles([{ id: 'x', route: { provider: 'p', model: 'm' } }, { id: 'x', route: { provider: 'p', model: 'm2' } }], policy)
    expect(r.profiles).toHaveLength(1)
    expect(r.profiles[0]!.tier).toBe('standard')
    expect(r.profiles[0]!.provenance.tier).toBe('default')
    expect(r.warnings.join('\n')).toMatch(/重复|tier、price、cost|擅长度/)
  })

  it('builds neutral profiles from the Host whitelist with an unset tier that a price source may fill', () => {
    const input = profilesFromRoutes([{ provider: 'p', model: 'Some Model/1' }])[0]!
    expect(input).toMatchObject({ id: 'some-model-1', origin: 'host-whitelist' })
    expect(input.tier).toBeUndefined()
    const { profiles: ps, warnings } = normalizeProfiles([input], policy)
    expect(ps[0]).toMatchObject({ tier: 'standard', provenance: { tier: 'default', cost: 'default' } })
    expect(warnings.join('\n')).not.toContain('没有 tier')
  })

  it('leaves the missing-tier warning to the caller when coverage is deferred', () => {
    const input = [{ id: 'bare', route: { provider: 'p', model: 'm' } }]
    expect(normalizeProfiles(input, policy).warnings.join('\n')).toContain('档案 bare 没有 tier')
    const deferred = normalizeProfiles(input, policy, { deferCoverage: true })
    expect(deferred.warnings.join('\n')).not.toContain('没有 tier')
    expect(defaultTierWarnings(deferred.profiles)).toEqual(['档案 bare 没有 tier、price、cost，暂按 standard 处理。请补上其中一项，或启用价格源按价格定档。'])
    expect(defaultTierWarnings(deferred.profiles, new Set(['bare']))).toEqual([])
    deferred.profiles[0]!.provenance.tier = 'online'
    expect(defaultTierWarnings(deferred.profiles)).toEqual([])
  })

  it('autofills context window and vision from the catalog without touching user values', async () => {
    const { profiles: ps } = normalizeProfiles([
      { id: 'a', route: { provider: 'p', model: 'a' }, tier: 'cheap' },
      { id: 'b', route: { provider: 'p', model: 'b' }, tier: 'cheap', contextWindow: 1000, strengths: { vision: 4 } },
      { id: 'c', route: { provider: 'p', model: 'missing' }, tier: 'cheap' },
    ], policy)
    const llm = {
      async resolveModelInfo(_p: string, m: string) {
        if (m === 'missing') throw new Error('LLM_PROVIDER_NOT_FOUND')
        return { name: m.toUpperCase(), context: { contextWindow: 128000 }, inputModalities: ['text'] }
      },
    }
    const warnings = await autofillFromCatalog(ps, llm)
    expect(ps[0]).toMatchObject({ contextWindow: 128000, strengths: { vision: 0 } })
    expect(ps[1]).toMatchObject({ contextWindow: 1000, strengths: { vision: 4 } })
    expect(warnings.join('\n')).toContain('missing')
    expect(warnings.join('\n')).toContain('没有价格')
  })

  it('accepts the schema defaults and a minimal config', () => {
    const c = (Config as unknown as (v: unknown) => import('../src/config.ts').Config)({})
    expect(c.tiers.strong.maxConcurrent).toBe(2)
    expect(c.taskTypes.length).toBeGreaterThan(10)
    expect(c.profiles).toEqual([])
    expect(c.leaderboards.epoch.enabled).toBe(false)
  })

  it('ships the agreed defaults (2026-12-13)', () => {
    const c = (Config as unknown as (v: unknown) => import('../src/config.ts').Config)({})
    expect(c.nativeSubagent).toBe('warn')
    expect(c.selection.onTierFull).toBe('queue-then-downgrade')
    expect(c.queue).toMatchObject({ enabled: true, downgradeAfterMs: 120_000, maxWaitMs: 1_800_000 })
    expect(c.toolName).toBe('swarm_delegate')
    expect(c.leaderboards.epoch).toMatchObject({ enabled: false, refresh: 'manual', maxAgeDays: 7 })
    expect(c.ledger.file).toBe('.dsh-swarm/dispatch.jsonl')
    expect(c.isolation).toMatchObject({ enabled: false, root: '.dsh-swarm/worktrees' })
    // maxAgeDays: 0 is accepted (never expires).
    const z = (Config as unknown as (v: unknown) => import('../src/config.ts').Config)({ leaderboards: { epoch: { maxAgeDays: 0 } } })
    expect(z.leaderboards.epoch.maxAgeDays).toBe(0)
  })
})
