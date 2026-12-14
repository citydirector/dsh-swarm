/** The shipped example config (placeholder ids only) validates and routes as documented; LiveBench matching via inline fixtures; pi-ai catalog facts behind docs/tiers-gemini.md. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { Config, effectivePolicy, effectiveTaskTypes } from '../src/config.ts'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import type { Api, Model } from '@earendil-works/pi-ai'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import * as googleShared from '@earendil-works/pi-ai/api/google-shared'
const { getGoogleBudget, usesGoogleThinkingLevel } = googleShared as unknown as { getGoogleBudget(m: Model<Api>, l: string, b: undefined): number; usesGoogleThinkingLevel(m: Model<Api>): boolean }
import { deriveEffortCosts } from '../src/profiles.ts'
import type { Config as ConfigT } from '../src/config.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { select } from '../src/select.ts'
import { calibrate } from '../src/leaderboard/calibrate.ts'
import { parseCsv, rowsFromTable, V2_MAPPING } from '../src/leaderboard/livebench.ts'

function load(name: string): ConfigT {
  const doc = parse(readFileSync(join(import.meta.dirname, '..', 'examples', name), 'utf8')) as Array<{ id: string; config: unknown }>
  return (Config as unknown as (v: unknown) => ConfigT)(doc[0]!.config)
}

function route(cfg: ConfigT, taskType: string, difficulty: 'low' | 'medium' | 'high', reason = '需要跨文件推理，便宜档会漏掉边界条件', load: Record<string, number> = {}) {
  const { profiles, warnings } = normalizeProfiles(cfg.profiles, cfg.selection)
  const { taskTypes } = effectiveTaskTypes(cfg)
  const d = select({ taskType, difficulty, reason }, {
    profiles, taskTypes, tiers: cfg.tiers, policy: cfg.selection, healthy: () => true,
    tierLoad: t => load[t] ?? 0, profileLoad: id => load[id] ?? 0, treeFree: 8,
  })
  return { d, warnings }
}

describe('examples', () => {
  it('mixed: placeholder-only structure; cheap work goes to the cheap tier, hard debugging to the strong tier', () => {
    const cfg = load('mixed.patch.yml')
    // The example is a structural sketch: every route is an obvious placeholder, never a real catalog id.
    for (const p of cfg.profiles) {
      expect(p.route.provider).toMatch(/^REPLACE-/)
      expect(p.route.model).toMatch(/^REPLACE-/)
    }
    expect(cfg.profiles.map(p => p.id)).toEqual(['cheap-fast', 'cheap-cn', 'std-cn-writing', 'std-code', 'std-longctx-vision', 'strong-b', 'strong-a'])
    const { d: search, warnings } = route(cfg, 'search', 'medium')
    expect(warnings).toEqual([])
    expect(search.kind === 'start' && search.profile.id).toBe('cheap-fast')
    const { d: vision } = route(cfg, 'vision', 'medium')
    expect(vision.kind === 'start' && vision.profile.id).toBe('std-longctx-vision')
    const { d: debug } = route(cfg, 'debug-hard', 'medium')
    expect(debug.kind === 'start' && debug.profile.id).toBe('strong-a')
    // strong-a is capped at 1: the next hard task takes the same-class fallback.
    const { d: second } = route(cfg, 'debug-hard', 'medium', undefined, { 'strong-a': 1, strong: 1 })
    expect(second.kind === 'start' && second.profile.id).toBe('strong-b')
  })

  it('LiveBench matches aliases or exact ids only and warns for the rest (inline fixture)', () => {
    // Inline profiles + aliases: the matching logic is tested here, independent of any example file.
    const cfg = (Config as unknown as (v: unknown) => ConfigT)({
      profiles: [
        { id: 'by-alias', route: { provider: 'example', model: 'gateway-name-1' }, tier: 'cheap', strengths: { chinese: 5 } },
        { id: 'by-exact-id', route: { provider: 'example', model: 'kimi-k3.1-pro' }, tier: 'standard' }, // no alias, model id equals a row
        { id: 'near-miss', route: { provider: 'example', model: 'gemini-flash' }, tier: 'standard' },     // only similar rows exist
        { id: 'bad-alias', route: { provider: 'example', model: 'gateway-name-2' }, tier: 'strong' },
        { id: 'placeholder', route: { provider: 'REPLACE-provider-a', model: 'REPLACE-model-cheap-fast' }, tier: 'cheap' },
      ],
      leaderboards: { livebench: { enabled: true, aliases: { 'by-alias': ['deepseek-v4.1-flash-1017'], 'bad-alias': ['not-on-the-board'] } } },
    })
    const { profiles } = normalizeProfiles(cfg.profiles, cfg.selection)
    const fx = (n: string) => readFileSync(join(import.meta.dirname, 'fixtures', 'livebench', n), 'utf8')
    const rows = rowsFromTable(parseCsv(fx('v2-20261106-table.csv')), JSON.parse(fx('v2-20261106-categories.json')))
    const report = calibrate(profiles, { source: 'livebench', release: 'v2-20261106', fetchedAt: '', urls: [], license: '', rows, mapping: V2_MAPPING }, cfg.leaderboards.livebench.aliases, { fillPrice: false, thresholds: cfg.selection.tierThresholds })
    expect(report.applied.map(a => a.profile).sort()).toEqual(['by-alias', 'by-exact-id'])
    for (const id of ['near-miss', 'bad-alias', 'placeholder']) expect(report.warnings.filter(w => w.includes(`档案 ${id}`)).length).toBe(1)
    // User-written strengths survive calibration.
    expect(profiles.find(p => p.id === 'by-alias')!.strengths.chinese).toBe(5)
  })

  it('mixed: placeholder aliases never match a LiveBench row', () => {
    const cfg = load('mixed.patch.yml')
    const { profiles } = normalizeProfiles(cfg.profiles, cfg.selection)
    const fx = (n: string) => readFileSync(join(import.meta.dirname, 'fixtures', 'livebench', n), 'utf8')
    const rows = rowsFromTable(parseCsv(fx('v2-20261106-table.csv')), JSON.parse(fx('v2-20261106-categories.json')))
    const report = calibrate(profiles, { source: 'livebench', release: 'v2-20261106', fetchedAt: '', urls: [], license: '', rows, mapping: V2_MAPPING }, cfg.leaderboards.livebench.aliases, { fillPrice: false, thresholds: cfg.selection.tierThresholds })
    expect(report.applied).toEqual([])
    expect(report.warnings.length).toBe(profiles.length)
  })

  it('pi-ai catalog (rc.1): the thinking mechanism docs/tiers-gemini.md describes', () => {
    // Asserts the catalog directly, not any example file. Model ids here are catalog entries used to
    // illustrate the mechanism (some are old); they are not recommendations.
    const catalog = new Map((getBuiltinModels('google' as never) as Model<Api>[]).map(m => [m.id, m]))
    // thinkingLevel models: effort is effective.
    const flashLatest = catalog.get('gemini-flash-latest')!
    expect(usesGoogleThinkingLevel(flashLatest)).toBe(true)
    expect(getSupportedThinkingLevels(flashLatest)).toEqual(['minimal', 'low', 'medium', 'high'])
    // gemini-pro-latest: offers low/medium/high but does not use thinkingLevel and sends thinkingBudget -1 for all of them.
    const proLatest = catalog.get('gemini-pro-latest')!
    expect(getSupportedThinkingLevels(proLatest)).toEqual(['low', 'medium', 'high'])
    expect(usesGoogleThinkingLevel(proLatest)).toBe(false)
    expect(['low', 'medium', 'high'].map(l => getGoogleBudget(proLatest, l as never, undefined))).toEqual([-1, -1, -1])
    // thinkingBudget models: built-in budgets per level (xhigh falls back to high).
    const budgets = (id: string) => ['minimal', 'low', 'medium', 'high', 'xhigh'].map(l => getGoogleBudget(catalog.get(id)!, l as never, undefined))
    expect(budgets('gemini-2.5-pro')).toEqual([128, 2048, 8192, 32768, 32768])
    expect(budgets('gemini-2.5-flash')).toEqual([128, 2048, 8192, 24576, 24576])
    expect(budgets('gemini-2.5-flash-lite')).toEqual([512, 2048, 8192, 24576, 24576])
  })

  it('three-tier inline fixture + mixed: effort defaults, mapping and price-derived factors', () => {
    // Inline fixture with neutral routes (not a usable config): strong / standard / cheap.
    const g = (Config as unknown as (v: unknown) => ConfigT)({
      profiles: [
        { id: 'pro', route: { provider: 'example', model: 'strong-model' }, tier: 'strong', speed: 'slow', price: { input: 2, output: 12 }, efforts: ['low', 'medium', 'high'], strengths: { reasoning: 5, coding: 4, longContext: 5, vision: 5 } },
        { id: 'flash', route: { provider: 'example', model: 'standard-model' }, tier: 'standard', speed: 'fast', price: { input: 1.5, output: 9 }, efforts: ['minimal', 'low', 'medium', 'high'], strengths: { reasoning: 4, coding: 4, longContext: 5, vision: 4 } },
        { id: 'flash-lite', route: { provider: 'example', model: 'cheap-model' }, tier: 'cheap', speed: 'fast', price: { input: 0.25, output: 1.5 }, efforts: ['minimal', 'low', 'medium', 'high'], strengths: { coding: 3, longContext: 4 } },
      ],
      effort: { byTask: { vision: { medium: 'low' } }, highConcurrency: 2, ceilingByDepth: { 2: 'medium' } },
    })
    const ep = effectivePolicy(g)
    const { profiles } = normalizeProfiles(g.profiles, g.selection)
    deriveEffortCosts(profiles, ep)
    const { taskTypes } = effectiveTaskTypes(g)
    const run = (taskType: string, difficulty: 'low' | 'medium' | 'high', reason: string, effort?: string) => select({ taskType, difficulty, reason, ...effort ? { effort } : {} }, {
      profiles, taskTypes, tiers: g.tiers, policy: g.selection, healthy: () => true, tierLoad: () => 0, profileLoad: () => 0, treeFree: 8,
      effort: { policy: ep, highLoad: 0 },
    })
    // Tier routing: cheap / standard / strong, and a short reason keeps design off the strong tier.
    expect(route(g, 'search', 'medium').d).toMatchObject({ kind: 'start', profile: { id: 'flash-lite' } })
    expect(route(g, 'code-edit', 'medium').d).toMatchObject({ kind: 'start', profile: { id: 'flash' } })
    expect(route(g, 'code-edit', 'high').d).toMatchObject({ kind: 'start', profile: { id: 'pro' } })
    expect(route(g, 'design', 'medium', '短').d).toMatchObject({ kind: 'start', profile: { id: 'flash' } })
    expect(run('search', 'medium', 'x')).toMatchObject({ profile: { id: 'flash-lite' }, effort: { id: 'low' } })
    expect(run('vision', 'medium', 'x')).toMatchObject({ profile: { id: 'flash' }, effort: { id: 'low' } }) // byTask override
    expect(run('debug-hard', 'medium', '跨模块根因定位，需要长链推理，便宜档和低强度都做不好')).toMatchObject({ profile: { id: 'pro' }, effort: { id: 'high', high: true } })
    expect(run('search', 'medium', 'x', 'max')).toMatchObject({ profile: { id: 'flash-lite' }, effort: { id: 'high', requested: 'max' } })
    // Factors derived from the price: thinking is billed as output.
    const pro = profiles.find(p => p.id === 'pro')!
    expect(pro.provenance.effortCost).toBe('derived')
    expect(pro.effortCost!.medium).toBe(1)
    expect(pro.effortCost!.high).toBeGreaterThan(2)

    const m = load('mixed.patch.yml')
    const mp = normalizeProfiles(m.profiles, m.selection).profiles
    const d = select({ taskType: 'search', difficulty: 'medium', reason: 'x', effort: 'medium' }, {
      profiles: mp, taskTypes: effectiveTaskTypes(m).taskTypes, tiers: m.tiers, policy: m.selection, healthy: () => true, tierLoad: () => 0, profileLoad: () => 0, treeFree: 8,
      effort: { policy: effectivePolicy(m), highLoad: 0 },
    })
    // search → cheap-fast (routing.preferred); its sample efforts have no medium → explicit medium maps to low (tieBreak down).
    expect(d.kind === 'start' && [d.profile.id, d.effort?.id]).toEqual(['cheap-fast', 'low'])
  })
})

describe('skadi-council example', () => {
  it('adds swarm_delegate to council delegateTools (keeping the defaults) and leaves concurrency to dsh-swarm', () => {
    const doc = parse(readFileSync(join(import.meta.dirname, '..', 'examples', 'skadi-council.patch.yml'), 'utf8')) as Array<{ id: string; config: { council: { delegateTools: string[]; maxConcurrent: number } } }>
    expect(doc[0]!.id).toBe('skadi')
    const council = doc[0]!.config.council
    const defaults = (Config as unknown as (v: unknown) => ConfigT)({})
    expect(council.delegateTools).toEqual(expect.arrayContaining(['subagent', 'subagent_fork', 'fork', defaults.toolName]))
    const tierSum = defaults.tiers.cheap.maxConcurrent + defaults.tiers.standard.maxConcurrent + defaults.tiers.strong.maxConcurrent
    expect(council.maxConcurrent).toBeGreaterThan(tierSum)
  })
})
