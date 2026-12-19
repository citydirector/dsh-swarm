/**
 * Capability profiles: normalization, tier derivation, catalog autofill and
 * warnings. Pure functions except `autofillFromCatalog`, which takes the LLM
 * service through a narrow structural interface.
 */
import type { Price, Profile, ProfileInput, Provenance, Route, SelectionPolicy, Tier } from './types.ts'
import type { EffortPolicy } from './effort.ts'
import { EFFORT_LEVELS, factorsFromPrice } from './effort.ts'
import type { PriceSchedule } from './pricing.ts'
import { priceOf, scheduleFromInput } from './pricing.ts'
import type { Lang } from './i18n.ts'
import { tr } from './i18n.ts'
import type { RouteNotice } from './profile-fields.ts'

const DEFAULT_COST: Record<Tier, number> = { cheap: 1, standard: 3, strong: 10 }

export const routeKey = (route: Pick<Route, 'provider' | 'model'>): string => `${route.provider}/${route.model}`

import { clampHit, costFromPrice, tierFromCost, tierFromPrice } from './price-tier.ts'
export { blendedPrice, clampHit, costFromPrice, effectiveInput, tierFromCost, tierFromPrice } from './price-tier.ts'

export interface NormalizeResult {
  profiles: Profile[]
  warnings: string[]
}

/** Apply defaults and derive tier/cost. Never invents strengths: missing keys stay missing and score as neutral. */
/**
* `deferCoverage`: leave the "no strengths" and "no profile in tier X" warnings to
 * `coverageWarnings`, and the "no tier" warning to `defaultTierWarnings`, for callers
 * that fill strengths and tiers afterwards.
*/
export function normalizeProfiles(inputs: readonly ProfileInput[], policy: SelectionPolicy, opts: { deferCoverage?: boolean; language?: Lang } = {}): NormalizeResult {
  const L = tr(opts.language ?? 'zh')
  const warnings: string[] = []
  const seen = new Set<string>()
  const profiles: Profile[] = []
  for (const input of inputs) {
    if (input.enabled === false) continue
    if (seen.has(input.id)) { warnings.push(L(`档案 id 重复：${input.id}，只保留第一条。`, `Duplicate profile id: ${input.id}; only the first is kept.`)); continue }
    seen.add(input.id)
    const provenance: Record<string, Provenance> = {}
    let schedule: PriceSchedule | undefined
    if (input.price) {
      try { schedule = scheduleFromInput(input.price) } catch (error) {
        warnings.push(L(`档案 ${input.id} 的 price.periods 无效（${(error as Error).message}），按固定价 ${input.price.input}/${input.price.output} 处理。`, `Profile ${input.id}: price.periods is invalid (${(error as Error).message}); treated as the flat price ${input.price.input}/${input.price.output}.`))
        schedule = scheduleFromInput(priceOf(input.price))
      }
      provenance.price = 'user'
    }
    const base = input.price ? priceOf(input.price) : undefined
    let tier: Tier
    if (input.tier) { tier = input.tier; provenance.tier = 'user' }
    else if (base) { tier = tierFromPrice(base, policy.tierThresholds); provenance.tier = 'user' }
    else if (input.cost !== undefined) { tier = tierFromCost(input.cost); provenance.tier = 'user' }
    else {
      tier = 'standard'; provenance.tier = 'default'
      // Whitelist-generated profiles are reported once by the caller; a price source may still set their tier.
      if (input.origin !== 'host-whitelist' && !opts.deferCoverage) warnings.push(...defaultTierWarnings([{ id: input.id, provenance }], new Set(), opts.language))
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
      warnings.push(L(`档案 ${input.id} 没有填擅长度（strengths），按中性值 ${policy.defaultStrength} 计分。`, `Profile ${input.id} has no strengths filled in; scored with the neutral value ${policy.defaultStrength}.`))
    }
    if (input.contextWindow !== undefined) provenance.contextWindow = 'user'
    if (input.efforts?.length) provenance.efforts = 'user'
    if (input.defaultEffort) provenance.defaultEffort = 'user'
    if (input.effortCost && Object.keys(input.effortCost).length) provenance.effortCost = 'user'
    if (typeof input.cacheHitRatio === 'number') provenance.cacheHitRatio = 'user'
    const pinned = input.route.reasoningEffort
    if (pinned && input.efforts?.length && !input.efforts.includes(pinned)) {
      warnings.push(L(`档案 ${input.id} 的 route.reasoningEffort=${pinned} 不在 efforts 列表里。`, `Profile ${input.id}: route.reasoningEffort=${pinned} is not in the efforts list.`))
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
      ...typeof input.cacheHitRatio === 'number' ? { cacheHitRatio: input.cacheHitRatio } : {},
      provenance,
    })
  }
  if (!opts.deferCoverage) warnings.push(...coverageWarnings(profiles, policy, { strengths: false, ...opts.language ? { language: opts.language } : {} }))
  return { profiles, warnings }
}

