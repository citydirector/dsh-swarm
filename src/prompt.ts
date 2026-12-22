/**
 * Prompt text. The root policy is a stable system-prompt section (cache
 * friendly); depth and live occupancy go into a runtime context that changes
 * as children start and end.
 */
import type { Profile, TaskType, Tier, TierSpec } from './types.ts'
import type { EffortPolicy } from './effort.ts'
import { defaultEffort, factorFor, mapEffort, offeredEfforts } from './effort.ts'
import { childEscalationPolicy, leadEscalationPolicy } from './escalation.ts'

export interface PolicyInput {
  toolName: string
  tiers: Record<Tier, TierSpec>
  taskTypes: readonly TaskType[]
  profiles: readonly Profile[]
  minStrongReasonChars: number
  isolation: boolean
  language: 'zh' | 'en'
  /** Effort rules; omitted = no effort guidance (legacy callers). */
  effort?: EffortPolicy
  /** nativeSubagent=takeover: native subagent calls are denied, so the policy says not to use them. */
  nativeTakeover?: boolean
  /** escalation.relay: children batch escalation requests into their report; the lead handles them. */
  escalation?: boolean
  /** result.reportFile: children may write a long report to a file and end with a section index. */
  reportFile?: boolean
}

const TIER_ANALOGY_ZH: Record<Tier, string> = {
  cheap: 'Flash-Lite',
  standard: 'Flash',
  strong: 'Pro',
}

/** Top strengths (≥ 4 of 5) for one compact profile line. */
function strong(profile: Profile): string[] {
  return Object.entries(profile.strengths).filter(([, v]) => v >= 4).sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 4)
}

export function profileLine(profile: Profile, effort?: EffortPolicy, language: 'zh' | 'en' = 'zh'): string {
  if (language === 'en') return profileLineEn(profile, effort)
  const good = strong(profile)
  const weak = profile.weaknesses.slice(0, 2)
  // Time-of-use profiles: print ranges, never the current value, so this section stays stable across a switch.
  const range = profile.priceRange && (profile.priceRange.costs[0] !== profile.priceRange.costs[1] || profile.priceRange.tiers.length > 1) ? profile.priceRange : undefined
  const costText = (factor = 1) => range ? `${round(range.costs[0] * factor)}–${round(range.costs[1] * factor)}` : `${round(profile.cost * factor)}`
  let eff = ''
  if (effort) {
    if (profile.pinnedEffort) eff = `，强度固定 ${profile.pinnedEffort}`
    else if (profile.efforts?.length) {
      const hi = profile.efforts.find(id => id === 'high') ?? profile.efforts.at(-1)!
      eff = `，强度 ${profile.efforts.join('/')}${profile.defaultEffort ? `（模型默认 ${profile.defaultEffort}）` : ''}，${hi} 时有效成本 ${costText(factorFor(profile, hi, effort.costFactors))}`
    } else if (profile.efforts) eff = '，不支持选强度'
    else eff = '，强度未知（不传，用模型默认）'
  }
  const head = range ? `${range.tiers.join('/')}（按价格时段），相对成本 ${costText()}（当前值见运行时上下文）` : `${profile.tier}，相对成本 ${profile.cost}`
  return `- ${profile.id}：${head}${eff}${good.length ? `，擅长 ${good.join('/')}` : ''}${weak.length ? `，弱点：${weak.join('；')}` : ''}`
}

const round = (n: number): number => Math.round(n * 100) / 100

