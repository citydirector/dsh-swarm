/**
 * The dsh-swarm settings page: every switch and choice of the plugin row's
 * config, grouped, with the label and a one-line explanation in the page
 * language. The Host does not build forms from a plugin's Config, so the page
 * registers itself like other plugins do: under the Plugins page's
 * `plugins.row.config` slot (key `<package>#<row id>`) and as a
 * `settings.section`, both while the Host serves the row's settings namespace.
 *
 * Controls come from @deepseek-ai/dsh-client-ui-primitives (declared in
 * package.json `dsh.client.inject`), required only when the page mounts, so
 * the swarm tab keeps working without it. Edits are staged by LeafForm and
 * saved with one revision-fenced write of the changed leaves only.
 *
 * Below the switches the page shows the model profiles as cards, the plugin's
 * own log and the files the plugin uses (profiles.ts). Their data comes from the plugin's Host route
 * and their edits are staged by ProfileForm, with a save of their own.
 */
import { HOST_CAPPED, SETTING_FIELDS, SETTING_GROUPS, VALUE_HINTS } from '../src/settings-fields.ts'
import type { SettingField, SettingGroup } from '../src/settings-fields.ts'
import { FIELD_HELP, OPTION_LABELS } from '../src/settings-help.ts'
import { FACT_LABELS, GROUP_BLOCKS, GROUP_NOTES } from '../src/settings-layout.ts'
import type { SettingBlock } from '../src/settings-layout.ts'
import type { SourceFacts } from '../src/board-settings.ts'
import type { HelpNode } from '../src/settings-help.ts'
import { LeafForm, getPath } from './settings-model.ts'
import type { Scope } from './settings-model.ts'
import { ProfileForm, RELOAD_DELAYS, fetchTransport } from './profile-model.ts'
import type { PathOpener, ProfileTransport } from './profile-model.ts'
import { FILES_ANCHOR, LOG_ANCHOR, PROFILES_ANCHOR, PROFILE_COPY, SAVE_CLASS, createProfileSections } from './profiles.ts'
import type { FoldOptions, Kit, Level } from './profiles.ts'

type Child = unknown
export interface SettingsReact {
  createElement(type: unknown, props?: Record<string, unknown> | null, ...children: Child[]): unknown
  useSyncExternalStore<T>(subscribe: (l: () => void) => () => void, get: () => T, server?: () => T): T
  useId(): string
  useState<T>(initial: T): [T, (update: (previous: T) => T) => void]
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void
}
/** The controls the page uses from the Host's UI primitives. Text inputs are drawn here so their type follows the content font size. */
export interface Primitives {
  SettingsForm: unknown
  Switch: unknown
  Button?: unknown
}

export type Lang = 'zh' | 'en'
export const SETTINGS_NAMESPACE = 'dsh-swarm'
/** DSH's own subagent settings (Plugins → Subagent): `maxActiveSubagents` bounds every child under one main agent. */
export const HOST_SUBAGENT_NAMESPACE = 'subagent'
export const ROW_KEY = 'dsh-swarm#dsh-swarm'

export const SETTINGS_COPY = {
  zh: {
    nav: '委派与模型分档',
    summary: '委派策略、档位、思考强度、在线价格的开关',
    intro: '开关和数值在这里改，保存后插件重新加载。模型档案（路由、档位、价格、能力分等）在下面的「模型档案」一节逐张卡片改，单独保存；任务类型和按任务类型的路由仍写在配置文件里。',
    jump: '跳到：',
    switches: '开关与数值',
    changed: (n: number) => `已改 ${n} 项`,
    unsaved: '未保存',
    overridden: '已改', reset: '恢复默认', invalidNumber: '请填非负整数', invalidJson: 'JSON 格式不对：别名表要一个对象，值是字符串数组；列表项要一个字符串数组，只能用说明里列出的值',
    more: '说明与建议',
    form: { unavailable: '配置暂不可用（宿主没有提供 dsh-swarm 的配置命名空间，或插件行未启用）', readOnly: '配置只读', saveFailed: '保存没有生效，请检查输入后再试', saving: '保存中…', save: '保存开关与数值' },
  },
  en: {
    nav: 'Delegation (swarm)',
    summary: 'Switches for delegation, tiers, effort, online prices',
    intro: 'Switches and numbers are edited here; saving reloads the plugin. Model profiles (route, tier, price, strengths and more) are edited card by card in the Model profiles section below, with a save of their own; task types and task-type routing stay in the config file.',
    jump: 'Jump to: ',
    switches: 'Switches and numbers',
    changed: (n: number) => `${n} changed`,
    unsaved: 'Unsaved',
    overridden: 'Changed', reset: 'Reset', invalidNumber: 'Enter a whole number ≥ 0', invalidJson: 'Invalid JSON: alias tables take an object whose values are string arrays; list fields take an array of the listed values',
    more: 'Details and advice',
    form: { unavailable: 'Settings unavailable (the Host does not serve the dsh-swarm namespace, or the row is disabled)', readOnly: 'Read only', saveFailed: 'The save did not land; check the values and try again', saving: 'Saving…', save: 'Save switches and numbers' },
  },
} as const

