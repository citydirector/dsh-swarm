/**
 * Escalation relay. The Host pins a delegated child's approval policy to `never`, whichever approval
 * plugin the user runs, so a child can never ask for wider access itself. Children register every
 * operation that needs more access with the `swarm_escalate` tool, in one batch. Swarm keeps the list per
 * agent; when a child settles, its list moves into its parent's list (an intermediate agent passes it up
 * with its own) or, at the lead, becomes one notice carrying the full list. The relay therefore depends
 * neither on how a report is written nor on a summarizer that rewrites it. A structured `escalations`
 * result is merged in as well; parsing the report text is the last fallback, for counting only.
 */
import { fencedMask } from './report-file.ts'

export const ESCALATION_HEADING = { zh: '提权申请', en: 'Escalation requests' } as const
export const ESCALATE_TOOL = 'swarm_escalate'
/** Most items one notice lists in full; the rest are counted. */
export const NOTICE_MAX_ITEMS = 20
const FIELD_MAX = 300

/** One registered request. `from` lists the agents (tree names) that asked for it. */
export interface EscalationItem {
  action: string
  why: string
  changes?: string
  access?: string
  from: string[]
}

function clip(s: string): string {
  const t = s.trim().replace(/\s+/g, ' ')
  return t.length > FIELD_MAX ? `${t.slice(0, FIELD_MAX - 1)}…` : t
}

