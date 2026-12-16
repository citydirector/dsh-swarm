/**
 * Settings page: field table vs Config, the leaf-path form model, rendering,
 * slot registration; cache location under $DSH_HOME.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { HOST_CAPPED, SETTING_FIELDS, SETTING_GROUPS, VALUE_HINTS } from '../src/settings-fields.ts'
import { FIELD_HELP, OPTION_LABELS } from '../src/settings-help.ts'
import type { HelpNode } from '../src/settings-help.ts'
import { LeafForm, getPath } from '../client-src/settings-model.ts'
import type { PathOp, ScopeSnapshot } from '../client-src/settings-model.ts'
import { ROW_KEY, TREE_CLASS, createSettingsPage, mountSettings, optionLabel, valueHint } from '../client-src/settings.ts'
import { Ledger } from '../src/state.ts'

const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react') as { createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown }
const { renderToStaticMarkup } = nodeRequire('react-dom/server') as { renderToStaticMarkup(e: unknown): string }
const resolved = () => Config({} as never) as unknown as Record<string, unknown>

function fakeScope(user: Record<string, unknown>, opts: { accept?: boolean } = {}) {
  const listeners = new Set<() => void>()
  const calls: Array<{ ops: readonly PathOp[]; rev?: number }> = []
  let snap: ScopeSnapshot = { status: 'ready', value: Config(user as never), base: resolved(), user, writable: true, revision: 7 }
  const scope = {
    getSnapshot: () => snap,
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l) },
    mutate: async (ops: readonly PathOp[], rev?: number) => {
      calls.push({ ops, rev })
      if (opts.accept === false) return false
      snap = { ...snap, revision: (snap.revision ?? 0) + 1 }
      for (const l of listeners) l()
      return true
    },
  }
  /** An outside write (another window, the YAML file): new revision, listeners notified. */
  const external = (revision: number) => { snap = { ...snap, revision }; for (const l of listeners) l() }
  return { scope, calls, external }
}

describe('settings field table', () => {
  it('covers 24 switches and 21 choices, and every default equals Config\'s', () => {
    expect(SETTING_FIELDS.filter(f => f.kind === 'boolean')).toHaveLength(24)
    expect(SETTING_FIELDS.filter(f => f.kind === 'enum')).toHaveLength(21)
    const cfg = resolved()
    for (const f of SETTING_FIELDS) expect([f.path.join('.'), getPath(cfg, f.path)]).toEqual([f.path.join('.'), f.default])
    for (const f of SETTING_FIELDS.filter(x => x.kind === 'enum')) expect(f.options).toContain(f.default)
    expect(new Set(SETTING_FIELDS.map(f => f.path.join('.'))).size).toBe(SETTING_FIELDS.length)
    expect(SETTING_GROUPS.every(g => g.fields.every(f => f.zh[0] && f.zh[1] && f.en[0] && f.en[1]))).toBe(true)
  })
})

