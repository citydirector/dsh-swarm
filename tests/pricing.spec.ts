/**
 * Time-of-use prices, the LiteLLM price table and the fixes to automatic
 * profiles. The price fixture is a subset of BerriAI/litellm
 * model_prices_and_context_window.json (MIT) fetched 2026-12-14 UTC.
 * 2026-12-14 is a Monday; 2026-12-19 a Saturday.
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyClock, applyOnlinePrices, priceAt, rowsFromLiteLlm, scheduleFromInput, windowActive } from '../src/pricing.ts'
import type { PriceSchedule } from '../src/pricing.ts'
import { calibrate, matchProfiles } from '../src/leaderboard/calibrate.ts'
import { attachPrices, parseCsv, rowsFromTable, V2_MAPPING } from '../src/leaderboard/livebench.ts'
import { normalizeProfiles, profilesFromRoutes } from '../src/profiles.ts'
import { effortSection, profileLine } from '../src/prompt.ts'
import { scoreLine } from '../src/index.ts'
import { DEFAULT_TASK_TYPES, DEFAULT_TIERS, effectivePolicy } from '../src/config.ts'
import type { FetchLike } from '../src/leaderboard/types.ts'
import { Config } from '../src/config.ts'
import { Swarm } from '../src/swarm.ts'

const fx = (p: string) => readFileSync(join(import.meta.dirname, 'fixtures', p), 'utf8')
const policy = { minStrongReasonChars: 12, minOverrideReasonChars: 12, onTierFull: 'downgrade' as const, defaultStrength: 2.5, tierThresholds: { standard: 1, strong: 6 } }
const T = (d: number, h: number, m = 0) => Date.UTC(2026, 11, d, h, m)
const snapshot = () => {
  const { rows } = rowsFromLiteLlm(JSON.parse(fx('litellm/prices-sample.json')))
  return { source: 'litellm', release: '2026-12-14', fetchedAt: 't', urls: [], license: 'MIT', rows, mapping: {} }
}
const deepseek = (): PriceSchedule => {
  const row = snapshot().rows.find(r => r.model === 'deepseek/deepseek-flash')!
  return { base: row.price!, baseLabel: '高峰', periods: row.periods!, source: 'online' }
}

describe('price windows', () => {
  it('reads the LiteLLM table: per-token to per-million, both off-peak shapes, chat models only', () => {
    const { rows } = rowsFromLiteLlm(JSON.parse(fx('litellm/prices-sample.json')))
    expect(rows.find(r => r.model === 'text-embedding-3-small')).toBeUndefined()
    expect(rows.find(r => r.model === 'claude-opus-5-5')?.price).toEqual({ input: 4, output: 20 })
    const ds = rows.find(r => r.model === 'deepseek/deepseek-flash')!
    expect(ds.price).toEqual({ input: 0.3, output: 1.2 })
    // The off-peak entry carries cache_read_input_token_cost 3e-9 → 0.003 per million; the base entry has none.
    expect(ds.periods?.[0]?.price).toEqual({ input: 0.15, output: 0.6, cacheRead: 0.003 })
    expect(ds.source).toContain('api-docs.deepseek.com')
    // Flat shape: hours_utc directly on off_peak_pricing.
    const dash = rows.find(r => r.model === 'dashscope/deepseek-v4.1-flash')!
    expect(dash.periods?.[0]?.windows).toEqual([{ from: '14:00', to: '24:00', timezone: 'UTC' }])
  })

  it('DeepSeek: peak 01–04 and 06–10 UTC on weekdays, off-peak otherwise; edges are [from, to)', () => {
    const s = deepseek()
    expect(priceAt(s, T(14, 2)).price).toEqual({ input: 0.3, output: 1.2 })
    expect(priceAt(s, T(14, 5)).price).toEqual({ input: 0.15, output: 0.6, cacheRead: 0.003 })
    expect(priceAt(s, T(14, 9, 59)).label).toBe('高峰')
    expect(priceAt(s, T(14, 10)).label).toBe('低谷')
    expect(priceAt(s, T(19, 2)).label).toBe('低谷')
  })

  it('finds the next change, across a weekend too', () => {
    const s = deepseek()
    expect(priceAt(s, T(14, 2)).nextChangeAt).toBe(T(14, 4))
    expect(priceAt(s, T(14, 4)).nextChangeAt).toBe(T(14, 6))
    // Saturday: next peak is Monday 01:00 UTC.
    const sat = priceAt(s, T(19, 12))
    expect(sat.nextChangeAt).toBe(T(21, 1))
    expect(sat.nextPrice).toEqual({ input: 0.3, output: 1.2 })
  })

  it('user windows: zone, midnight crossing belongs to the start day, whole day, end of day', () => {
    const w = { from: '22:00', to: '08:00', days: [1, 2, 3, 4, 5], timezone: 'Asia/Shanghai' }
    expect(windowActive(w, Date.UTC(2026, 11, 18, 15))).toBe(true) // Fri 23:00 CST
    expect(windowActive(w, Date.UTC(2026, 11, 18, 23))).toBe(true) // Sat 07:00 CST, started Friday
    expect(windowActive(w, Date.UTC(2026, 11, 19, 15))).toBe(false) // Sat 23:00 CST
    expect(windowActive(w, Date.UTC(2026, 11, 20, 23))).toBe(false) // Mon 07:00 CST, Sunday not listed
    expect(windowActive({ from: '00:00', to: '00:00', days: [6] }, T(19, 13))).toBe(true)
    expect(windowActive({ from: '10:00', to: '24:00' }, T(14, 23, 59))).toBe(true)
    expect(() => scheduleFromInput({ input: 1, output: 2, periods: [{ input: 0.5, output: 1, windows: [{ from: '25:00', to: '08:00' }] }] })).toThrow()
    const s = scheduleFromInput({ input: 1, output: 2, label: '峰时', periods: [{ label: '谷时', input: 0.5, output: 1, windows: [{ ...w, days: ['mon', 'tue', 'wed', 'thu', 'fri'] }] }] })
    expect(s.periods[0]!.windows[0]!.days).toEqual([1, 2, 3, 4, 5])
    expect(priceAt(s, Date.UTC(2026, 11, 18, 15)).label).toBe('谷时')
  })
})

describe('matching', () => {
  it('segment: the closest unique row wins (provider and region prefixes count as extra)', () => {
    const ps = normalizeProfiles(profilesFromRoutes([
      { provider: 'gw', model: 'group/opus-5.5' },
      { provider: 'gw', model: 'group/haiku-5.5' },
      { provider: 'gw', model: 'group/deepseek-v4.1-flash' },
    ]), policy).profiles
    // Same options as the price path in pricing.ts: dated and undated price keys name one model.
    const r = matchProfiles(ps, snapshot().rows, {}, 'litellm', { segment: true, versionGuard: false })
    expect(r.matches.get('group-opus-5.5')?.model).toBe('claude-opus-5-5')
    expect(r.how.get('group-opus-5.5')).toBe('segment')
    expect(r.matches.get('group-haiku-5.5')?.model).toBe('claude-haiku-5-5')
    // Several resellers list deepseek-v4.1-flash at different prices and windows; the official key is
    // deepseek/deepseek-flash. No guess: the profile needs an alias.
    expect(r.matches.has('group-deepseek-v4.1-flash')).toBe(false)
    expect(r.warnings.join('\n')).toMatch(/group-deepseek-v4\.1-flash 匹配到多个模型.*dashscope.*未采用/)
  })

  it('segment refuses equally close rows that differ, accepts them when equivalent, and is off with exact', () => {
    const rows = [{ model: 'vendor-x-1', scores: {}, price: { input: 1, output: 2 } }, { model: 'other-x-1', scores: {}, price: { input: 3, output: 4 } }]
    const ps = normalizeProfiles([{ id: 'x', route: { provider: 'p', model: 'x-1' }, tier: 'cheap' }], policy).profiles
    const many = matchProfiles(ps, rows, {}, 's', { segment: true })
    expect(many.matches.size).toBe(0)
    expect(many.warnings[0]).toContain('同样接近')
    const same = matchProfiles(ps, rows.map(r => ({ ...r, price: { input: 1, output: 2 } })), {}, 's', { segment: true, equivalent: (a, b) => a.price?.input === b.price?.input })
    expect(same.matches.get('x')?.model).toBe('other-x-1')
    expect(matchProfiles(ps, rows, {}, 's', { segment: false }).matches.size).toBe(0)
    // An alias is compared by its full name first: deepseek/deepseek-flash must not collide with
    // deepseek-flash or inferenceapis/deepseek-flash, which equal it once the prefix is stripped.
    const ds = normalizeProfiles([{ id: 'ds', route: { provider: 'p', model: 'group/deepseek-v4.1-flash' }, tier: 'cheap' }], policy).profiles
    const al = matchProfiles(ds, snapshot().rows, { ds: ['deepseek/deepseek-flash'] }, 's', { segment: true })
    expect(al.matches.get('ds')?.model).toBe('deepseek/deepseek-flash')
    expect(al.how.get('ds')).toBe('alias')
    // An alias disables segment matching for that profile.
    expect(matchProfiles(ps, rows, { x: ['nope'] }, 's', { segment: true }).matches.size).toBe(0)
  })

  it('LiveBench: whitelist profiles get their tier from the board price (was stuck at standard)', () => {
    const ps = normalizeProfiles(profilesFromRoutes([
      { provider: 'gw', model: 'group/opus-5.5' }, { provider: 'gw', model: 'group/haiku-5.5' },
      { provider: 'gw', model: 'group/fable-5.2' }, { provider: 'gw', model: 'group/deepseek-v4.1-flash' },
    ]), policy).profiles
    const rows = rowsFromTable(parseCsv(fx('livebench/v2-20261106-table.csv')), JSON.parse(fx('livebench/v2-20261106-categories.json')))
    attachPrices(rows, parseCsv(fx('livebench/v2-20261106-cost.csv')))
    const rep = calibrate(ps, { source: 'livebench', release: 'v2', fetchedAt: 't', urls: [], license: '', rows, mapping: V2_MAPPING }, {}, { fillPrice: true, thresholds: policy.tierThresholds, segment: true })
    const by = Object.fromEntries(ps.map(p => [p.id, p]))
    expect(rep.applied.find(a => a.profile === 'group-fable-5.2')?.model).toBe('claude-fable-5.2')
    expect(by['group-opus-5.5']).toMatchObject({ tier: 'strong', provenance: { tier: 'leaderboard' } })
    expect(by['group-haiku-5.5']!.tier).toBe('cheap')
    // The board only lists the dated deepseek-v4.1-flash-1017: an undated profile name must not take its row.
    expect(by['group-deepseek-v4.1-flash']!.provenance.tier).not.toBe('leaderboard')
    expect(rep.applied.some(a => a.profile === 'group-deepseek-v4.1-flash')).toBe(false)
    expect(rep.warnings.join('\n')).toContain('只有带日期版本的 deepseek-v4.1-flash-1017')
    expect(rep.applied.every(a => a.how === 'segment')).toBe(true)
  })
})

describe('user price wins as a whole', () => {
  const online = snapshot()
  it('a fixed user price ignores online periods', () => {
    const ps = normalizeProfiles([{ id: 'ds', route: { provider: 'deepseek', model: 'deepseek-flash' }, price: { input: 0.3, output: 1.2 } }], policy).profiles
    applyOnlinePrices(ps, online, { ds: ['deepseek/deepseek-flash'] }, { segment: true })
    expect(ps[0]!.schedule).toMatchObject({ source: 'user', periods: [] })
    applyClock(ps, T(14, 5), policy.tierThresholds)
    expect(ps[0]!.price).toEqual({ input: 0.3, output: 1.2 })
  })
  it('user periods ignore an online fixed price', () => {
    const ps = normalizeProfiles([{ id: 'op', route: { provider: 'a', model: 'claude-opus-5-5' }, price: { input: 4, output: 20, periods: [{ label: '夜间', input: 1, output: 5, windows: [{ from: '00:00', to: '06:00' }] }] } }], policy).profiles
    applyOnlinePrices(ps, online, {}, { segment: true })
    expect(ps[0]!.schedule?.source).toBe('user')
    applyClock(ps, T(14, 3), policy.tierThresholds)
    expect(ps[0]!.price).toEqual({ input: 1, output: 5 })
    expect(ps[0]!.tier).toBe('standard')
  })
  it('online price fills price, cost and tier only where the user wrote none', () => {
    const ps = normalizeProfiles([{ id: 'op', route: { provider: 'a', model: 'claude-opus-5-5' }, tier: 'standard' }], policy).profiles
    applyOnlinePrices(ps, online, {}, { segment: true })
    applyClock(ps, T(14, 3), policy.tierThresholds)
    expect(ps[0]).toMatchObject({ tier: 'standard', cost: 8, provenance: { tier: 'user', cost: 'online', price: 'online' } })
  })
})

describe('swarm: clock, context notices, refresh warnings', () => {
  const routes = [{ provider: 'gw', model: 'group/deepseek-v4.1-flash' }, { provider: 'gw', model: 'group/opus-5.5' }, { provider: 'gw', model: 'group/haiku-5.5' }]
  const ctxWith = (warned: string[] = []) => ({
    logger: { info: () => {}, warn: (m: string) => { warned.push(m) } },
    get: (name: string) => name === 'subagentModelSelection' ? { allowedRoutes: () => routes } : undefined,
  }) as never
  const url = 'https://prices.example/litellm.json'
  const fetch: FetchLike = (async (u: string) => ({ ok: u === url, status: u === url ? 200 : 404, text: async () => fx('litellm/prices-sample.json') })) as FetchLike
  const make = (extra: Record<string, unknown> = {}) => Config({
    catalogAutofill: false, ledger: { file: '' },
    prices: { litellm: { enabled: true, url, cacheFile: join(mkdtempSync(join(tmpdir(), 'swarm-px-')), 'p.json'), aliases: { 'group-deepseek-v4.1-flash': ['deepseek/deepseek-flash'] } } },
    ...extra,
  } as never) as never

  it('prices whitelist profiles online, then warns before, announces after, and settles', async () => {
    const clock = { t: T(14, 3, 50) }
    const s = new Swarm(ctxWith(), make(), fetch, { now: () => clock.t })
    const w = await s.loadProfiles({ refreshPrices: true })
    expect(w.join('\n')).toContain('价格：group-deepseek-v4.1-flash ← deepseek/deepseek-flash（别名，含峰谷时段）')
    // Coverage is checked after pricing: tiers filled by prices are not reported missing.
    expect(w.join('\n')).not.toMatch(/没有 (cheap|strong) 档/)
    const by = () => Object.fromEntries(s.profiles.map(p => [p.id, p]))
    expect(by()['group-opus-5.5']).toMatchObject({ tier: 'strong', provenance: { tier: 'online' } })
    expect(by()['group-haiku-5.5']!.tier).toBe('cheap')
    expect(by()['group-deepseek-v4.1-flash']!.price).toEqual({ input: 0.3, output: 1.2 })
    // Policy line: ranges, not the value of the moment.
    expect(profileLine(by()['group-deepseek-v4.1-flash']!)).toContain('相对成本 0.3–0.5（当前值见运行时上下文）')
    // 10 minutes before 04:00 UTC: inside the 15-minute lead.
    const before = s.priceText()
    expect(before).toContain('价格将在 04:00 UTC（约 10 分钟后）切换')
    expect(before).toContain('输入/输出 0.3/1.2 → 0.15/0.6')
    expect(before).toContain('不急的任务可以等切换后再派')
    // 04:05: the next assembly applies the switch even without the timer.
    clock.t = T(14, 4, 5)
    const after = s.priceText()
    expect(after).toContain('价格已在 04:00 UTC（5 分钟前）切换')
    expect(after).toContain('已过时')
    expect(by()['group-deepseek-v4.1-flash']!.price).toEqual({ input: 0.15, output: 0.6, cacheRead: 0.003 })
    expect(by()['group-deepseek-v4.1-flash']!.cost).toBe(0.3)
    // 04:40: past the 30-minute notice; plain status line with the next change.
    clock.t = T(14, 4, 40)
    const later = s.priceText()
    expect(later).not.toContain('已过时')
    expect(later).toContain('group-deepseek-v4.1-flash 现为低谷 0.15/0.6（cheap），06:00 UTC（约 80 分钟后）变为高峰 0.3/1.2')
    s.dispose()
  })

  it('a tier that changes with the period is announced and applied', async () => {
    const clock = { t: T(14, 23, 50) }
    const cfg = Config({ catalogAutofill: false, ledger: { file: '' }, profiles: [
      { id: 'tou', route: { provider: 'p', model: 'm' }, price: { input: 2, output: 10, label: '峰时', periods: [{ label: '谷时', input: 0.2, output: 1, windows: [{ from: '00:00', to: '08:00' }] }] } },
    ] } as never) as never
    const s = new Swarm(ctxWith(), cfg, fetch, { now: () => clock.t })
    await s.loadProfiles()
    expect(s.profiles[0]).toMatchObject({ tier: 'standard', cost: 4 })
    expect(s.priceText()).toContain('档位 standard→cheap')
    expect(s.priceText()).toContain('cheap 档最便宜 无 → tou(0.4)')
    clock.t = T(15, 0, 1)
    expect(s.ensurePrices()).toHaveLength(1)
    expect(s.profiles[0]).toMatchObject({ tier: 'cheap', cost: 0.4 })
    expect(s.lastSwitch?.changes[0]).toMatchObject({ profile: 'tou', from: { tier: 'standard' }, to: { tier: 'cheap' } })
    s.dispose()
  })

  it('refresh says so when a source is disabled; no such line without refresh', async () => {
    const s = new Swarm(ctxWith(), Config({ catalogAutofill: false, ledger: { file: '' } } as never) as never, fetch)
    const w = (await s.loadProfiles({ refreshLeaderboard: true, refreshPrices: true })).join('\n')
    expect(w).toContain('LiveBench 未启用')
    expect(w).toContain('价格源未启用')
    const quiet = (await s.loadProfiles({})).join('\n')
    expect(quiet).not.toContain('未启用')
    expect(s.priceText()).toBe('')
    s.dispose()
  })
})

describe('review follow-ups', () => {
  it('windows[] inherit weekday_timezone from off_peak_pricing; unreadable rows are dropped with a reason', () => {
    const { rows } = rowsFromLiteLlm(JSON.parse(fx('litellm/prices-sample.json')))
    const tencent = rows.find(r => r.model === 'tencent/deepseek-v4.1-flash')!
    expect(tencent.periods![0]!.windows.every(w => w.dayTimezone === 'Asia/Shanghai')).toBe(true)
    const bad = rowsFromLiteLlm({
      'a/bad-hours': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, mode: 'chat', off_peak_pricing: { input_cost_per_token: 5e-7, hours_utc: '25:00-02:00' } },
      'a/bad-zone': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, mode: 'chat', off_peak_pricing: { input_cost_per_token: 5e-7, hours_utc: '00:00-02:00', weekday_timezone: 'Not/AZone' } },
      'a/no-window': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, mode: 'chat', off_peak_pricing: { input_cost_per_token: 5e-7, windows: [{ hours_utc: [] }] } },
      'a/ok': { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, mode: 'chat' },
    })
    expect(bad.rows.map(r => r.model)).toEqual(['a/ok'])
    expect(bad.skipped.join('\n')).toMatch(/a\/bad-hours[\s\S]*a\/bad-zone.*Not\/AZone[\s\S]*a\/no-window/)
  })

  it('a window crossing midnight takes its weekday once, at the start, also in another zone', () => {
    const w = (days: number[]) => ({ from: '22:00', to: '02:00', days, timezone: 'UTC', dayTimezone: 'Asia/Shanghai' })
    // Opens Monday 22:00 UTC = Tuesday 06:00 in Shanghai: both halves are Tuesday's.
    expect([windowActive(w([2]), T(14, 22, 30)), windowActive(w([2]), T(15, 1))]).toEqual([true, true])
    expect([windowActive(w([1]), T(14, 22, 30)), windowActive(w([1]), T(15, 1))]).toEqual([false, false])
  })

  it('drops periods without windows and records a price change under the same label', () => {
    expect(scheduleFromInput({ input: 1, output: 2, periods: [{ input: 0.5, output: 1, windows: [] }] }).periods).toHaveLength(0)
    const ps = normalizeProfiles([{ id: 'x', route: { provider: 'p', model: 'm' }, tier: 'cheap', price: { input: 1, output: 2, label: '标准', periods: [{ label: '标准', input: 0.5, output: 1, windows: [{ from: '00:00', to: '06:00' }] }] } }], policy).profiles
    applyClock(ps, T(14, 7), policy.tierThresholds)
    const changes = applyClock(ps, T(15, 1), policy.tierThresholds)
    expect(changes).toHaveLength(1)
    expect(changes[0]!.to.price).toEqual({ input: 0.5, output: 1 })
  })

  it('scoreLine shows tier and cost sources, the price now and the next switch', () => {
    const ps = normalizeProfiles([{ id: 'ds', route: { provider: 'p', model: 'm' } }], policy).profiles
    applyOnlinePrices(ps, snapshot(), { ds: ['deepseek/deepseek-flash'] }, { segment: true })
    applyClock(ps, T(14, 2), policy.tierThresholds)
    expect(scoreLine(ps[0]!)).toBe('ds: cheap(online), cost 0.5(online), 价格 0.3/1.2（高峰，online：deepseek/deepseek-flash（https://api-docs.deepseek.com/quick_start/pricing）），2026-12-14 04:00 UTC 起低谷 0.15/0.6, ctx ?')
  })

  it('the effort example leaves time-of-use profiles out, so the policy section does not move at a switch', () => {
    const ps = normalizeProfiles([
      { id: 'tou', route: { provider: 'p', model: 'a' }, efforts: ['low', 'high'], price: { input: 0.1, output: 0.2, periods: [{ input: 0.05, output: 0.1, windows: [{ from: '00:00', to: '06:00' }] }] } },
      { id: 'flat', route: { provider: 'p', model: 'b' }, efforts: ['low', 'high'], price: { input: 0.2, output: 0.4 } },
      { id: 'big', route: { provider: 'p', model: 'c' }, efforts: ['low', 'high'], price: { input: 10, output: 40 } },
    ], policy).profiles
    applyClock(ps, T(14, 3), policy.tierThresholds)
    const text = effortSection({ toolName: 't', tiers: DEFAULT_TIERS, taskTypes: DEFAULT_TASK_TYPES, profiles: ps, minStrongReasonChars: 12, isolation: false, language: 'zh', effort: effectivePolicy(Config({} as never) as never) }).join('\n')
    expect(text).toContain('flat@high')
    expect(text).not.toContain('tou@')
  })

  it('defaults: sources off, segment matching on', () => {
    const c = Config({} as never) as never as { prices: { litellm: { enabled: boolean; match: string } }; leaderboards: { livebench: { enabled: boolean; match: string } } }
    expect(c.prices.litellm).toMatchObject({ enabled: false, match: 'segment' })
    expect(c.leaderboards.livebench).toMatchObject({ enabled: false, match: 'segment' })
  })

  it('notice keeps across a reload, survives a late (slept) switch, and prints the zone the window is written in', async () => {
    const clock = { t: Date.UTC(2026, 11, 14, 13, 50) } // 21:50 in Shanghai
    const cfg = Config({ catalogAutofill: false, ledger: { file: '' }, profiles: [
      { id: 'night', route: { provider: 'p', model: 'm' }, tier: 'cheap', price: { input: 1, output: 2, label: '日间', periods: [{ label: '夜间', input: 0.5, output: 1, windows: [{ from: '22:00', to: '08:00', timezone: 'Asia/Shanghai' }] }] } },
    ] } as never) as never
    const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
    const s = new Swarm(ctx, cfg, (async () => ({ ok: false, status: 404, text: async () => '' })) as never, { now: () => clock.t })
    await s.loadProfiles()
    expect(s.priceText()).toContain('14:00 UTC（Asia/Shanghai 22:00）')
    // The machine slept through 22:00 and wakes at 01:00 Shanghai: the notice still shows, with the real switch time.
    clock.t = Date.UTC(2026, 11, 14, 17)
    expect(s.priceText()).toContain('价格已在 14:00 UTC（Asia/Shanghai 22:00）（180 分钟前）切换')
    // A reload within the notice window keeps it.
    clock.t += 10 * 60_000
    await s.loadProfiles()
    expect(s.priceText()).toContain('价格已在 14:00 UTC')
    // Past the window it is gone.
    clock.t += 40 * 60_000
    expect(s.priceText()).not.toContain('价格已在')
    s.dispose()
  })
})
