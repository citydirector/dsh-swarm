/**
 * Measured usage and structured reports on the real DSH 0.3.0-rc.1 runtime (SubagentRuntime,
 * scripted child provider). The scripted children have no local Agent, so their Session is
 * supplied through the `sessionOf` seam: a fake log the test appends usage events to, the
 * same shape the Host writes (`assistant/message` usage, `assistant/attempt` stream usage).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mountScriptedProvider } from './scripted-provider.ts'
import * as plugin from '../src/index.ts'
import type { DelegateResult, Swarm } from '../src/swarm.ts'
import type { EventLike, SessionLike } from '../src/usage.ts'
import { RESULT_SCHEMA } from '../src/structured.ts'

const contexts: Context[] = []
afterEach(async () => { for (const c of contexts.splice(0)) await c.fiber.dispose() })

// lite: cost derived from a price with a cache-read price: (3·1 + 2)/4 = 1.25 → 1.3 at h = 0.
const LITE = { id: 'lite', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', price: { input: 1, output: 2, cacheRead: 0.1 }, strengths: { coding: 3, toolUse: 3 } }
const OTHERS = [
  { id: 'flash', route: { provider: 'vendor-a', model: 'mid-1' }, tier: 'standard', strengths: { coding: 4, toolUse: 4, reasoning: 3 } },
  { id: 'pro', route: { provider: 'vendor-d', model: 'big-1' }, tier: 'strong', strengths: { reasoning: 5, coding: 5 } },
]

class FakeSession implements SessionLike {
  readonly events: EventLike[] = []
  async readEvents(from = 0): Promise<readonly EventLike[]> { return this.events.filter(e => (e.seq ?? 0) >= from) }
  message(n: number, usage = { inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 0, outputTokens: 10 }): this {
    for (let i = 0; i < n; i++) this.events.push({ type: 'assistant/message', seq: this.events.length, data: { turn: 1, step: i, message: { role: 'assistant', content: [], source: { provider: 'vendor-a', model: 'lite-1' } }, stream: [], usage } })
    return this
  }
}

interface Setup { ctx: Context; swarm: Swarm; root: Agent; starts: SubagentStartRequest[]; release: () => void; session(childId: string): FakeSession; file: string }

/**
 * `hostLike`: model the Host's settlement order. The Agent registry drops the child before its activation
 * settles, so `sessionOf` stops answering once released; the log stays readable by id (`readLog`).
 */
async function setup(opts: { swarm?: Record<string, unknown>; lite?: Record<string, unknown>; capabilities?: Record<string, boolean>; hostLike?: boolean } = {}): Promise<Setup> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 8, maxDepth: 1 })
  const starts: SubagentStartRequest[] = []
  let releaseAll: () => void = () => {}
  const gate = new Promise<void>(r => { releaseAll = r })
  await mountScriptedProvider(ctx, { name: 'mock', reply: 'done', ...opts.capabilities ? { capabilities: opts.capabilities } : {}, onStart: (request) => { starts.push(request); return gate } })
  const file = join(mkdtempSync(join(tmpdir(), 'swarm-usage-host-')), 'usage.json')
  const { usage, ...rest } = (opts.swarm ?? {}) as { usage?: Record<string, unknown> }
  const config = plugin.Config({ provider: 'mock', ledger: { file: '' }, catalogAutofill: false, profiles: [{ ...LITE, ...opts.lite }, ...OTHERS], usage: { file, ...usage }, ...rest } as never)
  const sessions = new Map<string, FakeSession>()
  const session = (id: string) => { let s = sessions.get(id); if (!s) { s = new FakeSession(); sessions.set(id, s) } return s }
  let released = false
  const sessionOf = (id: string) => (opts.hostLike && released ? undefined : session(id))
  const readLog = opts.hostLike ? async (id: string) => ({ inheritedEventCount: 0, events: session(id).events }) : undefined
  let swarm!: Swarm
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { swarm = plugin.apply(c, config, { sessionOf, ...readLog ? { readLog } : {} })! } })
  await swarm.whenReady()
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>(`root-${Math.random().toString(36).slice(2)}`) })
  return { ctx, swarm, root: agent, starts, release: () => { released = true; releaseAll() }, session, file }
}

const ARGS = { description: 'look', prompt: 'find it', task_type: 'search', reason: '只读检索' }
type Activation = Extract<DelegateResult, { kind: 'activation' }>
const delegate = async (s: Setup, extra: Record<string, unknown> = {}) => (await s.swarm.delegate({ ...ARGS, ...extra } as never, s.root, new AbortController().signal)) as Activation
const childOf = (s: Setup, r: Activation) => s.swarm.status(s.root.id).runs.find(x => x.name === r.name)!.id
const liteOf = (s: Setup) => s.swarm.profilesFor(s.root.id).find(p => p.id === 'lite')!
const until = async (ok: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise(r => setTimeout(r, 10)) }

