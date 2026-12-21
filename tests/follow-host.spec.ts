/**
 * Profiles that follow the Host subagent model allowlist (`followHost`): the merge of written and generated
 * profiles, offline profiles, reloading when the allowlist changes, the settings data and the page's add and
 * delete edits. The Host allowlist is a fake service whose answer a test changes between calls.
 */
import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { allowlistKey, followAllowlist, normalizeProfiles } from '../src/profiles.ts'
import type { CatalogReader } from '../src/profiles.ts'
import { ProfileOpError, WATCH_PATH, applyProfileOps } from '../src/profile-fields.ts'
import type { ProfileOp, ProfileRow, ProfileSettingsData } from '../src/profile-fields.ts'
import { settingsData } from '../src/settings-data.ts'
import { Swarm } from '../src/swarm.ts'
import type { ProfileInput, Route } from '../src/types.ts'
import { ProfileForm } from '../client-src/profile-model.ts'
import type { ProfileTransport } from '../client-src/profile-model.ts'
import { LeafForm } from '../client-src/settings-model.ts'
import type { PathOp, ScopeSnapshot } from '../client-src/settings-model.ts'
import { createSettingsPage } from '../client-src/settings.ts'
import { SETTING_FIELDS } from '../src/settings-fields.ts'

const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react') as { createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown }
const { renderToStaticMarkup } = nodeRequire('react-dom/server') as { renderToStaticMarkup(e: unknown): string }

const route = (provider: string, model: string): Route => ({ provider, model })
const written = (id: string, r: Route, extra: Partial<ProfileInput> = {}): ProfileInput => ({ id, route: r, ...extra })
const ids = (inputs: readonly { id: string }[]): string[] => inputs.map(i => i.id)
const selection = (Config({} as never) as unknown as Config).selection

// ── the merge ───────────────────────────────────────────────────────────────

describe('followAllowlist', () => {
  it('puts written profiles first in config order, then generated ones in allowlist order', () => {
    const m = followAllowlist([written('mine', route('p', 'b'))], [route('p', 'a'), route('p', 'b'), route('p', 'c')])
    expect(ids(m.inputs)).toEqual(['mine', 'a', 'c'])
    expect(m.generated).toEqual(['a', 'c'])
    expect(m.inputs.filter(i => i.origin === 'host-whitelist').map(i => i.id)).toEqual(['a', 'c'])
  })

  it('adds a profile for a route that entered the allowlist and drops it when the route leaves', () => {
    expect(followAllowlist([], [route('p', 'a'), route('p', 'b')]).generated).toEqual(['a', 'b'])
    expect(followAllowlist([], [route('p', 'a'), route('p', 'b'), route('p', 'c')]).generated).toEqual(['a', 'b', 'c'])
    expect(followAllowlist([], [route('p', 'b')]).generated).toEqual(['b'])
  })

  it('a written profile overrides the generated one for the same route, whatever else it writes', () => {
    const mine = written('mine', route('p', 'a'), { tier: 'cheap', strengths: { coding: 4 } })
    const m = followAllowlist([mine], [route('p', 'a')])
    expect(m.inputs).toEqual([mine])
    expect(m.generated).toEqual([])
  })

  it('matches the route exactly: provider and model both, not the pair joined into one string', () => {
    const m = followAllowlist([written('x', route('a/b', 'c')), written('y', route('a', 'b/c'))], [route('a', 'b/c')])
    expect(ids(m.inputs)).toEqual(['y'])
    expect(m.offline.map(o => o.id)).toEqual(['x'])
    // A pinned effort on the written route does not change which route it is.
    const pinned = followAllowlist([written('z', { provider: 'p', model: 'a', reasoningEffort: 'high' })], [route('p', 'a')])
    expect(ids(pinned.inputs)).toEqual(['z'])
  })

  it('a disabled written profile keeps its route: nothing is generated for it, and normalization drops it', () => {
    const m = followAllowlist([written('x', route('p', 'a'), { enabled: false })], [route('p', 'a'), route('p', 'b')])
    expect(ids(m.inputs)).toEqual(['x', 'b'])
    expect(m.generated).toEqual(['b'])
    expect(ids(normalizeProfiles(m.inputs, selection, { deferCoverage: true }).profiles)).toEqual(['b'])
  })

  it('a written profile outside the allowlist is offline: not loaded, with the same model under another provider as the suggestion', () => {
    const m = followAllowlist([written('old', route('p', 'gone')), written('lost', route('p', 'nowhere'))], [route('q', 'gone'), route('p', 'a')])
    expect(ids(m.inputs)).toEqual(['gone', 'a'])
    expect(m.offline).toEqual([{ id: 'old', route: route('p', 'gone'), suggest: route('q', 'gone') }, { id: 'lost', route: route('p', 'nowhere') }])
    expect(m.offline[1]).not.toHaveProperty('suggest')
  })

  it('a generated id never equals a written id, offline ones included; clashes count up from 2', () => {
    const m = followAllowlist(
      [written('a', route('p', 'other')), written('b', route('p', 'gone'))],
      [route('p', 'other'), route('p', 'A'), route('q', 'A'), route('p', 'B')])
    expect(ids(m.inputs)).toEqual(['a', 'a-2', 'a-3', 'b-2'])
    expect(new Set(ids(m.inputs)).size).toBe(4)
  })

  it('of several written profiles for one route the first counts, and the rest are reported', () => {
    const m = followAllowlist([written('x', route('p', 'a')), written('y', route('p', 'a'))], [route('p', 'a'), route('p', 'a')])
    expect(ids(m.inputs)).toEqual(['x'])
    expect(m.duplicates).toEqual([{ id: 'y', route: route('p', 'a'), of: 'x' }])
    // A route listed twice is generated once.
    expect(followAllowlist([], [route('p', 'a'), route('p', 'a')]).generated).toEqual(['a'])
  })
})

