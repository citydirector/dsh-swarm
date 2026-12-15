import { describe, expect, it } from 'vitest'
import { depthContext, rootPolicy, childPolicy } from '../src/prompt.ts'
import { DEFAULT_TASK_TYPES, DEFAULT_TIERS } from '../src/config.ts'
import { normalizeProfiles } from '../src/profiles.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }

describe('prompt text', () => {
  const { profiles } = normalizeProfiles([{ id: 'pro', route: { provider: 'p', model: 'secret-model-name' }, tier: 'strong', strengths: { reasoning: 5 }, weaknesses: ['慢'] }], policy)
  const text = rootPolicy({ toolName: 'swarm_delegate', tiers: DEFAULT_TIERS, taskTypes: DEFAULT_TASK_TYPES, profiles, minStrongReasonChars: 12, isolation: false, language: 'zh' })

  it('explains tiers with the Pro / Flash / Flash-Lite analogy and caps', () => {
    expect(text).toContain('cheap ≈ Flash-Lite（同时最多 6 个）')
    expect(text).toContain('standard ≈ Flash（同时最多 4 个）')
    expect(text).toContain('strong ≈ Pro（同时最多 2 个）')
  })

  it('names profiles by id, never by raw model name, and lists task types compactly', () => {
    expect(text).toContain('- pro：strong')
    expect(text).not.toContain('secret-model-name')
    expect(text).toContain('debug-hard（strong）')
    expect(text.length).toBeLessThan(2600)
  })

  it('tells children what they are', () => {
    expect(childPolicy(2, 'zh')).toContain('第 2 层')
    expect(childPolicy(2, 'en')).toContain('level 2')
  })

  it('states depth and remaining levels for every combination', () => {
    const base = { toolName: 'swarm_delegate', running: 1, limit: 8, load: { cheap: 1, standard: 0, strong: 0 }, tiers: DEFAULT_TIERS, language: 'zh' as const }
    // The lead is told what its own subagents may do, not only a bare level count.
    expect(depthContext({ ...base, depth: 0, maxDepth: 1 })).toContain('你是主代理（第 0 层），子代理最多 1 层。你派出的子代理不能再往下派。')
    expect(depthContext({ ...base, depth: 0, maxDepth: 2 })).toContain('子代理最多 2 层。你派出的子代理在第 1 层，还能再往下派；到第 2 层的代理不能再派。')
    expect(depthContext({ ...base, depth: 0, maxDepth: 0 })).toContain('上限是 0 层，不能委派')
    expect(depthContext({ ...base, depth: 1, maxDepth: 3 })).toContain('你在第 1 层，子代理最多 3 层，你还能往下派 2 层（你派出的代理在第 2 层）')
    expect(depthContext({ ...base, depth: 1, maxDepth: 2 })).toContain('你还能往下派 1 层（你派出的代理在第 2 层，它不能再派）')
    expect(depthContext({ ...base, depth: 1, maxDepth: 1 })).toContain('你在第 1 层，已到上限（1 层），不能再委派')
    expect(depthContext({ ...base, depth: 1, maxDepth: undefined })).toContain('后端管理')
    const en = { ...base, language: 'en' as const }
    expect(depthContext({ ...en, depth: 0, maxDepth: 2 })).toContain('subagents go at most 2 levels deep. Your subagents (level 1) can delegate further; agents at level 2 cannot.')
    expect(depthContext({ ...en, depth: 1, maxDepth: 2 })).toContain('you can delegate 1 more level (your subagents will be at level 2 and cannot delegate further)')
    expect(depthContext({ ...en, depth: 2, maxDepth: 2 })).toContain('the limit (2). Do not delegate')
  })
})