/** Two requests are the same when their actions match after trimming, whitespace folding and lower-casing. */
export function escalationKey(action: string): string {
  return action.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Requests from tool arguments or a structured result: entries without a non-empty `action` and `why`
 * are dropped; text fields are clipped to keep a notice bounded.
 */
export function normalizeRequests(raw: unknown, from: string): EscalationItem[] {
  if (!Array.isArray(raw)) return []
  const out: EscalationItem[] = []
  for (const r of raw) {
    const o = r as { action?: unknown; why?: unknown; changes?: unknown; access?: unknown } | null
    if (!o || typeof o.action !== 'string' || typeof o.why !== 'string' || !o.action.trim() || !o.why.trim()) continue
    out.push({
      action: clip(o.action), why: clip(o.why),
      ...typeof o.changes === 'string' && o.changes.trim() ? { changes: clip(o.changes) } : {},
      ...typeof o.access === 'string' && o.access.trim() ? { access: clip(o.access) } : {},
      from: [from],
    })
  }
  return out
}

/** Pending requests per agent id, deduplicated by action. */
export class EscalationBook {
  private readonly lists = new Map<string, EscalationItem[]>()

  /** Adds items to an agent's list; returns how many were new (the rest merged their `from`). */
  add(agentId: string, items: readonly EscalationItem[]): number {
    if (items.length === 0) return 0
    const list = this.lists.get(agentId) ?? []
    let added = 0
    for (const item of items) {
      const same = list.find(x => escalationKey(x.action) === escalationKey(item.action))
      if (same) {
        for (const f of item.from) if (!same.from.includes(f)) same.from.push(f)
        same.changes ??= item.changes
        same.access ??= item.access
      } else {
        list.push({ ...item, from: [...item.from] })
        added++
      }
    }
    this.lists.set(agentId, list)
    return added
  }

  peek(agentId: string): readonly EscalationItem[] {
    return this.lists.get(agentId) ?? []
  }

  /** Removes and returns an agent's list. */
  take(agentId: string): EscalationItem[] {
    const list = this.lists.get(agentId) ?? []
    this.lists.delete(agentId)
    return list
  }

  /** Drops every list (plugin disposal). */
  clear(): void {
    this.lists.clear()
  }
}

/** Child-side rules, appended to the subagent policy. */
export function childEscalationPolicy(language: 'zh' | 'en'): string {
  if (language === 'en') {
    return [
      'Access: your permissions were fixed when you were started; operations that need approval are rejected automatically. Before you start, list every step that may need wider access (writes outside the workspace, child processes the sandbox blocks, network commands, git push, installs). Finish everything your current access allows first.',
      `Do not retry or work around a denied operation. Register all such needs with one \`${ESCALATE_TOOL}\` call: merge related operations, never one request per step. Each item: action (the exact command or path), why, changes (what it modifies), access (what it needs). Then keep doing what your access allows; your report only needs to say how many requests you registered. Only if the tool call fails, list them in a "## ${ESCALATION_HEADING.en}" section at the end of your report.`,
      `Requests your subagents registered are merged into your list by dsh-swarm when they finish and go up with yours: do not run them and do not register them again.`,
    ].join('\n')
  }
  return [
    '提权：你的权限在派出时已经固定，需要审批的操作会被自动拒绝。动手前先把可能需要更高权限的步骤一次列全（工作区外读写、被沙箱拦下的子进程、联网命令、git push、安装软件等），先把现有权限能做的全部做完。',
    `被拒绝的操作不要重试，也不要绕过。把所有提权需求用一次 \`${ESCALATE_TOOL}\` 调用登记：相关的操作合并成一条，别一步一申请。每条写 action（确切的命令或路径）、why（为什么需要）、changes（会改动什么）、access（需要什么权限）。登记后继续做现有权限能做的事；报告里写一句登记了几项即可，不必重抄。只有工具调用失败时，才在报告末尾写「## ${ESCALATION_HEADING.zh}」一节。`,
    '下级登记的提权申请，dsh-swarm 会在它结束时自动并入你的清单，跟你的一起上交：你不要执行，也不要重复登记。',
  ].join('\n')
}

/** Lead-side rule, appended to the root policy. */
export function leadEscalationPolicy(language: 'zh' | 'en'): string {
  if (language === 'en') return `Subagents cannot request wider access. They register their needs with ${ESCALATE_TOOL}; when one finishes, dsh-swarm sends you a notice with the full list (intermediate agents' lists are merged on the way up). Review the items, merge what you can, and run them with your own tools in as few approval requests as possible; hand results back with send_message if the child must continue. If a task obviously needs wider access, consider doing that part yourself instead of delegating it.`
  return `子代理不能申请提权。它们用 ${ESCALATE_TOOL} 登记需求，子代理结束时 dsh-swarm 会给你发一条带完整清单的提醒（中间层的清单会逐层并上来）。收到后逐条判断，能合并的合并，用你自己的工具执行，尽量一次审批批完；子代理需要接着做的，用 send_message 把结果交回去。明显需要提权的部分，考虑自己做，不要派出去。`
}

const HEADING_RE = /^[ \t]{0,3}(?:#{1,6}[ \t]*)?(?:\*\*)?(?:提权申请|Escalation requests)(?:\*\*)?[ \t]*[:：]?[ \t]*$/im
/** One-line form a summarizing report uses: `提权申请：A；B` (label at line start, items split by semicolons). */
const INLINE_RE = /^[ \t]{0,3}(?:[-*+][ \t]+)?(?:\*\*)?(?:提权申请|Escalation requests)(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*(\S.*)$/im
// "无法…" and "没有权限…" are requests, not "none": the Chinese words count only when they end the text or a clause.
const NONE_RE = /^(?:(?:无|没有|暂无|不需要)(?:$|[\s，,。.；;：:、（(])|暂无需要|无需|none\b|n\/a\b)/i
const BULLET_RE = /^(?:[-*+]|\d+[.)])[ \t]+/
const ITEM_RE = /^(?:[-*+]|\d+[.)])[ \t]+\S/
const NEXT_HEADING_RE = /^[ \t]{0,3}#{1,6}[ \t]/

/**
 * Fallback count of escalation requests written into a report: the structured `escalations` array when
 * present, otherwise the top-level list items under the escalation heading (up to the next heading), or
 * the one-line form.
 */
export function countEscalations(raw: string, structured?: unknown): number {
  const list = (structured as { escalations?: unknown } | undefined)?.escalations
  if (Array.isArray(list)) return list.length
  // Fenced code is an example or a log, not the report's own sections or list.
  const all = raw.split(/\r?\n/)
  const fenced = fencedMask(all)
  const text = all.filter((_, i) => !fenced[i]).join('\n')
  const m = HEADING_RE.exec(text)
  if (m) {
    let n = 0
    for (const line of text.slice(m.index + m[0].length).split(/\r?\n/)) {
      if (NEXT_HEADING_RE.test(line)) break
      if (ITEM_RE.test(line) && !NONE_RE.test(line.replace(BULLET_RE, ''))) n++
    }
    return n
  }
  const inline = INLINE_RE.exec(text)
  if (!inline) return 0
  const body = inline[1]!.trim()
  if (NONE_RE.test(body)) return 0
  return body.split(/[；;]/).map(s => s.trim()).filter(s => s.length > 1).length
}

/** Notice to the parent of a settled child whose report text carries escalation requests (fallback path). */
export function escalationNotice(child: string, count: number, parentIsLead: boolean, language: 'zh' | 'en'): string {
  if (language === 'en') {
    return parentIsLead
      ? `[dsh-swarm] ${child} reports ${count} escalation request(s) (see its "${ESCALATION_HEADING.en}" section). Review them, merge what you can and run them with your own tools in as few approvals as possible.`
      : `[dsh-swarm] ${child} reports ${count} escalation request(s). You cannot escalate either: do not run them; register them with ${ESCALATE_TOOL} together with your own.`
  }
  return parentIsLead
    ? `[dsh-swarm] 子代理 ${child} 的报告里有 ${count} 项提权申请（见「${ESCALATION_HEADING.zh}」一节）。逐条判断，能合并的合并，用你自己的工具执行，尽量一次审批批完。`
    : `[dsh-swarm] 下级 ${child} 的报告里有 ${count} 项提权申请。你也不能提权：不要执行，用 ${ESCALATE_TOOL} 和你自己的需求一起登记。`
}

/** Notice to the lead carrying the full list of a settled child (and of the agents below it). */
export function escalationListNotice(child: string, items: readonly EscalationItem[], language: 'zh' | 'en'): string {
  const shown = items.slice(0, NOTICE_MAX_ITEMS)
  const rest = items.length - shown.length
  if (language === 'en') {
    const rows = shown.map((x, i) => [
      `${i + 1}. ${x.action}${x.from.length && !(x.from.length === 1 && x.from[0] === child) ? ` (from ${x.from.join(', ')})` : ''}`,
      `   why: ${x.why}${x.changes ? `; changes: ${x.changes}` : ''}${x.access ? `; access: ${x.access}` : ''}`,
    ].join('\n'))
    return [
      `[dsh-swarm] ${child} finished with ${items.length} escalation request(s):`,
      ...rows,
      ...rest > 0 ? [`(${rest} more not shown)`] : [],
      'Review them, merge what you can and run them with your own tools in as few approvals as possible; hand results back with send_message if a child must continue.',
    ].join('\n')
  }
  const rows = shown.map((x, i) => [
    `${i + 1}. ${x.action}${x.from.length && !(x.from.length === 1 && x.from[0] === child) ? `（来自 ${x.from.join('、')}）` : ''}`,
    `   原因：${x.why}${x.changes ? `；改动：${x.changes}` : ''}${x.access ? `；权限：${x.access}` : ''}`,
  ].join('\n'))
  return [
    `[dsh-swarm] 子代理 ${child} 结束，共 ${items.length} 项提权申请：`,
    ...rows,
    ...rest > 0 ? [`（另有 ${rest} 项未列出）`] : [],
    '逐条判断，能合并的合并，用你自己的工具执行，尽量一次审批批完；子代理需要接着做的，用 send_message 把结果交回去。',
  ].join('\n')
}

/** Notice to an intermediate parent: its child's list was merged into its own and goes up with it. */
export function escalationMergedNotice(child: string, count: number, language: 'zh' | 'en'): string {
  return language === 'en'
    ? `[dsh-swarm] ${child} finished with ${count} escalation request(s); they were merged into your list and go up when you finish. Do not run them and do not register them again.`
    : `[dsh-swarm] 下级 ${child} 结束，带有 ${count} 项提权申请，已并入你的清单，你结束时一并上交。不要执行，也不要重复登记。`
}
