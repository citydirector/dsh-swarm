/**
 * Batch 2b of the zh/en work: text shown on the pages follows the page language. A refused profile save is
 * worded from its code and parameters; the swarm panel labels outcomes, stop reasons, durations and times;
 * the English settings page uses ASCII punctuation in the legend and the time-of-use row.
 */
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { SETTING_FIELDS } from '../src/settings-fields.ts'
import { WATCH_PATH } from '../src/profile-fields.ts'
import type { ProfileOp, ProfileSettingsData } from '../src/profile-fields.ts'
import { saveProfileOps } from '../src/settings-data.ts'
import { ProfileForm, fetchTransport } from '../client-src/profile-model.ts'
import type { FetchLike } from '../client-src/profile-model.ts'
import { LeafForm } from '../client-src/settings-model.ts'
import type { PathOp, ScopeSnapshot } from '../client-src/settings-model.ts'
import { createSettingsPage } from '../client-src/settings.ts'
import { PROFILE_COPY, formatLogTime } from '../client-src/profiles.ts'
import { COPY, durationText, panelView } from '../client-src/model.ts'
import type { SwarmStatus } from '../src/status.ts'
import { SAMPLE } from './fixtures/status-sample.ts'

const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react') as { createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown }
const { renderToStaticMarkup } = nodeRequire('react-dom/server') as { renderToStaticMarkup(e: unknown): string }
const h = React.createElement
const noWait = { wait: async () => {} }
const CJK = /[\u3400-\u9fff\uff00-\uffef]/

const set = (path: string[], value: unknown): ProfileOp => ({ op: 'set', path, value })
const unset = (path: string[]): ProfileOp => ({ op: 'unset', path })

// ── a refused save ──────────────────────────────────────────────────────────

const CONFIG = { profiles: [{ id: 'a', route: { provider: 'p', model: 'm' } }], leaderboards: { versions: { watch: { w: { family: 'f' } } } } }
const ROUTE = { provider: 'p', model: 'm' }

/** One op per refusal the plugin can raise, with the code it must carry. */
const REFUSALS: Array<[code: string, config: Record<string, unknown>, ops: unknown]> = [
  ['bad-op', CONFIG, [{ op: 'nope', path: [] }]],
  ['bad-key', CONFIG, [set(['profiles', 'a', 'price', '__proto__'], 1)]],
  ['replace-profiles', CONFIG, [set(['profiles'], [])]],
  ['profiles-not-list', { profiles: 'expression' }, [set(['profiles', 'a', 'tier'], 'cheap')]],
  ['no-delete-profile', CONFIG, [unset(['profiles', 'z'])]],
  ['profile-exists', CONFIG, [set(['profiles', 'a'], { id: 'a', route: ROUTE })]],
  ['new-profile-needs-route', CONFIG, [set(['profiles', 'z'], { id: 'z' })]],
  ['profile-extra-key', CONFIG, [set(['profiles', 'z'], { id: 'z', route: ROUTE, notes: 'x' })]],
  ['profile-missing', CONFIG, [set(['profiles', 'z', 'tier'], 'cheap')]],
  ['profile-id-locked', CONFIG, [set(['profiles', 'a', 'id'], 'b')]],
  ['profile-key-forbidden', CONFIG, [set(['profiles', 'a', 'notes'], 'x')]],
  ['route-required', CONFIG, [unset(['profiles', 'a', 'route'])]],
  ['watch-keys', CONFIG, [set([...WATCH_PATH, 'a', 'bogus'], 'x')]],
  ['watch-needs-family', CONFIG, [set([...WATCH_PATH, 'a'], {})]],
  ['watch-keys-write', CONFIG, [set([...WATCH_PATH, 'a'], { family: 'f', extra: 1 })]],
  ['watch-exists', CONFIG, [set([...WATCH_PATH, 'w'], { family: 'f' })]],
  ['watch-value-text', CONFIG, [set([...WATCH_PATH, 'a', 'family'], '')]],
  ['bad-path', CONFIG, [set(['other', 'x'], 1)]],
  ['bad-path', CONFIG, [set([], 1)]],
  ['no-ops', CONFIG, []],
  ['too-many-ops', CONFIG, Array.from({ length: 501 }, () => set(['profiles', 'a', 'tier'], 'cheap'))],
]

