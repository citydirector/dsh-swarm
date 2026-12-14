/**
 * Capability profiles: normalization, tier derivation, catalog autofill and
 * warnings. Pure functions except `autofillFromCatalog`, which takes the LLM
 * service through a narrow structural interface.
 */
import type { Price, Profile, ProfileInput, Provenance, Route, SelectionPolicy, Tier } from './types.ts'
import type { EffortPolicy } from './effort.ts'
import { EFFORT_LEVELS, factorsFromPrice } from './effort.ts'
import type { PriceSchedule } from './pricing.ts'
import { scheduleFromInput } from './pricing.ts'

const DEFAULT_COST: Record<Tier, number> = { cheap: 1, standard: 3, strong: 10 }

export const routeKey = (route: Pick<Route, 'provider' | 'model'>): string => `${route.provider}/${route.model}`

import { costFromPrice, tierFromCost, tierFromPrice } from './price-tier.ts'
export { blendedPrice, costFromPrice, tierFromCost, tierFromPrice } from './price-tier.ts'

export interface NormalizeResult {
  profiles: Profile[]
  warnings: string[]
}

/** Apply defaults and derive tier/cost. Never invents strengths: missing keys stay missing and score as neutral. */
/**
 * `deferCoverage`: leave the "no strengths" and "no profile in tier X" warnings to
 * `coverageWarnings`, for callers that fill strengths and tiers afterwards.
 */
export function normalizeProfiles(inputs: readonly ProfileInput[], policy: SelectionPolicy, opts: { deferCoverage?: boolean } = {}): NormalizeResult {
  const warnings: string[] = []
  const seen = new Set<string>()
  const profiles: Profile[] = []
  for (const input of inputs) {
    if (input.enabled === false) continue
    if (seen.has(input.id)) { warnings.push(`档案 id 重复：${input.id}，只保留第一条。`); continue }
    seen.add(input.id)
    const provenance: Record<string, Provenance> = {}
    let schedule: PriceSchedule | undefined
    if (input.price) {
      try { schedule = scheduleFromInput(input.price) } catch (error) {
        warnings.push(`档案 ${input.id} 的 price.periods 无效（${(error as Error).message}），按固定价 ${input.price.input}/${input.price.output} 处理。`)
        schedule = scheduleFromInput({ input: input.price.input, output: input.price.output })
      }
      provenance.price = 'user'
    }
    const base = input.price ? { input: input.price.input, output: input.price.output } : undefined
    let tier: Tier
    if (input.tier) { tier = input.tier; provenance.tier = 'user' }
    else if (base) { tier = tierFromPrice(base, policy.tierThresholds); provenance.tier = 'user' }
    else if (input.cost !== undefined) { tier = tierFromCost(input.cost); provenance.tier = 'user' }
    else {
      tier = 'standard'; provenance.tier = 'default'
      // Whitelist-generated profiles are reported once by the caller; a price source may still set their tier.
      if (input.origin !== 'host-whitelist') warnings.push(`档案 ${input.id} 没有 tier、price、cost，暂按 standard 处理。请补上其中一项，或启用价格源 / LiveBench 按价格定档。`)
    }
    let cost: number
    if (input.cost !== undefined) { cost = input.cost; provenance.cost = 'user' }
    else if (base) { cost = costFromPrice(base); provenance.cost = 'user' }
    else { cost = DEFAULT_COST[tier]; provenance.cost = 'default' }
    const strengths: Record<string, number> = {}
    for (const [key, value] of Object.entries(input.strengths ?? {})) {
      strengths[key] = value
      provenance[`strengths.${key}`] = 'user'
    }
    if (Object.keys(strengths).length === 0 && !opts.deferCoverage) {
      warnings.push(`档案 ${input.id} 没有填擅长度（strengths），按中性值 ${policy.defaultStrength} 计分。`)
    }
    if (input.contextWindow !== undefined) provenance.contextWindow = 'user'
    if (input.efforts?.length) provenance.efforts = 'user'
    if (input.defaultEffort) provenance.defaultEffort = 'user'
    if (input.effortCost && Object.keys(input.effortCost).length) provenance.effortCost = 'user'
    const pinned = input.route.reasoningEffort
    if (pinned && input.efforts?.length && !input.efforts.includes(pinned)) {
      warnings.push(`档案 ${input.id} 的 route.reasoningEffort=${pinned} 不在 efforts 列表里。`)
    }
    profiles.push({
      id: input.id,
      route: { ...input.route },
      label: input.label ?? input.id,
      tier,
      cost,
      ...base ? { price: base } : {},
      ...schedule ? { schedule, priceDriven: { tier: !input.tier, cost: input.cost === undefined } } : {},
      speed: input.speed ?? 'medium',
      ...input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {},
      strengths,
      weaknesses: [...input.weaknesses ?? []],
      ...input.notes !== undefined ? { notes: input.notes } : {},
      ...input.maxConcurrent !== undefined ? { maxConcurrent: input.maxConcurrent } : {},
      ...input.efforts?.length ? { efforts: [...input.efforts] } : pinned ? { efforts: [pinned] } : {},
      ...input.defaultEffort ? { defaultEffort: input.defaultEffort } : {},
      ...pinned ? { pinnedEffort: pinned } : {},
      ...input.effortCost && Object.keys(input.effortCost).length ? { effortCost: { ...input.effortCost } } : {},
      provenance,
    })
  }
  if (!opts.deferCoverage) warnings.push(...coverageWarnings(profiles, policy, { strengths: false }))
  return { profiles, warnings }
}