describe('measured usage on the real runtime', () => {
  it('a running child\'s finished steps reach the next routing decision, are counted once, and onSettled folds the rest and saves', async () => {
    const s = await setup()
    const first = await delegate(s)
    expect(first.profile).toBe('lite')
    expect(first.cache_hit).toEqual({ ratio: 0, source: 'default' })
    const child = s.session(childOf(s, first)).message(25)
    // The next decision folds the 25 steps first: the session window has enough samples.
    const second = await delegate(s, { description: 'look again' })
    expect(second.cache_hit).toEqual({ ratio: 0.9, source: 'session', calls: 25 })
    expect(second.notes.join('\n')).toContain('缓存命中率 0.9（来源 session，25 次调用）')
    // Effective input 0.1·1 + 0.9·0.1 = 0.19 → (0.57 + 2)/4 = 0.6425 → 0.6; the shared profile keeps 1.3.
    expect(liteOf(s).cost).toBe(0.6)
    expect(s.swarm.profiles.find(p => p.id === 'lite')!.cost).toBe(1.3)
    // Folding again changes nothing (cursor), from routing or from the panel.
    // Two concurrent folds plus a panel read (which never folds).
    await Promise.all([s.swarm.refreshUsage(s.root.id), s.swarm.refreshUsage(s.root.id)]); s.swarm.status(s.root.id)
    expect(s.swarm.usage.store.get('lite')!.calls).toBe(25)
    expect(s.swarm.usage.window(s.root.id, 'lite')!.calls).toBe(25)
    const usage = s.swarm.status(s.root.id).usage!
    const row = usage.rows.find(r => r.name === first.name)!
    expect(row).toMatchObject({ calls: 25, input: 2500, cacheRead: 22500, output: 250, hit: 0.9, profile: 'lite', ended: false })
    // 2500·1 + 22500·0.1 + 250·2 = 5250 per million.
    expect(row.cost).toBeCloseTo(0.00525, 9)
    expect(usage.total.calls).toBe(25)
    // One more step that no decision folded: onSettled must fold it, then save the global totals.
    child.message(1)
    expect(s.swarm.usage.store.saves).toBe(0)
    s.release()
    await until(() => s.swarm.usage.store.saves >= 1)
    expect(s.swarm.usage.store.get('lite')!.calls).toBe(26)
    expect(s.swarm.usage.store.saves).toBeGreaterThanOrEqual(1)
    const saved = JSON.parse(readFileSync(s.file, 'utf8')) as { profiles: Record<string, { calls: number; cacheReadTokens: number }> }
    expect(saved.profiles.lite).toMatchObject({ calls: 26, cacheReadTokens: 26 * 900 })
    expect(readdirSync(join(s.file, '..')).filter(f => f.endsWith('.tmp'))).toEqual([])
    expect(s.swarm.status(s.root.id).usage!.rows.every(r => r.ended)).toBe(true)
  })

  it('the final fold reads the log by id when the child already left the Agent registry (no routing in between)', async () => {
    const s = await setup({ hostLike: true })
    const first = await delegate(s)
    s.session(childOf(s, first)).message(3)
    s.release()
    await until(() => s.swarm.usage.store.saves >= 1)
    expect(s.swarm.usage.store.get('lite')!.calls).toBe(3)
    const row = s.swarm.status(s.root.id).usage!.rows.find(r => r.name === first.name)!
    expect(row).toMatchObject({ calls: 3, cacheRead: 2700, ended: true })
    expect(row.unknown).toBeUndefined()
    const saved = JSON.parse(readFileSync(s.file, 'utf8')) as { profiles: Record<string, { calls: number }> }
    expect(saved.profiles.lite!.calls).toBe(3)
  })

  it('the panel only reads what was folded: status() never reads child sessions', async () => {
    const s = await setup()
    const first = await delegate(s)
    s.session(childOf(s, first)).message(5)
    expect(s.swarm.status(s.root.id).usage!.rows[0]!.calls).toBe(0)
    await s.swarm.refreshUsage(s.root.id)
    expect(s.swarm.status(s.root.id).usage!.rows[0]!.calls).toBe(5)
    s.release()
  })

  it('a session window below minCalls is not used', async () => {
    const s = await setup()
    const first = await delegate(s)
    s.session(childOf(s, first)).message(10)
    const second = await delegate(s, { description: 'again' })
    expect(second.cache_hit).toEqual({ ratio: 0, source: 'default' })
    expect(liteOf(s)).toBe(s.swarm.profiles.find(p => p.id === 'lite'))
    s.release()
  })

  it('a hand-written global 0 beats a high measured ratio', async () => {
    const s = await setup({ swarm: { usage: { cacheHitRatio: 0 } } })
    const first = await delegate(s)
    s.session(childOf(s, first)).message(25)
    const second = await delegate(s, { description: 'again' })
    expect(second.cache_hit).toEqual({ ratio: 0, source: 'user-global' })
    expect(s.swarm.profilesFor(s.root.id)).toBe(s.swarm.profiles)
    expect(liteOf(s).cost).toBe(1.3)
    s.release()
  })

  it('a profile\'s hand-written ratio beats the global one', async () => {
    const s = await setup({ swarm: { usage: { cacheHitRatio: 0 } }, lite: { cacheHitRatio: 0.5 } })
    const first = await delegate(s)
    expect(first.cache_hit).toEqual({ ratio: 0.5, source: 'user-profile' })
    // 0.5·1 + 0.5·0.1 = 0.55 → (1.65 + 2)/4 = 0.9125 → 0.9.
    expect(liteOf(s).cost).toBe(0.9)
    s.release()
  })

  it('a hand-written cost is used as written, whatever the hit ratio', async () => {
    const s = await setup({ lite: { cost: 1, cacheHitRatio: 0.9 } })
    const first = await delegate(s)
    s.session(childOf(s, first)).message(25)
    const second = await delegate(s, { description: 'again' })
    expect(second.cache_hit).toBeUndefined()
    expect(liteOf(s)).toBe(s.swarm.profiles.find(p => p.id === 'lite'))
    expect(liteOf(s).cost).toBe(1)
    s.release()
  })

  it('releases session-level usage when the root agent is disposed', async () => {
    const s = await setup()
    const first = await delegate(s)
    s.session(childOf(s, first)).message(3)
    await s.swarm.refreshUsage(s.root.id)
    expect(s.swarm.usage.window(s.root.id, 'lite')!.calls).toBe(3)
    s.swarm.forgetRoot(s.root.id)
    expect([s.swarm.usage.window(s.root.id, 'lite'), s.swarm.usage.children(s.root.id).length, s.swarm.usage.following(s.root.id)]).toEqual([undefined, 0, 0])
    expect(s.swarm.usage.store.get('lite')!.calls).toBe(3)
    s.release()
  })

  it('writes nothing when nothing was measured', async () => {
    const s = await setup()
    await delegate(s)
    s.release()
    await new Promise(r => setTimeout(r, 50))
    expect([s.swarm.usage.store.saves, existsSync(s.file)]).toEqual([0, false])
  })
})

