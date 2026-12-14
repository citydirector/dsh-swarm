/**
 * Reasoning effort on the real DSH 0.3.0-rc.1 runtime.
 * - Scripted (external) provider: the effort dsh-swarm puts into the
 *   SubagentStartRequest.agentOptions, the ledger, the native guard, the schema.
 * - Real local spawn backend + a mock LLM adapter that advertises efforts per
 *   model: the child Agent's resolved options and the effort on its actual LLM
 *   request, inheritance into a grandchild started by native `subagent`, and
 *   ceilings for a grandchild started by `swarm_delegate`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { SubagentRunInfo, SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import * as toolSubagent from '@deepseek-ai/dsh-tool-subagent'
import * as spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mountScriptedProvider } from './scripted-provider.ts'
import * as plugin from '../src/index.ts'
import type { Swarm } from '../src/swarm.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c() })

const REASON20 = '要在三种一致性方案之间推理取舍，便宜档和低强度都容易漏掉边界条件'
let call = 0
async function callTool(ctx: Context, name: string, args: unknown, agent: Agent) {
  const result = await executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`e${++call}`),
    name,
    arguments: args,
    agent,
  } as never)
  const text = ((result.content ?? []) as Array<{ type: string; text?: string }>).filter(b => b.type === 'text').map(b => b.text).join('')
  return { result, text }
}
const waitFor = async (cond: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 10)) }
}

// ── scripted (external) provider ──────────────────────────────────────────

const SCRIPTED_PROFILES = [
  { id: 'lite', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', efforts: ['off', 'low', 'high', 'max'], strengths: { coding: 3, toolUse: 3 } },
  { id: 'flash', route: { provider: 'vendor-a', model: 'mid-1' }, tier: 'standard', efforts: ['minimal', 'low', 'medium', 'high'], strengths: { coding: 4, toolUse: 4, reasoning: 3 } },
  { id: 'pro', route: { provider: 'vendor-d', model: 'big-1' }, tier: 'strong', efforts: ['low', 'medium', 'high'], strengths: { reasoning: 5, coding: 5 } },
]

async function scripted(swarmOver: Record<string, unknown> = {}, parentRoute?: Record<string, string>, nativeTool = false) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 8, maxDepth: 2 })
  const starts: SubagentStartRequest[] = []
  await mountScriptedProvider(ctx, { name: 'mock', reply: 'done', onStart: (r) => { starts.push(r); return new Promise<void>(() => {}) } })
  if (nativeTool) await ctx.plugin(toolSubagent, { provider: 'mock', toolName: 'subagent', modelSelection: true })
  const config = plugin.Config({ provider: 'mock', ledger: { file: '' }, catalogAutofill: false, profiles: SCRIPTED_PROFILES, ...swarmOver } as never)
  let swarm!: Swarm
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { swarm = plugin.apply(c, config)! } })
  await swarm.whenReady()
  const { agent: root } = await ctx.agents.create({ sessionId: brandString<SessionId>(`root-${Math.random().toString(36).slice(2)}`), ...parentRoute ? { agentOptions: parentRoute } : {} } as never)
  return { ctx, swarm, root, starts }
}

describe('effort with the scripted provider (rc.1 runtime)', () => {
  it('puts the chosen effort into agentOptions.reasoningEffort, reports mapping, and records it in the ledger', async () => {
    const s = await scripted()
    const a = await callTool(s.ctx, 'swarm_delegate', { description: '找调用点', prompt: 'p', task_type: 'search', reason: '只读检索' }, s.root)
    expect(a.text).toContain('思考强度 low（默认 low）')
    expect(s.starts[0]!.agentOptions).toEqual({ provider: 'vendor-a', model: 'lite-1', reasoningEffort: 'low' })
    const b = await callTool(s.ctx, 'swarm_delegate', { description: '检索', prompt: 'p', task_type: 'search', reason: '只读检索', reasoning_effort: 'medium' }, s.root)
    expect(b.text).toContain('lite 不支持 medium，就近映射到 low')
    const c = await callTool(s.ctx, 'swarm_delegate', { description: '设计', prompt: 'p', task_type: 'design', reason: REASON20 }, s.root)
    expect(s.starts[2]!.agentOptions).toEqual({ provider: 'vendor-d', model: 'big-1', reasoningEffort: 'high' })
    expect(c.text).toContain('有效成本 25')
    const rec = s.swarm.ledger.records.filter(r => r.outcome === 'started')
    expect(rec.map(r => [r.effort, r.requestedEffort, r.effortSource, r.highEffort])).toEqual([
      ['low', 'low', 'default', false], ['low', 'medium', 'explicit', false], ['high', 'high', 'default', true],
    ])
    expect(s.swarm.tracker.highLoad(s.swarm.rootId(s.root))).toBe(1)
  })

  it('lists configured per-profile efforts in the swarm_delegate schema', async () => {
    const s = await scripted()
    await new Promise(r => setTimeout(r, 20))
    const p = s.ctx.tools.get('swarm_delegate')!.parameters as { properties: Record<string, { enum?: string[]; description?: string }> }
    expect(p.properties.reasoning_effort!.enum).toContain('high')
    expect(p.properties.reasoning_effort!.description).toContain('lite: off/low/high/max')
  })

  it('a depth-1 child is capped by its own effort (childNotAboveParent) and sees its range in the depth note', async () => {
    const s = await scripted()
    const { agent: child } = await s.ctx.agents.create({
      sessionId: brandString<SessionId>(`child-${Math.random().toString(36).slice(2)}`), meta: { delegationDepth: 1 },
      agentOptions: { provider: 'vendor-a', model: 'mid-1', reasoningEffort: 'low' },
    } as never)
    const asm = await s.ctx.systemPrompt.assemble(assembleContextFor(child))
    const depth = asm.contexts.find(x => x.name === 'dsh-swarm:depth')!.text
    expect(depth).toContain('你自己的思考强度 low')
    expect(depth).toContain('最高 low（子级不高于父级）')
    const r = await callTool(s.ctx, 'swarm_delegate', { description: 'x', prompt: 'p', task_type: 'review', reason: '独立审查', reasoning_effort: 'high' }, child)
    expect(r.text).toContain('超过上限 low（子级不高于父级）')
    expect(s.starts.at(-1)!.agentOptions?.reasoningEffort).toBe('low')
  })

  it('native subagent inheriting a high effort: allowed by default, denied with nativeInheritedHigh=deny (nativeSubagent=guard)', async () => {
    const route = { provider: 'vendor-a', model: 'mid-1', reasoningEffort: 'high' }
    const allow = await scripted({}, route, true)
    const ok = await callTool(allow.ctx, 'subagent', { description: 'x', prompt: 'p' }, allow.root)
    expect(ok.result.isError ?? false).toBe(false)
    const deny = await scripted({ nativeSubagent: 'guard', effort: { nativeInheritedHigh: 'deny' } }, route, true)
    const no = await callTool(deny.ctx, 'subagent', { description: 'x', prompt: 'p' }, deny.root)
    expect(no.result.isError).toBe(true)
    expect(no.text).toContain('继承你当前的思考强度 high')
    // An explicit lower effort passes the guard (whatever the runtime then says about the route).
    const low = await callTool(deny.ctx, 'subagent', { description: 'x', prompt: 'p', provider: 'vendor-a', model: 'mid-1', reasoning_effort: 'low' }, deny.root)
    expect(low.text).not.toContain('dsh-swarm')
  })
})

// ── real local spawn backend + mock LLM adapter ───────────────────────────

class EffortAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  constructor(private readonly reasoning: Record<string, { efforts: string[]; defaultEffort?: string }>) { super() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const r = this.reasoning[model]
    return Promise.resolve({
      provider, id: model, name: model,
      ...r ? { reasoning: { efforts: r.efforts.map(id => ({ id, name: id })), ...r.defaultEffort ? { defaultEffort: r.defaultEffort } : {} } } : {},
    } as never)
  }
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    await new Promise<void>((_resolve, reject) => {
      if (options.signal?.aborted) { reject(new Error('aborted')); return }
      options.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
  }
}

async function local() {
  const ctx = new Context()
  const dir = await mkdtemp(join(tmpdir(), 'dsh-swarm-effort-'))
  cleanups.push(async () => { await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: dir })
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 8, maxDepth: 2 })
  await ctx.plugin(spawn, { providerName: 'spawn' })
  const adapter = new EffortAdapter({
    big: { efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' },
    small: { efforts: ['off', 'low', 'high', 'max'], defaultEffort: 'high' },
  })
  ctx.llm.registerAdapter(['mockp'], adapter)
  await ctx.plugin(toolSubagent, { provider: 'spawn', toolName: 'subagent', modelSelection: true })
  const config = plugin.Config({
    provider: 'spawn', ledger: { file: '' }, catalogAutofill: true, denyInheritedStrong: false,
    tiers: { strong: { maxConcurrent: 4 } },
    profiles: [
      { id: 'small', route: { provider: 'mockp', model: 'small' }, tier: 'cheap', strengths: { coding: 3 } },
      { id: 'big', route: { provider: 'mockp', model: 'big' }, tier: 'strong', strengths: { reasoning: 5, coding: 5 } },
    ],
  } as never)
  let swarm!: Swarm
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { swarm = plugin.apply(c, config)! } })
  await swarm.whenReady()
  const started: SubagentRunInfo[] = []
  ctx.on('subagent/start', info => { started.push(info) })
  const { agent: root } = await ctx.agents.create({
    sessionId: brandString<SessionId>('root-local'),
    agentOptions: { provider: 'mockp', model: 'big', reasoningEffort: 'high' },
  } as never)
  return { ctx, swarm, root, adapter, started }
}

describe('effort on the real local spawn backend (rc.1 runtime, mock LLM)', () => {
  it('reaches the child Agent options and its LLM request; grandchildren inherit (native) or are capped (swarm_delegate)', async () => {
    const s = await local()
    const agentOf = (i: number) => s.ctx.agents.get(s.started[i]!.id)!
    // Catalog autofill read the adapter's efforts.
    expect(s.swarm.profiles.find(p => p.id === 'small')).toMatchObject({ efforts: ['off', 'low', 'high', 'max'], defaultEffort: 'high', provenance: { efforts: 'catalog' } })

    // 1. root → design: strong@high (default for design), reason long enough.
    const a = await callTool(s.ctx, 'swarm_delegate', { description: '设计', prompt: 'p', task_type: 'design', reason: REASON20, name: 'designer' }, s.root)
    expect(a.result.isError ?? false).toBe(false)
    await waitFor(() => s.started.length === 1 && s.adapter.requests.length === 1)
    const childA = agentOf(0)
    expect(childA.options).toMatchObject({ provider: 'mockp', model: 'big', reasoningEffort: 'high', subagentDepth: 1 })
    expect(s.adapter.requests[0]!.reasoningEffort).toBe('high')
    // Not counted twice by subagent/start (reserved child id).
    expect(s.swarm.tracker.tierLoad(s.swarm.rootId(s.root), 'strong')).toBe(1)

    // 2. root → search with an unsupported explicit effort: small has no medium → low.
    const b = await callTool(s.ctx, 'swarm_delegate', { description: '检索', prompt: 'p', task_type: 'search', reason: '只读检索', reasoning_effort: 'medium' }, s.root)
    expect(b.text).toContain('small 不支持 medium，就近映射到 low')
    await waitFor(() => s.started.length === 2 && s.adapter.requests.length === 2)
    expect(agentOf(1).options).toMatchObject({ model: 'small', reasoningEffort: 'low' })
    expect(s.adapter.requests[1]!.reasoningEffort).toBe('low')

    // 3. child A (depth 1, big@high) → native subagent without route/effort: rc.1 inherits route + effort.
    const g1 = await callTool(s.ctx, 'subagent', { description: '孙', prompt: 'p' }, childA)
    expect(g1.result.isError ?? false).toBe(false)
    await waitFor(() => s.started.length === 3 && s.adapter.requests.length === 3)
    expect(agentOf(2).options).toMatchObject({ provider: 'mockp', model: 'big', reasoningEffort: 'high', subagentDepth: 2 })
    expect(s.adapter.requests[2]!.reasoningEffort).toBe('high')
    // Allowed by default, but counted as high effort.
    expect(s.swarm.tracker.highLoad(s.swarm.rootId(s.root))).toBe(2)
    expect(s.swarm.ledger.records.some(r => r.outcome === 'native-allowed' && r.effort === 'high' && r.highEffort)).toBe(true)
    // The session panel lists the local native grandchild with its profile, route and inherited effort.
    const panel = s.swarm.status(s.swarm.rootId(s.root))
    expect(panel.runs.find(r => r.source === 'native')).toMatchObject({ state: 'running', model: 'mockp/big', effort: 'high', depth: 2 })
    expect(panel.high.running).toBe(2)

    // 4. child A → swarm_delegate debug-hard asking for max: capped by depth-2 ceiling (medium) and by its parent (high).
    const asm = await s.ctx.systemPrompt.assemble(assembleContextFor(childA))
    expect(asm.contexts.find(x => x.name === 'dsh-swarm:depth')!.text).toContain('最高 medium（深度 2 上限）')
    const g2 = await callTool(s.ctx, 'swarm_delegate', { description: '孙2', prompt: 'p', task_type: 'debug-hard', reason: REASON20, reasoning_effort: 'max' }, childA)
    expect(g2.text).toContain('超过上限 medium（深度 2 上限）')
    await waitFor(() => s.started.length === 4 && s.adapter.requests.length === 4)
    expect(agentOf(3).options).toMatchObject({ model: 'big', reasoningEffort: 'medium', subagentDepth: 2 })
    expect(s.adapter.requests[3]!.reasoningEffort).toBe('medium')

    // 5. rc.1: an explicit route without reasoning_effort clears the parent's effort, even on the same route;
    //    the LLM runtime then materializes the model default (small: high) on the request.
    const childB = agentOf(1) // small@low, depth 1
    const g3 = await callTool(s.ctx, 'subagent', { description: '孙3', prompt: 'p', provider: 'mockp', model: 'small' }, childB)
    expect(g3.result.isError ?? false).toBe(false)
    await waitFor(() => s.started.length === 5 && s.adapter.requests.length === 5)
    expect(agentOf(4).options.reasoningEffort).toBeUndefined()
    expect(s.adapter.requests[4]!.reasoningEffort).toBe('high')
  })
})