/** Profiles still without any strength, and tiers without a profile (time-of-use tiers count in every period). */
export function coverageWarnings(profiles: readonly Profile[], policy: Pick<SelectionPolicy, 'defaultStrength'>, opts: { strengths?: boolean; prices?: boolean } = {}): string[] {
  const warnings: string[] = []
  if (opts.strengths !== false) {
    for (const p of profiles) if (Object.keys(p.strengths).length === 0) warnings.push(`档案 ${p.id} 没有填擅长度（strengths），按中性值 ${policy.defaultStrength} 计分。`)
  }
  if (opts.prices) warnings.push(...noPriceWarnings(profiles))
  for (const tier of ['cheap', 'standard', 'strong'] as const) {
    if (profiles.length > 0 && !profiles.some(p => p.tier === tier || p.priceRange?.tiers.includes(tier))) warnings.push(`没有 ${tier} 档的档案；派到这一档的任务会改派到相邻档。`)
  }
  return warnings
}

/**
 * Neutral profiles from the Host whitelist when the user wrote none. The tier
 * is left unset (provenance `default`, standard for now) so that a price
 * source or LiveBench price can set it.
 */
export function profilesFromRoutes(routes: readonly Route[]): ProfileInput[] {
  return routes.map(route => ({
    id: route.model.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').slice(0, 40) || 'model',
    route: { provider: route.provider, model: route.model },
    origin: 'host-whitelist' as const,
  }))
}

/** The part of the DSH LLM service autofill reads. */
export interface CatalogReader {
  resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<{
    name: string
    context?: { contextWindow: number }
    inputModalities?: readonly string[]
    /** `LlmResolvedModelInfo.reasoning` (dsh-llm types.ts): efforts least→greatest, optional default. */
    reasoning?: { efforts: readonly { id: string; name?: string }[]; defaultEffort?: string }
  }>
}

/**
 * Fill context window and vision from the DSH model catalog. The catalog has
 * no prices (llm-pi-ai zeroes pi-ai cost metadata), so price is left to the
 * user or to a leaderboard adapter. User values are never overwritten.
 */
