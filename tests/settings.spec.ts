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
import { FACT_LABELS, GROUP_BLOCKS, GROUP_NOTES } from '../src/settings-layout.ts'
import { ARC_MAPPING } from '../src/leaderboard/arc-prize.ts'
import { EPOCH_MAPPING } from '../src/leaderboard/epoch.ts'
import { LM_MAPPING } from '../src/leaderboard/lechmazur.ts'
import { OC_MAPPING } from '../src/leaderboard/opencompass.ts'
import { TB_MAPPING } from '../src/leaderboard/terminal-bench.ts'
import { FIELD_HELP, OPTION_LABELS } from '../src/settings-help.ts'
import type { HelpNode } from '../src/settings-help.ts'
import { LeafForm, getPath } from '../client-src/settings-model.ts'
import type { PathOp, ScopeSnapshot } from '../client-src/settings-model.ts'
import { HEADING_LEVELS, ROW_KEY, RULE, TREE_CLASS, createKit, createSettingsPage, mountSettings, optionLabel, valueHint, reserveGutter } from '../client-src/settings.ts'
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
  it('covers 25 switches and 18 choices, and every default equals Config\'s', () => {
    expect(SETTING_FIELDS.filter(f => f.kind === 'boolean')).toHaveLength(25)
    expect(SETTING_FIELDS.filter(f => f.kind === 'enum')).toHaveLength(18)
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
    expect(form.view('leaderboards.epoch.enabled')).toMatchObject({ value: false, overridden: false })
    form.edit('leaderboards.epoch.enabled', true)
    form.reset('prices.litellm.enabled')
    form.edit('panel.enabled', true) // already the effective value, not stored: nothing to write
    expect(form.plan()).toEqual([
      { op: 'set', path: ['leaderboards', 'epoch', 'enabled'], value: true },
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
    form.edit('prices.litellm.aliases', '{"x": "not-an-array"}')
    expect(form.view('prices.litellm.aliases').invalid).toBe(true)
    form.edit('prices.litellm.aliases', '{"group-x": ["deepseek/deepseek-flash"]}')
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
    expect(html).toMatch(/aria-label="在线价格（LiteLLM 价格表）"[^>]*aria-describedby="[^"]*dsh-swarm-setting-prices-litellm-enabled-hint"[^>]*><\/button><span[^>]*>在线价格（LiteLLM 价格表）<\/span>/)
    expect(html).toMatch(/id="[^"]*dsh-swarm-setting-prices-litellm-enabled-hint"/)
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
    // Every field's own details start closed: the button says so and the body after it is hidden.
    expect(html.match(/data-setting-help=/g)).toHaveLength(SETTING_FIELDS.length)
    expect(html.match(/data-setting-help="[^"]*"><button[^>]*aria-expanded="false"[^>]*><span[^>]*>[^<]*<\/span>[^<]*<\/button><div id="[^"]*" style="display:none">/g)).toHaveLength(SETTING_FIELDS.length)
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
    // No fixed pixel sizes are left in the page's own text; they all derive from the Host variables. The one
    // exception is the save drawn like the Host's, which keeps the Host's fixed size.
    expect(html.replace(/\.dsh-swarm-save\{[^}]*\}/g, '')).not.toMatch(/font-size:\d+px/)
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
      const tag = (html: string) => html.match(/<input id="[^"]*dsh-swarm-setting-tiers-cheap-maxConcurrent"[^>]*>/)?.[0] ?? ''
      const first = tag(render())
      const id = first.match(/id="([^"]+)"/)![1]!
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
    const cfg = resolved() as { prices: { litellm: { cacheFile: string } }; leaderboards: { epoch: { cacheFile: string } } }
    expect(cfg.prices.litellm.cacheFile).toBe('$DSH_HOME/.dsh-swarm/cache/litellm-prices.json')
    expect(cfg.leaderboards.epoch.cacheFile).toBe('$DSH_HOME/.dsh-swarm/cache/epoch.json')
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

// ── layout: heading levels, folds, rules, explanations ──────────────────────

describe('settings page layout', () => {
  const h = React.createElement
  const P = {
    SettingsForm: (p: { state: { available: boolean }; children: unknown }) => h('form', null, p.children as never),
    Switch: (p: { label: string; checked: boolean }) => h('button', { role: 'switch', 'aria-label': p.label, 'aria-checked': String(p.checked) }),
  }
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
  function page(user: Record<string, unknown> = {}, lang = 'zh-CN'): string {
    const { scope } = fakeScope(user)
    const form = new LeafForm(scope, SETTING_FIELDS)
    const { SwarmSettingsPage } = createSettingsPage(React as never, P)
    const g = globalThis as { document?: unknown }
    const saved = g.document
    g.document = { documentElement: { lang } }
    try { return renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => form })) } finally { g.document = saved }
  }
  /** The start tag of the fold that carries `attr`, and its button up to the closing tag. */
  const summaryOf = (html: string, attr: string): string => { const at = html.indexOf(attr); return at < 0 ? '' : html.slice(at, html.indexOf('</button>', at)) }
  const blocks = Object.entries(GROUP_BLOCKS).flatMap(([group, list]) => list.map(b => ({ group, ...b })))

  it('draws the switches as one first-level fold with a second-level fold per group and a third-level heading per block', () => {
    const html = page()
    expect(html.match(/<h4[ >]/g)).toHaveLength(1)
    expect(html.match(/<h5[ >]/g)).toHaveLength(SETTING_GROUPS.length)
    expect(html.match(/<h6[ >]/g)).toHaveLength(blocks.length)
    expect(html.match(/data-settings-block=/g)).toHaveLength(blocks.length)
    // The price group is split from the score group, and each score source has its own third-level heading.
    expect(SETTING_GROUPS.map(g => g.id)).toEqual(['general', 'guard', 'routing', 'effort', 'prices', 'scores', 'more'])
    for (const title of ['价格来源', '能力分来源', 'LiteLLM', 'Epoch AI', 'Terminal-Bench', 'ARC Prize', 'lechmazur 写作', 'OpenCompass 司南', '上游版本监测', '档位并发上限']) {
      expect([title, html.includes(`>${title}</h`) || html.includes(`>${title}</button></h`)]).toEqual([title, true])
    }
    expect(blocks.filter(b => b.group === 'scores').map(b => b.zh)).toEqual(['Epoch AI', 'Terminal-Bench', 'ARC Prize', 'lechmazur 写作', 'OpenCompass 司南', '上游版本监测'])
    expect(blocks.find(b => b.id === 'tiers')!.keys).toEqual(['tiers.cheap.maxConcurrent', 'tiers.standard.maxConcurrent', 'tiers.strong.maxConcurrent'])
    expect(html).not.toContain('价格与榜单')
  })

  it('keeps every field in exactly one place: in its own group, and in at most one block', () => {
    const keys = new Set(SETTING_FIELDS.map(f => f.path.join('.')))
    const seen = new Set<string>()
    for (const b of blocks) {
      const group = SETTING_GROUPS.find(g => g.id === b.group)!
      const own = new Set(group.fields.map(f => f.path.join('.')))
      for (const k of b.keys) {
        expect([b.group, b.id, k, keys.has(k), own.has(k), seen.has(k)]).toEqual([b.group, b.id, k, true, true, false])
        seen.add(k)
      }
    }
    expect(Object.keys(GROUP_BLOCKS).every(id => SETTING_GROUPS.some(g => g.id === id))).toBe(true)
    // The page draws each field once, wherever it sits.
    expect(page().match(/data-setting=/g)).toHaveLength(SETTING_FIELDS.length)
  })

  it('the five heading levels get smaller and paler, and levels 4 and 5 are role=heading with aria-level 7 and 8', () => {
    expect(HEADING_LEVELS.map(x => x.level)).toEqual([1, 2, 3, 4, 5])
    expect(HEADING_LEVELS.map(x => x.tag)).toEqual(['h4', 'h5', 'h6', 'div', 'div'])
    expect(HEADING_LEVELS.slice(3).map(x => x.ariaLevel)).toEqual([7, 8])
    expect(new Set(HEADING_LEVELS.map(x => x.size)).size).toBe(5)
    const weights = HEADING_LEVELS.map(x => x.weight)
    expect(weights).toEqual([...weights].sort((a, b) => b - a))
    // 1.3 and 1.15 times the content size, then the content size, the secondary size and one below it.
    expect(HEADING_LEVELS[0].size).toContain('* 1.3')
    expect(HEADING_LEVELS[1].size).toContain('* 1.15')
    expect(HEADING_LEVELS[2].size).toBe('var(--dsh-content-font-size, 14px)')
    expect(HEADING_LEVELS[3].size).toBe('var(--dsh-content-font-size-secondary, 13px)')
    expect(HEADING_LEVELS[4].size).toBe('calc(var(--dsh-content-font-size-secondary, 13px) - 1px)')
    expect(new Set(HEADING_LEVELS.map(x => x.color)).size).toBeGreaterThanOrEqual(3)
    expect(HEADING_LEVELS[4].color).toContain('label-tertiary')
  })

  it('folds the first two levels, and every fold starts closed', () => {
    const html = page()
    // Each fold is a heading around its button; type=button, because the second level sits inside the Host form.
    const folds = html.match(/<div[^>]*data-fold="\d"[^>]*><h[45][^>]*><button type="button"[^>]*>/g) ?? []
    expect(folds.filter(tag => tag.includes('data-fold="1"'))).toHaveLength(1)
    expect(folds.filter(tag => tag.includes('data-fold="2"'))).toHaveLength(SETTING_GROUPS.length)
    expect(folds.filter(tag => !tag.includes('aria-expanded="false"'))).toEqual([])
    expect(html.match(/<\/button><\/h[45]><div id="[^"]*" style="display:none">/g)).toHaveLength(folds.length)
    // Closing a <details> that holds a scroller can leave the page's scroll range stale in Chromium.
    expect(html).not.toContain('<details')
  })

  it('a click on a fold shows its body and the next one hides it, without unmounting it', () => {
    type El = { type: unknown; props: Record<string, any>; children: any[] }
    let open: unknown
    const fake = {
      createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): El => ({ type, props: props ?? {}, children }),
      useState: (initial: unknown) => { open ??= initial; return [open, (update: (was: unknown) => unknown) => { open = update(open) }] },
      useId: () => 'body',
    }
    const fold = createKit(fake as never).fold({ key: 'k', level: 1, title: 'Title', children: ['content'] }) as El
    const draw = () => {
      const [head, body] = (fold.type as (p: unknown) => El)({ ...fold.props, children: fold.children }).children as [El, El]
      return { button: head.children[0] as El, body }
    }
    const state = () => { const { button, body } = draw(); return [button.props['aria-expanded'], button.props['aria-controls'] === body.props.id, body.props.style?.display, body.children.flat()] }
    expect(state()).toEqual([false, true, 'none', ['content']])
    draw().button.props.onClick()
    expect(state()).toEqual([true, true, undefined, ['content']])
    draw().button.props.onClick()
    expect(state()).toEqual([false, true, 'none', ['content']])
  })

  it('shows how many values were changed on the summary of each fold, and nothing when none were', () => {
    const html = page({ prices: { litellm: { enabled: true } }, leaderboards: { epoch: { enabled: true } }, panel: { enabled: false } })
    expect(summaryOf(html, 'data-swarm-fold="switches"')).toContain('已改 3 项')
    for (const id of ['prices', 'scores', 'more']) expect([id, summaryOf(html, `data-settings-group="${id}"`).includes('已改 1 项')]).toEqual([id, true])
    for (const id of ['general', 'guard', 'routing', 'effort']) expect([id, summaryOf(html, `data-settings-group="${id}"`).includes('已改')]).toEqual([id, false])
    expect(page()).not.toContain('data-fold-count')
    expect(summaryOf(page({ panel: { enabled: false } }, 'en'), 'data-swarm-fold="switches"')).toContain('1 changed')
  })

  it('every group states its purpose and every score source its facts, in both languages', () => {
    expect(Object.keys(GROUP_NOTES).sort()).toEqual(SETTING_GROUPS.map(g => g.id).sort())
    for (const [id, notes] of Object.entries(GROUP_NOTES)) for (const [zh, en] of notes) expect([id, zh.trim().length > 0, en.trim().length > 0]).toEqual([id, true, true])
    const zh = page()
    const en = page({}, 'en')
    for (const g of SETTING_GROUPS) {
      expect([g.id, zh.includes(`data-group-note="${g.id}"`), en.includes(`data-group-note="${g.id}"`)]).toEqual([g.id, true, true])
      expect(zh).toContain(esc(GROUP_NOTES[g.id]![0]![0]))
      expect(en).toContain(esc(GROUP_NOTES[g.id]![0]![1]))
    }
    const sources = blocks.filter(b => b.facts)
    expect(sources.map(b => b.id)).toEqual(['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass', 'versions'])
    for (const b of sources) {
      expect([b.id, zh.includes(`data-source-facts="${b.id}"`), en.includes(`data-source-facts="${b.id}"`)]).toEqual([b.id, true, true])
      for (const k of Object.keys(FACT_LABELS) as Array<keyof typeof FACT_LABELS>) {
        const [zhText, enText] = b.facts![k]
        expect([b.id, k, zhText.trim().length > 0, enText.trim().length > 0]).toEqual([b.id, k, true, true])
        expect(zh).toContain(esc(zhText))
        expect(en).toContain(esc(enText))
      }
    }
    for (const label of Object.values(FACT_LABELS)) { expect(zh).toContain(`>${label[0]}</dt>`); expect(en).toContain(`>${label[1]}</dt>`) }
  })

  it('the facts of a source agree with the keys it maps and the license in its code', () => {
    const mapped = (m: Record<string, Record<string, number>>): string[] => [...new Set(Object.values(m).flatMap(x => Object.keys(x)))]
    const facts = (id: string) => blocks.find(b => b.id === id)!.facts!
    const cases: Array<[string, string[], string, string]> = [
      ['epoch', mapped(EPOCH_MAPPING), 'CC BY 4.0', 'CC BY 4.0'],
      ['terminalbench', mapped(TB_MAPPING), 'Apache-2.0', 'Apache-2.0'],
      ['arcprize', mapped(ARC_MAPPING), '没有写明', 'No license is stated'],
      ['lechmazur', mapped(LM_MAPPING), '没有声明', 'states no license'],
      ['opencompass', mapped(OC_MAPPING), '未确认', 'unconfirmed'],
    ]
    for (const [id, keys, zhLicense, enLicense] of cases) {
      for (const key of keys) expect([id, key, facts(id).keys[0].includes(key), facts(id).keys[1].includes(key)]).toEqual([id, key, true, true])
      expect([id, facts(id).license[0].includes(zhLicense), facts(id).license[1].includes(enLicense)]).toEqual([id, true, true])
    }
    // A key Epoch cannot supply is named as such, not listed as written.
    expect(facts('epoch').keys[1]).toMatch(/have no benchmark; Epoch does not write them/)
    expect(facts('versions').keys[0]).toContain('不写任何能力键')
  })

  it('explains the score priority, the cache, and what /swarm-scores refresh reaches', () => {
    const [what, priority, refresh] = GROUP_NOTES.scores!
    expect(what![0]).toContain('0–5')
    expect(what![0]).toContain('百分位')
    expect(priority![0]).toContain('手写')
    expect(priority![0]).toContain('Epoch、Terminal-Bench、ARC Prize、lechmazur、OpenCompass')
    expect(priority![1]).toContain('Epoch, Terminal-Bench, ARC Prize, lechmazur, OpenCompass')
    for (const text of refresh!) expect(text).toContain('/swarm-scores refresh')
    expect(refresh![0]).toMatch(/已启用的价格表、能力榜单和版本监测[\s\S]*关闭的来源不拉/)
    expect(refresh![1]).toMatch(/every enabled price table, score board and version watch[\s\S]*not fetched/)
    const litellm = GROUP_BLOCKS.prices!.find(b => b.id === 'litellm')!.note!.flat().join(' ')
    for (const word of ['价格表', '档位', '相对成本', '手写', 'MIT']) expect([word, litellm.includes(word)]).toEqual([word, true])
  })

  it('separates the levels with rules that differ by weight and style and are opaque in both colour schemes', () => {
    expect(RULE.l1).toMatch(/^2px solid /)
    expect(RULE.l2).toMatch(/^1px solid /)
    expect(RULE.l3).toMatch(/^1px dashed /)
    expect(RULE.l4).toMatch(/^1px solid /)
    const share = (rule: string): number => Number(rule.match(/srgb, var\(--dsw-alias-label-primary, CanvasText\) (\d+)%, var\(--dsw-alias-bg-layer-1, Canvas\)\)$/)![1])
    const shares = [RULE.l1, RULE.l2, RULE.l3, RULE.l4].map(share)
    expect(shares).toEqual([...shares].sort((a, b) => b - a))
    expect(new Set(shares).size).toBe(4)
    for (const rule of Object.values(RULE)) expect(rule).not.toMatch(/transparent|rgba|hsla|\/ ?0?\.\d/)
    const html = page()
    expect(html).toContain(`border-top:${RULE.l1}`)
    expect(html).toContain(`border-top:${RULE.l2}`)
    expect(html).toContain(`border-top:${RULE.l3}`)
    expect(html).toContain(`border-bottom:${RULE.l4}`)
    // No border on the page, divider or box, is painted from a translucent colour.
    const borders = [...html.matchAll(/border[a-z-]*:([^;"]*)/g)].map(m => m[1]!)
    expect(borders.length).toBeGreaterThan(10)
    expect(borders.filter(b => /transparent/.test(b))).toEqual([])
  })

  it('every size on the page follows the conversation font size', () => {
    // The save drawn like the Host's keeps the Host's fixed size (checked in the profile page tests).
    const html = page().replace(/\.dsh-swarm-save\{[^}]*\}/g, '')
    const sizes = [...html.matchAll(/font-size:([^;"]*)/g)].map(m => m[1]!)
    expect(sizes.length).toBeGreaterThan(20)
    expect(sizes.filter(s => !/^(var\(--dsh-(content-font-size|code-font-size)|calc\(var\(--dsh-content-font-size)/.test(s))).toEqual([])
    // Five sizes: the two larger heading levels, body (also level 3), secondary (level 4) and tiny (level 5).
    expect(new Set(sizes).size).toBeGreaterThanOrEqual(5)
  })

  it('spaces a folded first-level title evenly between its rule and the next one', () => {
    const html = page()
    const level1 = html.match(/<div[^>]*data-fold="1"[^>]*>/g) ?? []
    expect(level1.length).toBeGreaterThan(0)
    for (const tag of level1) expect(tag).toMatch(/style="[^"]*margin:0;padding:.7em 0"/)
  })
})

describe('page width and spacing', () => {
  type Node = { parentElement: Node | null; style: { scrollbarGutter?: string }; overflowY: string }
  const chain = (...overflow: string[]): Node[] => {
    const nodes: Node[] = []
    for (const o of overflow) nodes.push({ parentElement: nodes.at(-1) ?? null, style: {}, overflowY: o })
    return nodes
  }
  function withComputed<T>(run: () => T): T {
    const g = globalThis as { getComputedStyle?: unknown }
    const saved = g.getComputedStyle
    g.getComputedStyle = (e: Node) => ({ overflowY: e.overflowY })
    try { return run() } finally { g.getComputedStyle = saved }
  }

  it('keeps the scrollbar room in the nearest scrolling ancestor only, and gives back its own value', () => {
    // outer scrolls too, but the nearest one wins.
    const [outer, scroller, wrapper, page] = chain('auto', 'scroll', 'visible', 'visible')
    scroller!.style.scrollbarGutter = 'auto'
    const undo = withComputed(() => reserveGutter(page!))
    expect([scroller!.style.scrollbarGutter, outer!.style.scrollbarGutter, wrapper!.style.scrollbarGutter]).toEqual(['stable', undefined, undefined])
    undo!()
    expect(scroller!.style.scrollbarGutter).toBe('auto')
  })

  it('does nothing without a scrolling ancestor, an element or a style reader', () => {
    const [top, page] = chain('visible', 'hidden')
    expect(withComputed(() => reserveGutter(page!))).toBeUndefined()
    expect(top!.style.scrollbarGutter).toBeUndefined()
    expect(withComputed(() => reserveGutter(null))).toBeUndefined()
    const [scroller, inner] = chain('auto', 'visible')
    expect(reserveGutter(inner!)).toBeUndefined()
    expect(scroller!.style.scrollbarGutter).toBeUndefined()
  })

})
