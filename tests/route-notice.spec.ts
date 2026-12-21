/**
 * Profiles whose route cannot be used. A: the route is not in the Host allowlist (config problem, never retried,
 * a fix is suggested). B: the model catalog cannot resolve it (retried 5 times, then given up). Both reach the
 * settings page as codes and parameters, which the page words in its own language. Fake timers cover setTimeout
 * and Date only, so the real I/O inside a load still settles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { Config } from '../src/config.ts'
import { SETTING_FIELDS } from '../src/settings-fields.ts'
import { allowlistNotices, allowlistText, autofillFromCatalog, normalizeProfiles } from '../src/profiles.ts'
import type { CatalogFailure, CatalogReader } from '../src/profiles.ts'
import type { ProfileSettingsData, RouteNotice } from '../src/profile-fields.ts'
import { settingsData } from '../src/settings-data.ts'
import { Swarm } from '../src/swarm.ts'
import type { Route } from '../src/types.ts'
import { ProfileForm } from '../client-src/profile-model.ts'
import { LeafForm } from '../client-src/settings-model.ts'
import type { PathOp, ScopeSnapshot } from '../client-src/settings-model.ts'
import { createSettingsPage } from '../client-src/settings.ts'
import { formatClock, routeNoticeLines } from '../client-src/profiles.ts'

const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react') as { createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown }
const { renderToStaticMarkup } = nodeRequire('react-dom/server') as { renderToStaticMarkup(e: unknown): string }

const T0 = Date.parse('2026-12-15T12:00:00.000Z')
const DELAYS = [5_000, 15_000, 30_000, 60_000, 120_000]
const OLD = { provider: 'magpie-anthropic', model: 'group/opus-5.5' }
const NEW = { provider: 'magpie', model: 'group/opus-5.5' }

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

/** Let the pending promise chains and file reads of a load run; the fake timers do not touch setImmediate. */
async function settle(rounds = 20): Promise<void> { for (let i = 0; i < rounds; i++) await new Promise<void>(r => setImmediate(r)) }
async function until(cond: () => boolean): Promise<void> { for (let i = 0; i < 200 && !cond(); i++) await new Promise<void>(r => setImmediate(r)); expect(cond()).toBe(true) }
/** Move the clock and let what it fires finish. */
async function advance(ms: number): Promise<void> { vi.advanceTimersByTime(ms); await settle() }

/**
 * A catalog that answers per route key from a script: `script[key]` lists the outcomes of that key's calls in
 * order (true = resolves), and a key past its script fails when `Infinity` is given as `rest`, else resolves.
 */
function fakeLlm(script: Record<string, boolean[]> = {}, rest: Record<string, boolean> = {}) {
  const calls: Record<string, number> = {}
  const llm: CatalogReader = {
    resolveModelInfo: async (provider, model) => {
      const key = `${provider}/${model}`
      const n = calls[key] = (calls[key] ?? 0) + 1
      const ok = script[key]?.[n - 1] ?? rest[key] ?? true
      if (!ok) throw new Error(`no adapter registered for provider "${provider}"`)
      return { name: model, context: { contextWindow: 200_000 }, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }
    },
  }
  return { llm, calls }
}

/** `allowed` as the Host service answers it: a list, undefined (setting off), or an error it throws (setting on but unusable). */
function setup(opts: { allowed?: readonly Route[] | Error | undefined; profiles: unknown[]; llm?: CatalogReader }) {
  const logs = { info: [] as string[], warn: [] as string[] }
  const state: { allowed: readonly Route[] | Error | undefined } = { allowed: opts.allowed }
  const allowedRoutes = (): Route[] | undefined => { if (state.allowed instanceof Error) throw state.allowed; return state.allowed && [...state.allowed] }
  // A start that fails on purpose: a test counts the calls and does not need a running child.
  const startActivation = vi.fn(async () => { throw new Error('stop here') })
  const ctx = {
    logger: { info: (m: string) => { logs.info.push(m) }, warn: (m: string) => { logs.warn.push(m) } },
    subagents: { startActivation },
    get: (name: string) => name === 'subagentModelSelection' ? { allowedRoutes } : name === 'llm' ? opts.llm : undefined,
  } as never
  const config = Config({ language: 'en', followHost: false, catalogAutofill: true, ledger: { file: '' }, log: { file: '' }, result: { reportFile: false }, profiles: opts.profiles } as never) as never
  const swarm = new Swarm(ctx, config, undefined, { now: () => Date.now() })
  const load = () => swarm.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })
  return { swarm, logs, state, load, startActivation }
}