function profileLineEn(profile: Profile, effort?: EffortPolicy): string {
  const good = strong(profile)
  const weak = profile.weaknesses.slice(0, 2)
  // Time-of-use profiles: print ranges, never the current value, so this section stays stable across a switch.
  const range = profile.priceRange && (profile.priceRange.costs[0] !== profile.priceRange.costs[1] || profile.priceRange.tiers.length > 1) ? profile.priceRange : undefined
  const costText = (factor = 1) => range ? `${round(range.costs[0] * factor)}–${round(range.costs[1] * factor)}` : `${round(profile.cost * factor)}`
  let eff = ''
  if (effort) {
    if (profile.pinnedEffort) eff = `, effort pinned at ${profile.pinnedEffort}`
    else if (profile.efforts?.length) {
      const hi = profile.efforts.find(id => id === 'high') ?? profile.efforts.at(-1)!
      eff = `, effort ${profile.efforts.join('/')}${profile.defaultEffort ? ` (model default ${profile.defaultEffort})` : ''}, effective cost ${costText(factorFor(profile, hi, effort.costFactors))} at ${hi}`
    } else if (profile.efforts) eff = ', effort not selectable'
    else eff = ', effort unknown (omit it; the model default applies)'
  }
  const head = range ? `${range.tiers.join('/')} (by price period), relative cost ${costText()} (current value in the runtime context)` : `${profile.tier}, relative cost ${profile.cost}`
  return `- ${profile.id}: ${head}${eff}${good.length ? `, strong at ${good.join('/')}` : ''}${weak.length ? `, weaknesses: ${weak.join('; ')}` : ''}`
}

/** Effort guidance for the root policy (zh). */
export function effortSection(input: PolicyInput): string[] {
  const e = input.effort
  if (!e) return []
  const offered = offeredEfforts(input.profiles)
  const levels = offered.length ? offered.join(' / ') : 'off / minimal / low / medium / high / xhigh / max（以档案为准）'
  const f = (id: string) => `${id}×${e.costFactors[id] ?? '?'}`
  const defaults = input.taskTypes.map((t) => {
    const l = defaultEffort(e, t.id, 'low'); const m = defaultEffort(e, t.id, 'medium'); const h = defaultEffort(e, t.id, 'high')
    return l === m && m === h ? `${t.id} ${m}` : `${t.id} ${l}/${m}/${h}`
  }).join('；')
  const lines = [
    `思考强度：\`${input.toolName}\` 可填 reasoning_effort（${levels}）。不填就按「任务类型 × 难度」给默认值（难度 low/medium/high 各一档，相同时只写一个）：${defaults}。档案不支持你填的值时就近映射，平局取较低一档，结果里会写明实际强度。`,
    `有效成本 = 档案相对成本 × 强度系数（默认 ${['low', 'medium', 'high', 'max'].map(f).join('、')}；有价格的档案按价格推算，思考 token 按输出价计费）。选路排序和档位占用都按有效成本算：便宜档开 high，可能占 standard 的名额。`,
    `取舍：便宜模型 + 高强度，适合范围窄、步骤多、结果能验证的事（定位一个具体 bug、照规则推导、逐条核对），通常比贵模型低强度省钱，但知识面和代码品味上不去。贵模型 + 低强度，适合要知识面、判断力、代码质量，但不需要长链推理的事（评审接口设计、写高质量文案、大 diff 的第一遍审查）。贵模型 + 高强度最贵，只留给真正难的设计和疑难调试。`,
  ]
  const ex = example(input.profiles, e)
  if (ex) lines.push(ex)
  lines.push(`strong 档用 ${e.highThreshold} 及以上，reason 要写至少 ${e.minStrongHighReasonChars} 字，说明为什么需要深思考；不够就降强度。高强度（≥${e.highThreshold}）子代理同时最多 ${e.highConcurrency || '不限'} 个，超出时先降强度，降不了再换档案或降档，结果里写明。`)
  return lines
}

function example(profiles: readonly Profile[], e: EffortPolicy): string | undefined {
  // Time-of-use profiles are left out: their tier and cost change at a switch, and this section must not.
  const fixed = profiles.filter(p => !p.schedule?.periods.length)
  const cheap = fixed.filter(p => p.tier === 'cheap').sort((a, b) => a.cost - b.cost)[0]
  const strongP = fixed.filter(p => p.tier === 'strong').sort((a, b) => b.cost - a.cost)[0]
  if (!cheap || !strongP) return undefined
  const ch = mapEffort(cheap, 'high', { tieBreak: e.tieBreak }); const sl = mapEffort(strongP, 'low', { tieBreak: e.tieBreak })
  if (!ch.id || !sl.id) return undefined
  return `按当前档案：${cheap.id}@${ch.id} 有效成本 ${round(cheap.cost * factorFor(cheap, ch.id, e.costFactors))}，${strongP.id}@${sl.id} 有效成本 ${round(strongP.cost * factorFor(strongP, sl.id, e.costFactors))}。`
}

