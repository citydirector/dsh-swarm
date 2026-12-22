/**
 * `/swarm-scores` output. The Host renders command text as Markdown, where lines joined by a single newline
 * collapse into one paragraph; every line here is therefore a heading, a list item or blank. One block per
 * profile, the strengths grouped by the source they came from, then the notes that need attention and the
 * plain load record apart.
 */
import { SOURCE_LABELS, fieldSource } from './profile-fields.ts'
import type { FieldOrigin } from './profile-fields.ts'
import { userWrittenCost } from './profiles.ts'
import type { Profile } from './types.ts'
import { tr } from './i18n.ts'
import type { Lang } from './i18n.ts'

export interface ScoresInput {
  profiles: readonly Profile[]
  /** The same profiles with the cache hit ratio folded in, as routing uses them; absent outside a session. */
  folded?: readonly Profile[]
  /** Per profile, the external row each field came from (Swarm.boardOrigins). */
  origins: Readonly<Record<string, Record<string, FieldOrigin>>>
  warnings: readonly string[]
  /**
   * The warnings that ask for a look (a failed or skipped source, a missing cache or version, an ignored entry),
   * as marked where they are produced (Swarm.attention). Absent = none is marked.
   */
  attention?: ReadonlySet<string>
  /** Output language (config.language); defaults to zh. */
  language?: Lang
}

const num = (n: number): string => String(Math.round(n * 1000) / 1000)
const pair = (x: { input: number; output: number }, lang: Lang): string => tr(lang)(`输入 ${num(x.input)} / 输出 ${num(x.output)}`, `input ${num(x.input)} / output ${num(x.output)}`)

/** Page name of where a field came from, plus the matched external row when there is one. */
function sourceOf(p: Profile, key: string, origin: FieldOrigin | undefined, lang: Lang): string {
  const provenance = p.provenance[key]
  // A tier or cost computed from a hand-written price is recorded as `user` but is not written: it is derived.
  const written = key === 'cost' ? userWrittenCost(p) : key === 'tier' ? provenance === 'user' && p.priceDriven?.tier !== true : provenance === 'user'
  const id = fieldSource({ written, provenance, origin: origin?.source })
  const label = SOURCE_LABELS[id][lang === 'en' ? 1 : 0]
  return origin?.model && id !== 'user' && id !== 'derived' ? `${label}${tr(lang)('：', ': ')}${origin.model}` : label
}

function profileBlock(p: Profile, folded: Profile | undefined, origins: Record<string, FieldOrigin>, lang: Lang): string[] {
  const t = tr(lang)
  const lines = [`### ${p.id}`, '']
  const priceSource = sourceOf(p, 'price', origins.price, lang)
  // Tier and cost can come from different places (a hand-written tier with a priced cost, or the reverse): name both.
  const tierSource = sourceOf(p, 'tier', origins.price, lang)
  const costSource = sourceOf(p, 'cost', origins.price, lang)
  const tierNote = tierSource === costSource ? '' : t(`（${tierSource}）`, ` (${tierSource})`)
  lines.push(t(`- 档位与成本：${p.tier}${tierNote} · 相对成本 ${num(p.cost)}（${costSource}）`, `- Tier and cost: ${p.tier}${tierNote} · relative cost ${num(p.cost)} (${costSource})`))
  if (folded && (folded.tier !== p.tier || folded.cost !== p.cost)) {
    const hit = folded.cacheHit ? t(`按缓存命中率 ${Math.round(folded.cacheHit.ratio * 1000) / 10}% 折算`, `adjusted by cache hit ratio ${Math.round(folded.cacheHit.ratio * 1000) / 10}%`) : t('按缓存命中率折算', 'adjusted by cache hit ratio')
    lines.push(t(`- 选路用：${folded.tier} · 相对成本 ${num(folded.cost)}（${hit}）`, `- Used for routing: ${folded.tier} · relative cost ${num(folded.cost)} (${hit})`))
  }
  if (p.schedule?.periods.length) {
    const now = p.priceNow
    lines.push(t(`- 价格：${p.price ? pair(p.price, lang) : '未知'} 美元/百万 token，现为${now?.label ?? p.schedule.baseLabel}（${priceSource}）`, `- Price: ${p.price ? pair(p.price, lang) : 'unknown'} USD per million tokens, now ${now?.label ?? p.schedule.baseLabel} (${priceSource})`))
    if (now?.nextChangeAt && now.nextPrice) lines.push(t(`- 下次切换：${new Date(now.nextChangeAt).toISOString().slice(0, 16).replace('T', ' ')} UTC 起${now.nextLabel ?? ''} ${pair(now.nextPrice, lang)}`, `- Next switch: from ${new Date(now.nextChangeAt).toISOString().slice(0, 16).replace('T', ' ')} UTC ${now.nextLabel ?? ''} ${pair(now.nextPrice, lang)}`))
  } else if (p.price) {
    lines.push(t(`- 价格：${pair(p.price, lang)} 美元/百万 token（${priceSource}）`, `- Price: ${pair(p.price, lang)} USD per million tokens (${priceSource})`))
  } else {
    lines.push(t('- 价格：未知', '- Price: unknown'))
  }
  lines.push(t(`- 上下文：${p.contextWindow ?? '未知'}`, `- Context: ${p.contextWindow ?? 'unknown'}`))
  const groups = new Map<string, string[]>()
  for (const [k, v] of Object.entries(p.strengths)) {
    const source = sourceOf(p, `strengths.${k}`, origins[`strengths.${k}`], lang)
    const label = source.split(t('：', ': '))[0]!
    groups.set(label, [...groups.get(label) ?? [], `${k} ${num(v)}`])
  }
  if (groups.size === 0) lines.push(t('- 能力分：无', '- Capability scores: none'))
  else {
    lines.push(t('- 能力分：', '- Capability scores:'))
    for (const [label, items] of groups) lines.push(`  - ${label}${t('：', ': ')}${items.join(' · ')}`)
  }
  return lines
}

export function formatScores(input: ScoresInput): string {
  const lang = input.language ?? 'zh'
  const t = tr(lang)
  const lines = [t(`## 模型档案（${input.profiles.length} 个）`, `## Model profiles (${input.profiles.length})`), '']
  if (input.profiles.length === 0) lines.push(t('- 没有模型档案。', '- No model profiles.'), '')
  for (const p of input.profiles) {
    lines.push(...profileBlock(p, input.folded?.find(f => f.id === p.id), input.origins[p.id] ?? {}, lang), '')
  }
  const notes = [...new Set(input.warnings.map(w => w.trim()).filter(Boolean))]
  const marked = new Set([...input.attention ?? []].map(w => w.trim()))
  const attention = notes.filter(w => marked.has(w))
  const record = notes.filter(w => !marked.has(w))
  if (attention.length) lines.push(t(`## 需要注意（${attention.length} 条）`, `## Needs attention (${attention.length})`), '', ...attention.map(w => `- ${w}`), '')
  if (record.length) lines.push(t(`## 加载记录（${record.length} 条）`, `## Load record (${record.length})`), '', ...record.map(w => `- ${w}`), '')
  return lines.join('\n').trimEnd()
}
