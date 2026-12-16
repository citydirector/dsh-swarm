/**
 * Session panel and /swarm-status on the real DSH 0.3.0-rc.1 runtime: real
 * SessionStore (appendPluginRecord), real session-projection registry, real
 * command runtime, real SubagentRuntime with the scripted child provider.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import * as toolSubagent from '@deepseek-ai/dsh-tool-subagent'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mountScriptedProvider } from './scripted-provider.ts'
import * as plugin from '../src/index.ts'
import { plainConfig } from '../src/config.ts'
import type { Swarm } from '../src/swarm.ts'
import type { Appender } from '../src/panel.ts'
import { loadHostAppender, StatusPublisher } from '../src/panel.ts'
import type { SwarmStatus } from '../src/status.ts'

const contexts: Context[] = []
afterEach(async () => { for (const c of contexts.splice(0)) await c.fiber.dispose() })

const PROFILES = [
  { id: 'lite', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', strengths: { coding: 3, toolUse: 3 } },
  { id: 'flash', route: { provider: 'vendor-a', model: 'mid-1' }, tier: 'standard', strengths: { coding: 4, toolUse: 4, reasoning: 3 } },
  { id: 'pro', route: { provider: 'vendor-d', model: 'big-1' }, tier: 'strong', strengths: { reasoning: 5, coding: 5 } },
]
const REASON = '跨模块根因定位，需要长链推理，便宜档做不到'

interface Setup { ctx: Context; swarm: Swarm; root: Agent; release: () => void; warnings: string[] }

async function setup(opts: { swarm?: Record<string, unknown>; hold?: boolean; nativeTool?: boolean; parentRoute?: { provider: string; model: string }; appender?: Appender } = {}): Promise<Setup> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 8, maxDepth: 1 })
  await ctx.plugin(CommandRuntime)
  let releaseAll: () => void = () => {}
  const gate = new Promise<void>(r => { releaseAll = r })
  await mountScriptedProvider(ctx, { name: 'mock', reply: 'done', onStart: () => (opts.hold ? gate : undefined) })
  if (opts.nativeTool) await ctx.plugin(toolSubagent, { provider: 'mock', toolName: 'subagent' })
  const config = plugin.Config({ provider: 'mock', ledger: { file: '' }, catalogAutofill: false, profiles: PROFILES, ...opts.swarm } as never)
  const warnings: string[] = []
  const origWarn = ctx.logger.warn.bind(ctx.logger)
  ctx.logger.warn = ((...args: unknown[]) => { warnings.push(args.map(String).join(' ')); return origWarn(...args as [never]) }) as never
  let swarm!: Swarm
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { swarm = plugin.apply(c, config, opts.appender ? { appender: opts.appender } : {})! } })
  await swarm.whenReady()
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>(`root-${Math.random().toString(36).slice(2)}`),
    ...opts.parentRoute ? { agentOptions: opts.parentRoute } : {},
  })
  return { ctx, swarm, root: agent, release: releaseAll, warnings }
}

let call = 0
async function callTool(s: Setup, name: string, args: unknown) {
  return executeToolFixture(s.ctx, { signal: new AbortController().signal, callId: brandString<ToolCallId>(`p${++call}`), name, arguments: args, agent: s.root } as never)
}

function projected(s: Setup): SwarmStatus | null | undefined {
  const { values } = (s.ctx as unknown as { sessionProjections: { getProjections(x: unknown): { values: Record<string, unknown> } } }).sessionProjections.getProjections(s.root.session)
  return values[plugin.PROJECTION_KEY] as SwarmStatus | null | undefined
}

async function command(s: Setup, line: string): Promise<{ kind: string; text?: string }> {
  const exec = await (s.ctx as unknown as { commands: { execute(a: Agent, l: string, at: unknown[], sig: AbortSignal): Promise<{ result: { kind: string; text?: string } } | undefined> } })
    .commands.execute(s.root, line, [], new AbortController().signal)
  return exec!.result
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('session panel (swarmStatus projection fed by plugin records)', () => {
  it('pushes running, queued and downgraded children with tier occupancy to the root Session projection', async () => {
    // The queue must outlast the first read even on a loaded machine; the downgrade is then polled for.
    const s = await setup({ hold: true, swarm: { queue: { downgradeAfterMs: 400 }, panel: { debounceMs: 10 } } })
    expect(projected(s)).toBeNull()
    for (let i = 0; i < 2; i++) await callTool(s, 'swarm_delegate', { description: `strong-${i}`, prompt: 'p', task_type: 'debug-hard', reason: REASON })
    await callTool(s, 'swarm_delegate', { description: 'third', prompt: 'p', task_type: 'debug-hard', reason: REASON })
    await s.swarm.publisher!.settle()
    let v = projected(s)!
    expect(v.root).toBe(s.root.id)
    expect(v.tiers.find(t => t.tier === 'strong')).toMatchObject({ running: 2, max: 2, queued: 1 })
    expect(v.runs.map(r => r.state)).toEqual(['running', 'running', 'queued'])
    expect(v.runs[0]).toMatchObject({ profile: 'pro', model: 'vendor-d/big-1', tier: 'strong', requestedTier: 'strong', source: 'swarm' })
    expect(v.runs[2]).toMatchObject({ description: 'third', requestedTier: 'strong' })
    expect(v.ledger.map(l => l.outcome)).toEqual(['started', 'started', 'queued'])

    // queue-then-downgrade: the queued row becomes a running, downgraded row (same queuedAt, new child id).
    for (let i = 0; i < 60; i++) {
      await wait(50)
      await s.swarm.publisher!.settle()
      if (projected(s)!.runs.find(r => r.description === 'third')?.state === 'running') break
    }
    v = projected(s)!
    const third = v.runs.find(r => r.description === 'third')!
    expect(third).toMatchObject({ state: 'running', downgraded: true, requestedTier: 'strong', tier: 'standard', profile: 'flash' })
    expect(third.queuedAt).toBeTypeOf('number')
    expect(v.runs.some(r => r.state === 'queued')).toBe(false)
    expect(v.tiers.find(t => t.tier === 'strong')!.queued).toBe(0)

    s.release()
    await wait(80)
    await s.swarm.publisher!.settle()
    v = projected(s)!
    expect(v.runs.every(r => r.state === 'ended')).toBe(true)
    expect(v.runs.every(r => typeof r.endedAt === 'number' && r.stopReason === 'completed')).toBe(true)
    expect(v.tiers.every(t => t.running === 0)).toBe(true)
  })

  it('writes ignorable plugin records outside the model-visible surface, and skips unchanged snapshots', async () => {
    const s = await setup({ swarm: { panel: { debounceMs: 10 } } })
    await callTool(s, 'swarm_delegate', { description: 'look', prompt: 'p', task_type: 'search', reason: '只读' })
    // Poll instead of a fixed delay: under a loaded full run the debounced publish can land late.
    for (let i = 0; i < 40 && s.swarm.publisher!.state.appended === 0; i++) await wait(50)
    await s.swarm.publisher!.settle()
    const before = s.swarm.publisher!.state.appended
    expect(before).toBeGreaterThan(0)
    expect(await s.swarm.publisher!.publish(s.root.id)).toBe(false)
    expect(s.swarm.publisher!.state.appended).toBe(before)

    // The lazily imported writer is the Host's own module instance (class-private brand check).
    expect(await loadHostAppender()).toBe(appendPluginRecord)
    const events = await s.root.session.readEvents() as unknown as Array<{ type: string; seq: number; ignorable?: true }>
    const records = events.filter(e => e.type === plugin.STATUS_RECORD)
    expect(records.length).toBe(before)
    for (const e of records) {
      expect(e.ignorable).toBe(true)
      expect(pluginRecordOf(e as never)?.type).toBe(plugin.STATUS_RECORD)
      expect(s.root.session.surface.nodes as readonly number[]).not.toContain(e.seq)
    }
  })

  it('lists native children and the native guard reminder', async () => {
    const s = await setup({ nativeTool: true, parentRoute: { provider: 'vendor-d', model: 'big-1' }, swarm: { panel: { debounceMs: 10 } } })
    await callTool(s, 'subagent', { description: 'x', prompt: 'p' })
    await wait(80)
    await s.swarm.publisher!.settle()
    const v = projected(s)!
    expect(v.warnings).toHaveLength(1)
    expect(v.warnings[0]).toMatchObject({ outcome: 'native-warned' })
    expect(v.warnings[0]!.text).toContain('继承你当前的模型 pro')
    // The scripted backend is external (no local Agent): listed under the parent's tree, no tier slot.
    const native = v.runs.find(r => r.source === 'native')!
    expect(native).toMatchObject({ state: 'ended', model: 'mock', depth: 1, stopReason: 'completed' })
  })

  it('panel.enabled=false: no projection, no records; /swarm-status still answers', async () => {
    const s = await setup({ swarm: { panel: { enabled: false } } })
    expect(s.swarm.publisher).toBeUndefined()
    await callTool(s, 'swarm_delegate', { description: 'look', prompt: 'p', task_type: 'search', reason: '只读' })
    await wait(50)
    expect(projected(s)).toBeUndefined()
    expect((await s.root.session.readEvents()).some(e => (e.type as string) === plugin.STATUS_RECORD)).toBe(false)
    const out = await command(s, '/swarm-status')
    expect(out.kind).toBe('success')
    expect(out.text).toContain('cheap 0/6')
    expect(out.text).toContain('「look」 · 结束 · lite (vendor-a/lite-1)')
    expect(out.text).toContain('会话面板已关闭')
  })

  it('an append failure is contained: one warning, the dispatch still works, /swarm-status reports it', async () => {
    const s = await setup({ appender: () => { throw new Error('session not entered') }, swarm: { panel: { debounceMs: 10 } } })
    const r = await callTool(s, 'swarm_delegate', { description: 'look', prompt: 'p', task_type: 'search', reason: '只读' })
    expect(r.isError ?? false).toBe(false)
    await wait(80)
    await s.swarm.publisher!.settle()
    await s.swarm.publisher!.publish(s.root.id)
    // Default language zh: the warning is written in Chinese.
    expect(s.warnings.filter(w => w.includes('面板更新')).length).toBe(1)
    const out = await command(s, '/swarm-status')
    expect(out.text).toContain('会话面板最近一次更新失败：session not entered')
  })
})

describe('panel config', () => {
  it('is on by default with small, bounded records', () => {
    const config = plainConfig(plugin.Config({} as never)) as unknown as { panel: unknown }
    expect(config.panel).toEqual({ enabled: true, recent: 10, keepEnded: 10, debounceMs: 500 })
  })
})

describe('/swarm-status', () => {
  it('renders the same snapshot as text and as JSON', async () => {
    const s = await setup({ hold: true, swarm: { queue: { downgradeAfterMs: 60_000 } } })
    for (let i = 0; i < 3; i++) await callTool(s, 'swarm_delegate', { description: `strong-${i}`, prompt: 'p', task_type: 'debug-hard', reason: REASON })
    const text = await command(s, '/swarm-status')
    expect(text.kind).toBe('success')
    expect(text.text).toContain('strong 2/2 排队1')
    expect(text.text).toContain('「strong-2」 · 排队')
    expect(text.text).toContain('pro (vendor-d/big-1)')
    expect(text.text).toContain('最近分派台账（3 条）')
    const json = await command(s, '/swarm-status json')
    const status = JSON.parse(json.text!) as SwarmStatus
    expect(plugin.isSwarmStatus(status)).toBe(true)
    expect(status.runs).toHaveLength(3)
    expect((await command(s, '/swarm-status nope')).kind).toBe('error')
    s.release()
  })
})

describe('StatusPublisher lifecycle', () => {
  const appender: Appender = () => {}

  it('contains a throwing snapshot: one warning, no rejection', async () => {
    const warnings: string[] = []
    const pub = new StatusPublisher({ debounceMs: 1, appender, warn: w => warnings.push(w), snapshot: () => { throw new Error('inactive context') } })
    await expect(pub.publish('root-1')).resolves.toBe(false)
    await expect(pub.publish('root-1')).resolves.toBe(false)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('inactive context')
  })

  it('does not take a snapshot when disposed while the appender loads', async () => {
    let calls = 0
    let release!: (a: Appender) => void
    const slow = new Promise<Appender>(r => { release = r })
    const pub = new StatusPublisher({ debounceMs: 1, appender: slow, warn: () => {}, snapshot: () => { calls++; return undefined } })
    const pending = pub.publish('root-1')
    pub.dispose()
    release(appender)
    await expect(pending).resolves.toBe(false)
    expect(calls).toBe(0)
  })
})
