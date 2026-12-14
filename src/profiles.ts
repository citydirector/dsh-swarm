/**
 * Capability profiles: normalization, tier derivation, catalog autofill and
 * warnings. Pure functions except `autofillFromCatalog`, which takes the LLM
 * service through a narrow structural interface.
 */
import type { Price, Profile, ProfileInput, Provenance, Route, SelectionPolicy, Tier } from './types.ts'
import type { EffortPolicy } from './effort.ts'
import { EFFORT_LEVELS, factorsFromPrice } from './effort.ts'

const DEFAULT_COST: Record<Tier, number> = { cheap: 1, standard: 3, strong: 10 }

export const routeKey = (route: Pick<Route, 'provider' | 'model'>): string => `${route.provider}/${route.model}`

/** Blended price, 3 input tokens per output token (typical for agent work: long prompts, short answers). */
export const blendedPrice = (price: Price): number => (price.input * 3 + price.output) / 4

export function tierFromPrice(price: Price, thresholds: SelectionPolicy['tierThresholds']): Tier {
  const blended = blendedPrice(price)
  if (blended >= thresholds.strong) return 'strong'
  if (blended >= thresholds.standard) return 'standard'
  return 'cheap'
}

export function tierFromCost(cost: number): Tier {
  if (cost >= 6) return 'strong'
  if (cost >= 2) return 'standard'
  return 'cheap'
}

export interface NormalizeResult {
  profiles: Profile[]
  warnings: string[]
}

/** Apply defaults and derive tier/cost. Never invents strengths: missing keys stay missing and score as neutral. */
export function normalizeProfiles(inputs: readonly ProfileInput[], policy: SelectionPolicy): NormalizeResult {
  const warnings: string[] = []
  const seen = new Set<string>()
  const profiles: Profile[] = []
  for (const input of inputs) {
    if (input.enabled === false) continue
    if (seen.has(input.id)) { warnings.push(`档案 id 重复：${input.id}，只保留第一条。`); continue }
    seen.add(input.id)
    const provenance: Record<string, Provenance> = {}
    let tier: Tier
    if (input.tier) { tier = input.tier; provenance.tier = 'user' }
    else if (input.price) { tier = tierFromPrice(input.price, policy.tierThresholds); provenance.tier = 'user' }
    else if (input.cost !== undefined) { tier = tierFromCost(input.cost); provenance.tier = 'user' }
    else {
      tier = 'standard'; provenance.tier = 'default'
      warnings.push(`档案 ${input.id} 没有 tier、price、cost，暂按 standard 处理。请补上其中一项。`)
    }
    let cost: number
    if (input.cost !== undefined) { cost = input.cost; provenance.cost = 'user' }
    else if (input.price) { cost = Math.max(0.1, Math.round(blendedPrice(input.price) * 10) / 10); provenance.cost = 'user' }
    else { cost = DEFAULT_COST[tier]; provenance.cost = 'default' }
    const strengths: Record<string, number> = {}
    for (const [key, value] of Object.entries(input.strengths ?? {})) {
      strengths[key] = value
      provenance[`strengths.${key}`] = 'user'
    }
    if (Object.keys(strengths).length === 0) {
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
      ...input.price ? { price: { ...input.price } } : {},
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
  for (const tier of ['cheap', 'standard', 'strong'] as const) {
    if (profiles.length > 0 && !profiles.some(p => p.tier === tier)) warnings.push(`没有 ${tier} 档的档案；派到这一档的任务会改派到相邻档。`)
  }
  return { profiles, warnings }
}

/** Neutral profiles from the Host whitelist when the user wrote none. Tier is unknown, so all are standard. */
export function profilesFromRoutes(routes: readonly Route[]): ProfileInput[] {
  return routes.map(route => ({
    id: route.model.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').slice(0, 40) || 'model',
    route: { provider: route.provider, model: route.model },
    tier: 'standard',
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
export async function autofillFromCatalog(profiles: Profile[], llm: CatalogReader | undefined, signal?: AbortSignal): Promise<string[]> {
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
  for (const profile of profiles) {
    if (!profile.price && profile.provenance.cost === 'default') {
      warnings.push(`档案 ${profile.id} 没有价格；DSH 模型目录不提供价格，相对成本按 ${profile.tier} 档默认值 ${profile.cost}。`)
    }
  }
  return warnings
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