/**
 * Profiles whose tier is still the standard fallback. Run after price sources:
 * a price found online sets the tier, so checking earlier reports a gap that
 * is filled moments later. `skip` holds ids the caller reported together.
 */
export function defaultTierWarnings(profiles: readonly Pick<Profile, 'id' | 'provenance'>[], skip: ReadonlySet<string> = new Set(), language: Lang = 'zh'): string[] {
  const L = tr(language)
  return profiles.filter(p => p.provenance.tier === 'default' && !skip.has(p.id))
    .map(p => L(`档案 ${p.id} 没有 tier、price、cost，暂按 standard 处理。请补上其中一项，或启用价格源按价格定档。`, `Profile ${p.id} has no tier, price or cost; treated as standard for now. Add one of them, or enable a price source to set the tier from the price.`))
}

/** Profiles still without any strength, and tiers without a profile (time-of-use tiers count in every period). */
export function coverageWarnings(profiles: readonly Profile[], policy: Pick<SelectionPolicy, 'defaultStrength'>, opts: { strengths?: boolean; prices?: boolean; language?: Lang } = {}): string[] {
  const L = tr(opts.language ?? 'zh')
  const warnings: string[] = []
  if (opts.strengths !== false) {
    for (const p of profiles) if (Object.keys(p.strengths).length === 0) warnings.push(L(`档案 ${p.id} 没有填擅长度（strengths），按中性值 ${policy.defaultStrength} 计分。`, `Profile ${p.id} has no strengths filled in; scored with the neutral value ${policy.defaultStrength}.`))
  }
  if (opts.prices) warnings.push(...noPriceWarnings(profiles, opts.language))
  for (const tier of ['cheap', 'standard', 'strong'] as const) {
    if (profiles.length > 0 && !profiles.some(p => p.tier === tier || p.priceRange?.tiers.includes(tier))) warnings.push(L(`没有 ${tier} 档的档案；派到这一档的任务会改派到相邻档。`, `No profile in the ${tier} tier; tasks sent to that tier are rerouted to an adjacent tier.`))
  }
  return warnings
}

/**
 * Neutral profiles from the Host whitelist when the user wrote none. The tier
 * is left unset (provenance `default`, standard for now) so that a price
 * source can set it.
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

/** A profile the model catalog could not resolve; collected through `autofillFromCatalog`'s `failures` option. */
export interface CatalogFailure {
  id: string
  route: Pick<Route, 'provider' | 'model'>
  message: string
}

/**
 * The Host subagent model allowlist as one state. `off`: the setting is off (or the Host has no such service), so
 * any model may be named. `invalid`: the setting is on but the Host cannot produce a list (it throws, or the list is
 * empty); the Host then rejects every dispatch that names a model.
 */
export type AllowlistState = { kind: 'off' } | { kind: 'routes'; routes: Route[] } | { kind: 'invalid'; error: string }

/**
 * Profiles whose route is not in the Host allowlist; dispatch skips them. Needs only the allowlist, so it holds
 * on every load. Only a `routes` allowlist reports anything. The suggestion is an allowlist entry with
 * the same model under another provider.
 */