describe('leaf-path form model', () => {
  it('writes only the changed leaf, unsets on reset, skips no-op edits', async () => {
    const { scope, calls } = fakeScope({ prices: { litellm: { enabled: true, aliases: { a: ['x'] } } } })
    const form = new LeafForm(scope, SETTING_FIELDS)
    expect(form.view('prices.litellm.enabled')).toMatchObject({ value: true, overridden: true })
    expect(form.view('leaderboards.livebench.enabled')).toMatchObject({ value: false, overridden: false })
    form.edit('leaderboards.livebench.enabled', true)
    form.reset('prices.litellm.enabled')
    form.edit('panel.enabled', true) // already the effective value, not stored: nothing to write
    expect(form.plan()).toEqual([
      { op: 'set', path: ['leaderboards', 'livebench', 'enabled'], value: true },
      { op: 'unset', path: ['prices', 'litellm', 'enabled'] },
    ])
    expect(form.shell()).toMatchObject({ available: true, writable: true, dirty: true, invalid: false })
    await form.save()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.rev).toBe(7)
    expect(form.shell().dirty).toBe(false)
  })

  it('blocks a save on invalid number or JSON, accepts valid ones, keeps drafts when the Host refuses', async () => {
    const { scope, calls } = fakeScope({}, { accept: false })
    const form = new LeafForm(scope, SETTING_FIELDS)
    form.edit('tiers.cheap.maxConcurrent', '-1')
    expect(form.view('tiers.cheap.maxConcurrent').invalid).toBe(true)
    expect(form.shell().invalid).toBe(true)
    await form.save()
    expect(calls).toHaveLength(0)
    form.edit('tiers.cheap.maxConcurrent', '8')
    form.edit('prices.litellm.aliases', '{"group-x": ["deepseek/deepseek-flash"]}')
    form.edit('leaderboards.livebench.aliases', '{"x": "not-an-array"}')
    expect(form.view('leaderboards.livebench.aliases').invalid).toBe(true)
    form.reset('leaderboards.livebench.aliases')
    expect(form.plan()).toEqual([
      { op: 'set', path: ['tiers', 'cheap', 'maxConcurrent'], value: 8 },
      { op: 'set', path: ['prices', 'litellm', 'aliases'], value: { 'group-x': ['deepseek/deepseek-flash'] } },
    ])
    await form.save()
    expect(calls).toHaveLength(1)
    expect(form.shell()).toMatchObject({ failed: true, dirty: true })
    form.discard()
    expect(form.shell()).toMatchObject({ failed: false, dirty: false })
  })

  it('fences the save with the revision seen when editing began, and re-reads it after a refusal', async () => {
    const accepted = fakeScope({})
    const form = new LeafForm(accepted.scope, SETTING_FIELDS)
    form.edit('panel.enabled', false)
    accepted.external(8) // someone else wrote meanwhile
    form.edit('queue.enabled', false)
    await form.save()
    expect(accepted.calls[0]!.rev).toBe(7)

    const refused = fakeScope({}, { accept: false })
    const f2 = new LeafForm(refused.scope, SETTING_FIELDS)
    f2.edit('panel.enabled', false)
    refused.external(9)
    await f2.save()
    expect(refused.calls[0]!.rev).toBe(7)
    await f2.save() // retry after the conflict: checked against the fresh revision, not the stale one
    expect(refused.calls[1]!.rev).toBe(9)
    expect(f2.shell()).toMatchObject({ failed: true, dirty: true })
  })

  it('is unavailable until served and read only without mutate', () => {
    const form = new LeafForm({ getSnapshot: () => ({ status: 'loading' }), subscribe: () => () => {} }, SETTING_FIELDS)
    expect(form.shell()).toMatchObject({ available: false, writable: false })
  })
})

