/**
 * Integration tests against the real DSH 0.3.0-rc.1 packages: cordis context,
 * agent loop test dependencies, the real SubagentRuntime, real ToolsService
 * pipeline (tools/pre-execute) and real system-prompt assembly. The child side
 * is the upstream scripted subagent provider; the parent "LLM" is scripted as
 * the sequence of tool calls it would make.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import * as toolSubagent from '@deepseek-ai/dsh-tool-subagent'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mountScriptedProvider } from './scripted-provider.ts'
import * as plugin from '../src/index.ts'
import type { Swarm } from '../src/swarm.ts'

const contexts: Context[] = []
afterEach(async () => { for (const c of contexts.splice(0)) await c.fiber.dispose() })

const PROFILES = [
  { id: 'lite', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', strengths: { coding: 3, toolUse: 3 } },
  { id: 'lite-b', route: { provider: 'vendor-b', model: 'small-2' }, tier: 'cheap', strengths: { coding: 2, toolUse: 3 } },
  { id: 'flash', route: { provider: 'vendor-a', model: 'mid-1' }, tier: 'standard', strengths: { coding: 4, toolUse: 4, reasoning: 3 } },
  { id: 'flash-b', route: { provider: 'vendor-c', model: 'mid-x' }, tier: 'standard', strengths: { coding: 4, toolUse: 3, reasoning: 3 } },
  { id: 'pro', route: { provider: 'vendor-d', model: 'big-1' }, tier: 'strong', strengths: { reasoning: 5, coding: 5 } },
]

interface Setup { ctx: Context; swarm: Swarm; root: Agent; starts: SubagentStartRequest[]; release: () => void }

async function setup(opts: {
  swarm?: Record<string, unknown>
  maxActiveSubagents?: number
  maxDepth?: number
  stopReason?: 'completed' | 'error'
  diagnostic?: string
  hold?: boolean
  parentRoute?: { provider: string; model: string }
  nativeTool?: boolean
} = {}): Promise<Setup> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: opts.maxActiveSubagents ?? 8, maxDepth: opts.maxDepth ?? 1 })
  const starts: SubagentStartRequest[] = []
  let releaseAll: () => void = () => {}
  const gate = new Promise<void>(r => { releaseAll = r })
  await mountScriptedProvider(ctx, {
    name: 'mock',
    reply: 'done',
    ...opts.stopReason ? { stopReason: opts.stopReason } : {},
    ...opts.diagnostic ? { diagnostic: opts.diagnostic } : {},
    onStart: (request) => { starts.push(request); return opts.hold ? gate : undefined },
  })
  if (opts.nativeTool) await ctx.plugin(toolSubagent, { provider: 'mock', toolName: 'subagent' })
  const config = plugin.Config({ provider: 'mock', ledger: { file: '' }, catalogAutofill: false, profiles: PROFILES, ...opts.swarm } as never)
  let swarm!: Swarm
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { swarm = plugin.apply(c, config)! } })
  await swarm.whenReady()
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>(`root-${Math.random().toString(36).slice(2)}`),
    ...opts.parentRoute ? { agentOptions: opts.parentRoute } : {},
  })
  return { ctx, swarm, root: agent, starts, release: releaseAll }
}

let call = 0
async function callTool(s: Setup, name: string, args: unknown, agent: Agent = s.root) {
  const result = await executeToolFixture(s.ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`c${++call}`),
    name,
    arguments: args,
    agent,
  } as never)
  const text = ((result.content ?? []) as Array<{ type: string; text?: string }>).filter(b => b.type === 'text').map(b => b.text).join('')
  return { result, text }
}

const flush = () => new Promise(r => setTimeout(r, 20))

describe('dsh-swarm on the real rc.1 runtime', () => {
  it('routes by task type and difficulty, never exposing raw model names in the tool schema', async () => {
    const s = await setup()
    const def = s.ctx.tools.get('swarm_delegate')
    expect(def).toBeDefined()
    const schemaText = JSON.stringify(def!.parameters)
    expect(schemaText).not.toContain('lite-1')
    expect(schemaText).toContain('task_type')
    const a = await callTool(s, 'swarm_delegate', { description: '找调用点', prompt: 'find callers', task_type: 'search', reason: '只读检索' })
    expect(a.text).toContain('档位 cheap')
    expect(s.starts[0]!.agentOptions).toMatchObject({ provider: 'vendor-a', model: 'lite-1' })
    const b = await callTool(s, 'swarm_delegate', { description: '修 bug', prompt: 'fix', task_type: 'code-edit', reason: '范围清楚' })
    expect(b.text).toContain('档位 standard')
    expect(s.starts[1]!.agentOptions).toMatchObject({ model: 'mid-1' })
    expect(s.swarm.ledger.records.map(r => r.tier)).toEqual(['cheap', 'standard'])
  })

  it('demands a reason for strong and downgrades a weak one', async () => {
    const s = await setup()
    const weak = await callTool(s, 'swarm_delegate', { description: '设计', prompt: 'design', task_type: 'design', reason: '难' })
    expect(weak.text).toContain('档位 standard')
    expect(weak.text).toContain('需要至少')
    const ok = await callTool(s, 'swarm_delegate', { description: '设计', prompt: 'design', task_type: 'design', reason: '要在三个存储方案之间做取舍，涉及一致性推理，便宜档容易漏边界' })
    expect(ok.text).toContain('档位 strong')
  })

  it('caps strong at 2 and downgrades the third with explicit feedback (onTierFull=downgrade)', async () => {
    const s = await setup({ hold: true, swarm: { selection: { onTierFull: 'downgrade' } } })
    const reason = '跨模块根因定位，需要长链推理，便宜档做不到'
    for (let i = 0; i < 2; i++) await callTool(s, 'swarm_delegate', { description: `d${i}`, prompt: 'p', task_type: 'debug-hard', reason })
    const third = await callTool(s, 'swarm_delegate', { description: 'd3', prompt: 'p', task_type: 'debug-hard', reason })
    expect(third.text).toContain('档位 standard')
    expect(third.text).toContain('strong 档已满')
    s.release()
  })

  it('default queue-then-downgrade: a third strong task queues, then starts downgraded after downgradeAfterMs', async () => {
    const s = await setup({ hold: true, swarm: { queue: { downgradeAfterMs: 60 } } })
    const reason = '跨模块根因定位，需要长链推理，便宜档做不到'
    for (let i = 0; i < 2; i++) await callTool(s, 'swarm_delegate', { description: `d${i}`, prompt: 'p', task_type: 'debug-hard', reason })
    const third = await callTool(s, 'swarm_delegate', { description: 'd3', prompt: 'p', task_type: 'debug-hard', reason })
    expect(third.text).toContain('已排队')
    expect(third.text).toContain('strong 档已满')
    expect(third.text).toContain('仍满就自动降档启动')
    expect(s.starts).toHaveLength(2)
    // No child ends: the scheduled re-check alone downgrades it.
    await new Promise(r => setTimeout(r, 200))
    expect(s.starts).toHaveLength(3)
    expect(s.starts[2]!.agentOptions).toMatchObject({ model: 'mid-1' })
    expect(s.swarm.ledger.records.some(r => r.outcome === 'queue-started' && r.tier === 'standard')).toBe(true)
    s.release()
  })

  it('default queue-then-downgrade: a slot freed before the wait runs out keeps the requested tier', async () => {
    const s = await setup({ swarm: { queue: { downgradeAfterMs: 10_000 }, tiers: { strong: { maxConcurrent: 1 } } } })
    const reason = '跨模块根因定位，需要长链推理，便宜档做不到'
    // Scripted children finish right away; occupy the strong slot by hand to make it full, then free it.
    const root = s.swarm.rootId(s.root)
    const held = s.swarm.tracker.reserve(root, { tier: 'strong', profileId: 'pro' })
    const q = await callTool(s, 'swarm_delegate', { description: 'd', prompt: 'p', task_type: 'debug-hard', reason })
    expect(q.text).toContain('已排队')
    held.release()
    s.swarm.drain(root)
    await flush()
    expect(s.starts.at(-1)!.agentOptions).toMatchObject({ model: 'big-1' })
  })

  it('queues when the tree is full (maxActiveSubagents) and starts the task when a slot frees', async () => {
    const s = await setup({ hold: true, maxActiveSubagents: 2 })
    await callTool(s, 'swarm_delegate', { description: 'a', prompt: 'p', task_type: 'search', reason: 'r' })
    await callTool(s, 'swarm_delegate', { description: 'b', prompt: 'p', task_type: 'search', reason: 'r' })
    const third = await callTool(s, 'swarm_delegate', { description: 'c', prompt: 'p', task_type: 'search', reason: 'r' })
    expect(third.text).toContain('已排队')
    expect(s.starts).toHaveLength(2)
    s.release()
    await flush(); await flush()
    expect(s.starts.length).toBe(3)
    expect(s.swarm.ledger.records.some(r => r.outcome === 'queue-started')).toBe(true)
  })

  it('falls back to a same-class profile after a provider/quota failure and cools the route down', async () => {
    const s = await setup({ stopReason: 'error', diagnostic: '429 Too Many Requests: quota exhausted', swarm: { health: { autoRetry: true, maxRetries: 1, cooldownMs: 60_000 } } })
    await callTool(s, 'swarm_delegate', { description: 'a', prompt: 'p', task_type: 'code-edit', reason: 'r', name: 'fixer' })
    await flush(); await flush()
    expect(s.starts.map(r => r.agentOptions?.model)).toEqual(['mid-1', 'mid-x'])
    expect(s.swarm.health.healthy('vendor-a/mid-1')).toBe(false)
    // A new delegation skips the cooled-down route right away.
    await callTool(s, 'swarm_delegate', { description: 'b', prompt: 'p', task_type: 'code-edit', reason: 'r' })
    expect(s.starts.at(-1)!.agentOptions?.model).not.toBe('mid-1')
  })

  it('injects the root policy and child policy into prompt assembly, and depth facts with remaining levels', async () => {
    const s = await setup({ maxDepth: 2 })
    const rootAsm = await s.ctx.systemPrompt.assemble(assembleContextFor(s.root))
    const rootPolicy = rootAsm.sections.find(x => x.name === 'dsh-swarm:policy')!.text
    expect(rootPolicy).toContain('Pro / Flash / Flash-Lite')
    expect(rootPolicy).toContain('不为琐碎问题停下来问用户')
    const { agent: child } = await s.ctx.agents.create({ sessionId: brandString<SessionId>('child-d1'), meta: { delegationDepth: 1 } } as never)
    const childAsm = await s.ctx.systemPrompt.assemble(assembleContextFor(child))
    expect(childAsm.sections.find(x => x.name === 'dsh-swarm:policy')!.text).toContain('子代理须知')
    const depth = childAsm.contexts.find(x => x.name === 'dsh-swarm:depth')!.text
    expect(depth).toContain('你在第 1 层，子代理最多 2 层，你还能往下派 1 层（你派出的代理在第 2 层，它不能再派）')
    const { agent: leaf } = await s.ctx.agents.create({ sessionId: brandString<SessionId>('child-d2'), meta: { delegationDepth: 2 } } as never)
    const leafAsm = await s.ctx.systemPrompt.assemble(assembleContextFor(leaf))
    expect(leafAsm.contexts.find(x => x.name === 'dsh-swarm:depth')!.text).toContain('你在第 2 层，已到上限（2 层），不能再委派')
  })

  it('reads maxDepth per call: a depth-1 child may delegate only when the Host setting allows depth 2', async () => {
    const s = await setup({ maxDepth: 1 })
    const { agent: child } = await s.ctx.agents.create({ sessionId: brandString<SessionId>('child-x'), meta: { delegationDepth: 1 } } as never)
    const denied = await callTool(s, 'swarm_delegate', { description: 'x', prompt: 'p', task_type: 'search', reason: 'r' }, child)
    expect(denied.result.isError).toBe(true)
    expect(denied.text).toContain('委派深度已到上限')
  })

  it('default nativeSubagent=warn: inheriting a strong parent route runs, with a reminder attached for the next request', async () => {
    const s = await setup({ nativeTool: true, parentRoute: { provider: 'vendor-d', model: 'big-1' } })
    const r = await callTool(s, 'subagent', { description: 'x', prompt: 'p' })
    expect(r.result.isError ?? false).toBe(false)
    expect(s.starts).toHaveLength(1)
    const extra = (r.result.additionalContexts ?? []) as unknown as Array<{ content: Array<{ text?: string }>; source: { kind: string } }>
    expect(extra).toHaveLength(1)
    expect(extra[0]!.source.kind).toBe('dsh-swarm')
    expect(extra[0]!.content[0]!.text).toContain('已放行')
    expect(extra[0]!.content[0]!.text).toContain('继承你当前的模型 pro')
    expect(s.swarm.ledger.records.some(x => x.outcome === 'native-warned')).toBe(true)
    // A call with nothing to say gets no reminder.
    const cheap = await setup({ nativeTool: true, parentRoute: { provider: 'vendor-a', model: 'lite-1' } })
    const ok = await callTool(cheap, 'subagent', { description: 'x', prompt: 'p' })
    expect(ok.result.additionalContexts ?? []).toHaveLength(0)
  })

  it('nativeSubagent=guard: inheriting a strong parent route is denied with a pointer to swarm_delegate; a cheap parent passes', async () => {
    const strong = await setup({ nativeTool: true, parentRoute: { provider: 'vendor-d', model: 'big-1' }, swarm: { nativeSubagent: 'guard' } })
    const denied = await callTool(strong, 'subagent', { description: 'x', prompt: 'p' })
    expect(denied.result.isError).toBe(true)
    expect(denied.text).toContain('继承你当前的模型 pro')
    const cheap = await setup({ nativeTool: true, parentRoute: { provider: 'vendor-a', model: 'lite-1' }, swarm: { nativeSubagent: 'guard' } })
    const allowed = await callTool(cheap, 'subagent', { description: 'x', prompt: 'p' })
    expect(allowed.result.isError ?? false).toBe(false)
    expect(cheap.starts).toHaveLength(1)
  })

  it('nativeSubagent=takeover: even a compliant native call is denied, swarm_delegate still runs, and both policies say so', async () => {
    const s = await setup({ nativeTool: true, maxDepth: 2, parentRoute: { provider: 'vendor-a', model: 'lite-1' }, swarm: { nativeSubagent: 'takeover' } })
    const denied = await callTool(s, 'subagent', { description: 'x', prompt: 'p' })
    expect(denied.result.isError).toBe(true)
    expect(denied.text).toContain('nativeSubagent=takeover')
    expect(denied.text).toContain('swarm_delegate')
    expect(s.starts).toHaveLength(0)
    expect(s.swarm.ledger.records.some(x => x.outcome === 'native-denied')).toBe(true)
    const ok = await callTool(s, 'swarm_delegate', { description: 'x', prompt: 'p', task_type: 'search', reason: 'r' })
    expect(ok.result.isError ?? false).toBe(false)
    expect(s.starts).toHaveLength(1)
    expect(s.swarm.policyText(s.root)).toContain('不要调用原生 `subagent` 工具')
    const { agent: child } = await s.ctx.agents.create({ sessionId: brandString<SessionId>('child-t'), meta: { delegationDepth: 1 } } as never)
    expect(s.swarm.policyText(child)).toContain('原生 `subagent` 工具已被插件接管')
    // The same compliant call passes under guard, and neither policy mentions the takeover.
    const guard = await setup({ nativeTool: true, parentRoute: { provider: 'vendor-a', model: 'lite-1' }, swarm: { nativeSubagent: 'guard' } })
    expect(guard.swarm.policyText(guard.root)).not.toContain('接管')
  })
})