export function pageLang(): Lang {
  const doc = (globalThis as { document?: { documentElement?: { lang?: string } } }).document
  return (doc?.documentElement?.lang ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

/**
 * Colours come from the Host theme tokens (`--dsw-alias-*`), which switch with
 * its light/dark theme; the fallbacks are CSS system colours, which follow the
 * page `color-scheme`. Native select popups paint options on an opaque
 * background, so a transparent field inherits light text onto a white list in
 * dark mode: select and option both get an explicit field background.
 */
const C = {
  border1: 'var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 12%, Canvas))',
  border2: 'var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 25%, Canvas))',
  field: 'var(--dsw-alias-bg-layer-3, Field)',
  fieldText: 'var(--dsw-alias-label-primary, FieldText)',
  secondary: 'var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 80%, transparent))',
  tertiary: 'var(--dsw-alias-label-tertiary, color-mix(in srgb, CanvasText 65%, transparent))',
  link: 'var(--dsw-alias-link, LinkText)',
  warn: 'var(--dsw-alias-state-warn-label, #b26a00)',
} as const

/**
 * Type sizes follow the Host's conversation font size (`--dsh-content-font-size`, set on <body> from
 * Settings → General), so the page reads at the size the user chose. The secondary size is the Host's
 * own derived token (one or two pixels smaller, never below 13px). Fallbacks are the Host defaults.
 */
export const F = {
  body: 'var(--dsh-content-font-size, 14px)',
  small: 'var(--dsh-content-font-size-secondary, 13px)',
  tiny: 'calc(var(--dsh-content-font-size-secondary, 13px) - 1px)',
  title: 'calc(var(--dsh-content-font-size, 14px) + 1px)',
  code: 'var(--dsh-code-font-size, 12px)',
} as const

/**
 * Divider rules, one per heading level. Each colour mixes the theme's primary text colour into the page
 * background, so it is opaque in both colour schemes (a translucent border would vanish on a dark layer).
 * Level 1: heavy solid; 2: thin solid; 3: dashed; 4 (between field rows): the faintest hairline.
 */
const INK = 'var(--dsw-alias-label-primary, CanvasText)'
const PAPER = 'var(--dsw-alias-bg-layer-1, Canvas)'
const mix = (percent: number): string => `color-mix(in srgb, ${INK} ${percent}%, ${PAPER})`
export const RULE = {
  l1: `2px solid ${mix(60)}`,
  l2: `1px solid ${mix(35)}`,
  l3: `1px dashed ${mix(30)}`,
  l4: `1px solid ${mix(14)}`,
} as const

/**
 * The five heading levels of the page, each smaller and paler than the one above. The Host page already
 * draws the plugin name as h3, so levels 1 to 3 are h4 to h6 and levels 4 and 5 are role=heading with
 * aria-level 7 and 8. Sizes derive from the conversation font size.
 */
export const HEADING_LEVELS = [
  { level: 1, tag: 'h4', ariaLevel: 4, size: `calc(${F.body} * 1.3)`, weight: 700, color: C.fieldText },
  { level: 2, tag: 'h5', ariaLevel: 5, size: `calc(${F.body} * 1.15)`, weight: 600, color: C.fieldText },
  { level: 3, tag: 'h6', ariaLevel: 6, size: F.body, weight: 600, color: C.secondary },
  { level: 4, tag: 'div', ariaLevel: 7, size: F.small, weight: 600, color: C.secondary },
  { level: 5, tag: 'div', ariaLevel: 8, size: F.tiny, weight: 600, color: C.tertiary },
] as const

const S = {
  intro: { fontSize: F.small, color: C.secondary, margin: '0 0 8px', lineHeight: 1.6 },
  note: { fontSize: F.small, color: C.secondary, margin: '.35em 0 .5em', lineHeight: 1.6 },
  toc: { fontSize: F.small, color: C.secondary, margin: '0 0 .4em', lineHeight: 1.6 },
  /** The intro and the contents line, set apart from the first block's rule. */
  top: { marginBottom: '1.2em' },
  count: { fontSize: F.tiny, color: C.secondary, padding: '0 6px', marginLeft: '.75em', borderRadius: 4, border: `1px solid ${C.border2}`, whiteSpace: 'nowrap' },
  pending: { fontSize: F.tiny, color: C.warn, padding: '0 6px', marginLeft: '.75em', borderRadius: 4, border: `1px solid ${C.warn}`, whiteSpace: 'nowrap' },
  /** The button of a fold: it takes the type of the heading around it, and the whole row is the click target. */
  toggle: { font: 'inherit', color: 'inherit', background: 'none', border: 'none', margin: 0, padding: 0, width: '100%', textAlign: 'left', cursor: 'pointer' },
  marker: { display: 'inline-block', width: '1em' },
  folded: { display: 'none' },
  block3: { borderTop: RULE.l3, margin: '.8em 0 0', padding: '.55em 0 0' },
  facts: { display: 'grid', gridTemplateColumns: 'minmax(6em, max-content) 1fr', gap: '.2em .9em', margin: '.2em 0 .4em', fontSize: F.small, lineHeight: 1.5 },
  factName: { color: C.tertiary, margin: 0 },
  factText: { color: C.secondary, margin: 0 },
  row: { padding: '8px 0', borderBottom: RULE.l4 },
  head: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  label: { fontSize: F.body },
  hint: { fontSize: F.small, color: C.tertiary, marginTop: 4, lineHeight: 1.5 },
  badge: { fontSize: F.tiny, color: C.secondary, padding: '0 6px', borderRadius: 4, border: `1px solid ${C.border2}` },
  link: { fontSize: F.small, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: C.link },
  select: { fontSize: F.body, padding: '2px 6px', borderRadius: 6, border: `1px solid ${C.border2}`, background: C.field, color: C.fieldText },
  option: { background: C.field, color: C.fieldText },
  number: { fontSize: F.body, width: '6em', padding: '2px 6px', borderRadius: 6, border: `1px solid ${C.border2}`, background: C.field, color: C.fieldText, boxSizing: 'border-box' },
  textarea: { width: '100%', minHeight: 72, fontFamily: 'var(--font-mono, monospace)', fontSize: F.code, padding: 6, borderRadius: 6, border: `1px solid ${C.border2}`, background: C.field, color: C.fieldText, boxSizing: 'border-box', resize: 'vertical' },
  warn: { fontSize: F.small, color: C.warn, marginTop: 4 },
  more: { marginTop: 4, fontSize: F.small, color: C.secondary },
  moreToggle: { color: C.link, width: 'fit-content' },
} as const

/**
 * The details are drawn as a tree, like the output of `tree`: each line hangs off a vertical rule with a
 * short connector, the last child's rule stops at its own line, and wrapped lines stay indented under
 * their text. Pseudo-elements cannot be inline styles, so the rules live in one scoped stylesheet
 * rendered with the page and removed with it.
 */
export const TREE_CLASS = 'dsh-swarm-tree'
const TREE_CSS = [
  `.${TREE_CLASS}{list-style:none;margin:6px 0 2px;padding:0;line-height:1.6}`,
  `.${TREE_CLASS} .${TREE_CLASS}{margin:0}`,
  `.${TREE_CLASS} li{position:relative;padding-left:1.3em}`,
  `.${TREE_CLASS} li::before{content:'';position:absolute;left:.35em;top:0;bottom:0;border-left:1px solid ${C.border2}}`,
  `.${TREE_CLASS} li:last-child::before{bottom:auto;height:.8em}`,
  `.${TREE_CLASS} li::after{content:'';position:absolute;left:.35em;top:.8em;width:.65em;border-top:1px solid ${C.border2}}`,
  `.${TREE_CLASS} [data-branch]{color:${C.fieldText};font-weight:600}`,
  // The profile save is drawn like the Host form's save (SettingsForm.module.css .save): same colours, radius
  // box and its fixed 13px, the one size on the page that does not follow the conversation font size. Its 1px
  // transparent border becomes 1px more padding.
  `.${SAVE_CLASS}{appearance:none;border:0;border-radius:var(--dsw-radius-md);padding:6px 15px;font:inherit;font-size:13px;line-height:1.5;cursor:pointer;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3)}`,
  `.${SAVE_CLASS}:disabled{opacity:.4;cursor:default}`,
  `.${SAVE_CLASS}:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}`,
].join('')

/** The part of a DOM element `reserveGutter` reads and writes. */
export interface GutterHost { parentElement: GutterHost | null; style: { scrollbarGutter?: string } }

/**
 * Keep the scrollbar's room in the nearest scrolling ancestor (the Settings dialog or the plugin page), so
 * the page keeps one width whether or not an unfolded block makes it scroll. Returns the undo, which puts
 * the ancestor's own value back when the page goes away.
 */
export function reserveGutter(el: GutterHost | null): (() => void) | undefined {
  const computed = (globalThis as { getComputedStyle?(e: unknown): { overflowY: string } }).getComputedStyle
  if (!el || !computed) return undefined
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (!/^(auto|scroll)$/.test(computed(p).overflowY)) continue
    const host = p
    const before = host.style.scrollbarGutter ?? ''
    host.style.scrollbarGutter = 'stable'
    return () => { host.style.scrollbarGutter = before }
  }
  return undefined
}

/** The visible name of a choice: its label with the stored value beside it, so the profile patch stays recognisable. */
export function optionLabel(f: SettingField, option: string, l: Lang): string {
  const name = OPTION_LABELS[f.path.join('.')]?.[option]?.[l === 'zh' ? 0 : 1]
  return name ? (l === 'zh' ? `${name}（${option}）` : `${name} (${option})`) : option
}

/** DSH's subagent capacity as the page sees it; undefined while that namespace is not served. */
export interface HostCap { subscribe(listener: () => void): () => void; get(): number | undefined }
export interface PageProps { view?: string; getSwarmSettings(): LeafForm; getHostCap?(): HostCap; getProfiles?(): ProfileForm }

/** The explanation for the current value: per-value text for switches and choices, live numbers for limits. */
export function valueHint(f: SettingField, value: unknown, cap: number | undefined, l: Lang): string {
  const key = f.path.join('.')
  const zh = l === 'zh'
  const byValue = VALUE_HINTS[key]?.[String(value)]
  if (byValue) return byValue[zh ? 0 : 1]
  const n = typeof value === 'number' ? value : undefined
  if (n !== undefined && HOST_CAPPED.includes(key)) {
    const unlimited = key === 'effort.highConcurrency' && n === 0
    if (cap === undefined) return unlimited ? (zh ? '0 = 本插件不限；仍受 DSH 子代理并发上限约束。' : '0 = no limit here; DSH subagent capacity still applies.') : f[l][1]
    const real = unlimited ? cap : Math.min(n, cap)
    const head = unlimited ? (zh ? '0 = 本插件不限。' : '0 = no limit here.') : ''
    const over = !unlimited && n > cap
    return zh
      ? `${head}实际同时最多 ${real} 个。DSH 子代理设置里的并发上限是 ${cap}，它管一个主代理下所有层级的子代理，各档加起来也不会超过它${over ? `；这里填的 ${n} 超出部分不起作用` : ''}。`
      : `${head}At most ${real} at once. DSH subagent capacity is ${cap} for all children under one main agent, across tiers${over ? `; ${n} exceeds it and the excess has no effect` : ''}.`
  }
  if (n !== undefined && key === 'prices.notice.leadMinutes') return n === 0 ? (zh ? '0 = 切换前不提醒。' : '0 = no notice before a switch.') : (zh ? `峰谷切换前 ${n} 分钟起，提醒主代理重新比对成本。` : `Notice starts ${n} min before a price switch.`)
  if (n !== undefined && key === 'prices.notice.afterMinutes') return n === 0 ? (zh ? '0 = 切换后不提醒。' : '0 = no notice after a switch.') : (zh ? `切换后 ${n} 分钟内，提醒此前看到的成本已过时。` : `Flags stale costs for ${n} min after a switch.`)
  return f[l][1]
}

/** Element id of the switches block, for the page's jump links (the other two are in profiles.ts). */
export const SWITCHES_ANCHOR = 'dsh-swarm-switches'

type H = (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown

interface DisclosureProps {
  /** Attributes of the outer element. */
  attrs: Record<string, unknown>
  /** Contents of the button. */
  label: unknown[]
  toggleStyle?: Record<string, unknown>
  /** Heading level drawn around the button; absent = the button stands alone. */
  level?: Level
  children?: unknown
}

/** Headings and folds shared by the switch groups and the profile and file sections. */
export function createKit(React: SettingsReact): Kit & { Disclosure(props: DisclosureProps): unknown } {
  const h: H = React.createElement
  const heading = (level: Level, children: unknown, props: Record<string, unknown> = {}): unknown => {
    const s = HEADING_LEVELS[level - 1]!
    const style = { margin: 0, fontSize: s.size, fontWeight: s.weight, color: s.color, lineHeight: 1.4 }
    const shared = { ...props, style, 'data-heading': level }
    return s.tag === 'div' ? h('div', { ...shared, role: 'heading', 'aria-level': s.ariaLevel }, children) : h(s.tag, shared, children)
  }
  /**
   * A button and the body it shows, closed at first. Not a <details>: when one that holds a scroller (the log
   * list, a textarea) closes, Chromium can keep the outer scroller's old range for wheel and keyboard input,
   * and the rest of the page is then out of reach. A plain body hidden with display:none behaves, according
   * to the same report (https://issues.chromium.org/issues/574960594). The body stays mounted, so edits and
   * nested folds keep their state. type=button matters: some folds sit inside the Host form, where a plain
   * button would submit it.
   */
  function Disclosure(p: DisclosureProps): unknown {
    const [open, setOpen] = React.useState(false)
    const id = React.useId()
    const button = h('button', { type: 'button', style: { ...S.toggle, ...p.toggleStyle }, 'data-toggle': '', 'aria-expanded': open, 'aria-controls': id, onClick: () => setOpen(was => !was) },
      h('span', { style: S.marker, 'aria-hidden': true }, open ? '▾' : '▸'), ...p.label)
    return h('div', p.attrs, p.level ? heading(p.level, button) : button, h('div', { id, style: open ? undefined : S.folded }, p.children))
  }
  // Level-1 blocks follow one another with no gap: the rule above a title and the next rule below it
  // are the same distance away when the block is folded.
  const fold1 = { borderTop: RULE.l1, margin: 0, padding: '.7em 0' }
  const fold2 = { borderTop: RULE.l2, margin: '.8em 0 0', padding: '.55em 0 .3em' }
  const fold = (o: FoldOptions): unknown => h(Disclosure, {
    key: o.key, level: o.level, attrs: { 'data-fold': o.level, style: o.level === 1 ? fold1 : fold2, ...o.attrs },
    label: [o.title,
      o.count ? h('span', { key: 'count', style: S.count, 'data-fold-count': '' }, o.count) : null,
      o.pending ? h('span', { key: 'pending', style: S.pending, 'data-fold-pending': '' }, o.pending) : null],
  }, ...o.children)
  return { heading, fold, Disclosure, styles: { block3: S.block3, block5: { margin: '.6em 0 0', padding: '.2em 0 0' }, note: S.note, facts: S.facts, factName: S.factName, factText: S.factText } }
}

export function createSettingsPage(React: SettingsReact, P: Primitives) {
  const h = React.createElement
  const kit = createKit(React)
  const sections = createProfileSections(h, { C, F, Switch: P.Switch, kit })
  const byKey = new Map<string, SettingField>(SETTING_FIELDS.map((f): [string, SettingField] => [f.path.join('.'), f]))

  /**
   * A link that scrolls to a section of this page and unfolds it; a hash link would be taken by the Host's router.
   * The target is looked up inside the link's own page: the plugin page and the Settings dialog can both be
   * open, and a document-wide lookup would reach the other copy.
   */
  function jump(anchor: string, label: string): unknown {
    type Toggle = { getAttribute(name: string): string | null; click(): void }
    type Section = { querySelector(selector: string): Toggle | null; scrollIntoView(options?: unknown): void }
    type Page = { querySelector?(selector: string): Section | null }
    const go = (e: { currentTarget?: { closest?(selector: string): Page | null } }): void => {
      const target = e.currentTarget?.closest?.('[data-swarm-settings]')?.querySelector?.(`[data-anchor="${anchor}"]`)
      if (!target) return
      // The section's own button comes first in it, before those of the folds inside.
      const toggle = target.querySelector('[data-toggle]')
      if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click()
      // React draws the opened body after this handler; before that the page may be too short to scroll there.
      const { requestAnimationFrame: nextFrame } = globalThis as unknown as { requestAnimationFrame(run: () => void): unknown }
      nextFrame(() => target.scrollIntoView({ block: 'start' }))
    }
    return h('button', { key: anchor, type: 'button', style: S.link, onClick: go }, label)
  }

  /** The facts a score source states under its heading: who publishes it, what it measures, which keys it writes, its license and update cadence. */
  function factsList(id: string, facts: SourceFacts, l: Lang): unknown {
    const i = l === 'zh' ? 0 : 1
    return h('dl', { key: 'facts', style: S.facts, 'data-source-facts': id },
      ...(Object.keys(FACT_LABELS) as Array<keyof SourceFacts>).flatMap(k => [
        h('dt', { key: k + '-name', style: S.factName }, FACT_LABELS[k][i]),
        h('dd', { key: k, style: S.factText, 'data-fact': k }, facts[k][i]),
      ]))
  }

  /** `ns` is this page's own prefix, so two open copies of the page never share an element id. */
  function control(form: LeafForm, f: SettingField, l: Lang, disabled: boolean, cap: number | undefined, ns: string): unknown {
    const t = SETTINGS_COPY[l]
    const key = f.path.join('.')
    const v = form.view(key)
    const label = f[l][0]
    const hint = valueHint(f, v.value, cap, l)
    const id = `${ns}dsh-swarm-setting-${key.replace(/\./g, '-')}`
    const help = FIELD_HELP[key]?.[l]
    // Collapsed by default: the one-line hint stays the scan line, the structured details are on demand.
    const more = help && help.length > 0 ? h(kit.Disclosure, { key: 'more', attrs: { style: S.more, 'data-setting-help': key }, label: [t.more], toggleStyle: S.moreToggle },
      helpTree(help, key)) : null
    const extras = [
      v.overridden ? h('span', { key: 'b', style: S.badge }, t.overridden) : null,
      v.overridden && !disabled ? h('button', { key: 'r', type: 'button', style: S.link, onClick: () => form.reset(key) }, t.reset) : null,
    ]
    let input: unknown
    if (f.kind === 'boolean') {
      // The Host Switch is a bare button with an aria-label; the visible name sits beside it.
      input = h('span', { style: S.head },
        h(P.Switch, { label, checked: v.value === true, disabled, describedBy: id + '-hint', onChange: (value: boolean) => form.edit(key, value) }),
        h('span', { style: S.label }, label))
    } else if (f.kind === 'enum') {
      input = h('label', { style: { ...S.head, ...S.label }, htmlFor: id }, label,
        h('select', { id, style: S.select, value: String(v.value ?? ''), disabled, onChange: (e: { target: { value: string } }) => form.edit(key, e.target.value) },
          ...(f.options ?? []).map(o => h('option', { key: o, value: o, style: S.option }, optionLabel(f, o, l)))))
    } else if (f.kind === 'number') {
      input = h('label', { style: { ...S.head, ...S.label }, htmlFor: id }, label,
        h('input', { id, type: 'text', inputMode: 'numeric', style: S.number, value: v.text, disabled, 'aria-invalid': v.invalid || undefined, 'aria-describedby': id + '-hint',
          onChange: (e: { target: { value: string } }) => form.edit(key, e.target.value) }))
    } else {
      input = h('label', { style: S.label, htmlFor: id }, label)
    }
    return h('div', { key, style: S.row, 'data-setting': key },
      h('div', { style: S.head }, input, ...extras),
      f.kind === 'json' ? h('textarea', { id, style: S.textarea, value: v.text, disabled, spellCheck: false, onChange: (e: { target: { value: string } }) => form.edit(key, e.target.value) }) : null,
      f.kind === 'json' && v.invalid ? h('div', { style: S.warn }, t.invalidJson) : null,
      f.kind === 'number' && v.invalid ? h('div', { style: S.warn }, t.invalidNumber) : null,
      h('div', { id: id + '-hint', style: S.hint }, hint),
      more)
  }

  function helpTree(nodes: readonly HelpNode[], key: string): unknown {
    return h('ul', { className: TREE_CLASS },
      ...nodes.map((n, i) => typeof n === 'string'
        ? h('li', { key: `${key}-${i}` }, n)
        : h('li', { key: `${key}-${i}` }, h('span', { 'data-branch': '' }, n[0]), helpTree(n[1], `${key}-${i}`))))
  }

  /** A third-level block: its heading, paragraphs, facts and fields. */
  function block(form: LeafForm, b: SettingBlock, l: Lang, disabled: boolean, cap: number | undefined, ns: string): unknown {
    const i = l === 'zh' ? 0 : 1
    return h('div', { key: b.id, style: S.block3, 'data-settings-block': b.id },
      kit.heading(3, i === 0 ? b.zh : b.en),
      ...(b.note ?? []).map((n, j) => h('p', { key: 'note-' + j, style: S.note }, n[i])),
      b.facts ? factsList(b.id, b.facts, l) : null,
      ...b.keys.map(k => byKey.get(k)).filter((f): f is SettingField => f !== undefined).map(f => control(form, f, l, disabled, cap, ns)))
  }

  /** A second-level group: foldable, with its purpose, the fields no block holds, then its blocks. */
  function group(form: LeafForm, g: SettingGroup, l: Lang, disabled: boolean, cap: number | undefined, ns: string): { node: unknown; changed: number } {
    const t = SETTINGS_COPY[l]
    const blocks = GROUP_BLOCKS[g.id] ?? []
    const listed = new Set(blocks.flatMap(b => b.keys))
    const changed = g.fields.filter(f => form.view(f.path.join('.')).overridden).length
    const node = kit.fold({
      key: g.id, level: 2, title: l === 'zh' ? g.zh : g.en, count: changed > 0 ? t.changed(changed) : undefined,
      attrs: { 'data-settings-group': g.id },
      children: [
        ...(GROUP_NOTES[g.id] ?? []).map((n, i) => h('p', { key: 'note-' + i, style: S.note, 'data-group-note': g.id }, n[l === 'zh' ? 0 : 1])),
        ...g.fields.filter(f => !listed.has(f.path.join('.'))).map(f => control(form, f, l, disabled, cap, ns)),
        ...blocks.map(b => block(form, b, l, disabled, cap, ns)),
      ],
    })
    return { node, changed }
  }

  function SwarmSettingsPage(props: PageProps): unknown {
    const l = pageLang()
    const t = SETTINGS_COPY[l]
    const form = props.getSwarmSettings()
    // Hooks first, so the summary view and the page call the same hooks in the same order.
    React.useSyncExternalStore(form.subscribe, form.getVersion, form.getVersion)
    const host = props.getHostCap?.()
    const cap = React.useSyncExternalStore(host?.subscribe ?? NO_SUBSCRIBE, host?.get ?? NO_CAP, host?.get ?? NO_CAP)
    const profiles = props.getProfiles?.()
    const hasLog = Boolean(profiles?.snapshot()?.log)
    React.useSyncExternalStore(profiles?.subscribe ?? NO_SUBSCRIBE, profiles?.getVersion ?? NO_VERSION, profiles?.getVersion ?? NO_VERSION)
    const ns = React.useId()
    const root = React.useRef<GutterHost | null>(null)
    React.useEffect(() => reserveGutter(root.current), [])
    // While this page is open its profile data and log are read again on a timer (see ProfileForm.watch).
    React.useEffect(() => props.view === 'summary' ? undefined : profiles?.watch(), [profiles, props.view])
    if (props.view === 'summary') return t.summary
    const shell = form.shell()
    const disabled = !shell.writable || shell.saving
    const groups = SETTING_GROUPS.map(g => group(form, g, l, disabled, cap, ns))
    const changed = groups.reduce((n, x) => n + x.changed, 0)
    const head = [
      h('style', { key: 'tree-css' }, TREE_CSS),
      h('div', { key: 'head', style: S.top },
        h('p', { key: 'intro', style: S.intro }, t.intro),
        profiles ? h('p', { key: 'jump', style: S.toc, 'data-toc': '' }, t.jump, jump(SWITCHES_ANCHOR, t.switches), ' · ', jump(PROFILES_ANCHOR, PROFILE_COPY[l].title), ...hasLog ? [' · ', jump(LOG_ANCHOR, PROFILE_COPY[l].log.title)] : [], ' · ', jump(FILES_ANCHOR, PROFILE_COPY[l].files)) : null),
    ]
    // The Host form draws its save after its children and nowhere else, so the form goes inside the fold:
    // the save then sits at the bottom of the block it saves and folds away with it.
    const switches = kit.fold({
      key: 'switches', level: 1, title: t.switches, count: changed > 0 ? t.changed(changed) : undefined, pending: shell.dirty ? t.unsaved : undefined,
      attrs: { 'data-anchor': SWITCHES_ANCHOR, 'data-swarm-fold': 'switches' },
      children: [h(P.SettingsForm, { key: 'form', labels: t.form, state: shell, onSave: () => { void form.save() }, onDiscard: () => form.discard() }, ...groups.map(x => x.node))],
    })
    // The profile sections sit beside the Host form, not inside it: they have their own save, and a key
    // press in one of their inputs must not submit the switches.
    return h('div', { 'data-swarm-settings': '', ref: root }, ...head, switches,
      ...profiles ? [sections.profilesSection(profiles, l, shell.dirty), sections.logSection(profiles, l), sections.filesSection(profiles, l)] : [])
  }

  return { SwarmSettingsPage }
}

const NO_SUBSCRIBE = (): (() => void) => () => {}
const NO_CAP = (): number | undefined => undefined
const NO_VERSION = (): number => 0

/** The part of the Client Remote's `desktopFiles` the file list uses (served by desktop Hosts). */
export interface DesktopFiles {
  canOpen(): Promise<{ ok: boolean; value?: unknown }>
  open(request: { path: string; action?: 'reveal' }): Promise<{ ok: boolean }>
}

/** Reveal a path in the Host's file manager. `canOpen` is false on a Host without a desktop, and the Open control is then not drawn. */
export function desktopOpener(files: DesktopFiles): PathOpener {
  return {
    canOpen: async () => { const r = await files.canOpen(); return r.ok === true && r.value === true },
    reveal: async path => (await files.open({ path, action: 'reveal' })).ok === true,
  }
}

export interface SettingsSlots {
  inject(name: string, register: () => () => void): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}
export interface SettingsContext {
  slots: SettingsSlots
  configForms: { whileServed(ns: readonly string[], register: () => () => void): () => void; get(ns: string): Scope }
  effect(fn: () => () => void, label?: string): void
}

/**
 * Mount the page while the Host serves the namespace; re-register when the page language changes (labels
 * are held by the entry). Returns the profile form, so the caller can hand it the Host's file opener.
 */
export function mountSettings(ctx: SettingsContext, React: SettingsReact, P: Primitives, options: { transport?: ProfileTransport } = {}): ProfileForm {
  const { SwarmSettingsPage } = createSettingsPage(React, P)
  const scope = ctx.configForms.get(SETTINGS_NAMESPACE)
  const form = new LeafForm(scope, SETTING_FIELDS)
  const profiles = new ProfileForm(options.transport ?? fetchTransport())
  const hostScope = ctx.configForms.get(HOST_SUBAGENT_NAMESPACE)
  const hostCap: HostCap = {
    subscribe: listener => hostScope.subscribe(listener),
    get: () => { const v = getPath(hostScope.getSnapshot().value, ['maxActiveSubagents']); return typeof v === 'number' ? v : undefined },
  }
  const inject = () => ({ getSwarmSettings: () => form, getHostCap: () => hostCap, getProfiles: () => profiles })
  ctx.effect(() => () => form.dispose(), 'dsh-swarm.settings-form')
  ctx.effect(() => {
    // The profile data follows the row's config: read it now, and again after every config change, since
    // the plugin reloads then and its route answers again a moment later.
    void profiles.refresh(RELOAD_DELAYS)
    const off = scope.subscribe(() => profiles.refreshSoon())
    return () => { off(); profiles.dispose() }
  }, 'dsh-swarm.settings-profiles')
  ctx.effect(() => {
    let dispose = () => {}
    const register = () => {
      dispose()
      dispose = ctx.configForms.whileServed([SETTINGS_NAMESPACE], () => {
        const section = ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'dsh-swarm', order: 47, label: () => SETTINGS_COPY[pageLang()].nav, inject }, SwarmSettingsPage))
        const row = ctx.slots.inject('plugins.row.config', () => ctx.slots.register({ name: 'plugins.row.config', key: ROW_KEY, inject }, SwarmSettingsPage))
        return () => { row(); section() }
      })
    }
    register()
    const MO = (globalThis as { MutationObserver?: new (cb: () => void) => { observe(t: unknown, o: unknown): void; disconnect(): void } }).MutationObserver
    const doc = (globalThis as { document?: { documentElement?: unknown } }).document
    const observer = MO && doc?.documentElement ? new MO(register) : undefined
    observer?.observe(doc!.documentElement, { attributes: true, attributeFilter: ['lang'] })
    return () => { observer?.disconnect(); dispose() }
  }, 'dsh-swarm.settings-page')
  return profiles
}
