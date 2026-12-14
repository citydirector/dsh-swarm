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
    expect(childPolicy(2, 'zh')).toContain('深度 2')
  })

  it('states depth and remaining levels for every combination', () => {
    const base = { toolName: 'swarm_delegate', running: 1, limit: 8, load: { cheap: 1, standard: 0, strong: 0 }, tiers: DEFAULT_TIERS, language: 'zh' as const }
    expect(depthContext({ ...base, depth: 0, maxDepth: 1 })).toContain('根代理（深度 0），最多允许 1 层')
    expect(depthContext({ ...base, depth: 0, maxDepth: 0 })).toContain('当前不能委派')
    expect(depthContext({ ...base, depth: 1, maxDepth: 3 })).toContain('还能再往下派 2 层')
    expect(depthContext({ ...base, depth: 1, maxDepth: 1 })).toContain('剩余 0')
    expect(depthContext({ ...base, depth: 1, maxDepth: undefined })).toContain('后端管理')
  })
})