export function rootPolicy(input: PolicyInput): string {
  if (input.language === 'en') return rootPolicyEn(input)
  const t = input.toolName
  const tierLines = (['cheap', 'standard', 'strong'] as const).map(tier =>
    `- ${tier} ≈ ${TIER_ANALOGY_ZH[tier]}（同时最多 ${input.tiers[tier].maxConcurrent} 个）：${input.tiers[tier].note.replace(/^≈\s*[A-Za-z-]+[：:]\s*/, '')}`)
  const taskLine = input.taskTypes.map(task => `${task.id}（${task.defaultTier}）${task.description}`).join('；')
  return [
    '## 委派（dsh-swarm）',
    '你是这个会话的主代理。复杂任务由你规划、分派、验收，具体执行交给子代理，你的上下文留给决策和汇总。',
    '自己做：一问一答；单个文件里的小改动；预计 3 次以内工具调用就能完成的事。',
    '拆分派发：有 2 个以上能并行的独立部分；或某部分要通读大量文件、长日志、网页，会撑满你的上下文；或实现完需要独立审查。',
    '划不划算看实际情况，不机械套规则：只要结论、不需要原文的通读（多文件检索、梳理调用链、长日志、网页）适合派出去；接下来要亲手改的文件，通常自己读更省，派出去还要写任务、读回报，最后还得再读一遍原文。',
    `做法：先用一两句话写出拆分计划，然后在同一条消息里一次发起所有独立的 \`${t}\`，结束本轮等结果。结果回来后验收（读 diff、跑测试、核对来源），不合格就带着具体问题再派。验收要有你自己的证据：子代理说「测试通过」只算线索；关键的构建和测试通常自己跑，只看失败项和汇总行；交给子代理跑时，要它交回命令、退出码和失败项原文。不要轮询，不要空等。只能调用 run_code 时，在一个程序里一起调用 ${t}(...)。`,
    ...input.nativeTakeover ? [`子代理一律用 \`${t}\` 派。不要调用原生 \`subagent\` 工具：它已被插件接管，调用会被拒绝。`] : [],
    '子任务的 prompt 要自带全部背景：目标、相关路径、约束、完成标准、回报格式（结论、证据位置、未确认项）。',
    ...input.reportFile ? ['子代理要交代的内容多时，会把完整报告写进 .dsh-swarm/reports/ 下的文件，最终回答里附分段索引（行号范围、主题、一句摘要）；dsh-swarm 会另发一条通知，写明文件路径和实际行数。按索引读需要的行，不必通读。'] : [],
    '不为琐碎问题停下来问用户：可逆、有合理默认值的选择自己定，在汇报里写明假设。只有不可逆、花钱、超出用户要求范围的事才问。',
    '',
    `选模型：调用 \`${t}\` 时填 task_type、difficulty、reason，插件按模型档案和配额选具体模型，你不写模型名。档位类比 Gemini 的 Pro / Flash / Flash-Lite：`,
    ...tierLines,
    `difficulty 默认 medium（多数任务落在 cheap 或 standard），high 升一档，low 降一档。用 strong 必须在 reason 里写清为什么便宜档做不好（至少 ${input.minStrongReasonChars} 字）。档位满了会自动降档或排队，工具结果会写明实际用了哪一档。`,
    `任务类型：${taskLine}。`,
    ...effortSection(input),
    '只有 reason 里说清原因时，才用 profile 指定下面某个档案：',
    ...input.profiles.map(p => profileLine(p, input.effort)),
    ...input.isolation ? [`改代码的任务可以传 isolation=worktree：子代理在独立 git worktree 里工作；全部完成并验收后，用 swarm_merge 串行合并，冲突会返回清单。`] : [],
    ...input.escalation ? [leadEscalationPolicy('zh')] : [],
  ].join('\n')
}