const profile = (id: string, route: { provider: string; model: string }) => ({ id, route, tier: 'strong', strengths: { coding: 3 } })
const effortsOf = (swarm: Swarm, id: string) => swarm.profiles.find(p => p.id === id)?.efforts
const catalogNotices = (swarm: Swarm) => swarm.routeNotices.filter((n): n is Extract<RouteNotice, { kind: 'catalog' }> => n.kind === 'catalog')

// ── A: the route is not in the allowlist ────────────────────────────────────

describe('route notice A: route outside the Host allowlist', () => {
  it('names the same model under another provider as the fix, and never retries the catalog', async () => {
    const { llm, calls } = fakeLlm({}, { 'magpie-anthropic/group/opus-5.5': false })
    const { swarm, logs, load } = setup({ allowed: [NEW], profiles: [profile('opus', OLD)], llm })
    await load()
    expect(swarm.routeNotices).toEqual([{ kind: 'allowlist', profile: 'opus', route: OLD, suggest: NEW }])
    expect(logs.warn).toHaveLength(1)
    expect(logs.warn[0]).toContain('magpie-anthropic/group/opus-5.5')
    expect(logs.warn[0]).toContain('change this profile\'s provider to magpie')
    // The catalog failed for it too, but a retry cannot fix a config mismatch: one probe at load, none after.
    await advance(DELAYS.reduce((a, b) => a + b, 0) + 60_000)
    expect(calls['magpie-anthropic/group/opus-5.5']).toBe(1)
    expect(swarm.routeNotices.map(n => n.kind)).toEqual(['allowlist'])
    swarm.dispose()
  })

  it('reports nothing when the route is in the allowlist, and when the allowlist is off', async () => {
    for (const allowed of [[OLD, NEW], undefined] as Array<Route[] | undefined>) {
      const { swarm, logs, load } = setup({ allowed, profiles: [profile('opus', OLD)], llm: fakeLlm().llm })
      await load()
      expect(swarm.routeNotices).toEqual([])
      expect(logs.warn).toEqual([])
      swarm.dispose()
    }
  })

  it('gives no suggested route when the allowlist has no entry with the same model', async () => {
    const { swarm, load } = setup({ allowed: [{ provider: 'magpie', model: 'group/sonnet-5.5' }], profiles: [profile('opus', OLD)], llm: fakeLlm().llm })
    await load()
    const [notice] = swarm.routeNotices
    expect(notice).toEqual({ kind: 'allowlist', profile: 'opus', route: OLD })
    expect(notice).not.toHaveProperty('suggest')
    swarm.dispose()
  })

  it('writes the warning once while the state is unchanged, and again after it came back', async () => {
    const { swarm, logs, state, load } = setup({ allowed: [NEW], profiles: [profile('opus', OLD)], llm: fakeLlm().llm })
    await load()
    await load()
    expect(logs.warn).toHaveLength(1)
    state.allowed = [OLD]
    await load()
    expect(swarm.routeNotices).toEqual([])
    state.allowed = [NEW]
    await load()
    expect(logs.warn).toHaveLength(2)
    swarm.dispose()
  })

  it('judges against the allowlist as it is now: a Host change clears the notice without a reload', async () => {
    const { swarm, state, load } = setup({ allowed: [NEW], profiles: [profile('opus', OLD)], llm: fakeLlm().llm })
    await load()
    expect(swarm.routeNotices).toHaveLength(1)
    state.allowed = [OLD, NEW]
    expect(swarm.routeNotices).toEqual([])
    swarm.dispose()
  })

  it('words the fix in both languages', () => {
    const withFix = { kind: 'allowlist' as const, profile: 'opus', route: OLD, suggest: NEW }
    expect(allowlistText(withFix, 'zh')).toContain('白名单里有 magpie/group/opus-5.5，把这个档案的 provider 改成 magpie')
    expect(allowlistText(withFix, 'en')).toContain('The allowlist has magpie/group/opus-5.5; change this profile\'s provider to magpie')
    expect(allowlistText({ kind: 'allowlist', profile: 'opus', route: OLD }, 'zh')).toContain('把 magpie-anthropic/group/opus-5.5 加进 DSH 子代理模型白名单')
    expect(allowlistNotices([{ id: 'x', route: OLD }], { kind: 'off' })).toEqual([])
    expect(allowlistNotices([{ id: 'x', route: OLD }], { kind: 'invalid', error: 'e' })).toEqual([])
    expect(allowlistNotices([{ id: 'x', route: OLD }], { kind: 'routes', routes: [NEW] })).toHaveLength(1)
  })
})

