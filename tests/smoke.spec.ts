import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { mountScriptedProvider } from './scripted-provider.ts'

describe('smoke', () => {
  it('boots rc.1 subagent stack on this Node', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await mountScriptedProvider(ctx, { name: 'mock', reply: 'hi' })
    const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('s1') })
    const act = await ctx.subagents.startActivation({ provider: 'mock', label: 'x', prompt: [{ type: 'text', text: 'go' }], parent: agent, signal: new AbortController().signal, delivery: 'caller', agentOptions: { provider: 'p', model: 'm' } })
    const r = await act.result
    expect(r.stopReason).toBe('completed')
    expect(ctx.subagents.maxActiveSubagents).toBe(8)
    await ctx.fiber.dispose()
  })
})

describe('built artifact', () => {
  it('lib/index.js mounts on the real rc.1 context and registers swarm_delegate', async () => {
    const lib = await import('../lib/index.js') as unknown as typeof import('../src/index.ts')
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, {})
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin({ name: 'swarm-lib', inject: lib.inject, Config: lib.Config, apply: lib.apply } as never, { ledger: { file: '' } } as never)
    expect(ctx.tools.get('swarm_delegate')).toBeDefined()
    expect(ctx.tools.get('swarm_merge')).toBeUndefined()
    await ctx.fiber.dispose()
  })
})