export function allowlistNotices(profiles: readonly Pick<Profile, 'id' | 'route'>[], allowlist: AllowlistState): Extract<RouteNotice, { kind: 'allowlist' }>[] {
  if (allowlist.kind !== 'routes') return []
  const allowed = allowlist.routes
  return profiles.filter(p => !allowed.some(a => a.provider === p.route.provider && a.model === p.route.model)).map((p) => {
    const same = allowed.find(a => a.model === p.route.model)
    return { kind: 'allowlist' as const, profile: p.id, route: { provider: p.route.provider, model: p.route.model }, ...same ? { suggest: { provider: same.provider, model: same.model } } : {} }
  })
}

/** Host-log text of an `allowlist` notice, with the fix. */
export function allowlistText(n: Extract<RouteNotice, { kind: 'allowlist' }>, language: Lang = 'zh'): string {
  const L = tr(language)
  const route = routeKey(n.route)
  const fix = n.suggest
    ? L(`白名单里有 ${routeKey(n.suggest)}，把这个档案的 provider 改成 ${n.suggest.provider}。`, `The allowlist has ${routeKey(n.suggest)}; change this profile's provider to ${n.suggest.provider}.`)
    : L(`把 ${route} 加进 DSH 子代理模型白名单，或删掉这个档案。`, `Add ${route} to the DSH subagent model allowlist, or remove this profile.`)
  return L(`档案 ${n.profile} 的路由 ${route} 不在 DSH 子代理模型白名单里，派发时会被跳过，任务会落到其他档案。${fix}`, `Profile ${n.profile}: route ${route} is not in the DSH subagent model allowlist, so dispatch skips it and tasks go to other profiles. ${fix}`)
}

/** What dispatch tells the caller, and the Host log, when the allowlist is `invalid`. */
export function allowlistInvalidText(error: string, language: Lang = 'zh'): string {
  return tr(language)(
    `DSH 子代理模型白名单设置已开启但无效：${error}。指定模型的子代理都会被 DSH 拒绝，dsh-swarm 不会派发。请在 DSH 的子代理设置里至少加一个允许的模型，或关闭模型选择。`,
    `The DSH subagent model allowlist setting is on but invalid: ${error}. DSH rejects every subagent that names a model, so dsh-swarm does not dispatch. In the DSH subagent settings, allow at least one model or turn model selection off.`)
}

/**
 * Fill context window and vision from the DSH model catalog. The catalog has
 * no prices (llm-pi-ai zeroes pi-ai cost metadata), so price is left to the
 * user or to a leaderboard adapter. User values are never overwritten.
 */
/**
 * `priceWarning: false` leaves the "no price" warning to `coverageWarnings` (callers that price profiles afterwards).
 * `failures` collects the profiles that could not be resolved, for callers that retry them.
 */
export async function autofillFromCatalog(profiles: Profile[], llm: CatalogReader | undefined, signal?: AbortSignal, opts: { priceWarning?: boolean; language?: Lang; attention?: Set<string>; failures?: CatalogFailure[] } = {}): Promise<string[]> {
  const L = tr(opts.language ?? 'zh')
  const warnings: string[] = []
  if (!llm) return [L('没有 llm 服务，跳过模型目录补全。', 'No llm service; skipping model catalog autofill.')]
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
        if (bad.length) warnings.push(L(`档案 ${profile.id} 的 efforts 里有模型目录不支持的值：${bad.join('/')}（目录：${[...known].join('/') || '不支持选择强度'}）。派发时传这些值会被 DSH 拒绝（UNSUPPORTED_REASONING_EFFORT）。`, `Profile ${profile.id}: efforts contains values the model catalog does not support: ${bad.join('/')} (catalog: ${[...known].join('/') || 'effort selection not supported'}). Dispatching with these values will be rejected by DSH (UNSUPPORTED_REASONING_EFFORT).`))
      }
      if (profile.provenance.defaultEffort !== 'user' && info.reasoning?.defaultEffort) {
        profile.defaultEffort = info.reasoning.defaultEffort
        profile.provenance.defaultEffort = 'catalog'
      }
      if (profile.label === profile.id && info.name) profile.label = `${profile.id} (${info.name})`
    } catch (error) {
      const failed = L(`档案 ${profile.id}（${routeKey(profile.route)}）在模型目录里解析失败：${(error as Error).message}`, `Profile ${profile.id} (${routeKey(profile.route)}) could not be resolved in the model catalog: ${(error as Error).message}`)
      opts.attention?.add(failed)
      opts.failures?.push({ id: profile.id, route: { provider: profile.route.provider, model: profile.route.model }, message: (error as Error).message })
      warnings.push(failed)
    }
  }))
  if (opts.priceWarning !== false) warnings.push(...noPriceWarnings(profiles, opts.language))
  return warnings
}