// ── C: the allowlist setting is on but the Host cannot produce a list ───────

describe('route notice C: invalid Host allowlist setting', () => {
  const HOST_ERROR = Object.assign(new Error('subagent.modelSelection.allowedModels is empty'), { code: 'INVALID_MODEL_SELECTION_SETTINGS' })
  const EMPTY_ERROR = 'the allowlist setting is on but the list is empty'
  // The test profile is strong, so the task asks for strong: a lower request would not reach it and fail for that reason instead.
  const ARGS = { description: 'x', prompt: 'x', task_type: 'design', reason: 'cross-module design that needs the strongest tier' }
  const parent = { id: 'root', options: {} } as never
  const dispatch = (swarm: Swarm) => swarm.delegate(ARGS as never, parent, new AbortController().signal)

  for (const [name, allowed, error] of [['throws', HOST_ERROR, HOST_ERROR.message], ['returns an empty list', [], EMPTY_ERROR]] as const) {
    it(`when allowedRoutes ${name}: one notice, one log line, no dispatch, one ledger record`, async () => {
      const { swarm, logs, load, startActivation } = setup({ allowed, profiles: [profile('opus', OLD)], llm: fakeLlm().llm })
      await load()
      await load()
      expect(swarm.routeNotices).toEqual([{ kind: 'allowlist-invalid', error }])
      expect(logs.warn).toHaveLength(1)
      expect(logs.warn[0]).toContain(error)
      await expect(dispatch(swarm)).rejects.toThrow(`Not dispatched: ${logs.warn[0]!.replace('dsh-swarm: ', '')}`)
      expect(startActivation).toHaveBeenCalledTimes(0)
      expect(swarm.ledger.records.map(r => r.outcome)).toEqual(['rejected'])
      swarm.dispose()
    })
  }

  it('does not generate profiles from an unusable allowlist, and does not blame the generated-profile warning on it', async () => {
    const { swarm, load } = setup({ allowed: HOST_ERROR, profiles: [], llm: fakeLlm().llm })
    const warnings = await load()
    expect(swarm.profiles).toEqual([])
    expect(warnings.filter(w => w.includes('allowlist is empty'))).toEqual([])
    swarm.dispose()
  })

  it('shows the invalid state to the settings page as the first notice, with the route list unknown', async () => {
    const { swarm, load } = setup({ allowed: HOST_ERROR, profiles: [profile('opus', OLD)], llm: fakeLlm({}, { 'magpie-anthropic/group/opus-5.5': false }).llm })
    await load()
    const data = JSON.parse(JSON.stringify(settingsData(swarm))) as ProfileSettingsData
    expect(data.routes).toBeNull()
    expect(data.routeNotices?.map(n => n.kind)).toEqual(['allowlist-invalid', 'catalog'])
    swarm.dispose()
  })

  it('judges against the setting as it is now: fixing it clears the notice, breaking it again brings it back', async () => {
    const { swarm, state, load } = setup({ allowed: HOST_ERROR, profiles: [profile('opus', OLD)], llm: fakeLlm().llm })
    await load()
    expect(swarm.routeNotices).toHaveLength(1)
    state.allowed = [OLD]
    expect(swarm.routeNotices).toEqual([])
    state.allowed = []
    expect(swarm.routeNotices).toEqual([{ kind: 'allowlist-invalid', error: EMPTY_ERROR }])
    swarm.dispose()
  })

  it('logs again when the error changes after having been logged', async () => {
    const { swarm, logs, state, load } = setup({ allowed: HOST_ERROR, profiles: [profile('opus', OLD)], llm: fakeLlm().llm })
    await load()
    state.allowed = []
    await load()
    expect(logs.warn).toHaveLength(2)
    swarm.dispose()
  })

  for (const [name, allowed] of [['off (undefined)', undefined], ['a list with the route', [OLD]]] as const) {
    it(`counter-example, allowlist ${name}: no notice, and dispatch reaches the Host`, async () => {
      const { swarm, load, startActivation } = setup({ allowed, profiles: [profile('opus', OLD)], llm: fakeLlm().llm })
      await load()
      expect(swarm.routeNotices).toEqual([])
      await expect(dispatch(swarm)).rejects.toThrow('stop here')
      expect(startActivation).toHaveBeenCalledTimes(1)
      expect(swarm.ledger.records.some(r => r.outcome === 'rejected')).toBe(false)
      swarm.dispose()
    })
  }
})