function rootPolicyEn(input: PolicyInput): string {
  const t = input.toolName
  return [
    '## Delegation (dsh-swarm)',
    'You are the lead agent. For complex work you plan, dispatch and accept; subagents execute, so your context stays for decisions and synthesis.',
    'Do it yourself: a direct answer, a small single-file change, anything that takes about three tool calls or fewer.',
    'Split and dispatch: two or more independent parts; a part that would flood your context (many files, long logs, web pages); an independent review after implementation.',
    'Weigh the actual case instead of applying rules mechanically: reading where you only need conclusions, not the text (searching many files, tracing call chains, long logs, web pages), is worth delegating; a file you are about to edit yourself is usually cheaper to read directly, since delegating adds a task card and a report and you still read the original afterwards.',
    `Write a one-line plan, start every independent \`${t}\` in one message, end the turn and wait. Verify returned work (diff, tests, sources) and re-dispatch with specifics if it falls short. Acceptance needs your own evidence: a subagent saying "tests pass" is only a lead. Run key builds and tests yourself and read only the failures and the summary line; when a subagent runs them, ask for the command, the exit code and the failing output verbatim. Never poll. Under run_code, call ${t}(...) together in one program.`,
    ...input.nativeTakeover ? [`Delegate only with \`${t}\`. Do not call the native \`subagent\` tool: the plugin has taken it over and the call is denied.`] : [],
    'Give each subtask everything it needs: goal, paths, constraints, done criteria, report shape (conclusion, evidence, open points).',
    ...input.reportFile ? ['When a subagent has a lot to report, it writes the full report to a file under .dsh-swarm/reports/ and ends with a section index (line ranges, topic, one-line summary); dsh-swarm sends a separate notice with the file path and its actual line count. Read the lines you need from the index instead of the whole file.'] : [],
    'Do not stop to ask the user about reversible choices with a sensible default; decide and state the assumption. Ask only for irreversible, paid or out-of-scope actions.',
    `Model choice: pass task_type, difficulty and reason; the plugin picks the route. Tiers map to Gemini Pro / Flash / Flash-Lite: strong ≈ Pro (max ${input.tiers.strong.maxConcurrent}), standard ≈ Flash (max ${input.tiers.standard.maxConcurrent}), cheap ≈ Flash-Lite (max ${input.tiers.cheap.maxConcurrent}). strong needs a reason of at least ${input.minStrongReasonChars} characters.`,
    `Task types: ${input.taskTypes.map(task => `${task.id} (${task.defaultTier})`).join(', ')}.`,
    ...input.effort ? [`Reasoning effort: pass reasoning_effort (${offeredEfforts(input.profiles).join(' / ') || 'per profile'}) or omit it for the task-type × difficulty default. Effective cost = profile cost × effort factor; a cheap model at high effort can cost like a standard one. Cheap + high suits narrow, checkable, many-step work; expensive + low suits knowledge- and judgment-heavy work without long reasoning. strong at ${input.effort.highThreshold}+ needs a reason of ${input.effort.minStrongHighReasonChars}+ characters; at most ${input.effort.highConcurrency || 'unlimited'} high-effort children run at once (effort is lowered first).`] : [],
    'Pin a profile only with a stated reason:',
    ...input.profiles.map(p => profileLine(p, input.effort, 'en')),
    ...input.isolation ? ['For code-changing tasks you may pass isolation=worktree: the subagent works in its own git worktree; after all of them are done and accepted, merge them in order with swarm_merge (conflicts come back as a list).'] : [],
    ...input.escalation ? [leadEscalationPolicy('en')] : [],
  ].join('\n')
}

