/**
 * Child name suffix: pure composition rules, plus the name that reaches the host through
 * swarm_delegate with `naming.suffix` on and off.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mountScriptedProvider } from './scripted-provider.ts'
import * as plugin from '../src/index.ts'
import { composeName, effortAbbr, modelAbbr } from '../src/naming.ts'
import type { Swarm } from '../src/swarm.ts'

const IDS = ['group-sonnet-5.5', 'group-deepseek-v4.1-flash', 'group-haiku-5.5']

describe('modelAbbr', () => {
  it('drops the prefix shared by every profile id, then the dots', () => {
    expect(modelAbbr('group-sonnet-5.5', IDS)).toBe('sonnet-55')
    expect(modelAbbr('group-deepseek-v4.1-flash', IDS)).toBe('deepseek-v41-flash')
  })
  it('keeps the whole id when there is a single profile, only removing dots', () => {
    expect(modelAbbr('group-sonnet-5.5', ['group-sonnet-5.5'])).toBe('group-sonnet-55')
  })
  it('does not strip a prefix that is not shared by all ids', () => {
    expect(modelAbbr('lite', ['lite', 'group-pro'])).toBe('lite')
    expect(modelAbbr('group-pro', ['lite', 'group-pro'])).toBe('group-pro')
  })
  it('never strips an id down to nothing', () => {
    expect(modelAbbr('a-b', ['a-b', 'a-b'])).toBe('b')
  })
})

describe('effortAbbr', () => {
  it('maps the known ids and keeps a-z0-9 of the rest', () => {
    const got = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'off'].map(effortAbbr)
    expect(got).toEqual(['min', 'low', 'med', 'hi', 'xhi', 'max', 'off'])
    expect(effortAbbr('Deep_Think-2')).toBe('deepthink2')
  })
})

describe('composeName', () => {
  const base = { taskType: 'search', allProfileIds: IDS }
  it('joins work name, model and effort', () => {
    expect(composeName({ ...base, name: 'scan', profileId: 'group-sonnet-5.5', effort: 'medium' })).toBe('scan-sonnet-55-med')
  })
  it('uses task_type when no name was given', () => {
    expect(composeName({ ...base, profileId: 'group-sonnet-5.5', effort: 'high' })).toBe('search-sonnet-55-hi')
    expect(composeName({ ...base, taskType: 'mechanical-edit' })).toBe('mechanical-edit')
  })
  it('omits the model part without a profile and the effort part without an effort', () => {
    expect(composeName({ ...base, name: 'scan', effort: 'low' })).toBe('scan-low')
    expect(composeName({ ...base, name: 'scan', profileId: 'group-haiku-5.5' })).toBe('scan-haiku-55')
  })
  it('puts the retry marker after the work name and before the model', () => {
    expect(composeName({ ...base, name: 'scan', attempt: 1, profileId: 'group-haiku-5.5', effort: 'low' })).toBe('scan-r1-haiku-55-low')
  })
  it('numbers a name already taken under the same parent, after the work name, and keeps the tail whole', () => {
    const parts = { ...base, profileId: 'group-haiku-5.5', effort: 'low' }
    expect(composeName({ ...parts, taken: new Set() })).toBe('search-haiku-55-low')
    expect(composeName({ ...parts, taken: new Set(['search-haiku-55-low']) })).toBe('search-2-haiku-55-low')
    expect(composeName({ ...parts, taken: new Set(['search-haiku-55-low', 'search-2-haiku-55-low']) })).toBe('search-3-haiku-55-low')
    const long = composeName({ ...parts, name: 'a-very-long-work-name-for-a-task', taken: new Set([composeName({ ...parts, name: 'a-very-long-work-name-for-a-task' })]) })
    expect(long.length).toBeLessThanOrEqual(32)
    expect(long.endsWith('-2-haiku-55-low')).toBe(true)
  })

  it('shortens only the work name to fit 32 characters and keeps the suffix whole', () => {
    const out = composeName({ ...base, name: 'a-very-long-work-name-for-a-task', attempt: 2, profileId: 'group-deepseek-v4.1-flash', effort: 'xhigh' })
    expect(out.length).toBeLessThanOrEqual(32)
    expect(out.endsWith('-r2-deepseek-v41-flash-xhi')).toBe(true)
    expect(out).toMatch(/^[a-z][a-z0-9-]*$/)
    expect(out.startsWith('a-')).toBe(true)
  })
  it('strips the hyphen left by the cut', () => {
    const out = composeName({ ...base, name: 'abcdefgh-ijkl', profileId: 'group-deepseek-v4.1-flash', effort: 'xhigh' })
    expect(out).toBe('abcdefgh-deepseek-v41-flash-xhi')
  })
  it('keeps one character of the work name when the suffix fills the budget', () => {
    const out = composeName({ ...base, name: 'scan', effort: 'x'.repeat(30) })
    expect(out).toBe(`s-${'x'.repeat(30)}`)
    expect(out).toHaveLength(32)
  })
  it('sanitizes the work name to lowercase letters, digits and hyphens starting with a letter', () => {
    expect(composeName({ ...base, name: '9_Fix Bug!', effort: 'low' })).toBe('fix-bug-low')
    expect(composeName({ ...base, name: '123' })).toBe('agent')
  })
})

// ── integration: the name that reaches the host ─────────────────────────────

const contexts: Context[] = []
afterEach(async () => { for (const c of contexts.splice(0)) await c.fiber.dispose() })

const PROFILES = [
  { id: 'group-lite-1.0', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', strengths: { coding: 3, toolUse: 3 } },
  { id: 'group-flash-2.5', route: { provider: 'vendor-a', model: 'mid-1' }, tier: 'standard', strengths: { coding: 4, toolUse: 4, reasoning: 3 } },
  { id: 'group-pro-3', route: { provider: 'vendor-d', model: 'big-1' }, tier: 'strong', strengths: { reasoning: 5, coding: 5 } },
]

async function setup(swarm: Record<string, unknown>): Promise<{ ctx: Context; swarm: Swarm; root: Agent; names: Array<string | undefined> }> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 8, maxDepth: 1 })
  await ctx.plugin(CommandRuntime)
  await mountScriptedProvider(ctx, { name: 'mock', reply: 'done' })
  // Capture what swarm hands to the host's startActivation.
  const names: Array<string | undefined> = []
  const subagents = (ctx as unknown as { subagents: { startActivation: (req: { name?: string }) => Promise<unknown> } }).subagents
  const original = subagents.startActivation.bind(subagents)
  subagents.startActivation = (req) => { names.push(req.name); return original(req) }
  const config = plugin.Config({ provider: 'mock', ledger: { file: '' }, catalogAutofill: false, profiles: PROFILES, ...swarm } as never)
  let instance!: Swarm
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { instance = plugin.apply(c, config, {})! } })
  await instance.whenReady()
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>(`root-${Math.random().toString(36).slice(2)}`) })
  return { ctx, swarm: instance, root: agent, names }
}

let call = 0
function delegate(s: { ctx: Context; root: Agent }, args: Record<string, unknown>) {
  return executeToolFixture(s.ctx, { signal: new AbortController().signal, callId: brandString<ToolCallId>(`n${++call}`), name: 'swarm_delegate', arguments: { description: 'd', prompt: 'p', task_type: 'search', reason: '只读检索', ...args }, agent: s.root } as never)
}

describe('swarm_delegate child names', () => {
  it('naming.suffix=false: the host gets the caller name as is, and no name when none was given', async () => {
    const s = await setup({ naming: { suffix: false } })
    await delegate(s, { name: 'scan' })
    await delegate(s, {})
    expect(s.names).toEqual(['scan', undefined])
  })
  it('naming.suffix is on by default: the host gets work-model-effort', async () => {
    const s = await setup({})
    await delegate(s, { name: 'scan', profile: 'group-lite-1.0', reasoning_effort: 'medium' })
    await delegate(s, { profile: 'group-lite-1.0', reasoning_effort: 'high' })
    expect(s.names[0]).toMatch(/^scan-lite-10(-med)?$/)
    expect(s.names[1]).toMatch(/^search-lite-10(-hi)?$/)
  })
  it('two unnamed children of one parent on the same model get distinct names, so the host starts both', async () => {
    const s = await setup({})
    await delegate(s, { profile: 'group-lite-1.0' })
    await delegate(s, { profile: 'group-lite-1.0' })
    expect(s.names).toHaveLength(2)
    expect(new Set(s.names).size).toBe(2)
    expect(s.names[1]).toMatch(/^search-2-lite-10/)
  })
})