describe('refused save: the plugin sends a code and parameters', () => {
  for (const [code, config, ops] of REFUSALS) {
    it(`${code}: the page words it in both languages, and the Chinese equals the server text`, async () => {
      const editor = { edit: async (_entry: unknown, change: (c: Record<string, unknown>, i: Record<string, unknown>) => Record<string, unknown>) => { change(structuredClone(config), {}) } }
      const reply = await saveProfileOps(editor, 'ENTRY', ops)
      expect(reply.ok).toBe(false)
      if (reply.ok) return
      expect(reply.code).toBe(code)
      expect(reply.error).not.toBe('')
      const zh = PROFILE_COPY.zh.reason(reply.code!, reply.params ?? {})
      const en = PROFILE_COPY.en.reason(reply.code!, reply.params ?? {})
      expect(zh).toBe(reply.error)
      expect(en).toBeTruthy()
      expect(en).not.toMatch(CJK)
      expect(en).not.toContain('undefined')
    })
  }

  it('no-editor and bad-json have a wording too; an error from the Host itself carries no code', async () => {
    const none = await saveProfileOps(undefined, 'ENTRY', [set(['profiles', 'a', 'tier'], 'cheap')])
    expect(none.ok === false && none.code).toBe('no-editor')
    expect(PROFILE_COPY.zh.reason('no-editor', {})).toBe(none.ok === false ? none.error : '')
    expect(PROFILE_COPY.en.reason('no-editor', {})).toContain('configEditor')
    expect(PROFILE_COPY.zh.reason('bad-json', {})).toBeTruthy()
    expect(PROFILE_COPY.en.reason('bad-json', {})).toMatch(/JSON/)
    const host = await saveProfileOps({ edit: async () => { throw new Error('Configuration entry "dsh-swarm" is overridden') } }, 'ENTRY', [set(['profiles', 'a', 'tier'], 'cheap')])
    expect(host).toEqual({ ok: false, error: 'Configuration entry "dsh-swarm" is overridden' })
  })

  it('English names the offending values', () => {
    expect(PROFILE_COPY.en.reason('profile-missing', { id: 'z' })).toBe('Profile z is not in the config.')
    expect(PROFILE_COPY.en.reason('too-many-ops', { max: 500 })).toBe('A save takes at most 500 edits.')
    expect(PROFILE_COPY.en.reason('watch-keys', { keys: 'modelsDev,family' })).toBe('The settings page only changes modelsDev, family of a version watch.')
    expect(PROFILE_COPY.zh.reason('watch-keys', { keys: 'modelsDev,family' })).toBe('版本监测在设置页只改 modelsDev、family。')
    expect(PROFILE_COPY.en.reason('bad-path', { allowed: 'a.b', path: '' })).toContain('(empty path)')
    expect(PROFILE_COPY.zh.reason('bad-path', { allowed: 'a.b', path: '' })).toContain('（空路径）')
    expect(PROFILE_COPY.en.reason('not-a-code', {})).toBeUndefined()
  })
})

// ── the settings page ───────────────────────────────────────────────────────

const pageData = (): ProfileSettingsData => ({
  v: 1,
  routes: [{ provider: 'p', model: 'm1' }],
  strengthKeys: ['coding'],
  files: [],
  profiles: [{
    id: 'a', label: 'a', configured: true, baseLabel: 'Peak', now: { label: 'Peak', input: 0.3, output: 1.2 },
    periods: [{ label: 'Off-peak', input: 0.15, output: 0.6, windows: ['16:30-00:30'] }],
    fields: {
      'route': { value: ROUTE, source: 'user', written: true },
      'enabled': { value: true, source: 'default', written: false },
      'price.input': { value: 0.3, source: 'litellm', written: false },
      'price.output': { value: 1.2, source: 'litellm', written: false },
      'maxConcurrent': { source: 'default', written: false },
    },
    priceInput: { input: 0.3, output: 1.2 },
  }],
} as ProfileSettingsData)

