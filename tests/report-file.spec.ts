/**
 * Report files, the cost-aware delegation text and the runtime-context "self" line. Prompt tests assert
 * keywords and behaviour only; the host tests use fake profiles and a scripted provider (as usage-host.spec.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
import { DEFAULT_TASK_TYPES, DEFAULT_TIERS } from '../src/config.ts'
import { normalizeProfiles } from '../src/profiles.ts'
import { childPolicy, depthContext, rootPolicy } from '../src/prompt.ts'
import { RESULT_SCHEMA, structuredPromptSuffix } from '../src/structured.ts'
import type { DelegateResult, Swarm } from '../src/swarm.ts'

const CJK = /[\u4e00-\u9fff]/
const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const { profiles } = normalizeProfiles([{ id: 'fake-a', route: { provider: 'p', model: 'a' }, tier: 'cheap' }], policy)

describe('prompt text', () => {
  const base = { toolName: 'swarm_delegate', tiers: DEFAULT_TIERS, taskTypes: DEFAULT_TASK_TYPES, profiles, minStrongReasonChars: 12, isolation: false }

  it.each(['zh', 'en'] as const)('root policy (%s): cost and acceptance guidance always; the report-file paragraph only with reportFile', (language) => {
    const off = rootPolicy({ ...base, language })
    const on = rootPolicy({ ...base, language, reportFile: true })
    const a = language === 'en' ? 'a file you are about to edit yourself' : '接下来要亲手改的文件'
    const b = language === 'en' ? 'own evidence' : '你自己的证据'
    for (const text of [off, on]) { expect(text).toContain(a); expect(text).toContain(b) }
    expect(on).toContain('.dsh-swarm/reports/')
    expect(off).not.toContain('.dsh-swarm/reports/')
    expect(rootPolicy({ ...base, language, reportFile: false })).not.toContain('.dsh-swarm/reports/')
    if (language === 'en') expect(on).not.toMatch(CJK)
  })

  it('child policy mentions the report file and a section index in both languages', () => {
    expect(childPolicy(1, 'zh')).toContain('分段索引')
    expect(childPolicy(1, 'en')).toContain('section index')
    expect(childPolicy(1, 'en')).not.toMatch(CJK)
    expect(childPolicy(1, 'en', 'swarm_delegate', true, true)).not.toMatch(CJK)
  })

  describe('depth context "self" line', () => {
    const di = { toolName: 'swarm_delegate', running: 0, limit: 8, load: { cheap: 0, standard: 0, strong: 0 }, tiers: DEFAULT_TIERS, depth: 0, maxDepth: 2 }
    it.each([['zh', '你自己：fake-a', '相对成本 1.5', '有效成本 3.25'], ['en', 'You: fake-a', 'relative cost 1.5', 'effective cost 3.25']] as const)('%s: with and without an effort, absent without self', (language, head, rel, eff) => {
      const withEffort = depthContext({ ...di, language, self: { id: 'fake-a', cost: 1.5, effort: 'high', effective: 3.249 } })
      const noEffort = depthContext({ ...di, language, self: { id: 'fake-a', cost: 1.5 } })
      expect(withEffort).toContain(head); expect(withEffort).toContain(eff); expect(withEffort).not.toContain(rel)
      expect(noEffort).toContain(head); expect(noEffort).toContain(rel)
      expect(depthContext({ ...di, language })).not.toContain(head)
      if (language === 'en') { expect(withEffort).not.toMatch(CJK); expect(noEffort).not.toMatch(CJK) }
    })
  })
})

describe('structured report', () => {
  it('report is optional in the schema and named in both prompt suffixes', () => {
    expect(RESULT_SCHEMA.required).not.toContain('report')
    expect(RESULT_SCHEMA.properties.report.required).toEqual(['path', 'index'])
    expect(RESULT_SCHEMA.properties.report.properties.index.items.required).toEqual(['lines', 'topic'])
    expect(structuredPromptSuffix('zh')).toContain('report')
    expect(structuredPromptSuffix('en')).toContain('report')
    expect(structuredPromptSuffix('en')).not.toMatch(CJK)
  })
})

const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const c of contexts.splice(0)) await c.fiber.dispose()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const FAKE = [
  { id: 'fake-lite', route: { provider: 'vendor-a', model: 'lite-1' }, tier: 'cheap', cost: 1, efforts: ['low', 'high'], defaultEffort: 'low', strengths: { coding: 3 } },
  { id: 'fake-big', route: { provider: 'vendor-d', model: 'big-1' }, tier: 'strong', cost: 8, strengths: { reasoning: 5 } },
]

async function setup(swarm: Record<string, unknown> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 8, maxDepth: 1 })
  const starts: SubagentStartRequest[] = []
  let release: () => void = () => {}
  const gate = new Promise<void>(r => { release = r })
  await mountScriptedProvider(ctx, { name: 'mock', reply: 'done', onStart: (request) => { starts.push(request); return gate } })
  const config = plugin.Config({ provider: 'mock', ledger: { file: '' }, catalogAutofill: false, profiles: FAKE, usage: { file: '' }, ...swarm } as never)
  let s!: Swarm
  await ctx.plugin({ name: 'dsh-swarm-under-test', inject: plugin.inject, apply: (c: Context) => { s = plugin.apply(c, config, { sessionOf: () => undefined })! } })
  await s.whenReady()
  const { agent } = await ctx.agents.create({ sessionId: brandString<SessionId>('root-' + Math.random().toString(36).slice(2)) })
  const cwd = mkdtempSync(join(tmpdir(), 'swarm-report-'))
  dirs.push(cwd)
  await (ctx.get('workingDirectory') as unknown as { set(a: Agent, p: string): Promise<string> }).set(agent, cwd)
  const notices: string[] = []
  const original = agent.inject.bind(agent)
  ;(agent as { inject: (m: unknown) => unknown }).inject = (m: unknown) => {
    notices.push(((m as { content: { text: string }[] }).content[0]?.text) ?? '')
    return original(m as never)
  }
  return { ctx, s, agent, starts, release, cwd, notices }
}

type Env = Awaited<ReturnType<typeof setup>>
const ARGS = { description: 'look', prompt: 'find it', task_type: 'search', reason: 'read only search' }
const delegate = async (e: Env) => (await e.s.delegate(ARGS as never, e.agent, new AbortController().signal)) as Extract<DelegateResult, { kind: 'activation' }>
const promptOf = (r: SubagentStartRequest) => r.prompt.map(b => (b.type === 'text' ? (b as { text: string }).text : '')).join('')
const until = async (ok: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise(r => setTimeout(r, 10)) }
// The path follows the label's colon (full-width in zh, ": " in en).
const pathIn = (text: string) => /(?:：|: )([^\s：]*reports[\\/][^\s]+\.md)/.exec(text)?.[1]

describe('report file at dispatch and settlement', () => {
  it('on by default: the prompt ends with a path under .dsh-swarm/reports/, the directory exists, the file does not', async () => {
    const e = await setup()
    await delegate(e)
    const text = promptOf(e.starts[0]!)
    const path = pathIn(text)!
    expect(path).toBeTruthy()
    expect(text.indexOf(path)).toBeGreaterThan(text.indexOf('find it'))
    expect(path.startsWith(join(e.cwd, '.dsh-swarm', 'reports'))).toBe(true)
    expect(path.split(/[\\/]/).pop()).toMatch(/^\d{8}-\d{6}-[a-z0-9-]{1,32}-[0-9a-f]{4}\.md$/)
    expect(readFileSync(join(e.cwd, '.dsh-swarm', '.gitignore'), 'utf8')).toContain('*')
    expect(existsSync(path)).toBe(false)
    expect(readdirSync(join(e.cwd, '.dsh-swarm', 'reports'))).toEqual([])
    e.release()
  })

  it('off: no path in the prompt', async () => {
    const e = await setup({ result: { reportFile: false } })
    await delegate(e)
    expect(pathIn(promptOf(e.starts[0]!))).toBeUndefined()
    expect(existsSync(join(e.cwd, '.dsh-swarm', 'reports'))).toBe(false)
    e.release()
  })

  it('settlement: a written file is announced with its path and line count; a missing file is not', async () => {
    const e = await setup()
    await delegate(e)
    const path = pathIn(promptOf(e.starts[0]!))!
    writeFileSync(path, 'one\ntwo\nthree\n', 'utf8')
    e.release()
    await until(() => e.notices.some(n => n.includes(path)))
    const notice = e.notices.find(n => n.includes(path))!
    expect(notice).toMatch(/3 行|3 lines/)
    expect(notice).not.toMatch(/标题位置|Headings:/)

    const none = await setup()
    await delegate(none)
    const missing = pathIn(promptOf(none.starts[0]!))!
    none.release()
    await new Promise(r => setTimeout(r, 100))
    expect(none.notices.some(n => n.includes(missing))).toBe(false)
  })
})

describe('report outline', () => {
  it('headings carry their line numbers; fenced code and long titles are handled', async () => {
    const { outlineOf, reportNotice, OUTLINE_MAX } = await import('../src/report-file.ts')
    const o = outlineOf('# Summary\ntext\n```\n# not a heading\n```\n## Findings ##\n#nospace\n### ' + 'x'.repeat(50))
    expect(o.map(h => [h.line, h.title.slice(0, 8)])).toEqual([[1, 'Summary'], [6, 'Findings'], [8, 'xxxxxxxx']])
    expect(o[2]!.title.length).toBeLessThan(50)
    const many = Array.from({ length: OUTLINE_MAX + 3 }, (_, i) => ({ line: i + 1, title: `s${i}` }))
    expect(reportNotice('zh', 'c', 'p.md', 20, false, many)).toContain('另有 3 个')
    const en = reportNotice('en', 'c', 'p.md', 20, false, many)
    expect(en).toContain('+3 more'); expect(en).toContain('L1 s0'); expect(en).not.toMatch(CJK)
  })

  it('a written file with headings: the settlement notice lists them with their line numbers', async () => {
    const e = await setup()
    await delegate(e)
    const path = pathIn(promptOf(e.starts[0]!))!
    writeFileSync(path, '# Summary\ntext\n## Findings\n- a\n', 'utf8')
    e.release()
    await until(() => e.notices.some(n => n.includes(path)))
    const notice = e.notices.find(n => n.includes(path))!
    expect(notice).toContain('L1 Summary')
    expect(notice).toContain('L3 Findings')
  })
})

describe('depthText self line', () => {
  const fake = (provider: string, model: string) => ({ id: 'fake-root', options: { provider, model }, session: { header: {} } }) as unknown as Agent

  it('names the profile matching the agent route, with its effective cost; absent for an unknown route', async () => {
    const e = await setup()
    const known = e.s.depthText(fake('vendor-a', 'lite-1'))
    expect(known).toContain('你自己：fake-lite')
    expect(known).toContain('有效成本')
    expect(e.s.depthText(fake('vendor-x', 'other'))).not.toContain('你自己：')
    e.release()
  })
})
