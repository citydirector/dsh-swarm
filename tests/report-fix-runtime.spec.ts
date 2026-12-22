/**
 * Regression tests for runtime fixes: worktree naming and cleanup, queue drain, root policy stability, retry and
 * failure classification, native guard, schema enum, load ordering, merge, logging, time source and bookkeeping.
 * The runtime tests use the real rc.1 packages with the scripted child provider (see host.spec.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import * as toolSubagent from '@deepseek-ai/dsh-tool-subagent'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mountScriptedProvider } from './scripted-provider.ts'
import * as plugin from '../src/index.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'
import type { DelegateResult } from '../src/swarm.ts'
import type { CatalogReader } from '../src/profiles.ts'
import { createWorktree, mergeSerial, removeWorktree, runGit } from '../src/isolation.ts'
import type { GitRunner } from '../src/isolation.ts'
import { LoadTracker, ensureRunDir } from '../src/state.ts'
import { PluginLog } from '../src/plugin-log.ts'
import { StatusPublisher } from '../src/panel.ts'
import { formatStatus } from '../src/status.ts'
import type { EventLike, SessionLike } from '../src/usage.ts'

const contexts: Context[] = []
afterEach(async () => { for (const c of contexts.splice(0)) await c.fiber.dispose() })

const PROFILES = [
  { id: 'lite', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', strengths: { coding: 3, toolUse: 3 } },
  { id: 'lite-b', route: { provider: 'vendor-b', model: 'small-2' }, tier: 'cheap', strengths: { coding: 2, toolUse: 3 } },
  { id: 'flash', route: { provider: 'vendor-a', model: 'mid-1' }, tier: 'standard', strengths: { coding: 4, toolUse: 4, reasoning: 3 } },
  { id: 'flash-b', route: { provider: 'vendor-c', model: 'mid-x' }, tier: 'standard', strengths: { coding: 4, toolUse: 3, reasoning: 3 } },
  { id: 'pro', route: { provider: 'vendor-d', model: 'big-1' }, tier: 'strong', strengths: { reasoning: 5, coding: 5 } },
]
const LONG_REASON = '跨模块根因定位，需要长链推理，便宜档做不到'
const rand = () => Math.random().toString(36).slice(2)

interface Opts {
  swarm?: Record<string, unknown>
  profiles?: unknown[]
  maxActiveSubagents?: number
  maxDepth?: number
  reply?: string
  stopReason?: 'completed' | 'error'
  diagnostic?: string
  hold?: boolean
  onStart?: (request: SubagentStartRequest) => void
  nativeTool?: boolean
  parentRoute?: { provider: string; model: string }
  now?: () => number
  cwd?: string
  sessionOf?: (id: string) => SessionLike | undefined
}

async function setup(opts: Opts = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: opts.maxActiveSubagents ?? 8, maxDepth: opts.maxDepth ?? 1 })
  const starts: SubagentStartRequest[] = []
  let release: () => void = () => {}
  const gate = new Promise<void>(r => { release = r })
  await mountScriptedProvider(ctx, {
    name: 'mock',
    reply: opts.reply ?? 'done',
    ...opts.stopReason ? { stopReason: opts.stopReason } : {},
    ...opts.diagnostic ? { diagnostic: opts.diagnostic } : {},
    onStart: (request) => { starts.push(request); opts.onStart?.(request); return opts.hold ? gate : undefined },
  })
  if (opts.nativeTool) await ctx.plugin(toolSubagent, { provider: 'mock', toolName: 'subagent', modelSelection: true })
  const config = plugin.Config({ provider: 'mock', ledger: { file: '' }, log: { file: '' }, usage: { file: '' }, catalogAutofill: false, profiles: opts.profiles ?? PROFILES, ...opts.swarm } as never)
  let swarm!: Swarm
  let applied!: Context
  const options = { ...opts.now ? { now: opts.now } : {}, ...opts.sessionOf ? { sessionOf: opts.sessionOf } : {} }
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { applied = c; swarm = plugin.apply(c, config, options as never)! } })
  await swarm.whenReady()
  const created = await ctx.agents.create({
    sessionId: brandString<SessionId>('root-' + rand()),
    ...opts.parentRoute ? { agentOptions: opts.parentRoute } : {},
  } as never)
  const root: Agent = created.agent
  if (opts.cwd) await (ctx.get('workingDirectory') as unknown as { set(agent: Agent, path: string): Promise<string> }).set(root, opts.cwd)
  return { ctx, applied, swarm, root, starts, release }
}
type Setup = Awaited<ReturnType<typeof setup>>

let call = 0
async function callTool(s: Setup, name: string, args: unknown, agent: Agent = s.root) {
  const result = await executeToolFixture(s.ctx, { signal: new AbortController().signal, callId: brandString<ToolCallId>('r' + String(++call)), name, arguments: args, agent } as never)
  const text = ((result.content ?? []) as Array<{ type: string; text?: string }>).filter(b => b.type === 'text').map(b => b.text).join('')
  return { result, text }
}

const ARGS = { description: 'x', prompt: 'p', task_type: 'search', reason: '只读检索' }
const run = (s: Setup, extra: Record<string, unknown> = {}): Promise<DelegateResult> =>
  s.swarm.delegate({ ...ARGS, ...extra } as never, s.root, new AbortController().signal)
const flush = () => new Promise(r => setTimeout(r, 40))

function gitIn(dir: string, ...args: string[]): string { return execFileSync('git', args, { cwd: dir }).toString() }
function gitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-fix-git-'))
  gitIn(dir, 'init', '-q', '-b', 'main')
  gitIn(dir, 'config', 'user.email', 't@t'); gitIn(dir, 'config', 'user.name', 't')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  gitIn(dir, 'add', '.'); gitIn(dir, 'commit', '-qm', 'init')
  return dir
}

// ── worktrees through swarm_delegate ────────────────────────────────────────

describe('worktree isolation of a delegation', () => {
  it('parallel calls without a name get distinct worktrees (the name counter is not the queue counter)', async () => {
    const dir = gitRepo()
    const s = await setup({ swarm: { isolation: { enabled: true } }, cwd: dir })
    const [a, b] = await Promise.all([run(s, { isolation: 'worktree', description: 'a' }), run(s, { isolation: 'worktree', description: 'b' })]) as Array<{ worktree?: string }>
    expect(a!.worktree).toBeDefined()
    expect(b!.worktree).toBeDefined()
    expect(a!.worktree).not.toBe(b!.worktree)
    expect(s.swarm.worktrees.get(s.swarm.rootId(s.root))).toHaveLength(2)
  })

  it('a start that fails leaves no worktree, no branch and no record behind', async () => {
    const dir = gitRepo()
    const s = await setup({ swarm: { isolation: { enabled: true } }, cwd: dir, onStart: () => { throw new Error('boom') } })
    await expect(run(s, { isolation: 'worktree', name: 'doomed' })).rejects.toThrow()
    expect(gitIn(dir, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1)
    expect(gitIn(dir, 'branch', '--list', 'swarm/*').trim()).toBe('')
    expect(s.swarm.worktrees.get(s.swarm.rootId(s.root))).toBeUndefined()
  })
})

// ── queue drain ─────────────────────────────────────────────────────────────

describe('queue drain', () => {
  it('a full tier does not hold up queued tasks of other tiers, and the full tier keeps its order', async () => {
    const s = await setup({ hold: true, swarm: { tiers: { strong: { maxConcurrent: 1 }, cheap: { maxConcurrent: 1 } }, queue: { downgradeAfterMs: 600_000 } } })
    const root = s.swarm.rootId(s.root)
    const strongSlot = s.swarm.tracker.reserve(root, { tier: 'strong', profileId: 'pro' })
    const cheapSlot = s.swarm.tracker.reserve(root, { tier: 'cheap', profileId: 'lite' })
    const queued = [
      await run(s, { description: 'strong-1', task_type: 'debug-hard', reason: LONG_REASON }),
      await run(s, { description: 'strong-2', task_type: 'debug-hard', reason: LONG_REASON }),
      await run(s, { description: 'cheap-1' }),
    ]
    expect(queued.map(r => r.kind)).toEqual(['queued', 'queued', 'queued'])
    // Cheap has room now; the strong head of the queue is still blocked and must not stall it.
    cheapSlot.release()
    s.swarm.drain(root); await flush()
    expect(s.starts.map(r => r.label)).toEqual(['cheap-1'])
    // Strong frees up: the earlier strong task goes first, the later one waits for the next slot.
    strongSlot.release()
    s.swarm.drain(root); await flush()
    expect(s.starts.map(r => r.label)).toEqual(['cheap-1', 'strong-1'])
    s.release()
  })

  it('records queue-started with the profile the task really started on after a failover', async () => {
    const s = await setup({
      hold: true, maxActiveSubagents: 1,
      onStart: (r) => { if (r.agentOptions?.model === 'mid-1') throw new Error('429 Too Many Requests: quota exhausted') },
    })
    await run(s, { description: 'first' })
    const second = await run(s, { description: 'second', task_type: 'code-edit', reason: 'r' })
    expect(second.kind).toBe('queued')
    s.release()
    await flush(); await flush()
    const rec = s.swarm.ledger.records.find(r => r.outcome === 'queue-started')
    expect(rec).toBeDefined()
    // The decision picked flash (mid-1), which failed to start; flash-b carried the task.
    expect(rec!.profile).toBe('flash-b')
    expect(s.starts.map(r => r.agentOptions?.model)).toContain('mid-x')
  })
})

// ── root policy ─────────────────────────────────────────────────────────────

describe('root policy text', () => {
  it('lists the shared profiles, not the cache-hit-folded view that moves as children finish', async () => {
    const priced = [{ id: 'cached', route: { provider: 'vendor-a', model: 'c-1' }, price: { input: 10, output: 10, cacheRead: 1 }, strengths: { coding: 3 } }]
    const s = await setup({ profiles: priced, swarm: { usage: { file: '', cacheHitRatio: 0.9 } } })
    const listed = s.swarm.profiles[0]!
    const folded = s.swarm.profilesFor(s.swarm.rootId(s.root))[0]!
    // Precondition: the folded view really differs, so the assertions below can tell the two apart.
    expect(folded.cost).not.toBe(listed.cost)
    const text = s.swarm.policyText(s.root)
    expect(text).toContain(listed.tier + '，相对成本 ' + String(listed.cost))
    expect(text).not.toContain(folded.tier + '，相对成本 ' + String(folded.cost))
  })
})

// ── downgraded flag ─────────────────────────────────────────────────────────

describe('downgraded flag of a run', () => {
  it('is not set when the task moved up a tier, and is set when it moved down', async () => {
    const up = await setup({ hold: true })
    up.swarm.health.markDown('vendor-a/lite-1', 'x')
    up.swarm.health.markDown('vendor-b/small-2', 'x')
    const r = await run(up, { description: 'up' }) as { tier: string; requested_tier: string }
    expect([r.requested_tier, r.tier]).toEqual(['cheap', 'standard'])
    expect(up.swarm.status(up.swarm.rootId(up.root)).runs[0]!.downgraded).toBeFalsy()
    up.release()

    const down = await setup({ hold: true, swarm: { selection: { onTierFull: 'downgrade' }, tiers: { strong: { maxConcurrent: 1 } } } })
    down.swarm.tracker.reserve(down.swarm.rootId(down.root), { tier: 'strong', profileId: 'pro' })
    const d = await run(down, { description: 'down', task_type: 'debug-hard', reason: LONG_REASON }) as { tier: string; requested_tier: string }
    expect([d.requested_tier, d.tier]).toEqual(['strong', 'standard'])
    expect(down.swarm.status(down.swarm.rootId(down.root)).runs[0]!.downgraded).toBe(true)
    down.release()
  })
})

// ── native guard ────────────────────────────────────────────────────────────

const EFFORTS = ['low', 'medium', 'high']
const GUARD_PROFILES = [
  { id: 'dflt-high', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', efforts: EFFORTS, defaultEffort: 'high', strengths: { coding: 3 } },
  { id: 'dflt-med', route: { provider: 'vendor-b', model: 'small-2' }, tier: 'cheap', efforts: EFFORTS, defaultEffort: 'medium', strengths: { coding: 3 } },
]

describe('native subagent guard', () => {
  it('holds a model default effort to the high-effort cap', async () => {
    const s = await setup({ nativeTool: true, profiles: GUARD_PROFILES, swarm: { nativeSubagent: 'guard', effort: { highConcurrency: 1 } } })
    s.swarm.tracker.reserve(s.swarm.rootId(s.root), { profileId: 'other', high: true })
    const high = await callTool(s, 'subagent', { description: 'x', prompt: 'p', provider: 'vendor-a', model: 'lite-1' })
    expect(high.result.isError).toBe(true)
    expect(high.text).toContain('dsh-swarm')
    // A model whose default effort is below the high threshold is not affected by the cap.
    const med = await callTool(s, 'subagent', { description: 'x', prompt: 'p', provider: 'vendor-b', model: 'small-2' })
    expect(med.text).not.toContain('dsh-swarm')
  })

  it('holds a model default effort to the depth ceiling', async () => {
    const s = await setup({ nativeTool: true, maxDepth: 2, profiles: GUARD_PROFILES, swarm: { nativeSubagent: 'guard' } })
    const { agent: child } = await s.ctx.agents.create({ sessionId: brandString<SessionId>('child-' + rand()), meta: { delegationDepth: 1 } } as never)
    // The depth-2 ceiling defaults to medium: a model whose default is high is over it, one whose default is medium is not.
    const over = await callTool(s, 'subagent', { description: 'x', prompt: 'p', provider: 'vendor-a', model: 'lite-1' }, child)
    expect(over.result.isError).toBe(true)
    expect(over.text).toContain('dsh-swarm')
    const ok = await callTool(s, 'subagent', { description: 'x', prompt: 'p', provider: 'vendor-b', model: 'small-2' }, child)
    expect(ok.text).not.toContain('dsh-swarm')
  })

  it('judges the strong tier on the list price: a cache hit lowers the cost, not the tier', async () => {
    const priced = [{ id: 'big', route: { provider: 'vendor-d', model: 'big-1' }, price: { input: 10, output: 10, cacheRead: 1 }, strengths: { coding: 3 } }]
    const s = await setup({ nativeTool: true, profiles: priced, swarm: { nativeSubagent: 'guard', usage: { file: '', cacheHitRatio: 0.9 } } })
    const route = { provider: 'vendor-d', model: 'big-1' }
    const root = s.swarm.rootId(s.root)
    const listed = s.swarm.profileByRoute(route)!
    const folded = s.swarm.profileByRoute(route, root)!
    // The folding path ran (cost below the strong threshold) and the tier did not move with it.
    expect(folded.cost).toBeLessThan(listed.cost)
    expect([listed.tier, folded.tier]).toEqual(['strong', 'strong'])
    const r = await callTool(s, 'subagent', { description: 'x', prompt: 'p', ...route })
    expect(r.result.isError).toBe(true)
    expect(r.text).toContain('dsh-swarm')
  })

  describe('a call that would pass an unchecked model on to the child', () => {
    const ALLOWED = [{ provider: 'vendor-a', model: 'lite-1' }]
    const allowlisted = async (mode: string, parentRoute: { provider: string; model: string }) => {
      const s = await setup({ nativeTool: true, parentRoute, swarm: { nativeSubagent: mode } })
      vi.spyOn(s.swarm, 'allowedRoutes').mockReturnValue(ALLOWED)
      return s
    }

    it('is denied even in warn mode, naming the model and the ways out', async () => {
      const s = await allowlisted('warn', { provider: 'vendor-z', model: 'off-1' })
      const r = await callTool(s, 'subagent', { description: 'x', prompt: 'p' })
      expect(r.result.isError).toBe(true)
      expect(r.text).toContain('vendor-z/off-1')
      expect(r.text).toContain('swarm_delegate')
      expect(s.starts).toHaveLength(0)
      expect(s.swarm.ledger.records.find(x => x.outcome === 'native-denied')).toBeDefined()
    })

    it('passes when the inherited model is checked, when the call names a model, or when the allowlist is off', async () => {
      const onList = await allowlisted('warn', { provider: 'vendor-a', model: 'lite-1' })
      expect(onList.swarm.inheritedOffAllowlist('subagent', { description: 'x', prompt: 'p' }, onList.root)).toBeUndefined()
      const off = await allowlisted('warn', { provider: 'vendor-z', model: 'off-1' })
      // Closest wrong answer: the same unchecked caller, but the call names an allowlisted model.
      expect(off.swarm.inheritedOffAllowlist('subagent', JSON.stringify({ provider: 'vendor-a', model: 'lite-1' }), off.root)).toBeUndefined()
      expect(off.swarm.inheritedOffAllowlist('subagent', {}, off.root)).toBeDefined()
      vi.mocked(off.swarm.allowedRoutes).mockReturnValue(undefined)
      expect(off.swarm.inheritedOffAllowlist('subagent', {}, off.root)).toBeUndefined()
    })

    it('applies to a fork too, which always runs on the caller model, but leaves forks to it alone otherwise', async () => {
      const off = await allowlisted('guard', { provider: 'vendor-z', model: 'off-1' })
      const denied = off.swarm.inheritedOffAllowlist('subagent_fork', { description: 'x', prompt: 'p' }, off.root)
      expect(denied).toContain('vendor-z/off-1')
      // A fork cannot name a model, so the message does not offer that way out.
      expect(denied).not.toContain('subagent_fork')
      // Closest wrong answer: a fork from a checked model on a strong profile. The tier and effort checks of
      // the native guard do not apply to forks, so it passes both checks.
      const on = await allowlisted('guard', { provider: 'vendor-d', model: 'big-1' })
      vi.mocked(on.swarm.allowedRoutes).mockReturnValue([{ provider: 'vendor-d', model: 'big-1' }])
      expect(on.swarm.inheritedOffAllowlist('subagent_fork', {}, on.root)).toBeUndefined()
      expect(on.swarm.guardNative('subagent_fork', {}, on.root)).toBeUndefined()
      expect(on.swarm.guardNative('subagent', {}, on.root)).toBeDefined()
    })

    it('is left alone in allow mode and for tools the guard does not watch', async () => {
      const allow = await allowlisted('allow', { provider: 'vendor-z', model: 'off-1' })
      expect(allow.swarm.inheritedOffAllowlist('subagent', {}, allow.root)).toBeUndefined()
      const warn = await allowlisted('warn', { provider: 'vendor-z', model: 'off-1' })
      expect(warn.swarm.inheritedOffAllowlist('read', {}, warn.root)).toBeUndefined()
    })
  })

  it('records the call depth of a native call, not 0', async () => {
    const s = await setup({ nativeTool: true, parentRoute: { provider: 'vendor-d', model: 'big-1' } })
    await callTool(s, 'subagent', { description: 'x', prompt: 'p' })
    const rec = s.swarm.ledger.records.find(r => r.outcome === 'native-warned')
    expect(rec).toBeDefined()
    expect(rec!.depth).toBe(1)
  })
})

describe('native child accounting', () => {
  it('a local native child fills the tier slot its effort cost falls in', async () => {
    const profiles = [{ id: 'lite', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', cost: 1.5, efforts: EFFORTS, defaultEffort: 'medium', strengths: { coding: 3 } }]
    const s = await setup({ profiles, swarm: { selection: { tierThresholds: { standard: 2, strong: 6 } } } })
    const { agent: child } = await s.ctx.agents.create({
      sessionId: brandString<SessionId>('native-' + rand()),
      agentOptions: { provider: 'vendor-a', model: 'lite-1', reasoningEffort: 'high' },
    } as never)
    s.swarm.onChildStart({ id: child.id, local: true, provider: 'mock', parentSessionId: s.root.id, runId: 'r' } as never)
    // Cost 1.5 is cheap at medium; at high (factor 2.5) it is 3.75, a standard cost.
    const root = s.swarm.rootId(child)
    expect(s.swarm.tracker.tierLoad(root, 'standard')).toBe(1)
    expect(s.swarm.tracker.tierLoad(root, 'cheap')).toBe(0)
  })
})

// ── settlement, failure classification and retry ────────────────────────────

describe('failure of a child', () => {
  it('only the diagnostic decides a provider failure: status codes quoted in the output do not cool a model down', async () => {
    const quoted = await setup({ stopReason: 'error', diagnostic: 'child crashed: assertion failed', reply: 'curl returned HTTP 500 forbidden; quota exceeded', swarm: { health: { autoRetry: true, maxRetries: 1, cooldownMs: 60_000 } } })
    await run(quoted, { description: 'a', task_type: 'code-edit', reason: 'r' })
    await flush(); await flush()
    expect(quoted.swarm.health.healthy('vendor-a/mid-1')).toBe(true)
    expect(quoted.starts).toHaveLength(1)

    const real = await setup({ stopReason: 'error', diagnostic: '429 Too Many Requests: quota exhausted', reply: 'done', swarm: { health: { autoRetry: true, maxRetries: 1, cooldownMs: 60_000 } } })
    await run(real, { description: 'a', task_type: 'code-edit', reason: 'r' })
    await flush(); await flush()
    expect(real.swarm.health.healthy('vendor-a/mid-1')).toBe(false)
    expect(real.starts).toHaveLength(2)
  })

  it('does not retry for a parent that is gone', async () => {
    const s = await setup({ hold: true, stopReason: 'error', diagnostic: '429 quota', swarm: { health: { autoRetry: true, maxRetries: 1 } } })
    await run(s, { description: 'a', task_type: 'code-edit', reason: 'r' })
    const agents = s.ctx.get('agents') as unknown as { get(id: string): unknown }
    const original = agents.get.bind(agents)
    agents.get = (id: string) => (id === s.root.id ? undefined : original(id))
    s.release()
    await flush(); await flush()
    expect(s.swarm.health.healthy('vendor-a/mid-1')).toBe(false)
    expect(s.starts).toHaveLength(1)
  })

  it('tells the parent when no alternative is left for the automatic retry', async () => {
    const only = PROFILES.filter(p => p.id === 'flash')
    const s = await setup({ profiles: only, stopReason: 'error', diagnostic: '429 quota', swarm: { health: { autoRetry: true, maxRetries: 1 } } })
    const notify = vi.spyOn(s.swarm as unknown as { notify: (...a: unknown[]) => void }, 'notify').mockImplementation(() => {})
    await run(s, { description: 'a', task_type: 'code-edit', reason: 'r' })
    await flush(); await flush()
    expect(s.starts).toHaveLength(1)
    // wake = true: the lead hears that the reassignment failed.
    expect(notify.mock.calls.filter(c => c[2] === true)).toHaveLength(1)
  })

  it('a retry composes its name from the work name, not from the previous composed name', async () => {
    const s = await setup({ stopReason: 'error', diagnostic: '429 quota', swarm: { health: { autoRetry: true, maxRetries: 1 } } })
    await run(s, { description: 'a', task_type: 'code-edit', reason: 'r' })
    await flush(); await flush()
    const first = s.swarm.ledger.records.find(r => r.outcome === 'started')!.child!
    const retried = s.swarm.ledger.records.find(r => r.outcome === 'retried')!.child!
    expect(first).toMatch(/^code-edit-flash/)
    expect(retried).toMatch(/^code-edit-r1-/)
  })
})

// ── schema enum ─────────────────────────────────────────────────────────────

describe('swarm_delegate schema', () => {
  type Params = { properties: { profile?: { enum: string[] } } }

  it('the profile enum follows the profiles in force, not the config as written', async () => {
    const s = await setup()
    const def = plugin.delegateDefinition(s.swarm)
    expect((def.parameters as unknown as Params).properties.profile!.enum).toContain('pro')
    s.swarm.profiles = [...s.swarm.profiles.filter(p => p.id !== 'pro'), { ...s.swarm.profiles[0]!, id: 'generated' }]
    const ids = (def.parameters as unknown as Params).properties.profile!.enum
    expect(ids).toContain('generated')
    expect(ids).not.toContain('pro')
  })

  it('the registered tool reads the same live schema', async () => {
    const s = await setup()
    s.swarm.profiles = s.swarm.profiles.filter(p => p.id !== 'pro')
    const params = s.ctx.tools.get('swarm_delegate')!.parameters as unknown as Params
    expect(params.properties.profile!.enum).not.toContain('pro')
  })
})

// ── profile loading ─────────────────────────────────────────────────────────

function stubSwarm(llm: CatalogReader, extra: Record<string, unknown> = {}, now?: () => number): Swarm {
  const ctx = { logger: { info() {}, warn() {} }, subagents: {}, get: (name: string) => (name === 'llm' ? llm : undefined) } as never
  const config = Config({
    language: 'en', followHost: false, catalogAutofill: true, ledger: { file: '' }, log: { file: '' }, usage: { file: '' }, result: { reportFile: false },
    profiles: [{ id: 'a', route: { provider: 'p', model: 'a' }, tier: 'cheap' }], ...extra,
  } as never) as never
  return new Swarm(ctx, config, undefined, now ? { now } : {})
}

describe('overlapping profile loads', () => {
  it('an older load that ends last does not overwrite the newer result', async () => {
    let n = 0
    let open!: () => void
    const gate = new Promise<void>(r => { open = r })
    const llm: CatalogReader = {
      async resolveModelInfo() {
        n++
        if (n === 1) { await gate; return { name: 'a', context: { contextWindow: 111 } } }
        return { name: 'a', context: { contextWindow: 222 } }
      },
    }
    const swarm = stubSwarm(llm)
    const older = swarm.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })
    const newer = swarm.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })
    await newer
    expect(swarm.profiles[0]!.contextWindow).toBe(222)
    open()
    await older
    expect(swarm.profiles[0]!.contextWindow).toBe(222)
    swarm.dispose()
  })
})

// ── time source ─────────────────────────────────────────────────────────────

describe('injected clock', () => {
  it('the panel snapshot, run rows and ledger take their time from the injected clock', async () => {
    const NOW = 1_800_000_000_000
    const s = await setup({ now: () => NOW, hold: true })
    await run(s)
    const status = s.swarm.status(s.swarm.rootId(s.root))
    expect(status.at).toBe(NOW)
    expect(status.runs[0]!.startedAt).toBe(NOW)
    expect(s.swarm.ledger.records[0]!.at).toBe(new Date(NOW).toISOString())
    s.release()
    await flush()
    expect(s.swarm.status(s.swarm.rootId(s.root)).runs[0]!.endedAt).toBe(NOW)
  })
})

// ── bookkeeping released with its root ──────────────────────────────────────

describe('bookkeeping that ends with its agent', () => {
  it('LoadTracker forgets a root', () => {
    const t = new LoadTracker()
    t.add('r', 'c1', { profileId: 'p' })
    expect(t.has('c1')).toBe(true)
    t.forgetRoot('r')
    expect(t.has('c1')).toBe(false)
  })

  it('forgetRoot drops the composed child names of that parent', async () => {
    const s = await setup()
    await run(s)
    const names = (s.swarm as unknown as { childNames: Map<string, Set<string>> }).childNames
    expect(names.get(s.root.id)?.size).toBeGreaterThan(0)
    s.swarm.forgetRoot(s.root.id)
    expect(names.has(s.root.id)).toBe(false)
  })

  it('the panel publisher warns again about a root that was forgotten and comes back', async () => {
    const warns: string[] = []
    const publisher = new StatusPublisher({
      debounceMs: 0,
      snapshot: () => ({ status: { root: 'r', at: 1 } as never, session: {} }),
      warn: m => warns.push(m),
      appender: () => { throw new Error('closed') },
    })
    await publisher.publish('r'); await publisher.publish('r')
    expect(warns).toHaveLength(1)
    publisher.forget('r')
    await publisher.publish('r')
    expect(warns).toHaveLength(2)
    publisher.dispose()
  })
})

// ── merge ───────────────────────────────────────────────────────────────────

const WT = { root: '.dsh-swarm/worktrees', branchPrefix: 'swarm/', base: 'HEAD', run: 'r1' }

describe('mergeSerial', () => {
  it('merges worktrees of different repositories each into its own checkout', async () => {
    const [repoA, repoB] = [gitRepo(), gitRepo()]
    const wa = await createWorktree({ cwd: repoA, ...WT, name: 'wa' })
    const wb = await createWorktree({ cwd: repoB, ...WT, name: 'wb' })
    writeFileSync(join(wa.path, 'fa.txt'), 'a\n'); gitIn(wa.path, 'add', '.'); gitIn(wa.path, 'commit', '-qm', 'a')
    writeFileSync(join(wb.path, 'fb.txt'), 'b\n'); gitIn(wb.path, 'add', '.'); gitIn(wb.path, 'commit', '-qm', 'b')
    const out = await mergeSerial([wa, wb], { commitDirty: true, cleanup: false })
    expect(out.error).toBeUndefined()
    expect(out.merged.map(m => m.name)).toEqual(['wa', 'wb'])
    expect(existsSync(join(repoA, 'fa.txt'))).toBe(true)
    expect(existsSync(join(repoB, 'fb.txt'))).toBe(true)
  })

  it('reports a failed cleanup on the merged entry instead of silent success', async () => {
    const repo = gitRepo()
    const w = await createWorktree({ cwd: repo, ...WT, name: 'w' })
    writeFileSync(join(w.path, 'f.txt'), 'x\n'); gitIn(w.path, 'add', '.'); gitIn(w.path, 'commit', '-qm', 'x')
    const git: GitRunner = (cwd, args) => (args[0] === 'worktree' && args[1] === 'remove' ? Promise.resolve({ code: 1, stdout: '', stderr: 'locked by another process' }) : runGit(cwd, args))
    const out = await mergeSerial([w], { commitDirty: true, cleanup: true, git })
    expect(out.merged).toHaveLength(1)
    expect(out.merged[0]!.cleanup).toContain('locked')
    // The control: a cleanup that works reports nothing.
    const w2 = await createWorktree({ cwd: repo, ...WT, name: 'w2' })
    writeFileSync(join(w2.path, 'g.txt'), 'y\n'); gitIn(w2.path, 'add', '.'); gitIn(w2.path, 'commit', '-qm', 'y')
    const ok = await mergeSerial([w2], { commitDirty: true, cleanup: true })
    expect(ok.merged[0]!.cleanup).toBeUndefined()
  })

  it('skips a worktree whose changes could not be staged, naming git add', async () => {
    const repo = gitRepo()
    const w = await createWorktree({ cwd: repo, ...WT, name: 'w' })
    writeFileSync(join(w.path, 'a.txt'), 'changed\n')
    const git: GitRunner = (cwd, args) => (args[0] === 'add' ? Promise.resolve({ code: 1, stdout: '', stderr: 'index.lock exists' }) : runGit(cwd, args))
    const out = await mergeSerial([w], { commitDirty: true, cleanup: false, git })
    expect(out.merged).toEqual([])
    expect(out.skipped[0]!.why).toContain('git add')
  })

  it('removeWorktree removes both, and reports what failed', async () => {
    const repo = gitRepo()
    const w = await createWorktree({ cwd: repo, ...WT, name: 'gone' })
    expect(await removeWorktree(w)).toEqual([])
    expect(existsSync(w.path)).toBe(false)
    expect(gitIn(repo, 'branch', '--list', 'swarm/*').trim()).toBe('')
    const failing: GitRunner = () => Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: nope' })
    expect(await removeWorktree(w, failing)).toHaveLength(2)
  })
})

// ── plugin log ──────────────────────────────────────────────────────────────

describe('plugin log', () => {
  it('a warning whose write failed is written when it comes again; one that was written is not repeated', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-fix-log-'))
    const blocker = join(dir, 'blocked')
    writeFileSync(blocker, 'a file where the log directory should be')
    const file = join(blocker, 'log.jsonl')
    const host = { info() {}, warn() {} }
    const log = new PluginLog(() => host, { file, now: () => 1000 })
    log.warn('same warning'); await log.flush()
    expect(existsSync(file)).toBe(false)
    rmSync(blocker)
    log.warn('same warning'); await log.flush()
    expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toHaveLength(1)
    // Written now: the same warning is suppressed.
    log.warn('same warning'); await log.flush()
    expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toHaveLength(1)
  })
})

// ── run directory ───────────────────────────────────────────────────────────

describe('ensureRunDir', () => {
  it('a sibling named like .dsh-swarm-old is not taken for the run directory', async () => {
    const base = mkdtempSync(join(tmpdir(), 'swarm-fix-run-'))
    await ensureRunDir(join(base, '.dsh-swarm', 'x', '.dsh-swarm-old', 'reports'))
    expect(existsSync(join(base, '.dsh-swarm', '.gitignore'))).toBe(true)
  })

  it('writes the ignore file at the innermost directory named exactly .dsh-swarm', async () => {
    const base = mkdtempSync(join(tmpdir(), 'swarm-fix-run-'))
    await ensureRunDir(join(base, '.dsh-swarm', 'worktrees', '.dsh-swarm', 'reports'))
    expect(existsSync(join(base, '.dsh-swarm', 'worktrees', '.dsh-swarm', '.gitignore'))).toBe(true)
    expect(existsSync(join(base, '.dsh-swarm', '.gitignore'))).toBe(false)
  })
})

// ── usage total ─────────────────────────────────────────────────────────────

class FakeSession implements SessionLike {
  readonly events: EventLike[] = []
  async readEvents(from = 0): Promise<readonly EventLike[]> { return this.events.filter(e => (e.seq ?? 0) >= from) }
  message(n: number, model: string): this {
    for (let i = 0; i < n; i++) this.events.push({ type: 'assistant/message', seq: this.events.length, data: { turn: 1, step: i, message: { role: 'assistant', content: [], source: { provider: 'vendor-a', model } }, stream: [], usage: { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 } } })
    return this
  }
}

describe('usage total cost', () => {
  const PRICED_LITE = { ...PROFILES[0]!, price: { input: 1, output: 2 } }
  const profiles = [PRICED_LITE, ...PROFILES.slice(1)]

  async function withSessions() {
    const sessions = new Map<string, FakeSession>()
    const session = (id: string) => { let s = sessions.get(id); if (!s) { s = new FakeSession(); sessions.set(id, s) } return s }
    const s = await setup({ hold: true, profiles, sessionOf: session })
    const idOf = (r: DelegateResult) => s.swarm.status(s.swarm.rootId(s.root)).runs.find(x => x.name === (r as { name: string }).name)!.id
    return { s, session, idOf }
  }

  it('is unknown, not zero, when no route of the tree has a price', async () => {
    const { s, session, idOf } = await withSessions()
    const r = await run(s, { task_type: 'code-edit', reason: 'r' })
    session(idOf(r)).message(3, 'mid-1')
    const root = s.swarm.rootId(s.root)
    await s.swarm.refreshUsage(root)
    const usage = s.swarm.status(root).usage!
    expect(usage.total.calls).toBe(3)
    expect(usage.total.cost).toBeUndefined()
    expect(formatStatus(s.swarm.status(root), { language: 'en' })).not.toContain('$0.0000')
    s.release()
  })

  it('is a number once a priced route was used', async () => {
    const { s, session, idOf } = await withSessions()
    const r = await run(s)
    session(idOf(r)).message(2, 'lite-1')
    const root = s.swarm.rootId(s.root)
    await s.swarm.refreshUsage(root)
    expect(s.swarm.status(root).usage!.total.cost).toBeGreaterThan(0)
    s.release()
  })
})

// ── price notice ────────────────────────────────────────────────────────────

describe('price switch notice', () => {
  const T = Date.UTC(2026, 11, 21, 11, 50, 0)
  const textFor = (periodCacheRead: number): string => {
    const swarm = stubSwarm({ resolveModelInfo: () => Promise.reject(new Error('unused')) }, {
      catalogAutofill: false,
      profiles: [{ id: 'p', route: { provider: 'v', model: 'm' }, price: { input: 1, output: 2, cacheRead: 0.1, label: 'x', periods: [{ label: 'x', input: 1, output: 2, cacheRead: periodCacheRead, windows: [{ from: '00:00', to: '12:00' }] }] } }],
    }, () => T)
    const text = swarm.priceText(undefined, T)
    swarm.dispose()
    return text
  }

  it('announces a switch that changes only the cache-read price', () => {
    expect(textFor(0.5)).toContain('Prices will switch')
  })

  it('announces nothing when the periods price the same', () => {
    expect(textFor(0.1)).not.toContain('Prices will switch')
  })
})

// ── command and hook details ────────────────────────────────────────────────

describe('/swarm-scores argument', () => {
  it('refresh is a word of its own', () => {
    expect(plugin.isRefreshArg('refresh')).toBe(true)
    expect(plugin.isRefreshArg('  Refresh ')).toBe(true)
    expect(plugin.isRefreshArg('refresh now')).toBe(true)
    expect(plugin.isRefreshArg('norefresh')).toBe(false)
    expect(plugin.isRefreshArg('refreshing')).toBe(false)
    expect(plugin.isRefreshArg('')).toBe(false)
    expect(plugin.isRefreshArg(undefined)).toBe(false)
  })
})

describe('reload after a settings save', () => {
  it('a burst of saves restarts the plugin once', async () => {
    const s = await setup()
    const restart = vi.fn(async () => {})
    ;(s.applied as unknown as { fiber: { restart: unknown } }).fiber.restart = restart
    const emit = (s.applied as unknown as { emit(name: string): unknown }).emit.bind(s.applied)
    emit('loader/volatile-update'); emit('loader/volatile-update')
    await flush()
    expect(restart).toHaveBeenCalledTimes(1)
  })

  it('a pending reload is dropped when the plugin is unmounted', async () => {
    const s = await setup()
    const restart = vi.fn(async () => {})
    const fiber = (s.applied as unknown as { fiber: { restart: unknown; dispose(): Promise<unknown> } }).fiber
    fiber.restart = restart
    ;(s.applied as unknown as { emit(name: string): unknown }).emit('loader/volatile-update')
    await fiber.dispose()
    await flush()
    expect(restart).not.toHaveBeenCalled()
  })
})
