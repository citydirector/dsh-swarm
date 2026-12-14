/**
 * Smoke test of the BUILT browser bundle (client/index.js): it registers with
 * the DSH web module facade, takes React from `require`, mounts a
 * `conversation.view` tab, renders the projection, and hides the tab when the
 * Host row sets `panel.enabled: false`. Run `npm run build` first; the test
 * rebuilds the bundle when it is missing or older than client-src/.
 */
import { describe, expect, it, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import { SAMPLE } from './fixtures/status-sample.ts'
import { panelView } from '../client-src/model.ts'

// react / react-dom are dev-only (no @types needed): the Host provides React to the bundle at runtime.
const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react') as { createElement(type: unknown, props?: unknown): unknown }
const { renderToStaticMarkup } = nodeRequire('react-dom/server') as { renderToStaticMarkup(element: unknown): string }
const root = join(import.meta.dirname, '..')
const bundle = join(root, 'client/index.js')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; exports: Record<string, string>; dsh: { client?: { platform: string; inject?: string[] } } }

interface Registration { id: string; factory(require: (id: string) => unknown): Plugin }
interface Plugin { name: string; inject: string[]; apply(ctx: unknown): void }
interface Entry { options: Record<string, unknown>; component: (props: unknown) => unknown; disposed: boolean }

function load(lang = 'zh-CN'): { registration: Registration; required: string[] } {
  const registrations: Registration[] = []
  const window = { __ModuleLoader__: { load: (r: Registration) => registrations.push(r) } }
  const document = { documentElement: { lang } }
  runInNewContext(readFileSync(bundle, 'utf8'), { window, document, setInterval, clearInterval, Date }, { filename: bundle })
  expect(registrations).toHaveLength(1)
  const required: string[] = []
  const realRequire = createRequire(import.meta.url)
  const registration = registrations[0]!
  const wrapped: Registration = { id: registration.id, factory: () => registration.factory((id: string) => { required.push(id); return realRequire(id) }) }
  return { registration: wrapped, required }
}

function fakeCtx() {
  const entries: Entry[] = []
  const effects: Array<() => void> = []
  const children: Plugin[] = []
  const ctx = {
    slots: {
      inject: (_name: string, register: () => () => void) => register(),
      register: (options: Record<string, unknown>, component: Entry['component']) => {
        const entry: Entry = { options, component, disposed: false }
        entries.push(entry)
        return () => { entry.disposed = true }
      },
    },
    effect: (fn: () => () => void) => { effects.push(fn()) },
    plugin: (p: Plugin) => { children.push(p) },
  }
  return { ctx, entries, effects, children }
}

beforeAll(() => {
  const newest = Math.max(...readdirSync(join(root, 'client-src')).map(f => statSync(join(root, 'client-src', f)).mtimeMs), statSync(join(root, 'src/status.ts')).mtimeMs)
  if (!existsSync(bundle) || statSync(bundle).mtimeMs < newest) execFileSync(process.execPath, [join(root, 'scripts/build-client.mjs')], { cwd: root })
})