describe('settings page', () => {
  const h = React.createElement
  const P = {
    SettingsForm: (p: { state: { available: boolean }; children: unknown }) => h('form', { 'data-available': String(p.state.available) }, p.children as never),
    SettingsValueField: (p: { label: string; text: string; overridden: boolean }) => h('input', { 'data-label': p.label, defaultValue: p.text, 'data-overridden': String(p.overridden) }),
    // Like the Host's: a button with only an aria-label, no text of its own.
    Switch: (p: { label: string; checked: boolean; describedBy?: string }) => h('button', { role: 'switch', 'aria-label': p.label, 'aria-checked': String(p.checked), 'aria-describedby': p.describedBy }),
  }

  it('renders every group and control with labels, choices and the changed badge', () => {
    const { scope } = fakeScope({ prices: { litellm: { enabled: true } } })
    const form = new LeafForm(scope, SETTING_FIELDS)
    const { SwarmSettingsPage } = createSettingsPage(React as never, P)
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang: 'zh-CN' } }
    let html = ''
    let summary = ''
    try {
      html = renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => form }))
      summary = renderToStaticMarkup(h(SwarmSettingsPage as never, { view: 'summary', getSwarmSettings: () => form }))
    } finally { g.document = saved }
    expect(html).toContain('data-available="true"')
    expect(html.match(/data-settings-group=/g)).toHaveLength(SETTING_GROUPS.length)
    expect(html.match(/data-setting=/g)).toHaveLength(SETTING_FIELDS.length)
    expect(html).toContain('在线价格（LiteLLM 价格表）')
    // The switch's name is visible text, not only its aria-label, and its hint is linked.
    expect(html).toMatch(/aria-label="在线价格（LiteLLM 价格表）"[^>]*aria-describedby="dsh-swarm-setting-prices-litellm-enabled-hint"[^>]*><\/button><span[^>]*>在线价格（LiteLLM 价格表）<\/span>/)
    expect(html).toContain('id="dsh-swarm-setting-prices-litellm-enabled-hint"')
    expect(html).toContain('<option value="queue-then-downgrade"')
    expect(html).toMatch(/data-setting="prices\.litellm\.enabled"[\s\S]*?已改/)
    expect(summary).toContain('委派策略')
  })

  it('every control has collapsed details, choices show readable names, and no field paints on a transparent background', () => {
    const { scope } = fakeScope({})
    const form = new LeafForm(scope, SETTING_FIELDS)
    const { SwarmSettingsPage } = createSettingsPage(React as never, P)
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang: 'zh-CN' } }
    let html = ''
    try { html = renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => form })) } finally { g.document = saved }
    expect(html.match(/data-setting-help=/g)).toHaveLength(SETTING_FIELDS.length)
    // The open attribute, not the letters: a field key such as leaderboards.opencompass contains "open".
    expect(html).not.toMatch(/<details[^>]*\sopen(?=[\s=>])/)
    expect('<details data-key="x" open>').toMatch(/<details[^>]*\sopen(?=[\s=>])/)
    expect(html).toContain('<summary')
    expect(html).toContain('说明与建议')
    const guard = SETTING_FIELDS.find(f => f.path.join('.') === 'nativeSubagent')!
    const shown = optionLabel(guard, 'warn', 'zh')
    expect(shown).not.toBe('warn')
    expect(shown).toMatch(/（warn）$/)
    expect(html).toContain(`>${shown}</option>`)
    expect(html).not.toContain('background:transparent')
    expect(html).toMatch(/<select[^>]*style="[^"]*background:var\(--dsw-alias-bg-layer-3/)
    expect(html).toMatch(/<option[^>]*style="[^"]*background:var\(--dsw-alias-bg-layer-3/)
  })

  it('draws the details as a tree, and every size follows the conversation font size', () => {
    const { scope } = fakeScope({})
    const form = new LeafForm(scope, SETTING_FIELDS)
    const { SwarmSettingsPage } = createSettingsPage(React as never, P)
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang: 'zh-CN' } }
    let html = ''
    try { html = renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => form })) } finally { g.document = saved }
    // One scoped stylesheet carries the tree rules (connectors are pseudo-elements).
    expect(html.match(/<style>/g)).toHaveLength(1)
    expect(html).toContain(`.${TREE_CLASS} li::before`)
    // A branch heading is followed by its own nested list.
    expect(html).toMatch(new RegExp(`data-setting-help="nativeSubagent"[\\s\\S]*?<ul class="${TREE_CLASS}"><li><span data-branch="">作用</span><ul class="${TREE_CLASS}"><li>`))
    // No fixed pixel sizes are left in the page's own text; they all derive from the Host variables.
    expect(html).not.toMatch(/font-size:\d+px/)
    expect(html).toContain('font-size:var(--dsh-content-font-size, 14px)')
    expect(html).toContain('font-size:var(--dsh-content-font-size-secondary, 13px)')
  })

  it('number fields are plain inputs that stage edits, flag bad input and link their hint', () => {
    const { scope } = fakeScope({})
    const form = new LeafForm(scope, SETTING_FIELDS)
    const { SwarmSettingsPage } = createSettingsPage(React as never, P)
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang: 'zh-CN' } }
    const render = () => renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => form }))
    try {
      const id = 'dsh-swarm-setting-tiers-cheap-maxConcurrent'
      const tag = (html: string) => html.match(new RegExp(`<input id="${id}"[^>]*>`))?.[0] ?? ''
      const first = tag(render())
      for (const a of ['type="text"', 'inputMode="numeric"', 'value="6"', `aria-describedby="${id}-hint"`]) expect(first).toContain(a)
      form.edit('tiers.cheap.maxConcurrent', 'x')
      const bad = render()
      expect(tag(bad)).toContain('aria-invalid="true"')
      expect(bad).toContain('请填非负整数')
      form.edit('tiers.cheap.maxConcurrent', '3')
      expect(render()).toMatch(/data-setting="tiers\.cheap\.maxConcurrent"[\s\S]*?已改/)
    } finally { g.document = saved }
  })

  it('registers the Plugins row page and a Settings section while the namespace is served', () => {
    const entries: Array<{ options: Record<string, unknown>; disposed: boolean }> = []
    const effects: Array<() => void> = []
    let withdraw = () => {}
    const { scope } = fakeScope({})
    const ctx = {
      slots: {
        inject: (_n: string, register: () => () => void) => register(),
        register: (options: Record<string, unknown>) => { const e = { options, disposed: false }; entries.push(e); return () => { e.disposed = true } },
      },
      configForms: { whileServed: (ns: readonly string[], register: () => () => void) => { expect(ns).toEqual(['dsh-swarm']); withdraw = register(); return () => withdraw() }, get: () => scope },
      effect: (fn: () => () => void) => { effects.push(fn()) },
    }
    mountSettings(ctx as never, React as never, P)
    expect(entries.map(e => e.options.name).sort()).toEqual(['plugins.row.config', 'settings.section'])
    expect(entries.find(e => e.options.name === 'plugins.row.config')!.options.key).toBe(ROW_KEY)
    const section = entries.find(e => e.options.name === 'settings.section')!
    expect(section.options.id).toBe('dsh-swarm')
    expect(typeof (section.options.inject as () => { getSwarmSettings: unknown })().getSwarmSettings).toBe('function')
    withdraw()
    expect(entries.every(e => e.disposed)).toBe(true)
    for (const off of effects) off()
  })
})

