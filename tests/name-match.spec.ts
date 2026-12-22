/**
 * Name matching when resellers list a model under extra provider prefixes: the maker's own row (no prefix)
 * decides instead of making the name ambiguous.
 */
import { describe, expect, it } from 'vitest'
import { matchProfiles } from '../src/leaderboard/calibrate.ts'
import type { BoardRow } from '../src/leaderboard/types.ts'
import { normalizeProfiles } from '../src/profiles.ts'

const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 2, strong: 6 } }
const prof = (model: string) => normalizeProfiles([{ id: 'p', route: { provider: 'gw', model } }], policy).profiles[0]!
const LIST = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }
const row = (model: string, price: BoardRow['price'] = LIST): BoardRow => ({ model, scores: {}, price })
const samePrice = (a: BoardRow, b: BoardRow) => JSON.stringify(a.price) === JSON.stringify(b.price)
const match = (rows: BoardRow[]) => matchProfiles([prof('claude/model-x-4-6')], rows, {}, 'src', { equivalent: samePrice })

describe('reseller rows under several prefixes', () => {
  it('take the maker row when resellers price the model differently', () => {
    const rows = [row('model-x-4-6'), row('azure_ai/model-x-4-6'), row('perplexity/anthropic/model-x-4-6', { input: 5, output: 25, cacheRead: 0.5 })]
    expect(match(rows).matches.get('p')?.model).toBe('model-x-4-6')
  })

  it('stay ambiguous without a maker row, so no reseller price is guessed', () => {
    const rows = [row('azure_ai/model-x-4-6'), row('perplexity/anthropic/model-x-4-6', { input: 5, output: 25, cacheRead: 0.5 })]
    const res = match(rows)
    expect(res.matches.has('p')).toBe(false)
    expect(res.warnings.join('\n')).toContain('azure_ai/model-x-4-6')
  })

  it('leave equal prices to the existing equivalence: any of them is the answer', () => {
    expect(match([row('azure_ai/model-x-4-6'), row('snowflake/model-x-4-6')]).matches.get('p')?.price).toEqual(LIST)
  })
})