/** `priceWarning: false` leaves the "no price" warning to `coverageWarnings` (callers that price profiles afterwards). */
export async function autofillFromCatalog(profiles: Profile[], llm: CatalogReader | undefined, signal?: AbortSignal, opts: { priceWarning?: boolean } = {}): Promise<string[]> {
  const warnings: string[] = []
  if (!llm) return ['没有 llm 服务，跳过模型目录补全。']
  await Promise.all(profiles.map(async (profile) => {
    try {
      const info = await llm.resolveModelInfo(profile.route.provider, profile.route.model, signal)
      if (profile.provenance.contextWindow !== 'user' && info.context?.contextWindow) {
        profile.contextWindow = info.context.contextWindow
        profile.provenance.contextWindow = 'catalog'
      }
      if (info.inputModalities !== undefined && profile.provenance['strengths.vision'] !== 'user') {
        if (!info.inputModalities.includes('image')) {
          profile.strengths.vision = 0
          profile.provenance['strengths.vision'] = 'catalog'
        }
      }
      if (profile.provenance.efforts !== 'user' && !profile.pinnedEffort) {
        if (info.reasoning?.efforts?.length) {
          profile.efforts = info.reasoning.efforts.map(e => e.id)
          profile.provenance.efforts = 'catalog'
        } else if (info.reasoning === undefined && 'name' in info) {
          // The adapter advertises no selectable effort: passing one would fail UNSUPPORTED_REASONING_EFFORT.
          profile.efforts = []
          profile.provenance.efforts = 'catalog'
        }
      }
      if (profile.provenance.efforts === 'user' && profile.efforts) {
        const known = new Set((info.reasoning?.efforts ?? []).map(e => e.id))
        const bad = profile.efforts.filter(id => !known.has(id))
        if (bad.length) warnings.push(`档案 ${profile.id} 的 efforts 里有模型目录不支持的值：${bad.join('/')}（目录：${[...known].join('/') || '不支持选择强度'}）。派发时传这些值会被 DSH 拒绝（UNSUPPORTED_REASONING_EFFORT）。`)
      }
      if (profile.provenance.defaultEffort !== 'user' && info.reasoning?.defaultEffort) {
        profile.defaultEffort = info.reasoning.defaultEffort
        profile.provenance.defaultEffort = 'catalog'
      }
      if (profile.label === profile.id && info.name) profile.label = `${profile.id} (${info.name})`
    } catch (error) {
      warnings.push(`档案 ${profile.id}（${routeKey(profile.route)}）在模型目录里解析失败：${(error as Error).message}`)
    }
  }))
  if (opts.priceWarning !== false) warnings.push(...noPriceWarnings(profiles))
  return warnings
}

function noPriceWarnings(profiles: readonly Profile[]): string[] {
  return profiles.filter(p => !p.price && p.provenance.cost === 'default')
    .map(p => `档案 ${p.id} 没有价格；DSH 模型目录不提供价格，相对成本按 ${p.tier} 档默认值 ${p.cost}。可以手写 price，或启用 prices.litellm / LiveBench。`)
}

/**
 * Per-profile effort cost factors. User `effortCost` keys win; with a price and
 * `deriveFromPrice`, the remaining keys are derived from the price (thinking is
 * billed as output); the global table covers whatever is left at lookup time.
 */
export function deriveEffortCosts(profiles: Profile[], policy: Pick<EffortPolicy, 'deriveFromPrice' | 'thinkingRatio'>): void {
  for (const p of profiles) {
    if (!policy.deriveFromPrice || !p.price) continue
    const ids = [...new Set([...EFFORT_LEVELS, ...p.efforts ?? []])]
    const derived = factorsFromPrice(p.price, policy.thinkingRatio, ids)
    const user = p.provenance.effortCost === 'user' ? p.effortCost ?? {} : {}
    p.effortCost = { ...derived, ...user }
    if (p.provenance.effortCost !== 'user') p.provenance.effortCost = 'derived'
  }
}