const P = {
  SettingsForm: (p: { children: unknown; labels: { save: string } }) => h('form', null, p.children as never, h('button', null, p.labels.save)),
  Switch: (p: { label: string }) => h('button', { role: 'switch', 'aria-label': p.label }),
}
const { SwarmSettingsPage } = createSettingsPage(React as never, P)

function leafForm() {
  const snap: ScopeSnapshot = { status: 'ready', value: Config({} as never), base: Config({} as never), user: {}, writable: true, revision: 1 }
  return new LeafForm({ getSnapshot: () => snap, subscribe: () => () => {}, mutate: async (_ops: readonly PathOp[]) => true }, SETTING_FIELDS)
}

function render(profiles: ProfileForm, lang: string): string {
  const g = globalThis as { document?: unknown }
  const saved = g.document
  g.document = { documentElement: { lang } }
  try { return renderToStaticMarkup(h(SwarmSettingsPage as never, { getSwarmSettings: () => leafForm(), getProfiles: () => profiles })) } finally { g.document = saved }
}

async function refusedForm(body: unknown) {
  const fetchImpl: FetchLike = async (url) => String(url).includes('save')
    ? { ok: true, status: 200, json: async () => body }
    : { ok: true, status: 200, json: async () => pageData() }
  const form = new ProfileForm(fetchTransport(fetchImpl), noWait)
  await form.refresh()
  form.edit('a', 'maxConcurrent', '2')
  expect(await form.save()).toBe(false)
  return form
}

describe('settings page: the refusal in the page language', () => {
  it('words a coded refusal in Chinese and in English', async () => {
    const form = await refusedForm({ ok: false, error: '档案 z 不在配置里。', code: 'profile-missing', params: { id: 'z' } })
    expect(form.shell()).toMatchObject({ errorCode: 'profile-missing', errorParams: { id: 'z' } })
    expect(render(form, 'zh-CN')).toContain('保存被拒绝：档案 z 不在配置里。')
    const en = render(form, 'en-US')
    expect(en).toContain('The save was refused: Profile z is not in the config.')
    expect(en).not.toContain('档案 z')
  })

  it('shows the server text for an unknown code, and for a refusal without a code', async () => {
    const unknown = await refusedForm({ ok: false, error: '将来的新错误。', code: 'from-the-future', params: {} })
    expect(render(unknown, 'zh-CN')).toContain('保存被拒绝：将来的新错误。')
    expect(render(unknown, 'en-US')).toContain('The save was refused: 将来的新错误。')
    const plain = await refusedForm({ ok: false, error: 'profiles is overridden by a higher layer' })
    expect(plain.shell().errorCode).toBeUndefined()
    expect(render(plain, 'en-US')).toContain('The save was refused: profiles is overridden by a higher layer')
  })

  it('a later edit clears the code with the text', async () => {
    const form = await refusedForm({ ok: false, error: 'x', code: 'no-ops', params: {} })
    form.edit('a', 'maxConcurrent', '3')
    expect(form.shell().error).toBeUndefined()
    expect(form.shell().errorCode).toBeUndefined()
  })

  it('English legend and time-of-use row use ASCII punctuation; Chinese keeps the full-width marks', async () => {
    const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, json: async () => pageData() })
    const form = new ProfileForm(fetchTransport(fetchImpl), noWait)
    await form.refresh()
    const en = render(form, 'en-US')
    const zh = render(form, 'zh-CN')
    const enLegend = en.match(/data-legend-group="[^"]*"[\s\S]*?<\/dl>/g) ?? []
    expect(enLegend.length).toBeGreaterThan(0)
    for (const part of enLegend) { expect(part).not.toContain('：'); expect(part).not.toContain('；') }
    expect(enLegend.join('')).toContain('Meaning: ')
    expect(enLegend.join('')).toContain('Editable?: ')
    const enRow = en.match(/<div[^>]*data-profile-periods[^>]*>[\s\S]*?<\/div>/)?.[0] ?? ''
    expect(enRow).toContain('Off-peak 0.15/0.6')
    expect(enRow).not.toMatch(/[：；。]/)
    expect(enRow).toContain('; ')
    expect(enRow).toContain('Now: Peak 0.3/1.2')
    const zhRow = zh.match(/<div[^>]*data-profile-periods[^>]*>[\s\S]*?<\/div>/)?.[0] ?? ''
    expect(zhRow).toContain('：')
    expect(zhRow).toContain('；')
    expect(zhRow).toContain('。当前时段：Peak 0.3/1.2')
    expect(zh).toContain('含义：')
    expect(zh).toContain('能不能改：')
  })
})

