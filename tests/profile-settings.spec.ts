/**
 * Profile cards and file list of the settings page: where each value is said to come from, the path edits
 * a save sends (changed keys only), adopting an automatic value, the Host-side write, and file paths with
 * $DSH_HOME and ~ expanded. No network: price and board data come from the fixtures other specs use.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { Config, effectivePolicy } from '../src/config.ts'
import { SETTING_FIELDS, SETTING_GROUPS } from '../src/settings-fields.ts'
import { FILE_GROUPS, FILE_NOTES, GROUP_BLOCKS, LEGEND_GROUPS, SOURCE_LEGEND } from '../src/settings-layout.ts'
import { BOARD_SOURCES, SETTINGS_ROUTE, SETTINGS_SAVE_ROUTE, SOURCE_LABELS, WATCH_PATH, applyProfileOps, fieldSource, formatPercent, hitSource, parseField } from '../src/profile-fields.ts'
import type { ProfileOp, ProfileRow, ProfileSettingsData } from '../src/profile-fields.ts'
import { fileRows, priceInputOf, profileRows, realPath, saveProfileOps, settingsData } from '../src/settings-data.ts'
import { normalizeProfiles, profilesFromRoutes, withCacheHit } from '../src/profiles.ts'
import { priceAt, scheduleFromInput } from '../src/pricing.ts'
import type { FetchLike } from '../src/leaderboard/types.ts'
import type { ProfileInput } from '../src/types.ts'
import type { HitChoice, UsageTotals } from '../src/usage.ts'
import { Swarm } from '../src/swarm.ts'
import { ProfileForm, WATCH_MS, fetchTransport, keyPath } from '../client-src/profile-model.ts'
import type { ProfileTransport, SaveReply } from '../client-src/profile-model.ts'
import { LeafForm } from '../client-src/settings-model.ts'
import type { PathOp, ScopeSnapshot } from '../client-src/settings-model.ts'
import { HEADING_LEVELS, SWITCHES_ANCHOR, createSettingsPage, desktopOpener } from '../client-src/settings.ts'
import { FILES_ANCHOR, LOG_ANCHOR, PROFILES_ANCHOR, PROFILE_COPY } from '../client-src/profiles.ts'

const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react') as { createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown }
const { renderToStaticMarkup } = nodeRequire('react-dom/server') as { renderToStaticMarkup(e: unknown): string }

const defaults = (): Config => Config({} as never) as unknown as Config
const policy = defaults().selection
const fx = (p: string) => readFileSync(join(import.meta.dirname, 'fixtures', p), 'utf8')
const noWait = { wait: async () => {} }

// ── sources ─────────────────────────────────────────────────────────────────

describe('source of a value', () => {
  it('a written key is hand-written whatever else is known; an unwritten one names its real source', () => {
    for (const provenance of ['user', 'catalog', 'leaderboard', 'online', 'derived', 'default', undefined] as const) {
      expect([provenance, fieldSource({ written: true, provenance, origin: 'epoch' })]).toEqual([provenance, 'user'])
    }
    expect(fieldSource({ written: false, provenance: 'online' })).toBe('litellm')
    expect(fieldSource({ written: false, provenance: 'catalog' })).toBe('catalog')
    expect(fieldSource({ written: false, provenance: 'derived' })).toBe('derived')
    expect(fieldSource({ written: false, provenance: 'default' })).toBe('default')
    expect(fieldSource({ written: false })).toBe('default')
  })

  it('tells every board apart, and does not guess when the board is not recorded or unknown', () => {
    expect(fieldSource({ written: false, provenance: 'leaderboard', origin: 'epoch' })).toBe('epoch')
    for (const id of ['terminalbench', 'arcprize', 'lechmazur', 'opencompass'] as const) {
      expect([id, fieldSource({ written: false, provenance: 'leaderboard', origin: id })]).toEqual([id, id])
    }
    // An origin that is not a known board (e.g. a typo or a removed adapter) is not shown as one.
    expect(fieldSource({ written: false, provenance: 'leaderboard', origin: 'litellm' })).toBe('leaderboard')
    expect(fieldSource({ written: false, provenance: 'leaderboard', origin: 'arc' })).toBe('leaderboard')
    expect(fieldSource({ written: false, provenance: 'leaderboard' })).toBe('leaderboard')
    // The origin only qualifies a leaderboard value: an online price next to a board record stays LiteLLM.
    expect(fieldSource({ written: false, provenance: 'online', origin: 'epoch' })).toBe('litellm')
  })

  it('a value normalization computed from a hand-written price is derived, not hand-written', () => {
    // Closest wrong answer: provenance says `user`, but the key itself is not in the config.
    expect(fieldSource({ written: false, provenance: 'user' })).toBe('derived')
  })

  it('maps cache-hit sources, keeping session and global measurements apart', () => {
    expect(hitSource('user-profile')).toBe('user')
    expect(hitSource('user-global')).toBe('user-global')
    expect(hitSource('session')).toBe('measured-session')
    expect(hitSource('global')).toBe('measured-global')
    expect(hitSource('default')).toBe('default')
    for (const id of ['user', 'litellm', ...BOARD_SOURCES, 'catalog', 'measured-session', 'measured-global', 'default'] as const) {
      expect([id, Boolean(SOURCE_LABELS[id][0]), Boolean(SOURCE_LABELS[id][1])]).toEqual([id, true, true])
    }
    expect(new Set(Object.values(SOURCE_LABELS).map(l => l[0])).size).toBe(Object.keys(SOURCE_LABELS).length)
  })
})

// ── page data built on the Host ─────────────────────────────────────────────

const globalHit = (p: { id: string; cacheHitRatio?: number }): HitChoice =>
  p.id === 'b' ? { ratio: 0.6, source: 'global', calls: 40 }
    : typeof p.cacheHitRatio === 'number' ? { ratio: p.cacheHitRatio, source: 'user-profile' } : { ratio: 0, source: 'default' }

function sample() {
  const inputs: ProfileInput[] = [
    { id: 'a', route: { provider: 'p', model: 'm1' }, price: { input: 1, output: 2 }, strengths: { coding: 4 } },
    { id: 'b', route: { provider: 'p', model: 'm2' } },
    { id: 'off', route: { provider: 'p', model: 'm3' }, enabled: false, tier: 'strong' },
  ]
  const config: Config = { ...defaults(), profiles: inputs }
  const profiles = normalizeProfiles(inputs, config.selection, { deferCoverage: true }).profiles
  // What a price source, two boards and the catalog leave on a profile that wrote nothing itself.
  const b = profiles.find(p => p.id === 'b')!
  b.price = { input: 0.3, output: 1.2, cacheRead: 0.03 }
  b.tier = 'cheap'
  Object.assign(b.provenance, { 'price': 'online', 'tier': 'online', 'cost': 'online', 'strengths.coding': 'leaderboard', 'strengths.reasoning': 'leaderboard', 'strengths.vision': 'catalog', 'efforts': 'catalog' })
  Object.assign(b.strengths, { coding: 3.1, reasoning: 2.2, vision: 0 })
  b.efforts = ['low', 'high']
  const boardOrigins = { b: { 'price': { source: 'litellm', model: 'vendor/m2' }, 'strengths.coding': { source: 'terminalbench', model: 'm2-live' }, 'strengths.reasoning': { source: 'epoch', model: 'm2-epoch' } } }
  return { config, profiles, boardOrigins, globalHit }
}

describe('profile rows', () => {
  it('one row per config entry, disabled ones included, each field with its source', () => {
    const rows = profileRows(sample())
    expect(rows.map(r => [r.id, r.configured])).toEqual([['a', true], ['b', true], ['off', true]])
    const [a, b, off] = rows as [ProfileRow, ProfileRow, ProfileRow]

    expect(a.fields.route).toEqual({ value: { provider: 'p', model: 'm1' }, source: 'user', written: true })
    expect(a.fields.enabled).toEqual({ value: true, source: 'default', written: false })
    expect(a.fields['price.input']).toEqual({ value: 1, source: 'user', written: true })
    expect(a.fields['price.cacheRead']).toEqual({ source: 'default', written: false })
    expect(a.fields['strengths.coding']).toEqual({ value: 4, source: 'user', written: true })
    // Tier and cost follow the hand-written price but are not in the config themselves.
    expect(a.fields.tier).toMatchObject({ source: 'derived', written: false })
    expect(a.fields.cost).toMatchObject({ source: 'derived', written: false })
    expect(a.fields.cacheHitRatio).toEqual({ value: 0, source: 'default', written: false })

    expect(b.fields.tier).toEqual({ value: 'cheap', source: 'litellm', written: false, detail: 'vendor/m2' })
    expect(b.fields.cost).toMatchObject({ source: 'litellm', written: false })
    expect(b.fields['price.input']).toEqual({ value: 0.3, source: 'litellm', written: false, detail: 'vendor/m2' })
    expect(b.fields['price.cacheRead']).toEqual({ value: 0.03, source: 'litellm', written: false, detail: 'vendor/m2' })
    expect(b.fields['price.cacheWrite']).toEqual({ source: 'default', written: false })
    expect(b.fields['strengths.coding']).toEqual({ value: 3.1, source: 'terminalbench', written: false, detail: 'm2-live' })
    expect(b.fields['strengths.reasoning']).toEqual({ value: 2.2, source: 'epoch', written: false, detail: 'm2-epoch' })
    expect(b.fields['strengths.vision']).toEqual({ value: 0, source: 'catalog', written: false })
    expect(b.fields.cacheHitRatio).toEqual({ value: 0.6, source: 'measured-global', written: false, calls: 40 })
    expect(b.fields.efforts).toEqual({ value: ['low', 'high'], source: 'catalog', written: false })
    expect(b.fields.maxConcurrent).toEqual({ source: 'default', written: false })
    expect(b.priceInput).toEqual({ input: 0.3, output: 1.2, cacheRead: 0.03 })
    expect(b.periods).toEqual([])

    // A disabled entry is not loaded, so only what it wrote is known.
    expect(off.fields.enabled).toEqual({ value: false, source: 'user', written: true })
    expect(off.fields.tier).toEqual({ value: 'strong', source: 'user', written: true })
    expect(off.fields.cost).toEqual({ source: 'default', written: false })
  })

  it('drops a repeated id, reads the version watch, and marks whitelist profiles as not configured', () => {
    const s = sample()
    const twice = profileRows({ ...s, config: { ...s.config, profiles: [...s.config.profiles, { id: 'a', route: { provider: 'p', model: 'other' } }] } })
    expect(twice.map(r => r.id)).toEqual(['a', 'b', 'off'])

    const watching: Config = { ...s.config, leaderboards: { ...s.config.leaderboards, versions: { ...s.config.leaderboards.versions, watch: { a: { family: 'fam', modelsDev: 'v/x' } } } } }
    const rows = profileRows({ ...s, config: watching })
    expect(rows[0]!.watch).toEqual({ modelsDev: 'v/x', family: 'fam' })
    expect(rows[1]!.watch).toBeUndefined()

    const generated = normalizeProfiles(profilesFromRoutes([{ provider: 'p', model: 'M One' }]), policy, { deferCoverage: true }).profiles
    const auto = profileRows({ config: { ...defaults(), profiles: [] }, profiles: generated, boardOrigins: {}, globalHit })
    expect(auto).toHaveLength(1)
    expect(auto[0]).toMatchObject({ id: 'm-one', configured: false })
    expect(auto[0]!.fields.route).toEqual({ value: { provider: 'p', model: 'M One' }, source: 'whitelist', written: false })
  })

  it('a schedule turns back into the hand-written price shape, unless a window has its own weekday zone', () => {
    const input = { input: 0.3, output: 1.2, cacheRead: 0.03, label: '高峰', periods: [{ label: '低谷', input: 0.15, output: 0.6, windows: [{ from: '16:30', to: '00:30', timezone: 'UTC' }] }] }
    const schedule = scheduleFromInput(input)
    expect(priceInputOf(schedule)).toEqual(input)
    expect(priceInputOf(scheduleFromInput({ input: 1, output: 2 }))).toEqual({ input: 1, output: 2 })
    const zoned = { ...schedule, periods: [{ ...schedule.periods[0]!, windows: [{ from: '00:00', to: '08:00', dayTimezone: 'Asia/Shanghai' }] }] }
    expect(priceInputOf(zoned)).toBeUndefined()
  })
})

// ── folded tier and cost ────────────────────────────────────────────────────

describe('effective cost (cache hit folded in)', () => {
  const measuredHit: HitChoice = { ratio: 0.974, source: 'global', calls: 40 }

  function cacheSample() {
    const priced = { input: 3, output: 15 }
    const inputs: ProfileInput[] = [
      { id: 'hi', route: { provider: 'p', model: 'h' }, price: { ...priced, cacheRead: 0.3 } },
      { id: 'nocache', route: { provider: 'p', model: 'n' }, price: priced },
      { id: 'zero', route: { provider: 'p', model: 'z' }, price: { ...priced, cacheRead: 0.3 }, cacheHitRatio: 0 },
    ]
    const config: Config = { ...defaults(), profiles: inputs }
    const profiles = normalizeProfiles(inputs, config.selection, { deferCoverage: true }).profiles
    const hit = (p: { id: string; cacheHitRatio?: number }): HitChoice => typeof p.cacheHitRatio === 'number' ? { ratio: p.cacheHitRatio, source: 'user-profile' } : measuredHit
    return { config, profiles, boardOrigins: {}, effort: effectivePolicy(config), globalHit: hit }
  }

  it('is the same result routing gets from withCacheHit, next to the unchanged list-price tier and cost', () => {
    const s = cacheSample()
    const [hi] = profileRows(s) as [ProfileRow, ProfileRow, ProfileRow]
    const loaded = s.profiles.find(p => p.id === 'hi')!
    const folded = withCacheHit(loaded, measuredHit, s.effort)
    // The path ran: folding returned a copy with a lower cost, not the shared profile.
    expect(folded).not.toBe(loaded)
    expect(folded.cost).toBeLessThan(loaded.cost)
    expect(hi.effective).toEqual({ cost: folded.cost, hitRatio: 0.974, hitSource: 'measured-global' })
    expect(folded.tier).toBe(loaded.tier)
    // The editable fields keep the list-price values, which "make hand-written" writes.
    expect(hi.fields.cost!.value).toBe(loaded.cost)
    expect(hi.fields.tier!.value).toBe(loaded.tier)
  })

  it('is absent without a cache-read price, with hit ratio 0, and when the page has no effort policy', () => {
    const s = cacheSample()
    const [hi, nocache, zero] = profileRows(s) as [ProfileRow, ProfileRow, ProfileRow]
    expect(hi.effective).toBeDefined()
    // Closest wrong answers: a high measured ratio but no cache-read price; a cache-read price but ratio 0.
    expect(nocache.effective).toBeUndefined()
    expect(zero.effective).toBeUndefined()
    const { config, profiles, boardOrigins, globalHit } = s
    expect(profileRows({ config, profiles, boardOrigins, globalHit }).every(r => r.effective === undefined)).toBe(true)
  })

  it('shows a ratio as percent with one decimal, and keeps the stored value a 0–1 fraction', () => {
    expect([0, 0.5, 0.974, 0.12345, 1].map(formatPercent)).toEqual(['0.0%', '50.0%', '97.4%', '12.3%', '100.0%'])
    const s = cacheSample()
    expect(profileRows(s)[0]!.fields.cacheHitRatio!.value).toBe(0.974)
  })

  it('says why a recorded profile still has the default ratio: too few calls, or no input tokens; never for other sources', () => {
    const s = cacheSample()
    const totals = (calls: number, inputTokens: number, cacheReadTokens = 0): UsageTotals => ({ calls, inputTokens, cacheReadTokens, cacheWriteTokens: 0, outputTokens: 10, reasoningTokens: 0 })
    const idle = (): HitChoice => ({ ratio: 0, source: 'default' })
    const rowFor = (t: UsageTotals | undefined, hit: () => HitChoice = idle) =>
      settingsData({ ...s, profiles: s.profiles, allowedRoutes: () => undefined, ledgerCwds: () => [], globalHit: hit }, { measured: () => t }).profiles[0]!.fields.cacheHitRatio!
    // Default minCalls is 20: 5 calls are not enough, and the card says how many it has and needs.
    expect(rowFor(totals(5, 100))).toMatchObject({ source: 'default', unmeasured: { reason: 'min-calls', calls: 5, min: 20 } })
    // Enough calls but no input-side token: the ratio cannot be computed.
    expect(rowFor(totals(30, 0))).toMatchObject({ source: 'default', unmeasured: { reason: 'no-input', calls: 30, min: 20 } })
    // Nothing recorded, or a measured value in use: no explanation.
    expect(rowFor(undefined).unmeasured).toBeUndefined()
    expect(rowFor(totals(0, 0)).unmeasured).toBeUndefined()
    expect(rowFor(totals(5, 100), () => measuredHit).unmeasured).toBeUndefined()
  })
})

// ── file locations ──────────────────────────────────────────────────────────

describe('file locations', () => {
  const home = process.env.DSH_HOME!

  it('shows $DSH_HOME paths expanded, with whether each file exists', () => {
    const patch = join(home, 'profiles', 'p', 'cordis.patch.yml')
    const rows = fileRows(defaults(), { patch, exists: p => p.endsWith('usage.json'), cwds: [join(home, 'ws1'), join(home, 'ws1'), join(home, 'ws2')] })
    expect(rows.map(r => r.id)).toEqual(['home', 'patch', 'usage', 'ledger', 'ledger', 'log', 'litellm', 'modelsdev', 'epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass', 'versions'])
    const by = (id: string) => rows.filter(r => r.id === id)
    expect(by('home')[0]).toMatchObject({ configured: '$DSH_HOME', path: resolve(home) })
    expect(by('patch')[0]).toMatchObject({ path: resolve(patch), exists: false })
    expect(by('usage')[0]).toEqual({ id: 'usage', configured: '$DSH_HOME/.dsh-swarm/usage.json', path: resolve(home, '.dsh-swarm', 'usage.json'), exists: true })
    expect(by('litellm')[0]).toEqual({ id: 'litellm', configured: '$DSH_HOME/.dsh-swarm/cache/litellm-prices.json', path: resolve(home, '.dsh-swarm', 'cache', 'litellm-prices.json'), exists: false })
    expect(by('epoch')[0]!.path).toBe(resolve(home, '.dsh-swarm', 'cache', 'epoch.json'))
    for (const id of ['terminalbench', 'arcprize', 'lechmazur', 'opencompass']) expect([id, by(id)[0]!.path]).toEqual([id, resolve(home, '.dsh-swarm', 'cache', `${id}.json`)])
    expect(by('versions')[0]!.path).toBe(resolve(home, '.dsh-swarm', 'cache', 'versions.json'))
    // The plugin log sits with the other state files, under the data directory by default.
    expect(by('log')).toEqual([{ id: 'log', configured: '$DSH_HOME/.dsh-swarm/plugin.log.jsonl', path: resolve(home, '.dsh-swarm', 'plugin.log.jsonl'), exists: false }])
    // A relative ledger is one file per session directory; a directory seen twice is listed once.
    expect(by('ledger').map(r => r.path)).toEqual([resolve(home, 'ws1', '.dsh-swarm', 'dispatch.jsonl'), resolve(home, 'ws2', '.dsh-swarm', 'dispatch.jsonl')])
    expect(realPath('$DSH_HOME')).toBe(resolve(home))
    expect(realPath('${DSH_HOME}/a.json')).toBe(resolve(home, 'a.json'))
  })

  it('expands ~, leaves a look-alike variable alone, and says so when there is no file to show', () => {
    const base = defaults()
    const usage = (file: string) => fileRows({ ...base, usage: { ...base.usage, file } }, { exists: () => false }).find(r => r.id === 'usage')!
    expect(usage('~/x.json').path).toBe(resolve(homedir(), 'x.json'))
    // `$DSH_HOMEX` is not `$DSH_HOME`: it stays a relative name instead of landing in the data directory.
    expect(usage('$DSH_HOMEX/a.json').path).toBe(resolve('$DSH_HOMEX/a.json'))
    expect(usage('$DSH_HOMEX/a.json').path).not.toBe(resolve(home, 'a.json'))
    expect(usage('')).toEqual({ id: 'usage', configured: '', note: 'memory' })
    const bare = fileRows(base, { exists: () => false })
    expect(bare.find(r => r.id === 'patch')).toEqual({ id: 'patch', configured: '', note: 'unknown' })
    expect(bare.filter(r => r.id === 'ledger')).toEqual([{ id: 'ledger', configured: '.dsh-swarm/dispatch.jsonl', note: 'relative' }])
    // The log file follows its config, and an empty path says it is off rather than pretending to keep it in memory.
    expect(fileRows({ ...base, log: { ...base.log, file: '~/p.jsonl' } }, { exists: () => true }).find(r => r.id === 'log')).toEqual({ id: 'log', configured: '~/p.jsonl', path: resolve(homedir(), 'p.jsonl'), exists: true })
    expect(fileRows({ ...base, log: { ...base.log, file: '' } }, { exists: () => true }).find(r => r.id === 'log')).toEqual({ id: 'log', configured: '', note: 'off' })
    const absolute = join(home, 'ledger', 'd.jsonl')
    expect(fileRows({ ...base, ledger: { ...base.ledger, file: absolute } }, { exists: () => true, cwds: [join(home, 'ws1')] }).filter(r => r.id === 'ledger'))
      .toEqual([{ id: 'ledger', configured: absolute, path: resolve(absolute), exists: true }])
  })
})

// ── path edits on the Host ──────────────────────────────────────────────────

const set = (path: string[], value: unknown): ProfileOp => ({ op: 'set', path, value })
const unset = (path: string[]): ProfileOp => ({ op: 'unset', path })

describe('applying path edits', () => {
  const raw = () => ({
    enabled: true,
    prices: { litellm: { enabled: true } },
    profiles: [
      { id: 'a', route: { provider: 'p', model: 'm1', reasoningEffort: 'high' }, notes: 'keep', strengths: { coding: 4 } },
      { id: 'b', route: { provider: 'p', model: 'm2' } },
    ],
  })

  it('changes only the addressed keys, by profile id, without touching the input', () => {
    const before = raw()
    const next = applyProfileOps(before, [
      set(['profiles', 'b', 'tier'], 'strong'),
      set(['profiles', 'a', 'strengths', 'reasoning'], 3),
      unset(['profiles', 'a', 'strengths', 'coding']),
      set(['profiles', 'a', 'route', 'model'], 'm9'),
    ])
    expect(next).toEqual({
      enabled: true,
      prices: { litellm: { enabled: true } },
      profiles: [
        { id: 'a', route: { provider: 'p', model: 'm9', reasoningEffort: 'high' }, notes: 'keep', strengths: { reasoning: 3 } },
        { id: 'b', route: { provider: 'p', model: 'm2' }, tier: 'strong' },
      ],
    })
    expect(next.prices).toBe(before.prices)
    expect(before).toEqual(raw())
  })

  it('removing the last key of a group removes the group, so a reset leaves nothing behind', () => {
    const next = applyProfileOps(raw(), [unset(['profiles', 'a', 'strengths', 'coding'])]) as { profiles: Array<Record<string, unknown>> }
    expect('strengths' in next.profiles[0]!).toBe(false)
    expect(next.profiles[0]).toEqual({ id: 'a', route: { provider: 'p', model: 'm1', reasoningEffort: 'high' }, notes: 'keep' })
    // Removing a key that is not there changes nothing.
    expect(applyProfileOps(raw(), [unset(['profiles', 'b', 'tier'])])).toEqual(raw())
  })

  it('adds, edits and removes a version-watch entry, pruning only what became empty', () => {
    const watch = [...WATCH_PATH]
    const added = applyProfileOps(raw(), [set([...watch, 'a'], { family: 'fam', modelsDev: 'v/x' })])
    expect(added.leaderboards).toEqual({ versions: { watch: { a: { family: 'fam', modelsDev: 'v/x' } } } })
    const edited = applyProfileOps(added, [set([...watch, 'a', 'family'], 'fam2'), unset([...watch, 'a', 'modelsDev'])])
    expect(edited.leaderboards).toEqual({ versions: { watch: { a: { family: 'fam2' } } } })
    expect('leaderboards' in applyProfileOps(edited, [unset([...watch, 'a'])])).toBe(false)
    const other = { ...raw(), leaderboards: { epoch: { enabled: true }, versions: { enabled: true, watch: { a: { family: 'f' } } } } }
    expect(applyProfileOps(other, [unset([...watch, 'a'])]).leaderboards).toEqual({ epoch: { enabled: true }, versions: { enabled: true } })
  })

  it('appends the entry of a profile that has none yet', () => {
    const entry = { id: 'x', route: { provider: 'p', model: 'm' }, tier: 'cheap' }
    expect(applyProfileOps({ enabled: true }, [set(['profiles', 'x'], entry)])).toEqual({ enabled: true, profiles: [entry] })
    expect((applyProfileOps(raw(), [set(['profiles', 'x'], entry)]).profiles as unknown[]).map(p => (p as { id: string }).id)).toEqual(['a', 'b', 'x'])
  })

  it('refuses everything outside the profile keys and the version watch', () => {
    const refused: Array<[ProfileOp[], RegExp]> = [
      [[set(['enabled'], false)], /只改 profiles/],
      [[set(['prices', 'litellm', 'enabled'], false)], /只改 profiles/],
      [[set(['leaderboards', 'versions', 'enabled'], true)], /只改 profiles/],
      [[set(['profiles'], [])], /不能整体替换/],
      [[set(['profiles', 'nope', 'tier'], 'cheap')], /不在配置里/],
      [[set(['profiles', 'a', 'id'], 'z')], /id 不能/],
      [[set(['profiles', 'a', 'notes'], 'x')], /不改档案的 notes/],
      [[unset(['profiles', 'a', 'route'])], /必填/],
      [[set(['profiles', 'a'], { id: 'a', route: { provider: 'p', model: 'm' } })], /已在配置里/],
      [[set(['profiles', 'x'], { id: 'x' })], /需要 id 和 route/],
      [[set(['profiles', 'x'], { id: 'y', route: { provider: 'p', model: 'm' } })], /需要 id 和 route/],
      [[set(['profiles', 'x'], { id: 'x', route: { provider: 'p', model: 'm' }, notes: 'n' })], /不写档案的 notes/],
      [[set(['profiles', 'a', 'strengths', '__proto__'], 1)], /无效的配置键/],
      [[set([...WATCH_PATH, 'a', 'huggingface'], { author: 'x' })], /只改 modelsDev、family/],
      [[set([...WATCH_PATH, 'a'], { modelsDev: 'v/x' })], /需要 family/],
      [[set([...WATCH_PATH, 'a', 'family'], '  ')], /非空/],
      [[{ op: 'replace', path: ['profiles', 'a', 'tier'], value: 1 } as unknown as ProfileOp], /无效的修改项/],
    ]
    for (const [ops, message] of refused) expect(() => applyProfileOps(raw(), ops), JSON.stringify(ops)).toThrow(message)
    // An existing watch entry is edited key by key, so keys the page does not show are never dropped.
    const watched = { ...raw(), leaderboards: { versions: { watch: { a: { family: 'f', huggingface: { author: 'x' } } } } } }
    expect(() => applyProfileOps(watched, [set([...WATCH_PATH, 'a'], { family: 'g' })])).toThrow(/不能整体覆盖/)
    // A profiles value that is an expression cannot be edited by path.
    expect(() => applyProfileOps({ profiles: { __jsExpr: 'load()' } }, [set(['profiles', 'a', 'tier'], 'cheap')])).toThrow(/不是列表/)
    // A refused edit anywhere in a save refuses the whole save.
    expect(() => applyProfileOps(raw(), [set(['profiles', 'b', 'tier'], 'strong'), set(['enabled'], false)])).toThrow(/只改 profiles/)
  })
})

describe('saving through the config editor', () => {
  const raw = { enabled: true, profiles: [{ id: 'a', route: { provider: 'p', model: 'm1' } }] }
  type Change = (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>

  it('makes one edit of the row, changing only the addressed key', async () => {
    const calls: unknown[] = []
    const editor = { edit: async (entry: unknown, change: Change) => { calls.push([entry, change(structuredClone(raw), {})]) } }
    expect(await saveProfileOps(editor, 'ENTRY', [set(['profiles', 'a', 'tier'], 'strong')])).toEqual({ ok: true })
    expect(calls).toEqual([['ENTRY', { enabled: true, profiles: [{ id: 'a', route: { provider: 'p', model: 'm1' }, tier: 'strong' }] }]])
  })

  it('reports a refusal with its reason and writes nothing', async () => {
    let edits = 0
    const refusing = { edit: async () => { edits++; throw new Error('Configuration entry "dsh-swarm" is overridden') } }
    expect(await saveProfileOps(refusing, 'ENTRY', [set(['profiles', 'a', 'tier'], 'strong')])).toEqual({ ok: false, error: 'Configuration entry "dsh-swarm" is overridden' })
    expect(edits).toBe(1)
    const written: unknown[] = []
    const editor = { edit: async (_entry: unknown, change: Change) => { written.push(change(structuredClone(raw), {})) } }
    const bad = await saveProfileOps(editor, 'ENTRY', [set(['profiles', 'a', 'notes'], 'x')])
    expect(bad.ok).toBe(false)
    expect(bad.ok === false && bad.error).toContain('不改档案的 notes')
    expect(written).toEqual([])
    for (const ops of [[], undefined, 'x', Array.from({ length: 501 }, () => set(['profiles', 'a', 'tier'], 'cheap'))]) {
      expect((await saveProfileOps(editor, 'ENTRY', ops)).ok).toBe(false)
    }
    expect(written).toEqual([])
    const none = await saveProfileOps(undefined, 'ENTRY', [set(['profiles', 'a', 'tier'], 'strong')])
    expect(none.ok === false && none.error).toContain('configEditor')
    expect((await saveProfileOps(editor, undefined, [set(['profiles', 'a', 'tier'], 'strong')])).ok).toBe(false)
  })
})

// ── the browser model ───────────────────────────────────────────────────────

const pageData = (): ProfileSettingsData => ({
  v: 1,
  routes: [{ provider: 'p', model: 'm1' }, { provider: 'p', model: 'grp/m2' }],
  strengthKeys: ['coding', 'reasoning', 'math'],
  files: [
    { id: 'usage', configured: '$DSH_HOME/.dsh-swarm/usage.json', path: '/data/.dsh-swarm/usage.json', exists: true },
    { id: 'litellm', configured: '$DSH_HOME/.dsh-swarm/cache/litellm-prices.json', path: '/data/.dsh-swarm/cache/litellm-prices.json', exists: false },
    { id: 'ledger', configured: '.dsh-swarm/dispatch.jsonl', note: 'relative' },
  ],
  profiles: [{
    id: 'a', label: 'a', configured: true, periods: [],
    fields: {
      'route': { value: { provider: 'p', model: 'm1' }, source: 'user', written: true },
      'enabled': { value: true, source: 'default', written: false },
      'tier': { value: 'cheap', source: 'litellm', written: false, detail: 'vendor/m1' },
      'cost': { value: 0.5, source: 'litellm', written: false },
      'price.input': { value: 0.3, source: 'litellm', written: false, detail: 'vendor/m1' },
      'price.output': { value: 1.2, source: 'litellm', written: false, detail: 'vendor/m1' },
      'price.cacheRead': { value: 0.03, source: 'litellm', written: false, detail: 'vendor/m1' },
      'price.cacheWrite': { source: 'default', written: false },
      'strengths.coding': { value: 4, source: 'user', written: true },
      'strengths.reasoning': { value: 3.1, source: 'epoch', written: false, detail: 'm1-epoch' },
      'cacheHitRatio': { value: 0.6, source: 'measured-global', written: false, calls: 40 },
      'efforts': { value: ['low', 'high'], source: 'catalog', written: false },
      'maxConcurrent': { source: 'default', written: false },
    },
    priceInput: { input: 0.3, output: 1.2, cacheRead: 0.03, label: '高峰', periods: [{ label: '低谷', input: 0.15, output: 0.6, windows: [{ from: '16:30', to: '00:30' }] }] },
  }],
})

function fakeTransport(data: ProfileSettingsData, reply: SaveReply | (() => SaveReply) = { ok: true }) {
  const saved: Array<readonly ProfileOp[]> = []
  const counts = { loads: 0 }
  const transport: ProfileTransport = {
    load: async () => { counts.loads++; return structuredClone(data) },
    save: async (ops) => { saved.push(ops); return typeof reply === 'function' ? reply() : reply },
  }
  return { transport, saved, counts }
}

async function formOf(data = pageData(), reply?: SaveReply | (() => SaveReply)) {
  const fake = fakeTransport(data, reply)
  const form = new ProfileForm(fake.transport, noWait)
  await form.refresh()
  return { form, ...fake }
}

describe('profile form: what a save sends', () => {
  it('sends only the keys that changed, and nothing for a written value typed again', async () => {
    const { form, saved, counts } = await formOf()
    form.edit('a', 'strengths.coding', '4')
    expect(form.plan()).toEqual([])
    expect(form.shell()).toMatchObject({ dirty: false, staged: true, invalid: false })
    form.edit('a', 'strengths.coding', '4.5')
    form.edit('a', 'maxConcurrent', '2')
    const plan = [set(['profiles', 'a', 'strengths', 'coding'], 4.5), set(['profiles', 'a', 'maxConcurrent'], 2)]
    expect(form.plan()).toEqual(plan)
    expect(await form.save()).toBe(true)
    expect(saved).toEqual([plan])
    expect(form.shell()).toMatchObject({ dirty: false, staged: false })
    // The data is read again after a save, since the plugin reloads with the new config.
    expect(counts.loads).toBe(2)
  })

  it('a reset removes a written key and sends nothing for a key that was never written', async () => {
    const { form } = await formOf()
    form.reset('a', 'tier')
    expect(form.plan()).toEqual([])
    form.reset('a', 'strengths.coding')
    expect(form.plan()).toEqual([unset(['profiles', 'a', 'strengths', 'coding'])])
    expect(form.view('a', 'strengths.coding')).toMatchObject({ resetting: true, written: false })
    form.unstage('a', 'strengths.coding')
    expect(form.plan()).toEqual([])
  })

  it('changes a route by its two leaves, so other route keys stay, and only the leaf that differs', async () => {
    const { form } = await formOf()
    form.edit('a', 'route', { provider: 'p', model: 'grp/m2' })
    expect(form.plan()).toEqual([set(['profiles', 'a', 'route', 'model'], 'grp/m2')])
    form.edit('a', 'route', { provider: 'p', model: 'm1' })
    expect(form.plan()).toEqual([])
    expect(keyPath('price.cacheRead')).toEqual(['price', 'cacheRead'])
    expect(keyPath('strengths.toolUse')).toEqual(['strengths', 'toolUse'])
    expect(keyPath('tier')).toEqual(['tier'])
  })

  it('blocks the save on a value outside its range and accepts the boundary', async () => {
    const { form, saved } = await formOf()
    for (const [key, bad, good] of [['cacheHitRatio', '1.01', '1'], ['maxConcurrent', '1.5', '0'], ['strengths.coding', '5.1', '5'], ['cost', '-1', '0'], ['tier', 'mega', 'strong']] as const) {
      form.edit('a', key, bad)
      expect([key, form.view('a', key).invalid, form.shell().invalid]).toEqual([key, true, true])
      expect(await form.save()).toBe(false)
      form.edit('a', key, good)
      expect([key, form.view('a', key).invalid, form.shell().invalid]).toEqual([key, false, false])
      form.unstage('a', key)
    }
    expect(saved).toEqual([])
    expect(parseField('list', 'low, medium/high  low')).toEqual({ value: ['low', 'medium', 'high'] })
    expect(parseField('number', '')).toBe('clear')
    expect(parseField('ratio', 'abc')).toBeUndefined()
  })

  it('keeps the drafts and shows the reason when the Host refuses, also when the request itself fails', async () => {
    const refused = await formOf(pageData(), { ok: false, error: 'profiles is overridden by a higher layer' })
    refused.form.edit('a', 'maxConcurrent', '2')
    expect(await refused.form.save()).toBe(false)
    expect(refused.form.shell()).toMatchObject({ dirty: true, saving: false, error: 'profiles is overridden by a higher layer' })
    expect(refused.counts.loads).toBe(1)
    refused.form.discard()
    expect(refused.form.shell()).toMatchObject({ dirty: false, staged: false })
    expect(refused.form.shell().error).toBeUndefined()

    const broken = new ProfileForm({ load: async () => pageData(), save: async () => { throw new Error('network down') } }, noWait)
    await broken.refresh()
    broken.edit('a', 'maxConcurrent', '2')
    expect(await broken.save()).toBe(false)
    expect(broken.shell()).toMatchObject({ dirty: true, error: 'network down' })
  })
})

describe('profile form: making an automatic value hand-written', () => {
  it('writes the value in effect, although it equals what is shown', async () => {
    const { form } = await formOf()
    expect(form.view('a', 'tier')).toMatchObject({ value: 'cheap', source: 'litellm', detail: 'vendor/m1', editable: false, written: false })
    form.adopt('a', 'tier')
    expect(form.view('a', 'tier')).toMatchObject({ value: 'cheap', text: 'cheap', source: 'user', editable: true, written: true, staged: true })
    form.adopt('a', 'strengths.reasoning')
    form.adopt('a', 'cacheHitRatio')
    form.adopt('a', 'efforts')
    expect(form.plan()).toEqual([
      set(['profiles', 'a', 'tier'], 'cheap'),
      set(['profiles', 'a', 'strengths', 'reasoning'], 3.1),
      set(['profiles', 'a', 'cacheHitRatio'], 0.6),
      set(['profiles', 'a', 'efforts'], ['low', 'high']),
    ])
    // Adopting a value that is not set yet opens an empty draft and writes nothing until it is filled in.
    form.discard()
    form.adopt('a', 'maxConcurrent')
    expect(form.view('a', 'maxConcurrent')).toMatchObject({ editable: true, text: '', invalid: false })
    expect(form.plan()).toEqual([])
  })

  it('adopts a price whole, with its periods, and applies cleanly to the raw config', async () => {
    const { form } = await formOf()
    form.adopt('a', 'price.output')
    const price = { input: 0.3, output: 1.2, cacheRead: 0.03, label: '高峰', periods: [{ label: '低谷', input: 0.15, output: 0.6, windows: [{ from: '16:30', to: '00:30' }] }] }
    expect(form.plan()).toEqual([set(['profiles', 'a', 'price'], price)])
    form.edit('a', 'price.cacheRead', '')
    form.edit('a', 'price.input', '0.4')
    const plan = form.plan() as ProfileOp[]
    expect(plan).toEqual([set(['profiles', 'a', 'price'], { input: 0.4, output: 1.2, label: '高峰', periods: price.periods })])
    // Both halves together: the entry gains the price and nothing else.
    const raw = { enabled: true, profiles: [{ id: 'a', route: { provider: 'p', model: 'm1' }, strengths: { coding: 4 } }] }
    expect(applyProfileOps(raw, plan)).toEqual({ enabled: true, profiles: [{ id: 'a', route: { provider: 'p', model: 'm1' }, strengths: { coding: 4 }, price: { input: 0.4, output: 1.2, label: '高峰', periods: price.periods } }] })
    form.edit('a', 'price.input', '')
    expect(form.plan()).toEqual([undefined])
    expect(form.view('a', 'price.input').invalid).toBe(true)
  })

  it('edits a hand-written price leaf by leaf, and resetting it removes the whole price', async () => {
    const data = pageData()
    const fields = data.profiles[0]!.fields
    for (const k of ['price.input', 'price.output']) fields[k] = { ...fields[k]!, source: 'user', written: true }
    fields['price.cacheRead'] = { source: 'default', written: false }
    const { form } = await formOf(data)
    expect(form.view('a', 'price.cacheRead').editable).toBe(true)
    form.edit('a', 'price.cacheRead', '0.05')
    form.edit('a', 'price.output', '1.2')
    expect(form.plan()).toEqual([set(['profiles', 'a', 'price', 'cacheRead'], 0.05)])
    form.reset('a', 'price.input')
    expect(form.plan()).toEqual([unset(['profiles', 'a', 'price'])])
    expect(form.view('a', 'price.output').resetting).toBe(true)
  })

  it('does not adopt a price whose periods the hand-written shape cannot hold', async () => {
    const data = pageData()
    const row = data.profiles[0]!
    delete row.priceInput
    row.priceBlocked = true
    const { form } = await formOf(data)
    expect(form.canAdopt('a', 'price.input')).toBe(false)
    expect(form.canAdopt('a', 'tier')).toBe(true)
    form.adopt('a', 'price.input')
    expect(form.plan()).toEqual([])
    expect(form.shell().staged).toBe(false)
  })

  it('writes an entry for every whitelist profile on the first edit, so the set of profiles stays', async () => {
    const data = pageData()
    const generated = (id: string, model: string): ProfileRow => ({
      id, label: id, configured: false, periods: [],
      fields: { route: { value: { provider: 'p', model }, source: 'whitelist', written: false }, tier: { value: 'standard', source: 'default', written: false } },
    })
    data.profiles = [generated('g1', 'm1'), generated('g2', 'grp/m2')]
    const { form } = await formOf(data)
    expect(form.plan()).toEqual([])
    form.reset('g1', 'tier')
    expect(form.plan()).toEqual([])
    form.edit('g1', 'tier', 'strong')
    form.edit('g1', 'strengths.math', '4')
    expect(form.plan()).toEqual([
      set(['profiles', 'g1'], { id: 'g1', route: { provider: 'p', model: 'm1' }, tier: 'strong', strengths: { math: 4 } }),
      set(['profiles', 'g2'], { id: 'g2', route: { provider: 'p', model: 'grp/m2' } }),
    ])
    form.discard()
    form.adopt('g2', 'route')
    expect((form.plan() as ProfileOp[]).map(op => op.path)).toEqual([['profiles', 'g1'], ['profiles', 'g2']])
  })
})

describe('profile form: version watch', () => {
  const watch = [...WATCH_PATH, 'a']

  it('adds an entry only with a family, then edits and removes it key by key', async () => {
    const { form } = await formOf()
    form.edit('a', 'watch.family', '')
    expect(form.plan()).toEqual([undefined])
    expect(form.view('a', 'watch.family').invalid).toBe(true)
    form.edit('a', 'watch.family', ' fam ')
    form.edit('a', 'watch.modelsDev', 'v/x')
    expect(form.plan()).toEqual([set(watch, { family: 'fam', modelsDev: 'v/x' })])
    form.unstage('a', 'watch')
    expect(form.plan()).toEqual([])

    const data = pageData()
    data.profiles[0]!.watch = { family: 'fam', modelsDev: 'v/x' }
    const existing = (await formOf(data)).form
    existing.edit('a', 'watch.modelsDev', '')
    expect(existing.plan()).toEqual([unset([...watch, 'modelsDev'])])
    existing.edit('a', 'watch.family', 'fam2')
    expect(existing.plan()).toEqual([set([...watch, 'family'], 'fam2'), unset([...watch, 'modelsDev'])])
    existing.edit('a', 'watch.family', '')
    expect(existing.plan()).toEqual([undefined])
    existing.reset('a', 'watch')
    expect(existing.plan()).toEqual([unset(watch)])
  })
})

describe('profile form: reading, files, transport', () => {
  it('retries a failed read after each delay, then reports the data as unavailable', async () => {
    const waits: number[] = []
    let attempts = 0
    const flaky: ProfileTransport = { load: async () => { if (++attempts < 3) throw new Error('HTTP 404'); return pageData() }, save: async () => ({ ok: true }) }
    const form = new ProfileForm(flaky, { wait: async (ms) => { waits.push(ms) } })
    expect(form.shell().status).toBe('loading')
    await form.refresh([400, 1000, 2000])
    expect([attempts, waits, form.shell().status]).toEqual([3, [400, 1000], 'ready'])

    const down = new ProfileForm({ load: async () => { throw new Error('HTTP 404') }, save: async () => ({ ok: true }) }, noWait)
    await down.refresh()
    expect(down.shell().status).toBe('unavailable')
    await down.refresh([1, 1])
    expect(down.shell()).toMatchObject({ status: 'unavailable', dirty: false })
  })

  it('an open page reads the data on a timer: once per tick for all pages, only when visible, and quietly', async () => {
    let current = pageData()
    let fail = false
    let loads = 0
    const transport: ProfileTransport = { load: async () => { loads++; if (fail) throw new Error('HTTP 503'); return JSON.parse(JSON.stringify(current)) }, save: async () => ({ ok: true }) }
    const timers: Array<{ fn: () => void; ms: number; stopped: boolean }> = []
    let visible = true
    const form = new ProfileForm(transport, { ...noWait, every: (fn, ms) => { const t = { fn, ms, stopped: false }; timers.push(t); return () => { t.stopped = true } }, visible: () => visible })
    const tick = async () => { for (const t of timers) if (!t.stopped) t.fn(); await new Promise(r => setTimeout(r, 0)) }
    // Opening a page reads at once and starts one timer; a second page shares it.
    const first = form.watch()
    const second = form.watch()
    await new Promise(r => setTimeout(r, 0))
    expect([loads, timers.length, timers[0]!.ms, form.shell().status]).toEqual([1, 1, WATCH_MS, 'ready'])
    // The same data again changes nothing on the page.
    const v1 = form.getVersion()
    await tick()
    expect([loads, form.getVersion()]).toEqual([2, v1])
    // New data shows.
    current = { ...current, files: [] }
    await tick()
    expect([loads, form.getVersion() > v1, form.snapshot()!.files]).toEqual([3, true, []])
    // A failed read keeps what is shown (the plugin may be reloading).
    fail = true
    const v2 = form.getVersion()
    await tick()
    expect([loads, form.shell().status, form.getVersion()]).toEqual([4, 'ready', v2])
    fail = false
    // A hidden page reads nothing.
    visible = false
    await tick()
    expect(loads).toBe(4)
    visible = true
    // The timer stops with the last page, and a release twice counts once.
    first(); first()
    expect(timers[0]!.stopped).toBe(false)
    second()
    expect(timers[0]!.stopped).toBe(true)
    await tick()
    expect(loads).toBe(4)
  })

  it('a timed read recovers a page that showed the data as unavailable', async () => {
    let up = false
    const timers: Array<() => void> = []
    const form = new ProfileForm({ load: async () => { if (!up) throw new Error('HTTP 404'); return pageData() }, save: async () => ({ ok: true }) }, { ...noWait, every: (fn) => { timers.push(fn); return () => {} }, visible: () => true })
    await form.refresh()
    expect(form.shell().status).toBe('unavailable')
    form.watch()
    await new Promise(r => setTimeout(r, 0))
    expect(form.shell().status).toBe('unavailable')
    up = true
    timers[0]!()
    await new Promise(r => setTimeout(r, 0))
    expect(form.shell().status).toBe('ready')
  })

  it('copies a path, and offers to open one only when the Host can', async () => {
    const copied: string[] = []
    const form = new ProfileForm(fakeTransport(pageData()).transport, { wait: () => new Promise<void>(() => {}), copyText: async (text) => { copied.push(text) } })
    await form.copy('usage:0', '/data/.dsh-swarm/usage.json')
    expect([copied, form.notice('usage:0')]).toEqual([['/data/.dsh-swarm/usage.json'], 'copied'])
    const failing = new ProfileForm(fakeTransport(pageData()).transport, { wait: () => new Promise<void>(() => {}), copyText: async () => { throw new Error('denied') } })
    await failing.copy('k', '/x')
    expect(failing.notice('k')).toBe('copy-failed')

    expect(form.canOpen()).toBe(false)
    const requests: unknown[] = []
    const files = { canOpen: async () => ({ ok: true, value: true }), open: async (request: unknown) => { requests.push(request); return { ok: requests.length === 1 } } }
    form.setOpener(desktopOpener(files))
    await vi.waitFor(() => expect(form.canOpen()).toBe(true))
    await form.reveal('usage:0', '/data/a')
    expect([requests, form.notice('usage:0')]).toEqual([[{ path: '/data/a', action: 'reveal' }], 'opened'])
    await form.reveal('usage:0', '/data/b')
    expect(form.notice('usage:0')).toBe('open-failed')
    // A Host without a desktop answers ok with value false: no Open control.
    const headless = new ProfileForm(fakeTransport(pageData()).transport, noWait)
    headless.setOpener(desktopOpener({ canOpen: async () => ({ ok: true, value: false }), open: async () => ({ ok: true }) }))
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(headless.canOpen()).toBe(false)
    form.setOpener(undefined)
    expect(form.canOpen()).toBe(false)
  })

  it('talks to the two Host routes and turns a non-JSON answer into a refusal', async () => {
    const calls: Array<{ url: string; init: Record<string, unknown> | undefined }> = []
    const answers: Array<{ ok: boolean; status: number; json(): Promise<unknown> }> = []
    const transport = fetchTransport(async (url, init) => { calls.push({ url, init }); return answers.shift()! })
    answers.push({ ok: true, status: 200, json: async () => pageData() })
    expect((await transport.load()).profiles).toHaveLength(1)
    expect(calls[0]).toMatchObject({ url: SETTINGS_ROUTE, init: { credentials: 'same-origin' } })
    answers.push({ ok: false, status: 404, json: async () => ({}) })
    await expect(transport.load()).rejects.toThrow('HTTP 404')
    answers.push({ ok: true, status: 200, json: async () => ({ v: 2, profiles: [], files: [] }) })
    await expect(transport.load()).rejects.toThrow('unexpected settings data')

    const ops = [set(['profiles', 'a', 'tier'], 'strong')]
    answers.push({ ok: true, status: 200, json: async () => ({ ok: true }) })
    expect(await transport.save(ops)).toEqual({ ok: true })
    expect(calls.at(-1)).toMatchObject({ url: SETTINGS_SAVE_ROUTE, init: { method: 'POST', body: JSON.stringify({ ops }) } })
    answers.push({ ok: true, status: 200, json: async () => ({ ok: false, error: '档案 a 不在配置里。' }) })
    expect(await transport.save(ops)).toEqual({ ok: false, error: '档案 a 不在配置里。' })
    answers.push({ ok: false, status: 404, json: async () => { throw new Error('not json') } })
    expect(await transport.save(ops)).toEqual({ ok: false, error: 'HTTP 404' })
  })
})

// ── the page ────────────────────────────────────────────────────────────────

describe('settings page with profiles', () => {
  const h = React.createElement
  const P = {
    // Like the Host form: the controls, then its one save.
    SettingsForm: (p: { state: { available: boolean }; labels: { save: string }; children: unknown }) => h('form', { 'data-available': String(p.state.available) }, p.children as never, h('button', { 'data-host-save': '' }, p.labels.save)),
    Switch: (p: { label: string; checked: boolean }) => h('button', { 'role': 'switch', 'aria-label': p.label, 'aria-checked': String(p.checked) }),
  }
  const { SwarmSettingsPage } = createSettingsPage(React as never, P)

  function leafForm() {
    const snap: ScopeSnapshot = { status: 'ready', value: Config({} as never), base: Config({} as never), user: {}, writable: true, revision: 1 }
    return new LeafForm({ getSnapshot: () => snap, subscribe: () => () => {}, mutate: async (_ops: readonly PathOp[]) => true }, SETTING_FIELDS)
  }

  function render(form: LeafForm, profiles: ProfileForm, lang = 'zh-CN'): string {
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang } }
    try { return renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => form, getProfiles: () => profiles })) } finally { g.document = saved }
  }

  it('draws a card per profile with sources, the file list, and the note on task types and routing', async () => {
    const { form: profiles } = await formOf()
    const html = render(leafForm(), profiles)
    expect(html).toContain('data-swarm-section="profiles"')
    expect(html).toContain('data-swarm-section="files"')
    expect(html.match(/data-profile="/g)).toHaveLength(1)
    expect(html).toContain('LiteLLM 价格 · vendor/m1')
    expect(html).toContain('Epoch · m1-epoch')
    expect(html).toContain('实测（全局用量） · 40 次调用')
    expect(html).toContain('宿主目录')
    expect(html).toContain('data-adopt="tier"')
    expect(html).toContain('data-adopt="price"')
    // The written strength is a control with a reset; the automatic ones are text with the adopt button.
    expect(html).toMatch(/data-profile-field="strengths\.coding"[\s\S]*?<input[^>]*value="4"[\s\S]*?恢复自动/)
    expect(html).not.toContain('data-adopt="strengths.coding"')
    expect(html).toContain('data-adopt="strengths.reasoning"')
    expect(html).toContain('taskTypes')
    expect(html).toContain('routing')
    expect(html).toContain('/data/.dsh-swarm/usage.json')
    expect(html).toContain('复制路径')
    expect(html.match(/data-file-exists="true"/g)).toHaveLength(1)
    expect(html.match(/data-file-exists="false"/g)).toHaveLength(1)
    expect(html).toContain('相对路径，按每个会话根代理的工作目录解析')
    expect(html).not.toContain('>打开</button>')
    // The sections add no settings rows, no second stylesheet and no fixed type size.
    expect(html.match(/data-setting=/g)).toHaveLength(SETTING_FIELDS.length)
    expect(html.match(/<style>/g)).toHaveLength(1)
    // The save drawn like the Host's keeps the Host's fixed size; nothing else is in fixed pixels.
    expect(html.replace(/\.dsh-swarm-save\{[^}]*\}/g, '')).not.toMatch(/font-size:\d+px/)
    expect(html).not.toContain('background:transparent')
    // English page, same data.
    const en = render(leafForm(), profiles, 'en')
    expect(en).toContain('Make hand-written')
    expect(en).toContain('LiteLLM prices · vendor/m1')
    expect(en).toContain('File locations')
  })

  it('draws the folded cost under the cost row, the hit ratio as percent, and why a ratio is the default', async () => {
    const data = pageData()
    data.profiles[0]!.effective = { cost: 5.2, hitRatio: 0.974, hitSource: 'measured-global' }
    const row = data.profiles[0]!
    const { form: folded } = await formOf(data)
    const zh = render(leafForm(), folded)
    const line = (html: string) => html.slice(html.indexOf('data-profile-effective'), html.indexOf('data-profile-effective') + 200)
    expect(line(zh)).toContain('97.4%')
    expect(line(zh)).toContain('5.2')
    // The tier is a list-price class: the folded line names no tier.
    expect(line(zh)).not.toContain('standard')
    expect(zh).toContain('60.0%')
    const en = render(leafForm(), folded, 'en')
    expect(line(en)).toContain('97.4%')
    expect(line(en)).toContain('5.2')
    // No folded view in the data: no extra line.
    expect(render(leafForm(), (await formOf()).form)).not.toContain('data-profile-effective')

    row.fields.cacheHitRatio = { value: 0, source: 'default', written: false, unmeasured: { reason: 'min-calls', calls: 5, min: 20 } }
    const { form: few } = await formOf(data)
    expect(render(leafForm(), few)).toContain('默认值 · 实测调用不足 20 次（已有 5 次），不采用')
    expect(render(leafForm(), few, 'en')).toContain('Fewer than 20 measured calls (5 so far); not used')
  })

  it('shows the Open control when the Host can open paths, for files that exist', async () => {
    const { form: profiles } = await formOf()
    profiles.setOpener({ canOpen: async () => true, reveal: async () => true })
    await vi.waitFor(() => expect(profiles.canOpen()).toBe(true))
    expect(render(leafForm(), profiles).match(/>打开<\/button>/g)).toHaveLength(1)
  })

  it('shows a refusal as it came, and holds the profile save while the switches have unsaved edits', async () => {
    const { form: profiles } = await formOf(pageData(), { ok: false, error: 'profiles is overridden by a higher layer' })
    profiles.edit('a', 'maxConcurrent', '2')
    const switches = leafForm()
    const idle = render(switches, profiles)
    expect(idle).not.toMatch(/<button[^>]*disabled=""[^>]*>保存模型档案<\/button>/)
    await profiles.save()
    expect(render(switches, profiles)).toContain('保存被拒绝：profiles is overridden by a higher layer')
    switches.edit('panel.enabled', false)
    const blocked = render(switches, profiles)
    expect(blocked).toMatch(/<button[^>]*disabled=""[^>]*>保存模型档案<\/button>/)
    expect(blocked).toContain('「开关与数值」有未保存的改动，请先保存那一块。')
  })

  it('says so when the profile data cannot be read, and keeps the switches', async () => {
    const down = new ProfileForm({ load: async () => { throw new Error('HTTP 404') }, save: async () => ({ ok: true }) }, noWait)
    await down.refresh()
    const html = render(leafForm(), down)
    expect(html).toContain('data-profile-state="unavailable"')
    expect(html).toContain('读不到档案数据')
    expect(html).not.toContain('data-profile="')
    expect(html.match(/data-setting=/g)).toHaveLength(SETTING_FIELDS.length)
  })

  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
  const folds = (html: string): string[] => html.match(/<div[^>]*data-fold="\d"[^>]*><h[45][^>]*><button[^>]*>/g) ?? []
  const isOpen = (html: string, marker: string): boolean => {
    const tag = folds(html).find(t => t.includes(marker))
    expect([marker, tag !== undefined]).toEqual([marker, true])
    return !tag!.includes('aria-expanded="false"')
  }

  it('uses all five heading levels: blocks, groups, sub-blocks, card names and card sections', async () => {
    const { form: profiles } = await formOf()
    const html = render(leafForm(), profiles)
    const subBlocks = Object.values(GROUP_BLOCKS).flat().length
    // Level 1: switches, profiles, files. Level 2: switch groups, the legend, the cards, and the two file groups.
    expect(html.match(/<h4[ >]/g)).toHaveLength(3)
    expect(html.match(/<h5[ >]/g)).toHaveLength(SETTING_GROUPS.length + 2 + 2)
    // Level 3: sub-blocks of the switch groups, the three legend clusters, and the group of written profiles.
    expect(html.match(/<h6[ >]/g)).toHaveLength(subBlocks + LEGEND_GROUPS.length + 1)
    // Level 4 is the card name, level 5 one of the six sections of a card.
    expect(html.match(/role="heading" aria-level="7"/g)).toHaveLength(1)
    expect(html.match(/role="heading" aria-level="8"/g)).toHaveLength(6)
    expect(HEADING_LEVELS.map(x => x.level)).toEqual([1, 2, 3, 4, 5])
    for (const key of ['route', 'price', 'strengths', 'cache', 'limits', 'watch'] as const) {
      expect([key, html.includes(`data-profile-block="${key}"`), html.includes(`>${PROFILE_COPY.zh.blocks[key]}</div>`)]).toEqual([key, true, true])
    }
    expect(html).toContain('>已写入配置的档案</h6>')
    expect(html).not.toContain('data-profile-group="generated"')
    // The rows keep their place inside the sections: each profile field is drawn once.
    expect(html.match(/data-profile-field="route"/g)).toHaveLength(1)
    expect(html.match(/data-profile-field="price"/g)).toHaveLength(1)
  })

  it('generated profiles sit in their own sub-block with the note on what generating means', async () => {
    const data = pageData()
    data.profiles[0]!.configured = false
    const html = render(leafForm(), (await formOf(data)).form)
    expect(html).toContain('data-profile-group="generated"')
    expect(html).not.toContain('data-profile-group="configured"')
    expect(html).toContain('data-profile-generated')
  })

  it('starts with every fold closed', async () => {
    const { form: profiles } = await formOf()
    const html = render(leafForm(), profiles)
    expect(isOpen(html, 'data-swarm-fold="switches"')).toBe(false)
    expect(isOpen(html, 'data-swarm-section="profiles"')).toBe(false)
    expect(isOpen(html, 'data-swarm-section="files"')).toBe(false)
    expect(isOpen(html, 'data-profile-cards=')).toBe(false)
    expect(isOpen(html, 'data-source-legend-section=')).toBe(false)
    expect(isOpen(html, 'data-file-group="state"')).toBe(false)
    expect(isOpen(html, 'data-file-group="cache"')).toBe(false)
    for (const g of SETTING_GROUPS) expect([g.id, isOpen(html, `data-settings-group="${g.id}"`)]).toEqual([g.id, false])
    expect(folds(html).filter(t => !t.includes('aria-expanded="false"'))).toHaveLength(0)
    expect(html).not.toContain('<details')
    // The profile summary counts the hand-written values (the route and the coding score); the files one has no count.
    const summary = (marker: string): string => { const at = html.indexOf(marker); return html.slice(at, html.indexOf('</button>', at)) }
    expect(summary('data-swarm-section="profiles"')).toContain('已改 2 项')
    expect(summary('data-swarm-section="files"')).not.toContain('已改')
  })

  it('keeps each save inside the block it saves, names that block, and marks a block with unsaved edits', async () => {
    const { form: profiles } = await formOf()
    const switches = leafForm()
    const html = render(switches, profiles)
    const at = (marker: string): number => html.indexOf(marker)
    // The Host form, and so its save, sits inside the switches fold; the page head stays outside it.
    expect(at('data-toc')).toBeLessThan(at('data-swarm-fold="switches"'))
    expect(at('data-swarm-fold="switches"')).toBeLessThan(at('<form'))
    expect(at('data-host-save')).toBeLessThan(at('data-swarm-section="profiles"'))
    expect(html).toContain('>保存开关与数值</button>')
    expect(html).toMatch(/<button[^>]*class="dsh-swarm-save"[^>]*>保存模型档案<\/button>/)
    expect(html).not.toContain('data-fold-pending')
    const summary = (page: string, marker: string): string => { const i = page.indexOf(marker); return page.slice(i, page.indexOf('</button>', i)) }
    switches.edit('panel.enabled', false)
    const dirty = render(switches, profiles)
    expect(summary(dirty, 'data-swarm-fold="switches"')).toContain('未保存')
    expect(summary(dirty, 'data-swarm-section="profiles"')).not.toContain('未保存')
    profiles.edit('a', 'strengths.coding', '3')
    expect(summary(render(leafForm(), profiles), 'data-swarm-section="profiles"')).toContain('未保存')
  })

  it('two copies of the page open at once share no element id, so each label reaches its own field', async () => {
    const { form: profiles } = await formOf()
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang: 'zh-CN' } }
    let html = ''
    const page = () => h(SwarmSettingsPage as never, { getSwarmSettings: () => leafForm(), getProfiles: () => profiles })
    try { html = renderToStaticMarkup(h('div', null, page(), page())) } finally { g.document = saved }
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]!)
    expect(ids.length).toBeGreaterThan(2 * SETTING_FIELDS.length)
    expect(ids.length - new Set(ids).size).toBe(0)
    // Every label and description points at an id of its own page.
    const refs = [...html.matchAll(/\s(?:for|aria-describedby)="([^"]+)"/g)].map(m => m[1]!)
    expect(refs.length).toBeGreaterThan(0)
    expect(refs.filter(r => !ids.includes(r))).toEqual([])
    expect(html.match(/data-anchor="dsh-swarm-switches"/g)).toHaveLength(2)
  })

  it('the legend explains every source tag a card can show, in both languages, and says whether it can be edited', async () => {
    const { form: profiles } = await formOf()
    const ids = Object.keys(SOURCE_LABELS)
    expect(LEGEND_GROUPS.flatMap(g => g.ids).sort()).toEqual([...ids].sort())
    expect(Object.keys(SOURCE_LEGEND).sort()).toEqual([...ids].sort())
    for (const [lang, i] of [['zh-CN', 0], ['en', 1]] as const) {
      const html = render(leafForm(), profiles, lang)
      expect(html.match(/data-source-legend="/g)).toHaveLength(ids.length)
      for (const id of ids as Array<keyof typeof SOURCE_LABELS>) {
        const at = html.indexOf(`data-source-legend="${id}"`)
        expect([lang, id, at >= 0]).toEqual([lang, id, true])
        const entry = html.slice(at, html.indexOf('</dd>', at))
        expect(entry).toContain(esc(SOURCE_LABELS[id][i]))
        expect(SOURCE_LEGEND[id].meaning[i].trim().length).toBeGreaterThan(0)
        expect(SOURCE_LEGEND[id].edit[i].trim().length).toBeGreaterThan(0)
        expect(entry).toContain(esc(SOURCE_LEGEND[id].meaning[i]))
        expect(entry).toContain(esc(SOURCE_LEGEND[id].edit[i]))
      }
    }
    expect(SOURCE_LEGEND.user.edit[0]).toContain('可以直接改')
    expect(SOURCE_LEGEND['user-global'].edit[0]).toContain('本页不编辑')
    expect(SOURCE_LEGEND.epoch.edit[0]).toContain('不能直接改')
  })

  it('says what each file is for, and every file id has a note and a group', async () => {
    const { form: profiles } = await formOf()
    const html = render(leafForm(), profiles)
    const fileIds = Object.keys(PROFILE_COPY.zh.fileNames).sort()
    expect(Object.keys(FILE_NOTES).sort()).toEqual(fileIds)
    expect(FILE_GROUPS.flatMap(g => g.ids).sort()).toEqual(fileIds)
    for (const [id, [zh, en]] of Object.entries(FILE_NOTES)) expect([id, zh.trim().length > 0, en.trim().length > 0]).toEqual([id, true, true])
    for (const id of ['usage', 'litellm', 'ledger'] as const) {
      expect([id, html.includes(`data-file-note="${id}"`), html.includes(esc(FILE_NOTES[id][0]))]).toEqual([id, true, true])
    }
    expect(render(leafForm(), profiles, 'en')).toContain(esc(FILE_NOTES.usage[1]))
  })

  it('draws no border from a translucent colour, and every size still follows the conversation font size', async () => {
    const { form: profiles } = await formOf()
    const html = render(leafForm(), profiles)
    const borders = [...html.matchAll(/border[a-z-]*:([^;"]*)/g)].map(m => m[1]!)
    expect(borders.length).toBeGreaterThan(30)
    expect(borders.filter(b => /transparent/.test(b))).toEqual([])
    // The one exception: the profile save copies the Host save, fixed 13px included, so the two buttons match.
    expect(html).toMatch(/\.dsh-swarm-save\{[^}]*font-size:13px;/)
    const sizes = [...html.replace(/\.dsh-swarm-save\{[^}]*\}/g, '').matchAll(/font-size:([^;"]*)/g)].map(m => m[1]!)
    expect(sizes.filter(s => !/^(var\(--dsh-(content-font-size|code-font-size)|calc\(var\(--dsh-content-font-size)/.test(s))).toEqual([])
  })

  /**
   * The page as a jump link sees it: a section finds its own button first and records whether it was open when
   * scrolled to. `frame` runs what waits for the next frame.
   */
  function jumpPage() {
    const hits: Array<{ id: string; open: boolean }> = []
    const sections = new Map<string, { open: boolean }>()
    const waiting: Array<() => void> = []
    const event = { currentTarget: { closest: (selector: string) => selector !== '[data-swarm-settings]' ? null : { querySelector: (s: string) => {
      const id = /^\[data-anchor="([^"]+)"\]$/.exec(s)?.[1]
      if (!id) return null
      const section = sections.get(id) ?? { open: false }
      sections.set(id, section)
      return {
        querySelector: (inner: string) => inner !== '[data-toggle]' ? null : { getAttribute: () => String(section.open), click: () => { section.open = !section.open } },
        scrollIntoView: () => { hits.push({ id, open: section.open }) },
      }
    } } } }
    return { hits, event, requestAnimationFrame: (run: () => void) => waiting.push(run), frame: () => { for (const run of waiting.splice(0)) run() } }
  }

  it('the contents line links the three blocks, and a jump unfolds its target before scrolling to it', async () => {
    type El = { type: unknown; props: Record<string, unknown>; children: unknown[] }
    const fake = {
      createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
      useSyncExternalStore: <T,>(_subscribe: unknown, get: () => T): T => get(),
      useId: () => ':r0:',
      useRef: <T,>(current: T) => ({ current }),
      useEffect: () => {},
    }
    const { SwarmSettingsPage: Page } = createSettingsPage(fake as never, { SettingsForm: 'form', Switch: 'switch' } as never)
    const { form: profiles } = await formOf()
    // The link looks its target up inside its own page, not in the whole document.
    const { hits, event, requestAnimationFrame, frame } = jumpPage()
    const g = globalThis as { document?: unknown; requestAnimationFrame?: unknown }
    const saved = { document: g.document, requestAnimationFrame: g.requestAnimationFrame }
    Object.assign(g, { document: { documentElement: { lang: 'zh-CN' } }, requestAnimationFrame })
    try {
      const tree = (Page as unknown as (p: unknown) => El)({ getSwarmSettings: () => leafForm(), getProfiles: () => profiles })
      expect(tree.props['data-swarm-settings']).toBe('')
      const walk = (n: unknown): El[] => (n && typeof n === 'object' ? [n as El, ...(n as El).children.flatMap(walk)] : [])
      const toc = walk(tree).find(e => e.props['data-toc'] === '')!
      const links = toc.children.filter((c): c is El => typeof c === 'object' && c !== null && (c as El).type === 'button')
      expect(links.map(b => b.children.join(''))).toEqual(['开关与数值', '模型档案', '文件位置'])
      const opened = [SWITCHES_ANCHOR, PROFILES_ANCHOR, FILES_ANCHOR].map(id => ({ id, open: true }))
      for (const b of links) (b.props.onClick as (e: unknown) => void)(event)
      // The body is drawn after the handler, so the scroll waits for the next frame.
      expect(hits).toEqual([])
      frame()
      expect(hits).toEqual(opened)
      // A second jump to an open section leaves it open.
      for (const b of links) (b.props.onClick as (e: unknown) => void)(event)
      frame()
      expect(hits).toEqual([...opened, ...opened])
      // A link outside any page finds nothing and does nothing.
      for (const b of links) (b.props.onClick as (e: unknown) => void)({ currentTarget: { closest: () => null } })
      frame()
      expect(hits).toHaveLength(6)
    } finally { Object.assign(g, saved) }
  })

  // ── the plugin log block ──────────────────────────────────────────────────

  const NOON = Date.UTC(2026, 11, 15, 12, 0, 0)
  const iso = (ms: number): string => new Date(ms).toISOString()
  /** Local time to the second, written out here so the page's formatter is not checked against itself. */
  const local = (ms: number): string => {
    const d = new Date(ms)
    const two = (n: number): string => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds())
  }
  /** Newest first, as the Host sends it: two warnings and two infos. */
  const logData = (recentWarnings = 1): ProfileSettingsData => ({
    ...pageData(),
    log: {
      file: '$DSH_HOME/.dsh-swarm/plugin.log.jsonl', path: '/data/.dsh-swarm/plugin.log.jsonl', maxBytes: 1048576, recentWarnings,
      entries: [
        { at: iso(NOON), level: 'warn', text: 'LiteLLM stale <b>x</b>' },
        { at: iso(NOON - 60_000), level: 'info', text: 'second info' },
        { at: iso(NOON - 120_000), level: 'warn', text: 'older warn' },
        { at: iso(NOON - 180_000), level: 'info', text: 'first info' },
      ],
    },
  })
  const logSummary = (html: string): string => { const at = html.indexOf('data-swarm-section="log"'); return html.slice(at, html.indexOf('</button>', at)) }
  const badgeOf = (html: string): string | undefined => /data-fold-count="">([^<]*)</.exec(logSummary(html))?.[1]

  it('draws the log block between the profiles and the files, newest first, with time, level and text of every entry', async () => {
    const { form } = await formOf(logData())
    const html = render(leafForm(), form)
    const at = (marker: string): number => html.indexOf(marker)
    expect(at('data-swarm-section="profiles"')).toBeLessThan(at('data-swarm-section="log"'))
    expect(at('data-swarm-section="log"')).toBeLessThan(at('data-swarm-section="files"'))
    // A first-level block: its title is the fourth h4 of the page, and it starts folded.
    expect(html.match(/<h4[ >]/g)).toHaveLength(4)
    expect(html).toMatch(/<h4[^>]*><button[^>]*><span[^>]*>[^<]*<\/span>插件日志</)
    expect(isOpen(html, 'data-swarm-section="log"')).toBe(false)
    // One sentence says where the file is, what it records and when it rolls over.
    const intro = html.slice(at('data-log-intro'), html.indexOf('</p>', at('data-log-intro')))
    for (const part of ['/data/.dsh-swarm/plugin.log.jsonl', '1 MiB', '合计最多约 2 MiB', '同一条警告 24 小时内只记一次', '最近 200 条', '最新的在上', '改名为 .1', '只留一个旧文件', '最近 24 小时内不同警告']) expect([part, intro.includes(part)]).toEqual([part, true])
    // Entries in the order sent, each with local time to the second and its level mark; the text is escaped.
    const rows = html.match(/data-log-entry=""/g) ?? []
    expect(rows).toHaveLength(4)
    const order = ['LiteLLM stale', 'second info', 'older warn', 'first info'].map(s => html.indexOf(s))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order.every(i => i > 0)).toBe(true)
    expect(html).toContain(esc('LiteLLM stale <b>x</b>'))
    expect(html).not.toContain('<b>x</b>')
    for (const ms of [NOON, NOON - 60_000, NOON - 120_000, NOON - 180_000]) expect([ms, html.includes('>' + local(ms) + '<')]).toEqual([ms, true])
    expect(html.match(/data-log-level="warn"/g)).toHaveLength(2)
    expect(html.match(/data-log-level="info"/g)).toHaveLength(2)
    expect(html.match(/data-level="warn"/g)).toHaveLength(2)
    // A warning is marked with the theme's warning colour (a variable, so both colour schemes work), an info is not.
    expect(html.match(/border-left:3px solid var\(--dsw-alias-state-warn-label/g)).toHaveLength(2)
    expect(html.match(/border-left:3px solid var\(--dsw-alias-border-l1/g)).toHaveLength(2)
    expect(html).toMatch(/color:var\(--dsw-alias-state-warn-label[^"]*"[^>]*data-log-level="warn">警告</)
    expect(html).toMatch(/data-log-level="info">信息</)
    // Counts and the filter, with 'all' selected first. No refresh button: an open page reads again on its own.
    expect(html).toMatch(/data-log-count="">共 4 条，警告 2 条</)
    expect(html).not.toContain('data-log-refresh')
    expect(html).not.toContain('>刷新<')
    expect(html).toMatch(/aria-pressed="true" data-log-filter="all">全部</)
    expect(html).toMatch(/aria-pressed="false" data-log-filter="warn">只看警告</)
    // The shared text of the file list covers the log too.
    expect(render(leafForm(), form, 'en')).toContain('Plugin log')
  })

  it('the warnings-only filter lists only warnings, keeps the counts, and asks the Host for nothing', async () => {
    const { form, counts } = await formOf(logData())
    const loads = counts.loads
    const version = form.getVersion()
    form.setLogFilter('warn')
    expect(form.getVersion()).toBeGreaterThan(version)
    const html = render(leafForm(), form)
    expect(html.match(/data-log-entry=""/g)).toHaveLength(2)
    expect(html).toContain('older warn')
    expect(html).not.toContain('second info')
    expect(html).not.toContain('first info')
    expect(html).not.toContain('data-level="info"')
    expect(html).toMatch(/data-log-count="">共 4 条，警告 2 条</)
    expect(html).toMatch(/aria-pressed="true" data-log-filter="warn">只看警告</)
    expect(html).toMatch(/aria-pressed="false" data-log-filter="all">全部</)
    // Back to all: everything again. Setting the same filter again changes nothing.
    form.setLogFilter('all')
    expect(render(leafForm(), form).match(/data-log-entry=""/g)).toHaveLength(4)
    const same = form.getVersion()
    form.setLogFilter('all')
    expect(form.getVersion()).toBe(same)
    expect(counts.loads).toBe(loads)
  })

  it('says so when there is no log yet, or no warning among the entries', async () => {
    const none = logData(0)
    none.log!.entries = []
    const { form: empty } = await formOf(none)
    const html = render(leafForm(), empty)
    expect(html).toContain('还没有日志。')
    expect(html).not.toContain('data-log-entry=""')
    expect(html).toMatch(/data-log-count="">共 0 条，警告 0 条</)
    empty.setLogFilter('warn')
    expect(render(leafForm(), empty)).toContain('还没有日志。')

    const quiet = logData(0)
    quiet.log!.entries = quiet.log!.entries.filter(e => e.level === 'info')
    const { form: calm } = await formOf(quiet)
    calm.setLogFilter('warn')
    const warned = render(leafForm(), calm)
    expect(warned).toContain('没有警告。')
    expect(warned).not.toContain('data-log-entry=""')
  })

  it('refresh reads the data again and shows what is new', async () => {
    let data = logData()
    let loads = 0
    const form = new ProfileForm({ load: async () => { loads++; return structuredClone(data) }, save: async () => ({ ok: true }) }, noWait)
    await form.refresh()
    expect(render(leafForm(), form)).not.toContain('brand new line')
    data = logData()
    data.log!.entries.unshift({ at: iso(NOON + 5000), level: 'info', text: 'brand new line' })
    await form.refresh()
    const html = render(leafForm(), form)
    expect([loads, html.match(/data-log-entry=""/g)?.length]).toEqual([2, 5])
    expect(html.indexOf('brand new line')).toBeLessThan(html.indexOf('LiteLLM stale'))
  })

  it('shows the warning badge beside the title only while the Host reports warnings from the last 24 hours', async () => {
    expect(badgeOf(render(leafForm(), (await formOf(logData(3))).form))).toBe('警告 3 条')
    expect(badgeOf(render(leafForm(), (await formOf(logData(3))).form, 'en'))).toBe('3 warnings')
    expect(badgeOf(render(leafForm(), (await formOf(logData(1))).form, 'en'))).toBe('1 warning')
    // Warnings older than a day are still listed, but there is no badge.
    const old = render(leafForm(), (await formOf(logData(0))).form)
    expect(badgeOf(old)).toBeUndefined()
    expect(old).toMatch(/data-log-count="">共 4 条，警告 2 条</)
  })

  it('from the Host data: a warning older than 24 hours is listed but not counted in the badge', async () => {
    const d = mkdtempSync(join(tmpdir(), 'swarm-logpage-'))
    const file = join(d, 'p.jsonl')
    const line = (ms: number, level: string, text: string): string => JSON.stringify({ at: iso(ms), level, text }) + '\n'
    const config = { ...defaults(), log: { file, maxBytes: 4096 } }
    const read = (): ProfileSettingsData => JSON.parse(JSON.stringify(settingsData({ ...sample(), config, allowedRoutes: () => undefined, ledgerCwds: () => [] }, { now: () => NOON }))) as ProfileSettingsData
    writeFileSync(file, line(NOON - 25 * 3_600_000, 'warn', 'a day and an hour ago') + line(NOON - 3_600_000, 'info', 'an hour ago'), 'utf8')
    const stale = read()
    expect(stale.log).toEqual({ file, path: resolve(file), maxBytes: 4096, entries: [{ at: iso(NOON - 3_600_000), level: 'info', text: 'an hour ago' }, { at: iso(NOON - 25 * 3_600_000), level: 'warn', text: 'a day and an hour ago' }], recentWarnings: 0 })
    expect(badgeOf(render(leafForm(), (await formOf({ ...pageData(), log: stale.log })).form))).toBeUndefined()
    writeFileSync(file, line(NOON - 25 * 3_600_000, 'warn', 'a day and an hour ago') + line(NOON - 23 * 3_600_000, 'warn', 'twenty-three hours ago'), 'utf8')
    const fresh = read()
    expect(fresh.log!.recentWarnings).toBe(1)
    expect(badgeOf(render(leafForm(), (await formOf({ ...pageData(), log: fresh.log })).form))).toBe('警告 1 条')
    expect(fresh.files.find(f => f.id === 'log')).toMatchObject({ configured: file, path: resolve(file), exists: true })
  })

  it('an empty log path says the file is off; a Host without the log leaves the block out', async () => {
    const off = logData(0)
    off.log = { file: '', maxBytes: 1048576, entries: [], recentWarnings: 0 }
    const html = render(leafForm(), (await formOf(off)).form)
    expect(html).toContain('日志文件已关闭')
    expect(html).not.toContain('data-log-list')
    expect(html).toContain('data-swarm-section="log"')
    const older = render(leafForm(), (await formOf()).form)
    expect(older).not.toContain('data-swarm-section="log"')
    expect(older.match(/<h4[ >]/g)).toHaveLength(3)
  })

  it('lists the log file under the file locations, and the contents line links the block when it is there', async () => {
    const data = logData()
    data.files.push({ id: 'log', configured: '$DSH_HOME/.dsh-swarm/plugin.log.jsonl', path: '/data/.dsh-swarm/plugin.log.jsonl', exists: true })
    const { form } = await formOf(data)
    const html = render(leafForm(), form)
    const row = html.slice(html.indexOf('data-file="log"'))
    expect(row).toContain('插件日志（plugin.log.jsonl）')
    expect(row).toContain('/data/.dsh-swarm/plugin.log.jsonl')
    expect(row).toContain(esc(FILE_NOTES.log[0]))
    expect(render(leafForm(), form, 'en')).toContain('Plugin log (plugin.log.jsonl)')

    type El = { type: unknown; props: Record<string, unknown>; children: unknown[] }
    const fake = {
      createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
      useSyncExternalStore: <T,>(_subscribe: unknown, get: () => T): T => get(),
      useId: () => ':r0:',
      useRef: <T,>(current: T) => ({ current }),
      useEffect: () => {},
    }
    const { SwarmSettingsPage: Page } = createSettingsPage(fake as never, { SettingsForm: 'form', Switch: 'switch' } as never)
    const { hits, event, requestAnimationFrame, frame } = jumpPage()
    const g = globalThis as { document?: unknown; requestAnimationFrame?: unknown }
    const saved = { document: g.document, requestAnimationFrame: g.requestAnimationFrame }
    Object.assign(g, { document: { documentElement: { lang: 'zh-CN' } }, requestAnimationFrame })
    try {
      const tree = (Page as unknown as (p: unknown) => El)({ getSwarmSettings: () => leafForm(), getProfiles: () => form })
      const walk = (n: unknown): El[] => (n && typeof n === 'object' ? [n as El, ...(n as El).children.flatMap(walk)] : [])
      const toc = walk(tree).find(e => e.props['data-toc'] === '')!
      const links = toc.children.filter((c): c is El => typeof c === 'object' && c !== null && (c as El).type === 'button')
      expect(links.map(b => b.children.join(''))).toEqual(['开关与数值', '模型档案', '插件日志', '文件位置'])
      for (const b of links) (b.props.onClick as (e: unknown) => void)(event)
      frame()
      expect(hits.map(x => x.id)).toEqual([SWITCHES_ANCHOR, PROFILES_ANCHOR, LOG_ANCHOR, FILES_ANCHOR])
    } finally { Object.assign(g, saved) }
  })
})

// ── recorded at profile load ────────────────────────────────────────────────

describe('swarm: sources recorded when profiles load', () => {
  it('records the price row, shows it on the page data, and an adopted price keeps its periods', async () => {
    const routes = [{ provider: 'gw', model: 'group/deepseek-v4.1-flash' }, { provider: 'gw', model: 'group/opus-5.5' }]
    const ctx = { logger: { info: () => {}, warn: () => {} }, get: (name: string) => name === 'subagentModelSelection' ? { allowedRoutes: () => routes } : undefined } as never
    const url = 'https://prices.example/litellm.json'
    const fetch: FetchLike = (async (u: string) => ({ ok: u === url, status: u === url ? 200 : 404, text: async () => fx('litellm/prices-sample.json') })) as FetchLike
    const cacheFile = join(mkdtempSync(join(tmpdir(), 'swarm-settings-')), 'p.json')
    const config = Config({ followHost: false, catalogAutofill: false, ledger: { file: '' }, prices: { litellm: { enabled: true, url, cacheFile, aliases: { 'group-deepseek-v4.1-flash': ['deepseek/deepseek-flash'] } } } } as never) as never
    const swarm = new Swarm(ctx, config, fetch)
    expect(swarm.boardOrigins).toEqual({})
    await swarm.loadProfiles({ refreshPrices: true })
    const flashId = 'group-deepseek-v4.1-flash'
    expect(swarm.boardOrigins[flashId]).toEqual({ price: { source: 'litellm', model: 'deepseek/deepseek-flash' } })
    expect(swarm.boardOrigins['group-opus-5.5']?.price?.source).toBe('litellm')

    // As the browser receives it.
    const data = JSON.parse(JSON.stringify(settingsData(swarm))) as ProfileSettingsData
    expect(data.routes).toEqual(routes)
    expect(data.profiles.map(p => p.id)).toEqual([flashId, 'group-opus-5.5'])
    const flash = data.profiles[0]!
    expect(flash.configured).toBe(false)
    expect(flash.fields.route).toEqual({ value: routes[0], source: 'whitelist', written: false })
    expect(flash.fields['price.input']).toEqual({ value: 0.3, source: 'litellm', written: false, detail: 'deepseek/deepseek-flash' })
    expect(flash.fields.tier).toMatchObject({ source: 'litellm', written: false })
    expect(flash.periods.map(p => p.label)).toEqual(['低谷'])
    expect(data.files.find(f => f.id === 'ledger')).toEqual({ id: 'ledger', configured: '', note: 'memory' })
    expect(data.files.find(f => f.id === 'litellm')).toMatchObject({ configured: cacheFile, path: resolve(cacheFile) })

    // Adopt the online price in the page model, apply the save to an empty raw config, and load it again.
    const form = new ProfileForm({ load: async () => data, save: async () => ({ ok: true }) }, noWait)
    await form.refresh()
    form.adopt(flashId, 'price.input')
    const plan = form.plan() as ProfileOp[]
    expect(plan.map(op => op.path)).toEqual([['profiles', flashId], ['profiles', 'group-opus-5.5']])
    const next = applyProfileOps({}, plan) as { profiles: ProfileInput[] }
    expect(next.profiles[1]).toEqual({ id: 'group-opus-5.5', route: routes[1] })
    const written = normalizeProfiles(next.profiles, policy, { deferCoverage: true }).profiles[0]!
    expect(written.provenance.price).toBe('user')
    expect(written.schedule?.base).toEqual({ input: 0.3, output: 1.2 })
    expect(written.schedule?.periods.map(p => p.label)).toEqual(['低谷'])
    expect(written.schedule?.periods[0]?.price).toMatchObject({ input: 0.15, output: 0.6 })
    swarm.dispose()
  })

  it('records which board wrote a strength, and nothing for a strength the user wrote', async () => {
    // The board is read from its cache: no refresh, no network.
    const cacheFile = join(mkdtempSync(join(tmpdir(), 'swarm-settings-')), 'epoch.json')
    const snapshot = { source: 'epoch', release: '2026-06-26', fetchedAt: new Date().toISOString(), urls: [], license: '', rows: [{ model: 'claude-opus-5.5', scores: { MirrorCode: 90 } }, { model: 'other-model', scores: { MirrorCode: 10 } }], mapping: {} }
    writeFileSync(cacheFile, JSON.stringify({ savedAt: new Date().toISOString(), snapshot }), 'utf8')
    const fetch = (async () => ({ ok: false, status: 404, text: async () => '' })) as FetchLike
    const ctx = { logger: { info: () => {}, warn: () => {} }, get: () => undefined } as never
    const config = Config({
      catalogAutofill: false, ledger: { file: '' },
      profiles: [{ id: 'opus', route: { provider: 'p', model: 'claude-opus-5.5' }, strengths: { reasoning: 4 } }],
      leaderboards: { epoch: { enabled: true, cacheFile } },
    } as never) as never
    const swarm = new Swarm(ctx, config, fetch)
    await swarm.loadProfiles({})
    const origin = swarm.boardOrigins.opus?.['strengths.coding']
    expect(origin?.source).toBe('epoch')
    expect(origin?.model).toMatch(/^claude-opus-5\.5/)
    expect(swarm.boardOrigins.opus?.['strengths.reasoning']).toBeUndefined()
    const row = profileRows(swarm).find(r => r.id === 'opus')!
    expect(row.fields['strengths.coding']).toMatchObject({ source: 'epoch', written: false, detail: origin?.model })
    expect(row.fields['strengths.reasoning']).toEqual({ value: 4, source: 'user', written: true })
    swarm.dispose()
  })
})
// ── time-of-use mode of a hand-written price ────────────────────────────────

describe('hand-written price: time-of-use switch', () => {
  const unified = { input: 0.098, output: 0.294, cacheRead: 0.0029 }
  const low = { label: '低谷', input: 0.15, output: 0.6, cacheRead: 0.003, windows: [{ from: '16:30', to: '00:30' }] }
  const rawEntry = (price: Record<string, unknown>) => ({ enabled: true, profiles: [{ id: 'a', route: { provider: 'p', model: 'm1' }, price }] })
  const priceOf = (ops: ProfileOp[], raw: Record<string, unknown>) => (applyProfileOps(raw, ops).profiles as Array<{ price: Record<string, unknown> }>)[0]!.price

  /** An automatic price with periods (pageData's price has them in `priceInput`). */
  const onlineData = (): ProfileSettingsData => {
    const data = pageData()
    data.profiles[0]!.periods = [{ ...low, windows: ['16:30–00:30 UTC'] }]
    data.profiles[0]!.baseLabel = '高峰'
    // `priceInput` is what the editor starts from, so it carries the period's cache price the way `priceInputOf` does for a real catalog price.
    data.profiles[0]!.priceInput = { input: 0.3, output: 1.2, cacheRead: 0.03, label: '高峰', periods: [low] }
    return data
  }
  /** A hand-written price that carries periods, including a whole-day window and one that ends at 24:00. */
  function writtenData(): ProfileSettingsData {
    const data = onlineData()
    const row = data.profiles[0]!
    for (const k of ['input', 'output', 'cacheRead'] as const) row.fields[`price.${k}`] = { value: unified[k], source: 'user', written: true }
    row.priceInput = { ...unified, label: '常规', periods: [
      { label: '白天', input: 0.2, output: 0.7, windows: [{ from: '10:00', to: '24:00', days: [1, 2, 3, 4, 5], timezone: 'Asia/Shanghai' }] },
      { label: '整天', input: 0.1, output: 0.5, cacheRead: 0.01, windows: [{ from: '00:00', to: '00:00' }] },
    ] }
    return data
  }
  const writtenRaw = () => rawEntry({ ...unified, periods: writtenData().profiles[0]!.priceInput!.periods })

  it('starts on when the automatic price has periods, with them in the editor, and off when it has none', async () => {
    const { form } = await formOf(onlineData())
    form.adopt('a', 'price.input')
    const d = form.touDraft('a')
    expect(d.on).toBe(true)
    expect(d.label).toBe('高峰')
    expect(d.periods).toEqual([{ label: '低谷', input: '0.15', output: '0.6', cacheRead: '0.003', cacheWrite: '', windows: [{ from: '16:30', to: '00:30', days: '', timezone: '' }] }])
    const data = onlineData()
    data.profiles[0]!.periods = []
    data.profiles[0]!.priceInput = { input: 0.3, output: 1.2, cacheRead: 0.03 }
    const { form: flat } = await formOf(data)
    flat.adopt('a', 'price.input')
    expect(flat.touDraft('a')).toEqual({ on: false, label: '', periods: [] })
    expect(flat.plan()).toEqual([set(['profiles', 'a', 'price'], { input: 0.3, output: 1.2, cacheRead: 0.03 })])
  })

  it('off: writes a flat price without periods or label', async () => {
    const { form } = await formOf(onlineData())
    form.adopt('a', 'price.input')
    form.setTou('a', false)
    form.edit('a', 'price.input', '0.098')
    form.edit('a', 'price.output', '0.294')
    form.edit('a', 'price.cacheRead', '0.0029')
    const plan = form.plan() as ProfileOp[]
    expect(plan).toEqual([set(['profiles', 'a', 'price'], unified)])
    expect(Object.keys(priceOf(plan, { profiles: [{ id: 'a', route: { provider: 'p', model: 'm1' } }] })).sort()).toEqual(['cacheRead', 'input', 'output'])
    // Cancelling the price drops the mode with it.
    form.unstage('a', 'price')
    expect(form.plan()).toEqual([])
    expect(form.touDraft('a').on).toBe(true)
  })

  it('on: edits period prices and windows, adds and removes periods and windows', async () => {
    const { form } = await formOf(onlineData())
    form.adopt('a', 'price.input')
    form.setTouLabel('a', '峰时')
    form.setPeriod('a', 0, 'label', '夜间')
    form.setPeriod('a', 0, 'input', '0.05')
    form.setPeriod('a', 0, 'cacheWrite', '0.07')
    form.setWindow('a', 0, 0, 'from', '10:00')
    form.setWindow('a', 0, 0, 'to', '24:00')
    form.setWindow('a', 0, 0, 'days', 'mon, 2')
    form.setWindow('a', 0, 0, 'timezone', 'Asia/Shanghai')
    form.addWindow('a', 0)
    form.addPeriod('a')
    form.setPeriod('a', 1, 'label', '整天')
    form.setWindow('a', 1, 0, 'to', '00:00')
    form.removeWindow('a', 0, 1)
    const price = (form.plan() as ProfileOp[])
    expect(price).toEqual([set(['profiles', 'a', 'price'], {
      input: 0.3, output: 1.2, cacheRead: 0.03, label: '峰时',
      periods: [
        { label: '夜间', input: 0.05, output: 0.6, cacheRead: 0.003, cacheWrite: 0.07, windows: [{ from: '10:00', to: '24:00', days: ['mon', 2], timezone: 'Asia/Shanghai' }] },
        { label: '整天', input: 0.3, output: 1.2, cacheRead: 0.03, windows: [{ from: '00:00', to: '00:00' }] },
      ],
    })])
    form.removePeriod('a', 0)
    expect(((form.plan() as ProfileOp[])[0] as { value: { periods: unknown[] } }).value.periods).toHaveLength(1)
    // The result is a price the plugin reads: windows and weekdays parse, and the schedule has the period.
    const written = priceOf(form.plan() as ProfileOp[], rawEntry({}))
    const schedule = scheduleFromInput(written as never)
    expect(schedule.periods.map(p => p.label)).toEqual(['整天'])
  })

  it('off then on again keeps what was edited, and the save follows the switch', async () => {
    const { form } = await formOf(onlineData())
    form.adopt('a', 'price.input')
    form.setPeriod('a', 0, 'input', '0.05')
    form.setTouLabel('a', '峰时')
    const onPlan = form.plan()
    form.setTou('a', false)
    expect(form.plan()).toEqual([set(['profiles', 'a', 'price'], { input: 0.3, output: 1.2, cacheRead: 0.03 })])
    form.setTou('a', true)
    expect(form.touDraft('a')).toMatchObject({ on: true, label: '峰时', periods: [{ input: '0.05' }] })
    expect(form.plan()).toEqual(onPlan)
  })

  it('a hand-written price with periods starts on, shows them as they are, and sends nothing until changed', async () => {
    const { form } = await formOf(writtenData())
    const d = form.touDraft('a')
    expect(d.on).toBe(true)
    expect(d.periods[0]).toEqual({ label: '白天', input: '0.2', output: '0.7', cacheRead: '', cacheWrite: '', windows: [{ from: '10:00', to: '24:00', days: '1,2,3,4,5', timezone: 'Asia/Shanghai' }] })
    expect(d.periods[1]!.windows).toEqual([{ from: '00:00', to: '00:00', days: '', timezone: '' }])
    // Switching off and on again, with nothing edited, is no change.
    form.setTou('a', false)
    form.setTou('a', true)
    expect(form.plan()).toEqual([])
    form.setPeriod('a', 1, 'output', '0.55')
    const plan = form.plan() as ProfileOp[]
    expect(plan).toHaveLength(1)
    expect(plan[0]).toMatchObject({ op: 'set', path: ['profiles', 'a', 'price', 'periods'] })
    const price = priceOf(plan, writtenRaw())
    expect((price.periods as Array<{ output: number }>)[1]!.output).toBe(0.55)
    expect((price.periods as unknown[])).toHaveLength(2)
    expect(price.label).toBeUndefined()
  })

  it('a hand-written price with periods, switched off, loses periods and label on save', async () => {
    const { form, saved } = await formOf(writtenData())
    form.setTou('a', false)
    const plan = form.plan() as ProfileOp[]
    expect(plan).toEqual([unset(['profiles', 'a', 'price', 'periods']), unset(['profiles', 'a', 'price', 'label'])])
    const price = priceOf(plan, rawEntry({ ...unified, label: '常规', periods: [low] }))
    expect(price).toEqual(unified)
    expect('periods' in price).toBe(false)
    expect('label' in price).toBe(false)
    form.edit('a', 'price.input', '0.1')
    expect(form.plan()).toEqual([set(['profiles', 'a', 'price', 'input'], 0.1), ...plan])
    expect(await form.save()).toBe(true)
    expect(saved).toHaveLength(1)
  })

  it('a hand-written flat price is off, and turning it on adds a period to fill in', async () => {
    const data = writtenData()
    data.profiles[0]!.periods = []
    data.profiles[0]!.priceInput = { ...unified }
    const { form } = await formOf(data)
    expect(form.touDraft('a')).toEqual({ on: false, label: '', periods: [] })
    expect(form.plan()).toEqual([])
    form.setTou('a', true)
    expect(form.touDraft('a').periods).toHaveLength(1)
    expect(form.touDraft('a').periods[0]).toMatchObject({ input: '0.098', output: '0.294', cacheRead: '0.0029' })
    expect(form.plan()).toEqual([set(['profiles', 'a', 'price', 'periods'], [{ input: 0.098, output: 0.294, cacheRead: 0.0029, windows: [{ from: '00:00', to: '00:00' }] }])])
    form.setTou('a', false)
    expect(form.plan()).toEqual([])
  })

  it('does not save a period or window the plugin would refuse', async () => {
    const { form } = await formOf(writtenData())
    for (const [change, ok] of [
      [() => form.setWindow('a', 0, 0, 'from', '25:00'), false], [() => form.setWindow('a', 0, 0, 'from', '09:30'), true],
      [() => form.setWindow('a', 0, 0, 'days', 'someday'), false], [() => form.setWindow('a', 0, 0, 'days', ''), true],
      [() => form.setWindow('a', 0, 0, 'timezone', 'Mars/Base'), false], [() => form.setWindow('a', 0, 0, 'timezone', 'UTC'), true],
      [() => form.setPeriod('a', 0, 'input', ''), false], [() => form.setPeriod('a', 0, 'input', '0.2'), true],
      [() => form.setPeriod('a', 0, 'cacheRead', '-1'), false], [() => form.setPeriod('a', 0, 'cacheRead', ''), true],
      [() => form.removeWindow('a', 0, 0), false],
    ] as Array<[() => void, boolean]>) {
      change()
      expect(form.plan().some(p => p === undefined), String(change)).toBe(!ok)
    }
    expect(await form.save()).toBe(false)
    // With the switch off the periods are not written, so their drafts cannot block the save.
    form.setTou('a', false)
    expect(form.plan().some(p => p === undefined)).toBe(false)
  })

  it('draws the switch and the editor for either mode, in both languages, only for a hand-written price', async () => {
    const h = React.createElement
    const P = { SettingsForm: (p: { children: unknown }) => h('form', null, p.children as never), Switch: (p: { label: string; checked: boolean }) => h('button', { 'role': 'switch', 'aria-label': p.label, 'aria-checked': String(p.checked) }) }
    const { SwarmSettingsPage } = createSettingsPage(React as never, P)
    const snap: ScopeSnapshot = { status: 'ready', value: Config({} as never), base: Config({} as never), user: {}, writable: true, revision: 1 }
    const leaf = new LeafForm({ getSnapshot: () => snap, subscribe: () => () => {}, mutate: async (_ops: readonly PathOp[]) => true }, SETTING_FIELDS)
    const render = (profiles: ProfileForm, lang = 'zh-CN'): string => {
      const g = globalThis as { document?: unknown }
      const saved = g.document
      g.document = { documentElement: { lang } }
      try { return renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => leaf, getProfiles: () => profiles })) } finally { g.document = saved }
    }
    const { form } = await formOf(writtenData())
    const on = render(form)
    expect(on).toContain('data-profile-tou="on"')
    expect(on).toContain('aria-label="分时段计价"')
    expect(on).toContain('aria-checked="true"')
    expect(on.match(/data-profile-period=/g)).toHaveLength(2)
    expect(on.match(/data-profile-window=/g)).toHaveLength(2)
    expect(on).toContain('value="10:00"')
    expect(on).toContain('value="24:00"')
    expect(on).toContain('value="Asia/Shanghai"')
    expect(render(form, 'en')).toContain('aria-label="Time-of-use pricing"')
    form.setTou('a', false)
    const off = render(form)
    expect(off).toContain('data-profile-tou="off"')
    expect(off).not.toContain('data-profile-period=')
    // An automatic price is text with the adopt button: no switch yet.
    expect(render((await formOf(onlineData())).form)).not.toContain('data-profile-tou')
  })
})

