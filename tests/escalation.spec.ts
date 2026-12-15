/**
 * Escalation relay: children batch denied operations into one report section; swarm counts them at
 * settlement and tells the parent (the lead runs them, an intermediate agent merges them upward).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mountScriptedProvider } from './scripted-provider.ts'
import * as plugin from '../src/index.ts'
import type { Swarm } from '../src/swarm.ts'
import { countEscalations, escalationNotice } from '../src/escalation.ts'
import { childPolicy, rootPolicy } from '../src/prompt.ts'
import { RESULT_SCHEMA } from '../src/structured.ts'

describe('countEscalations', () => {
  it('counts top-level items under the heading, up to the next heading', () => {
    const text = ['结论：做完了。', '', '## 提权申请', '- `node scripts/build.mjs`：构建要启动子进程', '  - 子项不算', '- 写 D:\\Temp\\x', '1. git push origin main', '', '## 未确认', '- 不算'].join('\n')
    expect(countEscalations(text)).toBe(3)
  })

  it('accepts bold and colon headings and the English heading', () => {
    expect(countEscalations('**提权申请**：\n- a\n- b')).toBe(2)
    expect(countEscalations('### Escalation requests\n* run x')).toBe(1)
  })

  it('ignores the words inside a sentence and a report without the section', () => {
    expect(countEscalations('本次没有提权申请需要处理。\n- 普通列表')).toBe(0)
    expect(countEscalations('## 结论\n- a')).toBe(0)
  })

  it('counts the one-line form a summarizing report uses, split by semicolons; none counts zero', () => {
    const summary = ['结论：第 1 步成功。', '提权申请：向 `D:\\Temp\\x.txt` 写入 `ok`，需要 danger-full-access；运行 `node.exe --version` 并捕获输出，需要 danger-full-access。', '冲突：无。'].join('\n')
    expect(countEscalations(summary)).toBe(2)
    expect(countEscalations('**Escalation requests**: run x; write y; push z')).toBe(3)
    expect(countEscalations('提权申请：无')).toBe(0)
    expect(countEscalations('提权申请：无。')).toBe(0)
    expect(countEscalations('- 提权申请：git push origin main')).toBe(1)
  })

  it('a structured escalations array wins over the text', () => {
    expect(countEscalations('## 提权申请\n- a\n- b', { escalations: [{ action: 'x', why: 'y' }] })).toBe(1)
    expect(countEscalations('', { status: 'done' })).toBe(0)
  })
})

describe('escalation prompts', () => {
  it('children are told to batch once; the switch removes it', () => {
    const on = childPolicy(1, 'zh', 'swarm_delegate', false, true)
    expect(on).toContain('提权申请')
    expect(on).toContain('一次提完')
    expect(on).toContain('去重合并')
    expect(childPolicy(1, 'zh', 'swarm_delegate', false, false)).not.toContain('提权申请')
    expect(childPolicy(2, 'en', 'swarm_delegate', false, true)).toContain('Escalation requests')
  })

  it('the lead policy explains how to handle them', () => {
    const base = { toolName: 'swarm_delegate', tiers: { cheap: { maxConcurrent: 6, note: '' }, standard: { maxConcurrent: 4, note: '' }, strong: { maxConcurrent: 2, note: '' } }, taskTypes: [], profiles: [], minStrongReasonChars: 12, isolation: false, language: 'zh' as const }
    expect(rootPolicy({ ...base, escalation: true } as never)).toContain('尽量一次审批批完')
    expect(rootPolicy({ ...base, escalation: false } as never)).not.toContain('提权申请')
  })

  it('the structured schema carries an optional escalations list', () => {
    expect(RESULT_SCHEMA.required).not.toContain('escalations')
    expect(RESULT_SCHEMA.properties.escalations.items.required).toEqual(['action', 'why'])
  })

  it('the notice differs for the lead and for an intermediate agent', () => {
    expect(escalationNotice('a', 2, true, 'zh')).toContain('用你自己的工具执行')
    expect(escalationNotice('a/b', 2, false, 'zh')).toContain('不要执行')
  })
})

const contexts: Context[] = []
afterEach(async () => { for (const c of contexts.splice(0)) await c.fiber.dispose() })

const PROFILES = [{ id: 'lite', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', cost: 1, strengths: { coding: 3 } }]

async function setup(reply: string, swarmCfg: Record<string, unknown> = {}): Promise<{ swarm: Swarm; root: Agent; notices: string[] }> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 8, maxDepth: 1 })
  await mountScriptedProvider(ctx, { name: 'mock', reply })
  const file = join(mkdtempSync(join(tmpdir(), 'swarm-esc-')), 'usage.json')
  const config = plugin.Config({ provider: 'mock', ledger: { file: '' }, catalogAutofill: false, profiles: PROFILES, usage: { file }, ...swarmCfg } as never)
  let swarm!: Swarm
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { swarm = plugin.apply(c, config, { sessionOf: () => undefined })! } })
  await swarm.whenReady()
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>(`root-${Math.random().toString(36).slice(2)}`) })
  const notices: string[] = []
  const original = agent.inject.bind(agent)
  ;(agent as { inject: (m: unknown) => unknown }).inject = (m: unknown) => {
    const text = (m as { content?: Array<{ text?: string }>; source?: { kind?: string } }).source?.kind === 'dsh-swarm' ? (m as { content: Array<{ text: string }> }).content[0]!.text : ''
    if (text) notices.push(text)
    return original(m as never)
  }
  return { swarm, root: agent, notices }
}

const until = async (ok: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise(r => setTimeout(r, 10)) }
const ARGS = { description: 'build', prompt: 'build it', task_type: 'search', reason: '只读检索' }

describe('escalation relay on the real runtime', () => {
  it('a settled child with an escalation section makes swarm tell the lead, once, with the count', async () => {
    const s = await setup('构建脚本写好了。\n\n## 提权申请\n- node scripts/build.mjs：要启动子进程\n- git push origin main：推送')
    await s.swarm.delegate(ARGS as never, s.root, new AbortController().signal)
    await until(() => s.notices.some(n => n.includes('提权申请')))
    const hits = s.notices.filter(n => n.includes('提权申请'))
    expect(hits).toHaveLength(1)
    expect(hits[0]).toContain('2 项提权申请')
    expect(hits[0]).toContain('用你自己的工具执行')
  })

  it('no section, no notice; and escalation.relay=false turns the notice off', async () => {
    const a = await setup('做完了，没有别的。')
    await a.swarm.delegate(ARGS as never, a.root, new AbortController().signal)
    await until(() => a.swarm.status(a.root.id).runs.every(r => r.state === 'ended'))
    await new Promise(r => setTimeout(r, 50))
    expect(a.notices.filter(n => n.includes('提权申请'))).toEqual([])
    const b = await setup('## 提权申请\n- x', { escalation: { relay: false } })
    await b.swarm.delegate(ARGS as never, b.root, new AbortController().signal)
    await until(() => b.swarm.status(b.root.id).runs.every(r => r.state === 'ended'))
    await new Promise(r => setTimeout(r, 50))
    expect(b.notices.filter(n => n.includes('提权申请'))).toEqual([])
  })
})