describe('client bundle (built client/index.js)', () => {
  it('is declared as a web client of this package', () => {
    expect(pkg.dsh.client?.platform).toBe('web')
    expect(pkg.exports['./client']).toBe('./client/index.js')
    // Only the UI primitives come from @deepseek-ai, declared in dsh.client.inject with the settings service.
    const deps = readFileSync(bundle, 'utf8').match(/require\d?\(["']@deepseek-ai\/[^"']+/g) ?? []
    expect([...new Set(deps.map(d => d.replace(/^require\d?\(["']/, '')))]).toEqual(['@deepseek-ai/dsh-client-ui-primitives/client'])
    expect(pkg.dsh.client?.inject).toEqual(['@deepseek-ai/dsh-client-ui-settings', '@deepseek-ai/dsh-client-ui-primitives'])
  })

  it('registers under the package name, takes React from require and mounts the swarm tab', () => {
    const { registration, required } = load()
    expect(registration.id).toBe(pkg.name)
    const plugin = registration.factory(() => undefined)
    expect(required).toEqual(['react'])
    expect(plugin.inject).toEqual(['slots'])
    const { ctx, entries } = fakeCtx()
    plugin.apply(ctx)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.options).toMatchObject({ name: 'conversation.view', id: 'dsh-swarm' })
    expect((entries[0]!.options.label as () => string)()).toBe('swarm')

    const html = renderToStaticMarkup(React.createElement(entries[0]!.component as never, { useProjection: (key: string) => (key === 'swarmStatus' ? SAMPLE : undefined) }))
    expect(html).toContain('data-swarm-panel="status"')
    expect(html).toContain('strong 2/2 · 排队 1')
    expect(html).toContain('vendor-d/big-1')
    expect(html).toContain('运行·降档')
    expect(html).toContain('strong→standard')
    expect(html).toContain('原生守卫提醒')
    expect(html).toContain('最近分派（2 条）')
    expect(html.match(/data-run=/g)).toHaveLength(4)

    const empty = renderToStaticMarkup(React.createElement(entries[0]!.component as never, { useProjection: () => undefined }))
    expect(empty).toContain('data-swarm-panel="empty"')
    expect(empty).toContain('/swarm-status')
  })

  it('renders English copy when the page language is not Chinese', () => {
    const { registration } = load('en')
    const { ctx, entries } = fakeCtx()
    registration.factory(() => undefined).apply(ctx)
    const html = renderToStaticMarkup(React.createElement(entries[0]!.component as never, { useProjection: () => SAMPLE }))
    expect(html).toContain('running (downgraded)')
    expect(html).toContain('Recent dispatches (2)')
  })

  it('hides the tab while the Host row has panel.enabled=false and restores it when served again', () => {
    const { registration } = load()
    const { ctx, entries, children } = fakeCtx()
    registration.factory(() => undefined).apply(ctx)
    expect(children.map(c => c.name)).toEqual(['dsh-swarm-panel-toggle', 'dsh-swarm-settings'])
    expect(children[0]!.inject).toEqual(['configForms'])
    expect(children[1]!.inject).toEqual(['slots', 'configForms'])
    let value: { panel?: { enabled?: boolean } } = { panel: { enabled: false } }
    const listeners = new Set<() => void>()
    let withdraw: () => void = () => {}
    const child = {
      ...ctx,
      configForms: {
        whileServed: (ns: string[], register: () => () => void) => { expect(ns).toEqual(['dsh-swarm']); withdraw = register(); return () => withdraw() },
        get: (ns: string) => ({ getSnapshot: () => { expect(ns).toBe('dsh-swarm'); return { value } }, subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l) } }),
      },
    }
    children[0]!.apply(child)
    expect(entries[0]!.disposed).toBe(true)
    value = {}
    for (const l of listeners) l()
    expect(entries.filter(e => !e.disposed)).toHaveLength(1)
    value = { panel: { enabled: false } }
    for (const l of listeners) l()
    expect(entries.filter(e => !e.disposed)).toHaveLength(0)
    withdraw()
    expect(entries.filter(e => !e.disposed)).toHaveLength(1)
  })
})

describe('client view model', () => {
  it('marks full tiers, orders ledger newest first and flags live trees', () => {
    const v = panelView(SAMPLE, 1_000_000, 'zh')
    expect(v.empty).toBe(false)
    expect(v.tiers.find(t => t.tier === 'strong')).toMatchObject({ full: true, text: '2/2 · 排队 1' })
    expect(v.live).toBe(true)
    expect(v.ledger[0]).toContain('queued')
    expect(v.runs.map(r => r.tone)).toEqual(['active', 'warn', 'queued', 'done'])
    expect(panelView(null, 0, 'zh').empty).toBe(true)
  })
})