// ── hand-written time-of-use price over a flat catalog price ────────────────

describe('hand-written time-of-use price replaces a flat catalog price, through save and reload', () => {
  const id = 'group-opus-5.5'
  const routes = [{ provider: 'gw', model: 'group/opus-5.5' }]
  const url = 'https://prices.example/litellm.json'
  // One flat entry, with a cache-read price, and no off-peak block.
  const table = JSON.stringify({ 'claude-opus-5-5': { input_cost_per_token: 0.000005, output_cost_per_token: 0.000025, cache_read_input_token_cost: 0.0000005, mode: 'chat' } })
  const fetch: FetchLike = (async (u: string) => ({ ok: u === url, status: u === url ? 200 : 404, text: async () => table })) as FetchLike
  const inside = Date.UTC(2026, 11, 15, 3, 0)
  const outside = Date.UTC(2026, 11, 15, 12, 0)
  const ctx = { logger: { info: () => {}, warn: () => {} }, get: (name: string) => name === 'subagentModelSelection' ? { allowedRoutes: () => routes } : undefined } as never

  /** A Swarm over the shared price cache, with the catalog price still enabled. */
  const swarmOver = (cacheFile: string, profiles?: unknown[]) => {
    const config = Config({ followHost: false, catalogAutofill: false, ledger: { file: '' }, ...profiles ? { profiles } : {}, prices: { litellm: { enabled: true, url, cacheFile, aliases: { [id]: ['claude-opus-5-5'] } } } } as never) as never
    return new Swarm(ctx, config, fetch, { now: () => outside })
  }

  it('keeps the hand-written base price, periods and cache prices, and the catalog one only when nothing was written', async () => {
    const cacheFile = join(mkdtempSync(join(tmpdir(), 'swarm-settings-')), 'p.json')
    const first = swarmOver(cacheFile)
    await first.loadProfiles({ refreshPrices: true })
    expect(first.boardOrigins[id]?.price?.source).toBe('litellm')
    const data = JSON.parse(JSON.stringify(settingsData(first))) as ProfileSettingsData
    first.dispose()
    const row = data.profiles.find(p => p.id === id)!
    expect(row.fields['price.input']).toMatchObject({ value: 5, source: 'litellm', written: false })
    expect(row.fields['price.cacheRead']).toMatchObject({ value: 0.5, source: 'litellm', written: false })
    expect(row.periods).toEqual([])

    // The editor starts flat; turn the time-of-use switch on and write a different price and window.
    const form = new ProfileForm({ load: async () => structuredClone(data), save: async () => ({ ok: true }) }, noWait)
    await form.refresh()
    form.adopt(id, 'price.input')
    expect(form.touDraft(id).on).toBe(false)
    form.setTou(id, true)
    expect(form.touDraft(id).periods).toHaveLength(1)
    form.edit(id, 'price.input', '6')
    form.edit(id, 'price.output', '30')
    // Adopting copies the catalog cache price into the draft; the user leaves it empty.
    form.edit(id, 'price.cacheRead', '')
    form.setTouLabel(id, '常规')
    form.setPeriod(id, 0, 'label', '夜间')
    form.setPeriod(id, 0, 'input', '1.5')
    form.setPeriod(id, 0, 'output', '7')
    form.setPeriod(id, 0, 'cacheRead', '')
    form.setWindow(id, 0, 0, 'from', '02:00')
    form.setWindow(id, 0, 0, 'to', '04:00')
    const plan = form.plan() as ProfileOp[]
    expect(plan.some(op => op === undefined)).toBe(false)
    const raw = applyProfileOps({}, plan) as { profiles: ProfileInput[] }
    expect(raw.profiles).toHaveLength(1)
    expect(raw.profiles[0]!.price).toEqual({ input: 6, output: 30, label: '常规', periods: [{ label: '夜间', input: 1.5, output: 7, windows: [{ from: '02:00', to: '04:00' }] }] })

    // Load it the way the plugin does, with the catalog price still enabled and cached.
    const again = swarmOver(cacheFile, raw.profiles)
    await again.loadProfiles({ refreshPrices: false })
    const p = again.profiles.find(x => x.id === id)!
    expect(p.provenance.price).toBe('user')
    expect(again.boardOrigins[id]?.price).toBeUndefined()
    expect(p.schedule?.source).toBe('user')
    expect(p.schedule?.base).toEqual({ input: 6, output: 30 })
    expect(p.schedule?.baseLabel).toBe('常规')
    expect(p.schedule?.periods).toHaveLength(1)
    expect(p.schedule?.periods[0]).toEqual({ label: '夜间', price: { input: 1.5, output: 7 }, windows: [{ from: '02:00', to: '04:00' }] })
    // Neither the base nor the period falls back to the catalog's cache-read price.
    expect(p.schedule?.base.cacheRead).toBeUndefined()
    expect(p.schedule?.periods[0]!.price.cacheRead).toBeUndefined()
    expect(p.price).toEqual({ input: 6, output: 30 })
    expect(priceAt(p.schedule!, inside).price).toEqual({ input: 1.5, output: 7 })
    expect(priceAt(p.schedule!, inside).label).toBe('夜间')
    expect(priceAt(p.schedule!, outside).price).toEqual({ input: 6, output: 30 })
    expect(priceAt(p.schedule!, outside).label).toBe('常规')
    again.dispose()

    // Counter-example: the same profile without a hand-written price gets the catalog's flat price.
    const plain = swarmOver(cacheFile, [{ id, route: routes[0] }])
    await plain.loadProfiles({ refreshPrices: false })
    const c = plain.profiles.find(x => x.id === id)!
    expect(c.provenance.price).toBe('online')
    expect(plain.boardOrigins[id]?.price?.source).toBe('litellm')
    expect(c.schedule?.periods).toEqual([])
    expect(c.schedule?.base).toEqual({ input: 5, output: 25, cacheRead: 0.5 })
    expect(priceAt(c.schedule!, inside).price).toEqual({ input: 5, output: 25, cacheRead: 0.5 })
    plain.dispose()
  })
})