export function childPolicy(depth: number, language: 'zh' | 'en', toolName = 'swarm_delegate', nativeTakeover = false, escalation = false): string {
  if (language === 'en') {
    return `## Subagent (dsh-swarm)\nYou are a subagent at level ${depth}. Do the assigned task only; your final answer is your report: conclusion, evidence locations, open points. Keep the report short, normally within 50 lines. When there is genuinely more that must be said (long lists, item-by-item review findings, log excerpts), write the full report to the file named in the [dsh-swarm] note at the end of your task, and end with only the conclusion and a section index: line range, topic and a one-line summary for each section, so your parent can read what it needs. Without a file path, put everything in your final answer as usual. Never paste whole files or raw long logs into your final answer; cite file:line instead. Do not ask the user; take sensible defaults and state them. If you delegate, you may set reasoning_effort within the range stated in the depth note.${nativeTakeover ? ` Delegate only with \`${toolName}\`; native \`subagent\` calls are denied.` : ''}${escalation ? `\n${childEscalationPolicy('en')}` : ''}`
  }
  return [
    '## 子代理须知（dsh-swarm）',
    `你是子代理（第 ${depth} 层）。只做分到的任务。你的最终回答就是交给上级的报告：结论、证据位置（文件:行、命令、链接）、未确认项；中间过程不用复述。`,
    '报告尽量短，一般 50 行以内说清。确实有更多必须交代的内容（长清单、逐条审查意见、日志摘录）时，把完整报告写进任务末尾 [dsh-swarm] 提示给出的文件，最终回答只写结论和分段索引：每段的行号范围、主题、一句摘要，方便上级按需读。没给文件路径时，照常写在最终回答里。不要把整个文件或原始长日志原样贴进最终回答，引用 文件:行 即可。',
    '不要向用户提问；缺信息就按合理默认做，在报告里写明假设。',
    `如果再往下派，\`${toolName}\` 同样填 task_type、difficulty、reason，可选 reasoning_effort（思考强度）；可用范围见「委派深度」里的说明，超出上限会被压到上限。检索、机械改动用 low 就够。`,
    ...nativeTakeover ? [`只能用 \`${toolName}\` 往下派；原生 \`subagent\` 工具已被插件接管，调用会被拒绝。`] : [],
    ...escalation ? [childEscalationPolicy('zh')] : [],
  ].join('\n')
}

export interface DepthInput {
  depth: number
  maxDepth: number | undefined
  toolName: string
  running: number
  limit: number
  load: Record<Tier, number>
  tiers: Record<Tier, TierSpec>
  language: 'zh' | 'en'
  effort?: {
    /** The agent's own effort, when known. */
    own?: string
    /** Efforts its children may use (already filtered by the ceiling). */
    offered: string[]
    ceiling?: { id: string; why: string }
    highLoad: number
    highCap: number
    highThreshold: string
  }
  /** The agent's own profile; set only while it can still delegate, so the cost of delegating is comparable with its own. */
  self?: { id: string; cost: number; effort?: string; effective?: number }
}

function selfLine(input: DepthInput): string {
  const s = input.self
  if (!s) return ''
  const own = s.effort && s.effective !== undefined ? { effort: s.effort, effective: round(s.effective) } : undefined
  if (input.language === 'en') {
    return `You: ${s.id}, ${own ? `effective cost ${own.effective} at your effort ${own.effort}` : `relative cost ${round(s.cost)}`}. Profiles with a higher effective cost than yours are usually worth it only for work you cannot do well yourself; searching, bulk reading and mechanical edits are cheaper on profiles below you.`
  }
  return `你自己：${s.id}，${own ? `按你的强度 ${own.effort} 算有效成本 ${own.effective}` : `相对成本 ${round(s.cost)}`}。有效成本比你高的档案，通常只在你自己做不好时才派；检索、通读、机械改动这类活，派给比你便宜的档案更省。`
}

function effortLine(input: DepthInput, canDelegate: boolean): string {
  const e = input.effort
  if (!e) return ''
  if (input.language === 'en') {
    const own = e.own ? `Your own reasoning effort is ${e.own}.` : ''
    if (!canDelegate) return own
    const range = e.offered.length ? e.offered.join('/') : 'per profile'
    const cap = e.ceiling ? `, at most ${e.ceiling.id} (${e.ceiling.why})` : ''
    return `${own ? `${own} ` : ''}When delegating, reasoning_effort may be ${range}${cap}; high-effort (≥${e.highThreshold}) concurrency ${e.highLoad}/${e.highCap || '∞'}.`
  }
  const own = e.own ? `你自己的思考强度 ${e.own}。` : ''
  if (!canDelegate) return own
  const range = e.offered.length ? e.offered.join('/') : '以档案为准'
  const cap = e.ceiling ? `，最高 ${e.ceiling.id}（${e.ceiling.why}）` : ''
  return `${own}派下级时 reasoning_effort 可用 ${range}${cap}；高强度（≥${e.highThreshold}）并发 ${e.highLoad}/${e.highCap || '∞'}。`
}

