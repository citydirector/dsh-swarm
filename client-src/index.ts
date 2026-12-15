/**
 * Browser half of dsh-swarm: a per-session `swarm` tab in the conversation
 * view bar (`conversation.view`, next to the official tabs), the same Host
 * extension point dsh-pwsh-plugin's SSH tab uses.
 *
 * Data: `useProjection('swarmStatus')`, pushed by the Host projection registry
 * whenever the plugin appends a status record to the root Session. No polling,
 * no Host routes. Elapsed times tick on a local 1 s clock.
 *
 * `npm run build:client` bundles this file into `client/index.js`, wrapped in
 * `window.__ModuleLoader__.load({ id: 'dsh-swarm', factory })`. React comes
 * from the client module table through `require`, as in other web plugins.
 */
import type { SwarmStatus } from '../src/status.ts'
import { PROJECTION_KEY } from '../src/status.ts'
import { COPY, panelView } from './model.ts'
import type { Lang, PanelView } from './model.ts'
import { F, desktopOpener, mountSettings } from './settings.ts'
import type { DesktopFiles, Primitives } from './settings.ts'

type Child = unknown
interface ReactLike {
  createElement(type: unknown, props?: Record<string, unknown> | null, ...children: Child[]): unknown
  useState<T>(initial: T): [T, (v: T) => void]
  useEffect(effect: () => void | (() => void), deps?: unknown[]): void
}
type Require = (id: string) => unknown

export interface TabProps { useProjection(key: string): unknown }

interface Slots {
  inject(name: string, register: () => () => void): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}
interface ClientContext {
  slots: Slots
  effect(fn: () => () => void, label?: string): void
  plugin?(plugin: { name: string; inject: string[]; apply(ctx: ClientContext & { configForms: ConfigForms; remote?: { desktopFiles?: DesktopFiles } }): void }): void
}
interface ConfigForms {
  whileServed(namespaces: readonly string[], register: (served: ReadonlySet<string>) => () => void): () => void
  get(ns: string): { getSnapshot(): { value?: { panel?: { enabled?: unknown } } }; subscribe(listener: () => void): () => void }
}

/** Plugin row id = settings namespace (see cordis.patch.yml). */
export const NAMESPACE = 'dsh-swarm'
export const VIEW_ID = 'dsh-swarm'

