/**
 * `/swarm-scores` text: Markdown that stays readable however the Host renders it. Every line is a heading,
 * a list item or blank, so no two lines merge into one paragraph.
 */
import { describe, expect, it } from 'vitest'
import { formatScores } from '../src/scores-text.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import type { Profile } from '../src/types.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }

function profiles(): Profile[] {
  const ps = normalizeProfiles([
    { id: 'opus', route: { provider: 'p', model: 'claude-opus-5-5' }, price: { input: 4, output: 20, cacheRead: 0.2 }, strengths: { toolUse: 3 } },
    { id: 'flash', route: { provider: 'p', model: 'flash' }, tier: 'cheap' },
  ], policy).profiles
  const opus = ps[0]!
  for (const [k, v] of Object.entries({ coding: 4.8, math: 4.7, writing: 4.5, chinese: 4.8 })) { opus.strengths[k] = v; opus.provenance[`strengths.${k}`] = 'leaderboard' }
  return ps
}
const origins = {
  opus: {
    'strengths.coding': { source: 'epoch', model: 'claude-opus-5-5' },
    'strengths.math': { source: 'epoch', model: 'claude-opus-5-5' },
    'strengths.writing': { source: 'lechmazur', model: 'Claude Opus 5.5' },
    'strengths.chinese': { source: 'opencompass', model: 'Claude Opus 5.5' },
  },
}

describe('/swarm-scores text', () => {
  it('is headings, list items and blank lines only, one block per profile', () => {
    const text = formatScores({ profiles: profiles(), origins, warnings: ['Epoch 使用缓存：r，拉取于 t。'] })
    const lines = text.split('\n')
    expect(lines[0]).toBe('## 模型档案（2 个）')
    expect(lines.filter(l => l !== '' && !/^(#{2,3} |- |  - )/.test(l))).toEqual([])
    // A heading is followed by a blank line, and every block ends with one before the next heading.
    for (let i = 0; i < lines.length; i++) if (lines[i]!.startsWith('#')) {
      expect([lines[i], lines[i + 1]]).toEqual([lines[i], ''])
      if (i > 0) expect([lines[i], lines[i - 1]]).toEqual([lines[i], ''])
    }
    expect(lines.filter(l => l.startsWith('### '))).toEqual(['### opus', '### flash'])
  })

  it('groups the strengths by the source they came from', () => {
    const lines = formatScores({ profiles: profiles(), origins, warnings: [] }).split('\n')
    expect(lines).toEqual(expect.arrayContaining([
      '- 能力分：',
      '  - 手写：toolUse 3',
      '  - Epoch：coding 4.8 · math 4.7',
      '  - lechmazur 写作：writing 4.5',
      '  - OpenCompass 司南：chinese 4.8',
      '- 能力分：无',
    ]))
    expect(lines).toContain('- 价格：输入 4 / 输出 20 美元/百万 token（手写）')
    // The cost follows the hand-written price: derived, not hand-written.
    expect(lines.find(l => l.startsWith('- 档位与成本') && l.includes('（推导）'))).toBeDefined()
    expect(lines).toContain('- 价格：未知')
  })

  it('adds the folded tier and cost only when routing uses different ones', () => {
    const ps = profiles()
    const folded = ps.map(p => p.id === 'opus' ? { ...p, tier: 'standard' as const, cost: 5.2, cacheHit: { ratio: 0.971, source: 'global' } } : p)
    const lines = formatScores({ profiles: ps, folded, origins, warnings: [] }).split('\n')
    expect(lines).toContain('- 选路用：standard · 相对成本 5.2（按缓存命中率 97.1% 折算）')
    expect(lines.filter(l => l.startsWith('- 选路用'))).toHaveLength(1)
    expect(formatScores({ profiles: ps, origins, warnings: [] })).not.toContain('选路用')
  })

  it('puts notes that need a look apart from the load record, once each', () => {
    const warnings = [
      'Epoch 使用缓存：r，拉取于 t。',
      'Terminal-Bench 拉取失败（GET x → 503），改用本地缓存。',
      'Terminal-Bench 拉取失败（GET x → 503），改用本地缓存。',
      'lechmazur Writing r：opus ← Claude Opus 5.5（writing）',
      '价格源未启用（prices.litellm.enabled=false），refresh 没有拉取价格。',
    ]
    // The producer marks which notes ask for a look; the text itself is not inspected.
    const attention = new Set([warnings[1]!, warnings[4]!])
    const text = formatScores({ profiles: [], origins: {}, warnings, attention })
    const lines = text.split('\n')
    const at = (h: string) => lines.indexOf(h)
    expect(at('## 需要注意（2 条）')).toBeGreaterThan(0)
    expect(at('## 加载记录（2 条）')).toBeGreaterThan(at('## 需要注意（2 条）'))
    expect(lines.slice(at('## 需要注意（2 条）'), at('## 加载记录（2 条）'))).toEqual(['## 需要注意（2 条）', '', '- Terminal-Bench 拉取失败（GET x → 503），改用本地缓存。', '- 价格源未启用（prices.litellm.enabled=false），refresh 没有拉取价格。', ''])
    expect(lines.slice(at('## 加载记录（2 条）'))).toEqual(['## 加载记录（2 条）', '', '- Epoch 使用缓存：r，拉取于 t。', '- lechmazur Writing r：opus ← Claude Opus 5.5（writing）'])
    expect(lines).toContain('- 没有模型档案。')
  })
})
