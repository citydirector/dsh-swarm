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

export interface ScoresInput {
  profiles: readonly Profile[]
  /** The same profiles with the cache hit ratio folded in, as routing uses them; absent outside a session. */
  folded?: readonly Profile[]
  /** Per profile, the external row each field came from (Swarm.boardOrigins). */
  origins: Readonly<Record<string, Record<string, FieldOrigin>>>
  warnings: readonly string[]
}

/** A load note that asks for a look: a failed or skipped source, a missing cache or version, an ignored entry. */
const ATTENTION = /失败|未启用|没有本地缓存|还没有|不套用|无法|过期|不存在|已忽略|未核实|没有采用|不可用/

const num = (n: number): string => String(Math.round(n * 1000) / 1000)
const pair = (x: { input: number; output: number }): string => `输入 ${num(x.input)} / 输出 ${num(x.output)}`

/** Page name of where a field came from, plus the matched external row when there is one. */
function sourceOf(p: Profile, key: string, origin: FieldOrigin | undefined): string {
  const provenance = p.provenance[key]
  // A cost computed from a hand-written price is recorded as `user` but is not written: it is derived.
  const written = key === 'cost' ? userWrittenCost(p) : provenance === 'user'
  const id = fieldSource({ written, provenance, origin: origin?.source })
  const label = SOURCE_LABELS[id][0]
  return origin?.model && id !== 'user' && id !== 'derived' ? `${label}：${origin.model}` : label
}

function profileBlock(p: Profile, folded: Profile | undefined, origins: Record<string, FieldOrigin>): string[] {
  const lines = [`### ${p.id}`, '']
  const priceSource = sourceOf(p, 'price', origins.price)
  lines.push(`- 档位与成本：${p.tier} · 相对成本 ${num(p.cost)}（${sourceOf(p, 'cost', origins.price)}）`)
  if (folded && (folded.tier !== p.tier || folded.cost !== p.cost)) {
    const hit = folded.cacheHit ? `按缓存命中率 ${Math.round(folded.cacheHit.ratio * 1000) / 10}% 折算` : '按缓存命中率折算'
    lines.push(`- 选路用：${folded.tier} · 相对成本 ${num(folded.cost)}（${hit}）`)
  }
  if (p.schedule?.periods.length) {
    const now = p.priceNow
    lines.push(`- 价格：${p.price ? pair(p.price) : '未知'} 美元/百万 token，现为${now?.label ?? p.schedule.baseLabel}（${priceSource}）`)
    if (now?.nextChangeAt && now.nextPrice) lines.push(`- 下次切换：${new Date(now.nextChangeAt).toISOString().slice(0, 16).replace('T', ' ')} UTC 起${now.nextLabel ?? ''} ${pair(now.nextPrice)}`)
  } else if (p.price) {
    lines.push(`- 价格：${pair(p.price)} 美元/百万 token（${priceSource}）`)
  } else {
    lines.push('- 价格：未知')
  }
  lines.push(`- 上下文：${p.contextWindow ?? '未知'}`)
  const groups = new Map<string, string[]>()
  for (const [k, v] of Object.entries(p.strengths)) {
    const source = sourceOf(p, `strengths.${k}`, origins[`strengths.${k}`])
    const label = source.split('：')[0]!
    groups.set(label, [...groups.get(label) ?? [], `${k} ${num(v)}`])
  }
  if (groups.size === 0) lines.push('- 能力分：无')
  else {
    lines.push('- 能力分：')
    for (const [label, items] of groups) lines.push(`  - ${label}：${items.join(' · ')}`)
  }
  return lines
}

export function formatScores(input: ScoresInput): string {
  const lines = [`## 模型档案（${input.profiles.length} 个）`, '']
  if (input.profiles.length === 0) lines.push('- 没有模型档案。', '')
  for (const p of input.profiles) {
    lines.push(...profileBlock(p, input.folded?.find(f => f.id === p.id), input.origins[p.id] ?? {}), '')
  }
  const notes = [...new Set(input.warnings.map(w => w.trim()).filter(Boolean))]
  const attention = notes.filter(w => ATTENTION.test(w))
  const record = notes.filter(w => !ATTENTION.test(w))
  if (attention.length) lines.push(`## 需要注意（${attention.length} 条）`, '', ...attention.map(w => `- ${w}`), '')
  if (record.length) lines.push(`## 加载记录（${record.length} 条）`, '', ...record.map(w => `- ${w}`), '')
  return lines.join('\n').trimEnd()
}