describe('allowlistKey', () => {
  it('ignores order and repeats, changes with the routes, and tells the kinds apart', () => {
    const k = allowlistKey({ kind: 'routes', routes: [route('p', 'a'), route('p', 'b')] })
    expect(allowlistKey({ kind: 'routes', routes: [route('p', 'b'), route('p', 'a'), route('p', 'a')] })).toBe(k)
    expect(allowlistKey({ kind: 'routes', routes: [route('p', 'a')] })).not.toBe(k)
    expect(allowlistKey({ kind: 'routes', routes: [route('q', 'a'), route('p', 'b')] })).not.toBe(k)
    expect(new Set([allowlistKey({ kind: 'off' }), allowlistKey({ kind: 'invalid', error: 'x' }), k]).size).toBe(3)
    expect(allowlistKey({ kind: 'invalid', error: 'x' })).toBe(allowlistKey({ kind: 'invalid', error: 'y' }))
  })
})

// ── Swarm over a fake Host allowlist ────────────────────────────────────────

const A = route('p', 'a')
const B = route('p', 'b')
const C = route('p', 'c')
const GONE = route('p', 'gone')

function setup(over: Record<string, unknown>, allowed: Route[] | Error | undefined, llm?: CatalogReader) {
  const logs = { info: [] as string[], warn: [] as string[] }
  const state: { allowed: Route[] | Error | undefined } = { allowed }
  const allowedRoutes = (): Route[] | undefined => { if (state.allowed instanceof Error) throw state.allowed; return state.allowed && [...state.allowed] }
  const startActivation = vi.fn(async () => { throw new Error('stop here') })
  const ctx = {
    logger: { info: (m: string) => { logs.info.push(m) }, warn: (m: string) => { logs.warn.push(m) } },
    subagents: { startActivation },
    get: (name: string) => name === 'subagentModelSelection' ? { allowedRoutes } : name === 'llm' ? llm : undefined,
  } as never
  const config = Config({ language: 'en', catalogAutofill: llm !== undefined, ledger: { file: '' }, log: { file: '' }, usage: { file: '' }, result: { reportFile: false }, ...over } as never) as never
  const swarm = new Swarm(ctx, config, undefined, { now: () => Date.now() })
  const load = () => swarm.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })
  const parent = { id: 'root', options: {} } as never
  const dispatch = () => swarm.delegate({ description: 'x', prompt: 'x', task_type: 'search', reason: 'x' } as never, parent, new AbortController().signal).catch(() => undefined)
  return { swarm, logs, state, load, dispatch }
}