// ── B: the catalog cannot resolve the route for now ─────────────────────────

describe('autofillFromCatalog failures option', () => {
  it('collects the profiles that failed, and stays compatible without the option', async () => {
    const { llm } = fakeLlm({}, { 'magpie-anthropic/group/opus-5.5': false })
    const config = Config({} as never) as never as { selection: Parameters<typeof normalizeProfiles>[1] }
    const make = () => normalizeProfiles([profile('opus', OLD), profile('fine', NEW)] as never, config.selection).profiles
    const failures: CatalogFailure[] = []
    const warnings = await autofillFromCatalog(make(), llm, undefined, { priceWarning: false, failures })
    expect(failures).toEqual([{ id: 'opus', route: OLD, message: 'no adapter registered for provider "magpie-anthropic"' }])
    expect(warnings).toHaveLength(1)
    expect(await autofillFromCatalog(make(), llm, undefined, { priceWarning: false })).toHaveLength(1)
    const ok: CatalogFailure[] = []
    await autofillFromCatalog(make(), fakeLlm().llm, undefined, { priceWarning: false, failures: ok })
    expect(ok).toEqual([])
  })
})

describe('route notice B: catalog lookup fails, retried on a timer', () => {
  const KEY = 'magpie/group/opus-5.5'

  it('retries, then rebuilds when the lookup recovers: efforts filled, notice cleared, one info line', async () => {
    const { llm, calls } = fakeLlm({ [KEY]: [false, false] })
    const { swarm, logs, load } = setup({ allowed: [NEW], profiles: [profile('opus', NEW)], llm })
    await load()
    expect(effortsOf(swarm, 'opus')).toBeUndefined()
    expect(swarm.routeNotices).toEqual([{ kind: 'catalog', profile: 'opus', route: NEW, error: 'no adapter registered for provider "magpie"', attempt: 0, max: 5, nextAt: T0 + 5_000, gaveUp: false }])
    expect(calls[KEY]).toBe(1)
    await advance(5_000)
    expect(calls[KEY]).toBe(2)
    expect(catalogNotices(swarm)[0]).toMatchObject({ attempt: 1, nextAt: T0 + 5_000 + 15_000, gaveUp: false })
    expect(effortsOf(swarm, 'opus')).toBeUndefined()
    await advance(15_000)
    await until(() => effortsOf(swarm, 'opus') !== undefined)
    expect(effortsOf(swarm, 'opus')).toEqual(['low', 'high'])
    expect(swarm.profiles.find(p => p.id === 'opus')?.contextWindow).toBe(200_000)
    expect(swarm.routeNotices).toEqual([])
    // Probe at 3 (ok) plus the rebuild's own lookup at 4.
    expect(calls[KEY]).toBe(4)
    expect(logs.info.filter(m => m.includes('now resolves profile opus'))).toHaveLength(1)
    expect(logs.warn).toEqual([])
    await advance(600_000)
    expect(calls[KEY]).toBe(4)
    swarm.dispose()
  })

  it('probes only the profiles still failing, and rebuilds as soon as one of them resolves', async () => {
    const A = 'magpie/model-a'
    const B = 'magpie/model-b'
    const { llm, calls } = fakeLlm({ [A]: [false], [B]: [false, false, false] })
    const { swarm, load } = setup({ allowed: [{ provider: 'magpie', model: 'model-a' }, { provider: 'magpie', model: 'model-b' }], profiles: [profile('a', { provider: 'magpie', model: 'model-a' }), profile('b', { provider: 'magpie', model: 'model-b' })], llm })
    await load()
    expect(catalogNotices(swarm).map(n => n.profile)).toEqual(['a', 'b'])
    await advance(5_000)
    // a resolved, b did not: the rebuild gives a its efforts at once instead of waiting for b.
    await until(() => effortsOf(swarm, 'a') !== undefined)
    await settle()
    expect(effortsOf(swarm, 'a')).toEqual(['low', 'high'])
    expect(effortsOf(swarm, 'b')).toBeUndefined()
    // Load, probe, rebuild for each; b keeps its retry count through the rebuild.
    expect(calls[A]).toBe(3)
    expect(calls[B]).toBe(3)
    expect(catalogNotices(swarm)).toEqual([expect.objectContaining({ profile: 'b', attempt: 1, nextAt: Date.now() + 15_000 })])
    await advance(15_000)
    await until(() => effortsOf(swarm, 'b') !== undefined)
    // Only b is probed (4), then the rebuild looks both up again.
    expect(calls[B]).toBe(5)
    expect(calls[A]).toBe(4)
    expect(swarm.routeNotices).toEqual([])
    swarm.dispose()
  })

  it('stops after exactly five retries, warns once with the error, and schedules nothing more', async () => {
    const { llm, calls } = fakeLlm({}, { [KEY]: false })
    const { swarm, logs, load } = setup({ allowed: [NEW], profiles: [profile('opus', NEW)], llm })
    await load()
    let at = T0
    for (const [i, delay] of DELAYS.entries()) {
      expect(catalogNotices(swarm)[0]).toMatchObject({ attempt: i, nextAt: at + delay, gaveUp: false })
      await advance(delay)
      at += delay
      expect(calls[KEY]).toBe(i + 2)
      // Only the last failure is reported at warn level.
      expect(logs.warn).toHaveLength(i === DELAYS.length - 1 ? 1 : 0)
    }
    const [gaveUp] = catalogNotices(swarm)
    expect(gaveUp).toMatchObject({ attempt: 5, max: 5, gaveUp: true })
    expect(gaveUp).not.toHaveProperty('nextAt')
    expect(logs.warn[0]).toContain('opus (magpie/group/opus-5.5): no adapter registered')
    expect(logs.warn[0]).toContain('/swarm-scores')
    await advance(600_000)
    expect(calls[KEY]).toBe(6)
    expect(logs.warn).toHaveLength(1)
    swarm.dispose()
  })

  it('keeps the retry count through the rebuild a retry starts, so a flaky catalog cannot loop forever', async () => {
    // Initial lookup fails, retry 1 fails, retry 2 resolves, the rebuild lookup itself fails again, then it keeps failing.
    const { llm, calls } = fakeLlm({ [KEY]: [false, false, true, false] }, { [KEY]: false })
    const { swarm, logs, load } = setup({ allowed: [NEW], profiles: [profile('opus', NEW)], llm })
    await load()
    await advance(5_000)
    await advance(15_000)
    await until(() => calls[KEY] === 4)
    await settle()
    // Two retries done: the next one waits the third delay, not the first.
    expect(catalogNotices(swarm)[0]).toMatchObject({ attempt: 2, nextAt: Date.now() + 30_000, gaveUp: false })
    await advance(30_000)
    await advance(60_000)
    await advance(120_000)
    expect(catalogNotices(swarm)[0]).toMatchObject({ attempt: 5, gaveUp: true })
    expect(calls[KEY]).toBe(7)
    expect(logs.warn).toHaveLength(1)
    await advance(600_000)
    expect(calls[KEY]).toBe(7)
    swarm.dispose()
  })

  it('starts the count again on a load that is not a retry', async () => {
    const { llm, calls } = fakeLlm({}, { [KEY]: false })
    const { swarm, load } = setup({ allowed: [NEW], profiles: [profile('opus', NEW)], llm })
    await load()
    for (const delay of DELAYS) await advance(delay)
    expect(catalogNotices(swarm)[0]?.gaveUp).toBe(true)
    await load()
    expect(catalogNotices(swarm)[0]).toMatchObject({ attempt: 0, gaveUp: false, nextAt: Date.now() + 5_000 })
    const before = calls[KEY]!
    await advance(5_000)
    expect(calls[KEY]).toBe(before! + 1)
    swarm.dispose()
  })

  it('does not retry after dispose', async () => {
    const { llm, calls } = fakeLlm({}, { [KEY]: false })
    const { swarm, load } = setup({ allowed: [NEW], profiles: [profile('opus', NEW)], llm })
    await load()
    swarm.dispose()
    await advance(600_000)
    expect(calls[KEY]).toBe(1)
  })

  it('keeps one timer: a new load replaces the plan instead of adding a second one', async () => {
    const { llm, calls } = fakeLlm({}, { [KEY]: false })
    const { swarm, load } = setup({ allowed: [NEW], profiles: [profile('opus', NEW)], llm })
    await load()
    await load()
    expect(calls[KEY]).toBe(2)
    await advance(5_000)
    expect(calls[KEY]).toBe(3)
    swarm.dispose()
  })
})