// ── the swarm panel ─────────────────────────────────────────────────────────

const OUTCOMES = ['started', 'queued', 'rejected', 'retried', 'queue-started', 'queue-dropped', 'native-allowed', 'native-warned', 'native-denied']

function withLedger(outcomes: string[]): SwarmStatus {
  return { ...SAMPLE, ledger: outcomes.map((outcome, i) => ({ at: `2026-12-14T06:00:${String(10 + i).padStart(2, '0')}.000Z`, outcome, taskType: 'debug-hard', difficulty: 'hard', requestedTier: 'strong', tier: 'strong', depth: 1 })) }
}

describe('swarm panel: labels in the panel language', () => {
  it('every outcome of the dispatch ledger has a label in both languages', () => {
    for (const lang of ['zh', 'en'] as const) {
      const v = panelView(withLedger(OUTCOMES), 1_000_000, lang)
      const shown = v.ledger.slice().reverse().map(line => line.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /, '').split(' · ')[0]!)
      expect(shown).toEqual(OUTCOMES.map(o => COPY[lang].outcomes[o]))
      expect(new Set(shown).size).toBe(OUTCOMES.length)
    }
    const zh = panelView(withLedger(['queue-dropped', 'native-denied']), 1_000_000, 'zh').ledger.join('\n')
    expect(zh).toContain('原生拒绝')
    expect(zh).toContain('排队取消')
    expect(panelView(withLedger(['queue-dropped']), 1_000_000, 'en').ledger.join('\n')).toContain('dropped from queue')
    // A code nobody translated yet is shown as it is.
    expect(panelView(withLedger(['from-the-future']), 1_000_000, 'zh').ledger[0]).toContain(' from-the-future · ')
  })

  it('translates the stop reason of a finished or dropped child, and leaves unknown ones as they are', () => {
    const run = (stopReason: string, state: 'ended' | 'dropped' = 'ended') => ({ id: 'x', name: 'agent-x', source: 'swarm' as const, state, requestedTier: 'cheap', queuedAt: 1000, startedAt: 2000, endedAt: 3000, stopReason })
    const view = (stop: string, lang: 'zh' | 'en', state?: 'ended' | 'dropped') => panelView({ ...SAMPLE, runs: [run(stop, state)] } as SwarmStatus, 1_000_000, lang).runs[0]!.state
    expect(view('queue-timeout', 'zh', 'dropped')).toBe('已取消 · 排队超时')
    expect(view('queue-timeout', 'en', 'dropped')).toBe('dropped · queue timeout')
    expect(view('error', 'zh')).toBe('结束 · 出错')
    expect(view('error', 'en')).toBe('ended · error')
    expect(view('parent-gone', 'en', 'dropped')).toBe('dropped · parent gone')
    expect(view('start-failed', 'zh', 'dropped')).toBe('已取消 · 启动失败')
    expect(view('weird-reason', 'zh')).toBe('结束 · weird-reason')
    expect(view('weird-reason', 'en')).toBe('ended · weird-reason')
    // A normal finish adds nothing.
    expect(view('completed', 'zh')).toBe('结束')
  })

  it('writes the depth in the row tooltip in the panel language', () => {
    const withDepth = { ...SAMPLE, runs: [{ id: 'd', name: 'agent-d', source: 'swarm' as const, state: 'running' as const, requestedTier: 'cheap', startedAt: 999_000, taskType: 'search', difficulty: 'low', depth: 2 }] } as SwarmStatus
    expect(panelView(withDepth, 1_000_000, 'zh').runs[0]!.title).toContain('深度 2')
    expect(panelView(withDepth, 1_000_000, 'en').runs[0]!.title).toContain('depth 2')
    expect(panelView(withDepth, 1_000_000, 'zh').runs[0]!.title).not.toContain('depth')
  })

  it('spells the elapsed time in Chinese and keeps the compact form in English', () => {
    expect(durationText(40_000, 'zh')).toBe('40 秒')
    expect(durationText(192_000, 'zh')).toBe('3 分 12 秒')
    expect(durationText(3_900_000, 'zh')).toBe('1 小时 5 分')
    expect(durationText(40_000, 'en')).toBe('40s')
    expect(durationText(192_000, 'en')).toBe('3m12s')
    expect(durationText(3_900_000, 'en')).toBe('1h5m')
    expect(durationText(undefined, 'zh')).toBe('-')
    expect(durationText(Number.NaN, 'en')).toBe('-')
    // Through the view: a running child, and the "updated ... ago" text.
    const live = { ...SAMPLE, at: 1_000_000, runs: [{ id: 'r', name: 'agent-r', source: 'swarm' as const, state: 'running' as const, requestedTier: 'cheap', startedAt: 1_000_000 - 192_000 }] } as SwarmStatus
    expect(panelView(live, 1_000_000 + 65_000, 'zh').runs[0]!.time).toBe('4 分 17 秒')
    expect(panelView(live, 1_000_000 + 65_000, 'en').runs[0]!.time).toBe('4m17s')
    expect(panelView(live, 1_000_000 + 65_000, 'zh').updated).toBe('更新于 1 分 5 秒 前')
    expect(panelView(live, 1_000_000 + 65_000, 'en').updated).toBe('updated 1m5s ago')
  })

  it('shows ledger and reminder times as local time, not as a cut ISO string', () => {
    const at = SAMPLE.ledger[0]!.at
    for (const lang of ['zh', 'en'] as const) {
      const v = panelView(SAMPLE, 1_000_000, lang)
      const stamp = formatLogTime(at)
      expect(stamp).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
      expect(v.ledger.every(line => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /.test(line))).toBe(true)
      expect(v.ledger[1]!.startsWith(stamp + ' ')).toBe(true)
      expect(v.warnings[0]!.startsWith(formatLogTime(SAMPLE.warnings[0]!.at) + ' ')).toBe(true)
      expect(v.ledger.join('')).not.toMatch(/T\d\d:|Z/)
    }
    // A time that does not parse is shown as written.
    const odd = { ...SAMPLE, ledger: [{ ...SAMPLE.ledger[0]!, at: 'sometime' }] }
    expect(panelView(odd, 1_000_000, 'en').ledger[0]).toContain('sometime started')
  })

  it('labels guard reminders and leaves their text, which the server wrote, alone', () => {
    const warned = { ...SAMPLE, warnings: [{ at: '2026-12-14T06:00:00.000Z', outcome: 'native-denied' as const, text: 'denied: use swarm_delegate' }] }
    const zh = panelView(warned, 1_000_000, 'zh').warnings[0]!
    const en = panelView(warned, 1_000_000, 'en').warnings[0]!
    expect(zh).toContain(' 原生拒绝: denied: use swarm_delegate')
    expect(en).toContain(' Native denial: denied: use swarm_delegate')
    expect(zh).not.toContain('native-denied')
    expect(en).not.toContain('native-denied')
    expect(panelView(SAMPLE, 1_000_000, 'zh').warnings[0]).toContain(' 原生提醒: 不指定模型时')
    expect(panelView(SAMPLE, 1_000_000, 'en').warnings[0]).toContain(' Native warning: ')
  })
})