const MINE = written('mine', A, { tier: 'strong', strengths: { coding: 3 } })
const OLD = written('old', GONE, { tier: 'cheap', strengths: { coding: 1 } })
const loadedIds = (swarm: Swarm): string[] => swarm.profiles.map(p => p.id)

describe('loading profiles while following the allowlist (the default)', () => {
  it('is on by default', () => {
    expect((Config({} as never) as unknown as Config).followHost).toBe(true)
  })

  it('loads written profiles in the allowlist, generates the rest, and does not load or flag an offline one', async () => {
    const { swarm, load } = setup({ profiles: [OLD, MINE] }, [A, B])
    const warnings = await load()
    expect(loadedIds(swarm)).toEqual(['mine', 'b'])
    expect(swarm.routeNotices).toEqual([])
    const offline = warnings.filter(w => w.includes('profile old'))
    expect(offline).toHaveLength(1)
    // An ordinary message: it does not ask for attention, and it says what to do.
    expect(swarm.attention.has(offline[0]!)).toBe(false)
    expect(offline[0]).toContain('settings page')
    swarm.dispose()
  })

  it('names the provider to change when the allowlist has the same model under another one', async () => {
    const { swarm, load } = setup({ profiles: [OLD] }, [route('q', 'gone')])
    const warnings = await load()
    expect(warnings.some(w => w.includes('profile old') && w.includes('change this profile\'s provider to q'))).toBe(true)
    swarm.dispose()
  })

  it('reports a repeated route once and loads the first profile only', async () => {
    const { swarm, load } = setup({ profiles: [MINE, written('twin', A)] }, [A])
    const warnings = await load()
    expect(loadedIds(swarm)).toEqual(['mine'])
    expect(warnings.filter(w => w.includes('twin'))).toHaveLength(1)
    swarm.dispose()
  })

  it('with the setting off it loads exactly the written profiles and raises the allowlist notice, as before', async () => {
    const { swarm, load } = setup({ followHost: false, profiles: [OLD, MINE] }, [A, B])
    await load()
    expect(loadedIds(swarm)).toEqual(['old', 'mine'])
    expect(swarm.routeNotices.map(n => n.kind)).toEqual(['allowlist'])
    swarm.dispose()
  })

  it('has nothing to follow when the allowlist is off or invalid: the config loads as usual, with one more message', async () => {
    for (const allowed of [undefined, new Error('boom')]) {
      const { swarm, load } = setup({ profiles: [OLD, MINE] }, allowed)
      const warnings = await load()
      expect(loadedIds(swarm)).toEqual(['old', 'mine'])
      expect(warnings.filter(w => w.includes('followHost'))).toHaveLength(1)
      swarm.dispose()
    }
    const { swarm, load } = setup({ followHost: false, profiles: [OLD, MINE] }, undefined)
    expect((await load()).some(w => w.includes('followHost'))).toBe(false)
    swarm.dispose()
  })
})