function noPriceWarnings(profiles: readonly Profile[], language: Lang = 'zh'): string[] {
  const L = tr(language)
  return profiles.filter(p => !p.price && p.provenance.cost === 'default')
    .map(p => L(`档案 ${p.id} 没有价格；DSH 模型目录不提供价格，相对成本按 ${p.tier} 档默认值 ${p.cost}。可以手写 price，或启用 prices.litellm。`, `Profile ${p.id} has no price; the DSH model catalog provides none, so the relative cost uses the ${p.tier} tier default ${p.cost}. Write a price by hand or enable prices.litellm.`))
}

/**
 * Per-profile effort cost factors. User `effortCost` keys win; with a price and
 * `deriveFromPrice`, the remaining keys are derived from the price (thinking is
 * billed as output); the global table covers whatever is left at lookup time.
 */
export function deriveEffortCosts(profiles: Profile[], policy: Pick<EffortPolicy, 'deriveFromPrice' | 'thinkingRatio'>, hit = 0): void {
  for (const p of profiles) {
    if (!policy.deriveFromPrice || !p.price) continue
    const ids = [...new Set([...EFFORT_LEVELS, ...p.efforts ?? []])]
    const derived = factorsFromPrice(p.price, policy.thinkingRatio, ids, hit)
    const user = p.provenance.effortCost === 'user' ? p.effortCost ?? {} : {}
    p.effortCost = { ...derived, ...user }
    if (p.provenance.effortCost !== 'user') p.provenance.effortCost = 'derived'
  }
}

/** Whether the profile's relative cost was written by hand (`cost:`), not derived from a price. */
export function userWrittenCost(p: Pick<Profile, 'provenance' | 'priceDriven'>): boolean {
  return p.provenance.cost === 'user' && p.priceDriven?.cost !== true
}

/**
 * A copy of the profile priced at cache hit ratio `hit`: cost and tier where they are derived from the
 * price, and price-derived effort factors. Returns the profile itself (same reference) when nothing would
 * change: hit 0, no price, no cache-read price, or a hand-written cost (written values are never folded).
 * The copy owns its provenance object, so deriving factors on it never touches the shared profile.
 */
export function withCacheHit(p: Profile, hit: { ratio: number; source: string; calls?: number }, thresholds: SelectionPolicy['tierThresholds'], policy: Pick<EffortPolicy, 'deriveFromPrice' | 'thinkingRatio'>): Profile {
  const ratio = clampHit(hit.ratio)
  if (ratio === 0 || !p.price || p.price.cacheRead === undefined || userWrittenCost(p)) return p
  const costDriven = p.priceDriven?.cost === true || p.provenance.cost === 'online'
  const tierDriven = p.priceDriven?.tier === true || p.provenance.tier === 'online'
  const copy: Profile = {
    ...p,
    provenance: { ...p.provenance },
    ...costDriven ? { cost: costFromPrice(p.price, ratio) } : {},
    ...tierDriven ? { tier: tierFromPrice(p.price, thresholds, ratio) } : {},
    ...p.effortCost ? { effortCost: { ...p.effortCost } } : {},
    cacheHit: { ...hit, ratio },
  }
  deriveEffortCosts([copy], policy, ratio)
  return copy
}