describe('structured reports (result.structured)', () => {
  const text = (r: SubagentStartRequest) => r.prompt.map(b => (b.type === 'text' ? (b as { text: string }).text : '')).join('')

  it('off (default): no outputSchema, prompt unchanged', async () => {
    const s = await setup()
    const r = await delegate(s)
    expect(s.starts[0]!.outputSchema).toBeUndefined()
    expect(text(s.starts[0]!)).toContain('find it')
    expect(text(s.starts[0]!)).not.toContain('structured_output')
    expect(r.structured).toBeUndefined()
    s.release()
  })

  it('on with a provider that supports outputSchema: passes the report schema and asks for structured_output', async () => {
    const s = await setup({ swarm: { result: { structured: true } } })
    const r = await delegate(s)
    expect(s.starts[0]!.outputSchema).toEqual(RESULT_SCHEMA)
    const schema = s.starts[0]!.outputSchema as unknown as typeof RESULT_SCHEMA
    expect(schema.required).toEqual(['status', 'summary'])
    expect(schema.properties.status.enum).toEqual(['done', 'partial', 'blocked', 'failed'])
    expect(Object.keys(schema.properties).sort()).toEqual(['changes', 'escalations', 'evidence', 'next', 'report', 'status', 'summary', 'unverified'])
    expect(text(s.starts[0]!)).toMatch(/find it\n\n\[dsh-swarm\] .*structured_output/s)
    expect(r.structured).toBe(true)
    s.release()
  })

  it('on with a provider without outputSchema: not passed, and the notes say so', async () => {
    const s = await setup({ swarm: { result: { structured: true } }, capabilities: { outputSchema: false } })
    const r = await delegate(s)
    expect(s.starts[0]!.outputSchema).toBeUndefined()
    expect(text(s.starts[0]!)).not.toContain('structured_output')
    expect(r.notes.join('\n')).toContain('不支持 outputSchema')
    expect(r.structured).toBeUndefined()
    s.release()
  })
})