describe('reloading when the allowlist changes', () => {
  it('reloads once for concurrent callers, only when the key changed, and the profiles follow', async () => {
    const { swarm, state, load } = setup({ profiles: [MINE] }, [A, B])
    await load()
    const spy = vi.spyOn(swarm, 'loadProfiles')
    await Promise.all([swarm.reloadIfAllowlistChanged(), swarm.reloadIfAllowlistChanged()])
    expect(spy).toHaveBeenCalledTimes(0)
    state.allowed = [B, A, C]
    await Promise.all([swarm.reloadIfAllowlistChanged(), swarm.reloadIfAllowlistChanged(), swarm.reloadIfAllowlistChanged()])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(loadedIds(swarm)).toEqual(['mine', 'b', 'c'])
    await swarm.reloadIfAllowlistChanged()
    expect(spy).toHaveBeenCalledTimes(1)
    state.allowed = [A]
    await swarm.reloadIfAllowlistChanged()
    expect(spy).toHaveBeenCalledTimes(2)
    expect(loadedIds(swarm)).toEqual(['mine'])
    swarm.dispose()
  })

  it('a reorder of the same routes is not a change', async () => {
    const { swarm, state, load } = setup({ profiles: [MINE] }, [A, B])
    await load()
    const spy = vi.spyOn(swarm, 'loadProfiles')
    state.allowed = [B, A]
    await swarm.reloadIfAllowlistChanged()
    expect(spy).toHaveBeenCalledTimes(0)
    swarm.dispose()
  })

  it('a dispatch reloads first, so it chooses among the profiles of the allowlist as it is now', async () => {
    const { swarm, state, load, dispatch } = setup({ profiles: [MINE] }, [A])
    await load()
    const spy = vi.spyOn(swarm, 'loadProfiles')
    state.allowed = [A, B]
    await dispatch()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(loadedIds(swarm)).toEqual(['mine', 'b'])
    swarm.dispose()
  })

  it('a failed reload is not tried again until the allowlist changes once more', async () => {
    const { swarm, logs, state, load } = setup({ profiles: [MINE] }, [A])
    await load()
    const original = swarm.loadProfiles.bind(swarm)
    const spy = vi.spyOn(swarm, 'loadProfiles').mockImplementation(async (o) => { await original(o); throw new Error('boom') })
    state.allowed = [A, B]
    await swarm.reloadIfAllowlistChanged()
    await swarm.reloadIfAllowlistChanged()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(logs.warn.some(w => w.includes('boom'))).toBe(true)
    state.allowed = [A, B, C]
    await swarm.reloadIfAllowlistChanged()
    expect(spy).toHaveBeenCalledTimes(2)
    swarm.dispose()
  })

  it('does nothing with the setting off', async () => {
    const { swarm, state, load } = setup({ followHost: false, profiles: [MINE] }, [A])
    await load()
    const spy = vi.spyOn(swarm, 'loadProfiles')
    state.allowed = [A, B]
    await swarm.reloadIfAllowlistChanged()
    expect(spy).toHaveBeenCalledTimes(0)
    expect(loadedIds(swarm)).toEqual(['mine'])
    swarm.dispose()
  })

  it('a slower load of the old allowlist does not overwrite the profiles of the new one', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let first = true
    const llm: CatalogReader = { resolveModelInfo: async () => { if (first) { first = false; await gate } return { name: 'm' } } }
    const { swarm, state, load } = setup({ profiles: [MINE] }, [A], llm)
    const slow = load()
    state.allowed = [A, B]
    await swarm.reloadIfAllowlistChanged()
    expect(loadedIds(swarm)).toEqual(['mine', 'b'])
    release()
    await slow
    expect(loadedIds(swarm)).toEqual(['mine', 'b'])
    swarm.dispose()
  })
})

// ── settings data ───────────────────────────────────────────────────────────

const dataOf = (swarm: Swarm): ProfileSettingsData => JSON.parse(JSON.stringify(settingsData(swarm))) as ProfileSettingsData
const shape = (data: ProfileSettingsData): Array<[string, boolean, boolean]> => data.profiles.map(r => [r.id, r.configured, r.offline === true])

describe('settings data', () => {
  it('lists written cards, then generated ones, then offline ones last, whatever the config order', async () => {
    const { swarm, load } = setup({ profiles: [OLD, MINE] }, [A, B])
    await load()
    const data = dataOf(swarm)
    expect(data.followHost).toBe(true)
    expect(shape(data)).toEqual([['mine', true, false], ['b', false, false], ['old', true, true]])
    expect(data.profiles[2]!.fields.route).toMatchObject({ value: GONE, written: true })
    swarm.dispose()
  })

  it('marks offline cards while not following too, and then generates nothing', async () => {
    const { swarm, load } = setup({ followHost: false, profiles: [OLD, MINE] }, [A, B])
    await load()
    const data = dataOf(swarm)
    expect(data.followHost).toBe(false)
    expect(shape(data)).toEqual([['mine', true, false], ['old', true, true]])
    swarm.dispose()
  })

  it('marks the later card of a repeated route', async () => {
    const { swarm, load } = setup({ profiles: [MINE, written('twin', A)] }, [A])
    await load()
    expect(dataOf(swarm).profiles.map(r => [r.id, r.duplicate === true])).toEqual([['mine', false], ['twin', true]])
    swarm.dispose()
  })

  it('has no offline card without a route list to judge against', async () => {
    const { swarm, load } = setup({ profiles: [OLD, MINE] }, undefined)
    await load()
    expect(dataOf(swarm).profiles.some(r => r.offline === true)).toBe(false)
    swarm.dispose()
  })
})

