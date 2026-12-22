/**
 * Which model a freely chosen name stands for. Gateways rename models (`group/opus-5.5`,
 * `reseller/deepseek-v4.1-flash-1214`, a display name with a suffix), while price tables and boards list the maker's
 * names. models.dev gives the entries of all providers a shared `canonical_model_id`; that id leads to the maker's own
 * API entry, and so to the maker's price instead of one of many reseller prices, and it names the dated release.
 *
 * A name that is not known, or that several models share, stays unidentified: nothing is priced on a guess.
 */
import type { Price } from './types.ts'
import type { BoardRow, BoardSnapshot, LeaderboardAdapter } from './leaderboard/types.ts'
import type { ServedVersion } from './leaderboard/calibrate.ts'
import { baseKey, versionBase } from './leaderboard/calibrate.ts'
import { textFetcher } from './fetch-text.ts'
import { MODELS_DEV_URL } from './versions.ts'

const plain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Comparison key: no provider prefix, no note after `·`, `|` or a bracket, one separator. */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[·|(（[].*$/s, '').trim().replace(/^.*\//s, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/** The maker's list price, USD per million tokens. A zero price is a plan or a missing price, not a list price. */
function listPrice(cost: unknown): Price | undefined {
  if (!plain(cost)) return undefined
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
  if (!num(cost.input) || !num(cost.output) || cost.input + cost.output === 0) return undefined
  return { input: cost.input, output: cost.output, ...num(cost.cache_read) ? { cacheRead: cost.cache_read } : {}, ...num(cost.cache_write) ? { cacheWrite: cost.cache_write } : {} }
}

interface Offer { key: string; modelId: string; canonical: string; date: string; price?: Price }

/** How much an entry says about a name: the canonical id itself, the maker's own entry, any other provider's. */
const WEIGHT = { canonical: 1000, maker: 100, other: 1 }

/**
 * One row per canonical model: `model` = canonical id, `names` = the name keys that mean it, `source` = the maker's API
 * entry (`deepseek/deepseek-flash`), `price` = its list price, `date` = the release date.
 */
export function rowsFromModelsDev(json: unknown): BoardRow[] {
  if (!plain(json)) throw new Error('models.dev: not an object')
  const votes = new Map<string, Map<string, number>>()
  const vote = (name: unknown, canonical: string, weight: number): void => {
    const key = typeof name === 'string' ? nameKey(name) : ''
    if (!key) return
    const by = votes.get(key) ?? new Map<string, number>()
    by.set(canonical, (by.get(canonical) ?? 0) + weight)
    votes.set(key, by)
  }
  const canonicals = new Set<string>()
  const offers = new Map<string, Offer[]>()
  for (const [provider, entry] of Object.entries(json)) {
    const models = plain(entry) ? entry.models : undefined
    if (!plain(models)) continue
    for (const [modelId, m] of Object.entries(models)) {
      if (!plain(m) || typeof m.canonical_model_id !== 'string' || !m.canonical_model_id.includes('/')) continue
      const canonical = m.canonical_model_id
      const maker = canonical.split('/')[0] === provider
      canonicals.add(canonical)
      vote(modelId, canonical, maker ? WEIGHT.maker : WEIGHT.other)
      vote(m.name, canonical, maker ? WEIGHT.maker : WEIGHT.other)
      if (!maker) continue
      const price = listPrice(m.cost)
      offers.set(provider, [...offers.get(provider) ?? [], { key: `${provider}/${modelId}`, modelId, canonical, date: typeof m.release_date === 'string' ? m.release_date : '', ...price ? { price } : {} }])
    }
  }
  if (canonicals.size === 0) throw new Error('models.dev: no entry has a canonical_model_id')
  for (const c of canonicals) vote(c, c, WEIGHT.canonical)
  const names = new Map<string, string[]>()
  for (const [key, by] of votes) {
    const [first, second] = [...by].sort((a, b) => b[1] - a[1])
    // Several models under one name: only the maker or the canonical id settles it, not a majority of resellers.
    if (!first || (second && (first[1] < WEIGHT.maker || first[1] === second[1]))) continue
    // Resellers also use plain words (`fast`, `auto`); without a version digit only the maker's word counts.
    if (first[1] < WEIGHT.maker && !/\d/.test(key)) continue
    names.set(first[0], [...names.get(first[0]) ?? [], key])
  }
  return [...canonicals].map((model) => {
    const own = (offers.get(model.split('/')[0]!) ?? []).filter(o => o.price)
    const best = (list: Offer[]): Offer | undefined => [...list].sort((a, b) => b.date.localeCompare(a.date) || a.modelId.length - b.modelId.length)[0]
    // The maker may sell a release only under a moving API name, or an older release only as the current one of its base.
    const offer = own.find(o => nameKey(o.modelId) === nameKey(model))
      ?? best(own.filter(o => o.canonical === model))
      ?? best(own.filter(o => baseKey(o.canonical) === baseKey(model)))
    const date = (offers.get(model.split('/')[0]!) ?? []).find(o => o.canonical === model)?.date
    return { model, scores: {}, names: names.get(model) ?? [], ...offer ? { source: offer.key, price: offer.price! } : {}, ...date ? { date } : {} }
  })
}

export const modelsDevAdapter: LeaderboardAdapter = {
  id: 'modelsdev',
  title: 'models.dev',
  homepage: 'https://models.dev',
  license: 'MIT — anomalyco/models.dev',
  implemented: true,
  async fetchSnapshot(ctx) {
    const rows = rowsFromModelsDev(JSON.parse(await textFetcher(ctx)(MODELS_DEV_URL)))
    const fetchedAt = new Date().toISOString()
    return { source: 'modelsdev', release: fetchedAt.slice(0, 10), fetchedAt, urls: [MODELS_DEV_URL], license: this.license, rows, mapping: {} } satisfies BoardSnapshot
  },
}

/**
 * Look names up in the rows of `rowsFromModelsDev`, most telling name first. A name that is not listed may still be a
 * canonical name without its leading brand (`opus-5.5` → `claude-opus-5-5`). Anything missing at the end is refused:
 * `-mini`, `-pro` or a date there is another model.
 */
export function identifier(rows: readonly BoardRow[]): (names: readonly (string | undefined)[]) => BoardRow | undefined {
  const byName = new Map(rows.flatMap(r => (r.names ?? []).map(n => [n, r] as const)))
  const tails = rows.map(r => ({ row: r, key: nameKey(r.model) }))
  return (names) => {
    const keys = names.map(n => nameKey(n ?? '')).filter(Boolean)
    for (const key of keys) { const row = byName.get(key); if (row) return row }
    for (const key of keys) {
      if (!/^[a-z].*-.*\d/.test(key)) continue
      const hits = tails.filter(t => t.key.endsWith(`-${key}`))
      if (hits.length === 1) return hits[0]!.row
    }
    return undefined
  }
}

/** The dated release an identified model is, in the form version matching reads; undefined when its name carries no date. */
export function servedOf(row: BoardRow): ServedVersion | undefined {
  const { version } = versionBase(row.model)
  return version === undefined ? undefined : { base: baseKey(row.model), version, ...row.date ? { date: row.date } : {}, source: 'models.dev', inferred: false, automatic: true }
}