function lang(): Lang {
  const doc = (globalThis as { document?: { documentElement?: { lang?: string } } }).document
  return (doc?.documentElement?.lang ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

const tone = {
  active: undefined,
  queued: { opacity: 0.8 },
  done: { opacity: 0.55 },
  warn: { color: 'var(--warning, #b7791f)' },
} as const

export function createPanel(React: ReactLike) {
  const h = React.createElement

  function useNow(live: boolean): number {
    const [now, setNow] = React.useState(Date.now())
    React.useEffect(() => {
      if (!live) return
      const timer = setInterval(() => setNow(Date.now()), 1000)
      return () => clearInterval(timer)
    }, [live])
    return now
  }

  const cell = { padding: '4px 8px', borderBottom: '1px solid var(--border, rgba(127,127,127,.2))', whiteSpace: 'nowrap', textAlign: 'left' }
  // Type follows the Host's conversation font size, like the rest of the conversation view.
  const section = { margin: '12px 0 4px', fontSize: F.small, fontWeight: 600, opacity: 0.75 }

  function render(view: PanelView, l: Lang): unknown {
    const t = COPY[l]
    if (view.empty) return h('div', { 'data-swarm-panel': 'empty', style: { padding: 16, opacity: 0.7 } }, t.empty)
    return h('div', { 'data-swarm-panel': 'status', style: { padding: 12, overflow: 'auto', fontSize: F.body } },
      h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' } },
        h('strong', null, t.tiers),
        ...view.tiers.map(x => h('span', { key: x.tier, 'data-tier': x.tier, style: x.full ? { color: 'var(--warning, #b7791f)' } : undefined }, `${x.tier} ${x.text}`)),
        h('span', { style: { opacity: 0.7 } }, view.summary.join(' · ')),
        h('span', { style: { marginLeft: 'auto', opacity: 0.5, fontSize: F.small } }, view.updated)),
      h('div', { style: section }, t.runs),
      view.runs.length === 0
        ? h('div', { style: { opacity: 0.6 } }, t.none)
        : h('table', { style: { borderCollapse: 'collapse', width: '100%' } },
          h('thead', null, h('tr', null, ...t.cols.map((c, i) => h('th', { key: i, style: cell }, c)))),
          h('tbody', null, ...view.runs.map(r => h('tr', { key: r.key, 'data-run': r.key, title: r.title, style: tone[r.tone] },
            h('td', { style: cell }, r.name, r.native ? h('span', { style: { marginLeft: 6, fontSize: F.tiny, opacity: 0.7 } }, t.native) : null),
            h('td', { style: cell }, r.profile),
            h('td', { style: { ...cell, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' } }, r.model),
            h('td', { style: cell }, r.effort),
            h('td', { style: cell }, r.tier),
            h('td', { style: cell }, r.state),
            h('td', { style: cell }, r.time))))),
      view.usage ? h('div', { style: section }, t.usage) : null,
      view.usage
        ? h('table', { 'data-swarm-usage': 'table', style: { borderCollapse: 'collapse', width: '100%', fontSize: F.small } },
          h('thead', null, h('tr', null, ...t.usageCols.map((c, i) => h('th', { key: i, style: cell }, c)))),
          h('tbody', null,
            ...view.usage.rows.map(r => h('tr', { key: r.key, 'data-usage-row': r.key, style: r.unknown ? tone.done : undefined },
              h('td', { style: cell }, r.name), h('td', { style: cell }, r.profile), h('td', { style: cell }, r.calls), h('td', { style: cell }, r.input),
              h('td', { style: cell }, r.cache), h('td', { style: cell }, r.output), h('td', { style: cell }, r.hit), h('td', { style: cell }, r.cost))),
            h('tr', { key: 'total', 'data-usage-row': 'total', style: { fontWeight: 600 } },
              h('td', { style: cell }, view.usage.total.name), h('td', { style: cell }, ''), h('td', { style: cell }, view.usage.total.calls), h('td', { style: cell }, view.usage.total.input),
              h('td', { style: cell }, view.usage.total.cache), h('td', { style: cell }, view.usage.total.output), h('td', { style: cell }, view.usage.total.hit), h('td', { style: cell }, view.usage.total.cost))))
        : null,
      view.usage?.note ? h('div', { style: { opacity: 0.7, fontSize: F.small } }, view.usage.note) : null,
      view.warnings.length > 0 ? h('div', { style: section }, t.warnings) : null,
      view.warnings.length > 0 ? h('ul', { style: { margin: 0, paddingLeft: 18 } }, ...view.warnings.map((w, i) => h('li', { key: i, style: { color: 'var(--warning, #b7791f)' } }, w))) : null,
      view.versions.length > 0 ? h('div', { style: section }, t.versions) : null,
      view.versions.length > 0 ? h('ul', { 'data-swarm-versions': 'list', style: { margin: 0, paddingLeft: 18 } }, ...view.versions.map((w, i) => h('li', { key: i, style: { color: 'var(--warning, #b7791f)' } }, w))) : null,
      view.ledger.length > 0 ? h('div', { style: section }, view.ledgerTitle) : null,
      view.ledger.length > 0 ? h('ul', { style: { margin: 0, paddingLeft: 18, fontFamily: 'var(--font-mono, monospace)', fontSize: F.code } }, ...view.ledger.map((x, i) => h('li', { key: i }, x))) : null)
  }

  function SwarmTab(props: TabProps): unknown {
    const status = props.useProjection(PROJECTION_KEY) as SwarmStatus | null | undefined
    const live = !!status?.runs?.some(r => r.state === 'running' || r.state === 'queued')
    const now = useNow(live)
    const l = lang()
    return render(panelView(status, now, l), l)
  }

  return { SwarmTab, render }
}

export function factory(require: Require) {
  const React = require('react') as ReactLike
  const { SwarmTab } = createPanel(React)

  function apply(ctx: ClientContext): void {
    let enabled = true
    let disposeTab: (() => void) | undefined
    const sync = () => {
      if (enabled && !disposeTab) {
        disposeTab = ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view', id: VIEW_ID, order: 46, label: () => COPY[lang()].tab,
        }, SwarmTab))
      } else if (!enabled && disposeTab) {
        disposeTab()
        disposeTab = undefined
      }
    }
    ctx.effect(() => { sync(); return () => { disposeTab?.(); disposeTab = undefined } }, 'dsh-swarm.tab')
    // Optional: hide the tab while the Host row says `panel.enabled: false`. Without the settings service
    // (or before the namespace is served) the tab stays, and simply shows nothing until records arrive.
    ctx.plugin?.({
      name: 'dsh-swarm-panel-toggle',
      inject: ['configForms'],
      apply(child) {
        child.effect(() => child.configForms.whileServed([NAMESPACE], () => {
          const scope = child.configForms.get(NAMESPACE)
          const read = () => { enabled = scope.getSnapshot().value?.panel?.enabled !== false; sync() }
          read()
          const off = scope.subscribe(read)
          return () => { off(); enabled = true; sync() }
        }), 'dsh-swarm.tab-toggle')
      },
    })
    // Settings page (Plugins row + Settings section). The UI primitives are required only here, so a Host
    // without them keeps the swarm tab and simply shows no page.
    ctx.plugin?.({
      name: 'dsh-swarm-settings',
      inject: ['slots', 'configForms'],
      apply(child) {
        let P: Primitives | undefined
        try { P = require('@deepseek-ai/dsh-client-ui-primitives/client') as Primitives } catch { return }
        if (!P?.SettingsForm || !P.Switch) return
        const profiles = mountSettings(child as never, React as never, P)
        // Optional: on a desktop Host the file list can reveal a path in the file manager. The service is
        // absent elsewhere, the nested plugin then never starts, and the list only offers to copy the path.
        child.plugin?.({
          name: 'dsh-swarm-open-path',
          inject: ['remote', 'remote.desktopFiles'],
          apply(desktop) {
            const files = desktop.remote?.desktopFiles
            if (!files) return
            desktop.effect(() => {
              profiles.setOpener(desktopOpener(files))
              return () => profiles.setOpener(undefined)
            }, 'dsh-swarm.open-path')
          },
        })
      },
    })
  }

  return { name: 'dsh-swarm-panel', inject: ['slots'], apply }
}