// ── deleting a profile ──────────────────────────────────────────────────────

describe('applyProfileOps: delete a profile', () => {
  const config = (): Record<string, unknown> => ({
    profiles: [written('a', A), written('b', B)],
    leaderboards: { versions: { enabled: true, watch: { a: { family: 'fa' }, b: { family: 'fb' } } } },
    language: 'en',
  })
  const unset = (path: string[]): ProfileOp => ({ op: 'unset', path })

  it('removes the entry and its version watch in one edit, and leaves everything else', () => {
    const next = applyProfileOps(config(), [unset(['profiles', 'a'])])
    expect(next.profiles).toEqual([written('b', B)])
    expect(next.leaderboards).toEqual({ versions: { enabled: true, watch: { b: { family: 'fb' } } } })
    expect(next.language).toBe('en')
  })

  it('works for a profile without a watch, and leaves an empty list behind for the last one', () => {
    const next = applyProfileOps({ profiles: [written('a', A)] }, [unset(['profiles', 'a'])])
    expect(next).toEqual({ profiles: [] })
  })

  it('drops the watch parents the removal leaves empty', () => {
    const next = applyProfileOps({ profiles: [written('a', A)], leaderboards: { versions: { watch: { a: { family: 'f' } } } } }, [unset(['profiles', 'a'])])
    expect(next).toEqual({ profiles: [] })
  })

  it('refuses an id that is not in the config, with a code the page can word', () => {
    let error: unknown
    try { applyProfileOps(config(), [unset(['profiles', 'zzz'])]) } catch (e) { error = e }
    expect(error).toBeInstanceOf(ProfileOpError)
    expect((error as ProfileOpError).code).toBe('profile-missing')
    expect((error as ProfileOpError).params).toEqual({ id: 'zzz' })
  })

  it('several deletes in one save apply in order, and a bad one refuses them all', () => {
    expect((applyProfileOps(config(), [unset(['profiles', 'a']), unset(['profiles', 'b'])]).profiles as unknown[])).toEqual([])
    expect(() => applyProfileOps(config(), [unset(['profiles', 'a']), unset(['profiles', 'a'])])).toThrow(ProfileOpError)
  })

  it('does not touch the watch path of another profile', () => {
    const next = applyProfileOps(config(), [unset([...WATCH_PATH, 'a'])])
    expect(next.profiles).toEqual(config().profiles)
  })
})

// ── the page's model ────────────────────────────────────────────────────────

const row = (id: string, r: Route, extra: Partial<ProfileRow> = {}): ProfileRow => ({
  id, label: id, configured: true, periods: [],
  fields: { route: { value: r, source: 'user', written: true }, enabled: { value: true, source: 'default', written: false } },
  ...extra,
})
const generated = (id: string, r: Route): ProfileRow => row(id, r, { configured: false, fields: { route: { value: r, source: 'whitelist', written: false }, enabled: { value: true, source: 'default', written: false } } })
const page = (over: Partial<ProfileSettingsData> = {}): ProfileSettingsData => ({
  v: 1, followHost: false, routes: [A, B, C], files: [], strengthKeys: [],
  profiles: [row('a', A), row('off1', route('p', 'gone1'), { offline: true }), row('off2', route('p', 'gone2'), { offline: true })],
  ...over,
})
async function formOf(data: ProfileSettingsData) {
  const saved: Array<readonly ProfileOp[]> = []
  const transport: ProfileTransport = { load: async () => structuredClone(data), save: async (ops) => { saved.push(ops); return { ok: true } } }
  const form = new ProfileForm(transport, { wait: async () => {} })
  await form.refresh()
  return { form, saved }
}
const unsetOf = (id: string): ProfileOp => ({ op: 'unset', path: ['profiles', id] })