describe('cache location', () => {
  it('defaults under $DSH_HOME/.dsh-swarm and expands it, falling back to ~/.dsh', () => {
    const cfg = resolved() as { prices: { litellm: { cacheFile: string } }; leaderboards: { livebench: { cacheFile: string } } }
    expect(cfg.prices.litellm.cacheFile).toBe('$DSH_HOME/.dsh-swarm/cache/litellm-prices.json')
    expect(cfg.leaderboards.livebench.cacheFile).toBe('$DSH_HOME/.dsh-swarm/cache/livebench.json')
    const saved = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = join('D:', 'dsh', 'data')
      expect(Ledger.expand('$DSH_HOME/.dsh-swarm/cache/x.json')).toBe(join('D:', 'dsh', 'data') + '/.dsh-swarm/cache/x.json')
      expect(Ledger.expand('${DSH_HOME}/a')).toBe(join('D:', 'dsh', 'data') + '/a')
      expect(Ledger.expand('$DSH_HOMEX/a')).toBe('$DSH_HOMEX/a')
      delete process.env.DSH_HOME
      expect(Ledger.expand('$DSH_HOME/a')).toBe(join(homedir(), '.dsh') + '/a')
    } finally {
      if (saved === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = saved
    }
  })
})

describe('value-dependent hints', () => {
  const field = (k: string) => SETTING_FIELDS.find(f => f.path.join('.') === k)!
  it('every field has a details tree ending in advice in both languages, and every choice a name', () => {
    const keys = SETTING_FIELDS.map(f => f.path.join('.')).sort()
    expect(Object.keys(FIELD_HELP).sort()).toEqual(keys)
    const leaves = (nodes: readonly HelpNode[]): string[] => nodes.flatMap(n => typeof n === 'string' ? [n] : leaves(n[1]))
    for (const k of keys) for (const l of ['zh', 'en'] as const) {
      const tree = FIELD_HELP[k]![l]
      const last = tree[tree.length - 1]
      const advice = Array.isArray(last) && last[0] === (l === 'zh' ? '建议' : 'Advice') ? last[1] : []
      expect([k, l, leaves(tree).every(s => s.trim().length > 0), advice.length > 0]).toEqual([k, l, true, true])
    }
    const enums = SETTING_FIELDS.filter(f => f.kind === 'enum')
    expect(Object.keys(OPTION_LABELS).sort()).toEqual(enums.map(f => f.path.join('.')).sort())
    for (const f of enums) {
      const labels = OPTION_LABELS[f.path.join('.')]!
      expect(Object.keys(labels).sort()).toEqual([...f.options!].sort())
      for (const o of f.options!) expect([f.path.join('.'), o, Boolean(labels[o]?.[0]), Boolean(labels[o]?.[1])]).toEqual([f.path.join('.'), o, true, true])
    }
  })

  it('every switch state and every choice has its own explanation, and they differ', () => {
    for (const f of SETTING_FIELDS.filter(x => x.kind === 'boolean' || x.kind === 'enum')) {
      const values = f.kind === 'boolean' ? ['true', 'false'] : f.options!
      const texts = values.map(v => VALUE_HINTS[f.path.join('.')]?.[v]?.[0])
      expect([f.path.join('.'), texts.every(Boolean)]).toEqual([f.path.join('.'), true])
      expect(new Set(texts).size).toBe(values.length)
    }
    expect(valueHint(field('nativeSubagent'), 'guard', undefined, 'zh')).toContain('拦截')
    expect(valueHint(field('nativeSubagent'), 'allow', undefined, 'zh')).toContain('不检查')
    expect(valueHint(field('nativeSubagent'), 'takeover', undefined, 'zh')).toContain('一律拒绝')
    expect(optionLabel(field('nativeSubagent'), 'guard', 'zh')).toContain('违规时')
  })

  it('limits name DSH\'s subagent capacity and the effective number', () => {
    expect(HOST_CAPPED).toHaveLength(4)
    const cheap = field('tiers.cheap.maxConcurrent')
    expect(valueHint(cheap, 6, 8, 'zh')).toContain('实际同时最多 6 个')
    expect(valueHint(cheap, 12, 8, 'zh')).toMatch(/实际同时最多 8 个[\s\S]*12 超出部分不起作用/)
    expect(valueHint(field('effort.highConcurrency'), 0, 8, 'zh')).toMatch(/不限[\s\S]*实际同时最多 8 个/)
    expect(valueHint(cheap, 6, undefined, 'zh')).toBe(cheap.zh[1])
    expect(valueHint(field('prices.notice.leadMinutes'), 20, undefined, 'zh')).toContain('20 分钟')
    expect(valueHint(field('prices.notice.leadMinutes'), 0, undefined, 'zh')).toContain('不提醒')
  })

  it('the rendered hint follows a staged change', () => {
    const h = React.createElement
    const P = { SettingsForm: (p: { children: unknown }) => h('form', null, p.children as never), SettingsValueField: (p: { hint: string }) => h('i', null, p.hint), Switch: () => h('button') }
    const { scope } = fakeScope({})
    const form = new LeafForm(scope, SETTING_FIELDS)
    const { SwarmSettingsPage } = createSettingsPage(React as never, P)
    const host = { subscribe: () => () => {}, get: () => 8 }
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang: 'zh-CN' } }
    try {
      const render = () => renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => form, getHostCap: () => host }))
      expect(render()).toContain('违反档案规则的原生调用照常执行')
      form.edit('nativeSubagent', 'guard')
      form.edit('tiers.strong.maxConcurrent', '9')
      const after = render()
      expect(after).toContain('违反档案规则的原生调用被拦截')
      expect(after).not.toContain('违反档案规则的原生调用照常执行')
      expect(after).toContain('9 超出部分不起作用')
    } finally { g.document = saved }
  })
})