// ── the settings page ───────────────────────────────────────────────────────

describe('route notices on the settings page', () => {
  it('puts both kinds in the page data, and leaves the key out when there are none', async () => {
    const { llm } = fakeLlm({}, { 'magpie/model-b': false })
    const { swarm, load } = setup({
      allowed: [NEW, { provider: 'magpie', model: 'model-b' }],
      profiles: [profile('opus', OLD), profile('b', { provider: 'magpie', model: 'model-b' })], llm })
    await load()
    const data = JSON.parse(JSON.stringify(settingsData(swarm))) as ProfileSettingsData
    expect(data.routeNotices).toEqual([
      { kind: 'allowlist', profile: 'opus', route: OLD, suggest: NEW },
      { kind: 'catalog', profile: 'b', route: { provider: 'magpie', model: 'model-b' }, error: 'no adapter registered for provider "magpie"', attempt: 0, max: 5, nextAt: T0 + 5_000, gaveUp: false },
    ])
    swarm.dispose()
    const clean = setup({ allowed: [NEW], profiles: [profile('opus', NEW)], llm: fakeLlm().llm })
    await clean.load()
    expect(settingsData(clean.swarm)).not.toHaveProperty('routeNotices')
    clean.swarm.dispose()
  })

  const at = T0 + 5_000
  const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 8)
  const allowlist: RouteNotice = { kind: 'allowlist', profile: 'opus', route: OLD, suggest: NEW }
  type Catalog = Extract<RouteNotice, { kind: 'catalog' }>
  const retrying: Catalog = { kind: 'catalog', profile: 'b', route: NEW, error: 'no adapter registered for provider "magpie"', attempt: 1, max: 5, nextAt: at, gaveUp: false }
  const gaveUp: Catalog = { kind: 'catalog', profile: 'b', route: NEW, error: retrying.error, attempt: 5, max: 5, gaveUp: true }

  it('words each case in Chinese and English', () => {
    expect(routeNoticeLines(allowlist, 'zh')).toEqual({
      what: '档案 opus（写在 dsh-swarm 配置里）的路由 magpie-anthropic/group/opus-5.5 不在 DSH 子代理模型白名单里，派发时会被跳过，所有任务落到其他档案。',
      advice: '建议：白名单里有 magpie/group/opus-5.5，把这个档案的 provider 改成 magpie（在下面的卡片里改路由并保存，插件会自动重新加载）。',
    })
    expect(routeNoticeLines({ kind: 'allowlist', profile: 'opus', route: OLD }, 'zh').advice).toBe('建议：把 magpie-anthropic/group/opus-5.5 加进 DSH 子代理模型白名单，或在配置里删掉这个档案。')
    expect(routeNoticeLines(allowlist, 'en').what).toBe('Profile opus (written in the dsh-swarm config) has route magpie-anthropic/group/opus-5.5, which is not in the DSH subagent model allowlist. Dispatch skips it, so every task goes to other profiles.')
    expect(routeNoticeLines(allowlist, 'en').advice).toContain('change this profile\'s provider to magpie')
    const zhRetry = routeNoticeLines(retrying, 'zh')
    expect(zhRetry.what).toBe(`档案 b（magpie/group/opus-5.5）在模型目录里查不到：no adapter registered for provider "magpie"。思考强度、上下文长度暂按未知处理，派发时不传强度参数。第 2/5 次重试在 ${clock(at)}。`)
    expect(zhRetry.advice).toBe('通常是 DSH 刚启动或插件刚重新加载，供应商还没就绪，会自动恢复，不需要操作。')
    expect(routeNoticeLines(retrying, 'en').what).toContain(`Retry 2/5 at ${clock(at)}.`)
    expect(routeNoticeLines({ ...retrying, nextAt: undefined } as never, 'zh').what).toContain('第 2/5 次重试进行中。')
    const zhGave = routeNoticeLines(gaveUp, 'zh')
    expect(zhGave.what).toContain('已重试 5 次仍失败。')
    expect(zhGave.what).not.toContain('次重试在')
    expect(zhGave.advice).toBe('建议：① 确认对应的供应商插件已启用；② 核对 provider/model 写法与 DSH 模型设置一致；③ 处理后在会话里运行 /swarm-scores 重新加载档案，或重启 DSH。')
    expect(routeNoticeLines(gaveUp, 'en').what).toContain('Still failing after 5 retries.')
    expect(routeNoticeLines(gaveUp, 'en').advice).toContain('/swarm-scores')
    expect(formatClock(at)).toBe(clock(at))
  })

  it('words the invalid allowlist in Chinese and English', () => {
    const invalid: RouteNotice = { kind: 'allowlist-invalid', error: 'allowedModels is empty' }
    expect(routeNoticeLines(invalid, 'zh')).toEqual({
      what: 'DSH 子代理模型白名单设置已开启但无效：allowedModels is empty。dsh-swarm 不会派发子代理，派发会直接报错。',
      advice: '建议：在 DSH 的子代理设置里至少加一个允许的模型，或关闭模型选择；改完后插件会自动重新加载。',
    })
    expect(routeNoticeLines(invalid, 'en')).toEqual({
      what: 'The DSH subagent model allowlist setting is on but invalid: allowedModels is empty. dsh-swarm will not dispatch subagents; dispatching fails right away.',
      advice: 'Suggestion: in the DSH subagent settings, allow at least one model or turn model selection off; the plugin reloads by itself afterwards.',
    })
  })

  it('draws the warning box at the top of the profiles block with a title badge, and nothing when there are no notices', async () => {
    const h = React.createElement
    const P = {
      SettingsForm: (p: { children: unknown }) => h('form', null, p.children as never),
      Switch: (p: { label: string }) => h('button', { 'aria-label': p.label }),
    }
    const { SwarmSettingsPage } = createSettingsPage(React as never, P)
    const snap: ScopeSnapshot = { status: 'ready', value: Config({} as never), base: Config({} as never), user: {}, writable: true, revision: 1 }
    const leaf = new LeafForm({ getSnapshot: () => snap, subscribe: () => () => {}, mutate: async (_ops: readonly PathOp[]) => true }, SETTING_FIELDS)
    const render = async (routeNotices: RouteNotice[], lang: string): Promise<string> => {
      const data: ProfileSettingsData = { v: 1, profiles: [], routes: [NEW], files: [], strengthKeys: [], ...routeNotices.length ? { routeNotices } : {} }
      const form = new ProfileForm({ load: async () => structuredClone(data), save: async () => ({ ok: true }) }, { wait: async () => {} })
      await form.refresh()
      const g = globalThis as { document?: unknown }
      const saved = g.document
      g.document = { documentElement: { lang } }
      try { return renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => leaf, getProfiles: () => form })) } finally { g.document = saved }
    }
    const zh = await render([allowlist, retrying], 'zh-CN')
    expect(zh).toContain('data-route-notices')
    expect(zh.match(/data-route-notice="/g)).toHaveLength(2)
    expect(zh).toContain('data-route-notice="allowlist" data-route-notice-profile="opus"')
    expect(zh).toContain('路由问题 2 项')
    // Above the section intro and the cards.
    expect(zh.indexOf('data-route-notices')).toBeLessThan(zh.indexOf('data-profile-cards'))
    expect(zh.indexOf('data-route-notices')).toBeGreaterThan(zh.indexOf('data-swarm-section="profiles"'))
    expect(await render([gaveUp], 'en')).toContain('Still failing after 5 retries.')
    // The invalid-allowlist notice belongs to no profile, so it draws without the profile attribute, and first.
    const invalid = await render([{ kind: 'allowlist-invalid', error: 'E' }, allowlist], 'en')
    expect(invalid).toContain('data-route-notice="allowlist-invalid"')
    expect(invalid.match(/data-route-notice-profile=/g)).toHaveLength(1)
    expect(invalid.indexOf('data-route-notice="allowlist-invalid"')).toBeLessThan(invalid.indexOf('data-route-notice="allowlist"'))
    expect(invalid).toContain('The DSH subagent model allowlist setting is on but invalid: E.')
    const none = await render([], 'zh-CN')
    expect(none).not.toContain('data-route-notices')
    expect(none).not.toContain('路由问题')
  })
})