describe('profile form: deleting', () => {
  it('asks first: nothing is staged until the confirmation is accepted, and a save then sends the delete', async () => {
    const { form, saved } = await formOf(page())
    form.askRemove(['off1'])
    expect(form.confirmingIds()).toEqual(['off1'])
    expect(form.plan()).toEqual([])
    form.cancelRemove()
    expect(form.confirmingIds()).toBeUndefined()
    expect(form.plan()).toEqual([])
    form.askRemove(['off1'])
    form.confirmRemove()
    expect(form.isRemoving('off1')).toBe(true)
    expect(form.plan()).toEqual([unsetOf('off1')])
    expect(await form.save()).toBe(true)
    expect(saved).toEqual([[unsetOf('off1')]])
    expect(form.isRemoving('off1')).toBe(false)
  })

  it('deleting all offline profiles lists every id and sends one delete per profile, in card order', async () => {
    const { form, saved } = await formOf(page())
    expect(form.offlineIds()).toEqual(['off1', 'off2'])
    form.askRemove(form.offlineIds())
    expect(form.confirmingIds()).toEqual(['off1', 'off2'])
    form.confirmRemove()
    expect(await form.save()).toBe(true)
    expect(saved).toEqual([[unsetOf('off1'), unsetOf('off2')]])
  })

  it('undo takes a staged delete back, and drafts of a deleted profile are not sent', async () => {
    const { form } = await formOf(page())
    form.edit('a', 'maxConcurrent', '2')
    form.askRemove(['a'])
    form.confirmRemove()
    expect(form.plan()).toEqual([unsetOf('a')])
    form.unremove('a')
    expect(form.plan()).toEqual([])
  })

  it('only a profile written in the config can be deleted', async () => {
    const { form } = await formOf(page({ followHost: true, profiles: [row('a', A), generated('g', B)] }))
    form.askRemove(['g'])
    expect(form.confirmingIds()).toBeUndefined()
    form.askRemove(['g', 'a'])
    expect(form.confirmingIds()).toEqual(['a'])
  })

  it('discard drops the confirmation, the staged deletes and the staged adds', async () => {
    const { form } = await formOf(page())
    form.askRemove(['off1'])
    form.confirmRemove()
    form.setNewRoute(B)
    form.commitNew()
    expect(form.shell().dirty).toBe(true)
    form.discard()
    expect(form.plan()).toEqual([])
    expect(form.shell().staged).toBe(false)
  })
})

describe('profile form: adding', () => {
  it('offers the routes no profile uses, prefills the generated id, and writes {id, route} with the set op', async () => {
    const { form, saved } = await formOf(page())
    expect(form.addable()).toEqual([B, C])
    form.setNewRoute(B)
    expect(form.newDraft().id).toBe('b')
    expect(form.newError()).toBeUndefined()
    form.setNewId('mine')
    form.commitNew()
    expect(form.addable()).toEqual([C])
    const op: ProfileOp = { op: 'set', path: ['profiles', 'mine'], value: { id: 'mine', route: B } }
    expect(form.plan()).toEqual([op])
    expect(await form.save()).toBe(true)
    expect(saved).toEqual([[op]])
  })

  it('refuses an empty id, a taken id and a missing route; an id typed by hand survives a change of route', async () => {
    const { form } = await formOf(page())
    expect(form.newError()).toBe('no-route')
    form.setNewRoute(B)
    form.setNewId('  ')
    expect(form.newError()).toBe('empty')
    form.setNewId('a')
    expect(form.newError()).toBe('taken')
    form.commitNew()
    expect(form.plan()).toEqual([])
    form.setNewId('mine')
    form.setNewRoute(C)
    expect(form.newDraft().id).toBe('mine')
  })

  it('makes the prefilled id unique among the ids in use and the staged ones', async () => {
    const q = route('q', 'c')
    const { form } = await formOf(page({ routes: [A, C, q], profiles: [row('a', A), row('c', C)] }))
    form.setNewRoute(q)
    expect(form.newDraft().id).toBe('c-2')
    form.commitNew()
    form.setNewRoute(route('r', 'c'))
    expect(form.newDraft().id).toBe('c-3')
  })

  it('a staged add can be taken back', async () => {
    const { form } = await formOf(page())
    form.setNewRoute(B)
    form.commitNew()
    expect(form.additionsStaged().map(a => a.id)).toEqual(['b'])
    form.removeAddition('b')
    expect(form.plan()).toEqual([])
    expect(form.addable()).toEqual([B, C])
  })

  it('is not offered while following the allowlist, or without a route list', async () => {
    expect((await formOf(page({ followHost: true }))).form.addable()).toEqual([])
    expect((await formOf(page({ routes: null }))).form.addable()).toEqual([])
  })

  it('while following, editing a generated profile writes only that profile', async () => {
    const { form } = await formOf(page({ followHost: true, profiles: [row('a', A), generated('g1', B), generated('g2', C)] }))
    form.adopt('g1', 'route')
    expect(form.plan()).toEqual([{ op: 'set', path: ['profiles', 'g1'], value: { id: 'g1', route: B } }])
  })

  it('while not following, editing one generated profile writes all of them, so the set stays what it was', async () => {
    const { form } = await formOf(page({ followHost: false, profiles: [generated('g1', B), generated('g2', C)] }))
    form.adopt('g1', 'route')
    expect(form.plan().map(p => p?.path[1])).toEqual(['g1', 'g2'])
  })
})