export function depthContext(input: DepthInput): string {
  const text = depthBase(input)
  const self = selfLine(input)
  if (!self) return text
  return input.language === 'en' ? `${text} ${self}` : `${text}${self}`
}

function depthBase(input: DepthInput): string {
  const en = input.language === 'en'
  const occ = en
    ? `Subagent tree concurrency ${input.running}/${input.limit}; tier load strong ${input.load.strong}/${input.tiers.strong.maxConcurrent}, standard ${input.load.standard}/${input.tiers.standard.maxConcurrent}, cheap ${input.load.cheap}/${input.tiers.cheap.maxConcurrent}.`
    : `子代理树并发 ${input.running}/${input.limit}；档位占用 strong ${input.load.strong}/${input.tiers.strong.maxConcurrent}、standard ${input.load.standard}/${input.tiers.standard.maxConcurrent}、cheap ${input.load.cheap}/${input.tiers.cheap.maxConcurrent}。`
  if (input.maxDepth === undefined) {
    return en
      ? `Delegation depth: you are at level ${input.depth}; the limit is managed by the backend. ${occ} ${effortLine(input, true)}`.trimEnd()
      : `委派深度：你在第 ${input.depth} 层，上限由后端管理。${occ}${effortLine(input, true)}`
  }
  const max = input.maxDepth
  const d = input.depth
  const remaining = Math.max(0, max - d)
  // Levels are spelled out: "at most N levels" alone was read as N agents or as N levels below each agent.
  if (input.language === 'en') {
    const eff = (can: boolean): string => { const line = effortLine(input, can); return line ? ` ${line}` : '' }
    if (max === 0) return `Delegation depth: the limit is 0 levels, so you cannot delegate; do the work directly. ${occ}${eff(false)}`
    if (d === 0) {
      const chain = max === 1 ? 'Your subagents cannot delegate further.' : `Your subagents (level 1) can delegate further; agents at level ${max} cannot.`
      return `Delegation depth: you are the lead (level 0); subagents go at most ${max} level${max === 1 ? '' : 's'} deep. ${chain} You may delegate with \`${input.toolName}\`. ${occ}${eff(true)}`
    }
    return remaining > 0
      ? `Delegation depth: you are at level ${d} of at most ${max}; you can delegate ${remaining} more level${remaining === 1 ? '' : 's'} (your subagents will be at level ${d + 1}${d + 1 >= max ? ' and cannot delegate further' : ''}). ${occ}${eff(true)}`
      : `Delegation depth: you are at level ${d}, the limit (${max}). Do not delegate; do the work directly.`
  }
  if (max === 0) return `委派深度：上限是 0 层，不能委派，直接做。${occ}${effortLine(input, false)}`
  if (d === 0) {
    const chain = max === 1 ? '你派出的子代理不能再往下派。' : `你派出的子代理在第 1 层，还能再往下派；到第 ${max} 层的代理不能再派。`
    return `委派深度：你是主代理（第 0 层），子代理最多 ${max} 层。${chain}${occ}${effortLine(input, true)}`
  }
  if (remaining > 0) {
    return `委派深度：你在第 ${d} 层，子代理最多 ${max} 层，你还能往下派 ${remaining} 层（你派出的代理在第 ${d + 1} 层${d + 1 >= max ? '，它不能再派' : ''}）。只有子任务确实能独立并行、而且值得时，才用 \`${input.toolName}\` 再拆；下级的结果回到你这里，由你验收后写进你的报告。${occ}${effortLine(input, true)}`
  }
  return `委派深度：你在第 ${d} 层，已到上限（${max} 层），不能再委派（\`${input.toolName}\` 和 \`subagent\` 都会被拒绝），直接完成。`
}