// ── the page ────────────────────────────────────────────────────────────────

describe('settings page: offline cards and the add form', () => {
  const h = React.createElement
  const P = {
    SettingsForm: (p: { state: { available: boolean }; labels: { save: string }; children: unknown }) => h('form', { 'data-available': String(p.state.available) }, p.children as never, h('button', { 'data-host-save': '' }, p.labels.save)),
    Switch: (p: { label: string; checked: boolean }) => h('button', { 'role': 'switch', 'aria-label': p.label, 'aria-checked': String(p.checked) }),
  }
  const { SwarmSettingsPage } = createSettingsPage(React as never, P)
  const leaf = (): LeafForm => {
    const snap: ScopeSnapshot = { status: 'ready', value: Config({} as never), base: Config({} as never), user: {}, writable: true, revision: 1 }
    return new LeafForm({ getSnapshot: () => snap, subscribe: () => () => {}, mutate: async (_ops: readonly PathOp[]) => true }, SETTING_FIELDS)
  }
  const render = (profiles: ProfileForm): string => {
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang: 'en' } }
    try { return renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => leaf(), getProfiles: () => profiles })) } finally { g.document = saved }
  }

  it('puts offline cards last with their mark, a delete on each and one delete-all at the top', async () => {
    const { form } = await formOf(page({ followHost: true, profiles: [row('off1', route('p', 'gone1'), { offline: true }), row('a', A), generated('g', B)] }))
    const html = render(form)
    expect(html.indexOf('data-profile="a"')).toBeLessThan(html.indexOf('data-profile="g"'))
    expect(html.indexOf('data-profile="g"')).toBeLessThan(html.indexOf('data-profile="off1"'))
    expect(html).toContain('data-profile-offline=""')
    expect(html).toContain('data-remove-profile="off1"')
    expect(html).toContain('data-remove-all-offline=""')
    expect(html).not.toContain('data-profile-add-form')
  })

  it('shows no delete-all without an offline profile', async () => {
    const { form } = await formOf(page({ followHost: true, profiles: [row('a', A)] }))
    expect(render(form)).not.toContain('data-remove-all-offline')
  })

  it('asks before deleting, listing the ids, then shows the staged delete', async () => {
    const { form } = await formOf(page())
    form.askRemove(form.offlineIds())
    const asking = render(form)
    expect(asking).toContain('data-profile-confirm=""')
    expect(asking).toContain('data-confirm-id="off1"')
    expect(asking).toContain('data-confirm-id="off2"')
    form.confirmRemove()
    const staged = render(form)
    expect(staged).not.toContain('data-profile-confirm')
    expect(staged.match(/data-profile-removing=""/g)).toHaveLength(2)
  })

  it('offers the add form in manual mode only', async () => {
    expect(render((await formOf(page())).form)).toContain('data-profile-add-form')
    expect(render((await formOf(page({ followHost: true }))).form)).not.toContain('data-profile-add-form')
  })
})
