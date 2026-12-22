/**
 * The settings page's two data sections: one card per model profile, and the list of files the plugin
 * reads and writes. Every profile value is shown with its source. A hand-written value is a control; an
 * automatic one is text with a button that stages its current value as hand-written. The cards have their
 * own save, separate from the switches above them: profiles are not volatile config, so they go through
 * the plugin's Host route instead of the shared configuration form.
 *
 * Render functions only (no hooks): the page subscribes to the ProfileForm and calls them. Colours, type
 * sizes and the Switch come from the page, so both sections follow the Host theme and font size.
 */
import { LOG_LIMIT, PRICE_KEYS, SOURCE_LABELS, fieldKind, formatPercent } from '../src/profile-fields.ts'
import { FILE_GROUPS, FILE_NOTES, LEGEND_GROUPS, SOURCE_LEGEND } from '../src/settings-layout.ts'
import type { FileRow, ProfileFieldKind, ProfileRow, RouteNotice } from '../src/profile-fields.ts'
import { TIERS } from '../src/types.ts'
import { periodOk, windowOk } from './profile-model.ts'
import type { Notice, ProfileFieldView, ProfileForm, RouteValue } from './profile-model.ts'

type Lang = 'zh' | 'en'
type H = (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown
type TextEvent = { target: { value: string } }

/** Heading level of the page: 1 to 3 are h4 to h6, 4 and 5 are role=heading with aria-level 7 and 8. */
export type Level = 1 | 2 | 3 | 4 | 5

export interface FoldOptions {
  key: string
  /** Only the first two levels fold. Every fold starts closed; a jump link opens its target. */
  level: 1 | 2
  title: unknown
  /** Text of the badge next to the title, e.g. how many values were changed; absent = no badge. */
  count?: string | undefined
  /** Second badge, in the warning colour: edits in this block that are not saved yet. */
  pending?: string | undefined
  attrs?: Record<string, unknown>
  children: unknown[]
}

/** Headings, folds and block styles of the page (built in settings.ts), shared with the two sections here. */
export interface Kit {
  heading(level: Level, children: unknown, props?: Record<string, unknown>): unknown
  fold(options: FoldOptions): unknown
  styles: { block3: Record<string, unknown>; block5: Record<string, unknown>; note: Record<string, unknown>; facts: Record<string, unknown>; factName: Record<string, unknown>; factText: Record<string, unknown> }
}

/** Theme tokens of the page (see settings.ts): colours and type sizes as CSS values. */
export interface SectionTokens {
  C: { border1: string; border2: string; field: string; fieldText: string; secondary: string; tertiary: string; link: string; warn: string }
  F: { body: string; small: string; tiny: string; title: string; code: string }
  Switch: unknown
  kit: Kit
}

/** Parameters of a refused save, as the plugin sends them next to the error code. */
type SaveParams = Record<string, string | number | undefined>
const keyList = (keys: string | number | undefined, sep: string): string => String(keys ?? '').split(',').filter(Boolean).join(sep)

export const PROFILE_COPY = {
  zh: {
    title: '模型档案',
    changed: (n: number) => `已改 ${n} 项`,
    unsaved: '未保存',
    legend: {
      title: '来源标签说明',
      intro: '卡片里每个值后面的标签说明这个值从哪来。手写的值可以直接改；自动来的值先点「改为手写」，把当前值写进配置后再改。',
      meaning: '含义', edit: '能不能改',
    },
    cards: '档案卡片', configuredGroup: '已写入配置的档案', generatedGroup: '自动生成的档案（未写入配置）',
    blocks: { route: '路由与档位', price: '价格与峰谷时段', strengths: '能力分', cache: '缓存命中率', limits: '思考强度与并发', watch: '版本监测' },
    intro: '每张卡片是一个模型档案，每个值后面标着来源。手写的值可以直接改；自动来的值点「改为手写」，把当前值写进配置。档案的改动在这一节单独保存，保存后插件重新加载。',
    generated: '配置里没有手写档案，下面的档案由宿主的子代理模型白名单自动生成。第一次保存时会把它们的 id 和路由一起写进配置，之后白名单的变化不再自动反映到档案。要自动跟随白名单，请在上面的「开关与数值」里打开「档案跟随宿主白名单」。',
    followNote: '「档案跟随宿主白名单」已开启：白名单里的路由自动有档案；手写档案按路由（provider 和 model 都相同）当覆盖值。「自动生成」的卡片点「改为手写」再改，保存时只把这一个档案的 id 和路由写进配置，其余仍跟随白名单。路由不在白名单里的手写档案标「离线」，排在最后。',
    routing: '任务类型写在 dsh-swarm 配置的 taskTypes 键；各任务类型的首选、备选档案和默认档位写在 routing 键（键名是任务类型 id）。这两项本页不编辑，写法见插件的 examples/。',
    unavailable: '读不到档案数据：插件未启用或正在重新加载，或这是远程页面。上面的开关不受影响。',
    loading: '正在读取档案…',
    none: '没有档案：配置里没有写，宿主白名单也是空的。',
    adopt: '改为手写', reset: '恢复自动', cancel: '取消', notSet: '未设置', resetting: '保存后恢复自动值', removing: '保存后删除',
    offline: '离线', offlineHint: '这个档案的路由不在宿主的子代理模型白名单里，不参与派发，配置没有改动。把路由改成白名单里的模型，或删除这个档案。',
    duplicate: '重复路由', duplicateHint: '更靠前的档案已用这条路由，跟随白名单时这个档案被忽略。改成别的路由，或删除它。',
    remove: '删除档案', removeToAuto: '删除（恢复为自动生成）', removeAfterSave: '保存后删除', removeToAutoAfterSave: '保存后恢复为自动生成', undo: '撤销',
    removeAllOffline: (n: number) => `删除全部离线档案（${n}）`,
    confirmTitle: (n: number) => `确认删除这 ${n} 个档案？`,
    confirmToAuto: '路由在白名单里的档案删除后恢复为自动生成。',
    confirmNote: '同时删掉它们的版本监测设置。点「确认删除」后，仍要保存才会生效。',
    confirmYes: '确认删除', confirmNo: '不删',
    addTitle: '添加档案', addRoute: '选择白名单里还没有档案的路由…', addId: '档案 id', addButton: '添加', addAfterSave: '保存后添加',
    addIdError: { 'no-route': '先选一个路由。', 'empty': 'id 不能为空。', 'taken': '这个 id 已被占用。' } as Record<string, string>,
    on: '开', off: '关', disabled: '已停用', auto: '自动生成',
    route: '路由', enabled: '启用', tier: '档位', cost: '相对成本', price: '价格（美元/百万 token）',
    priceKeys: { input: '输入', output: '输出', cacheRead: '缓存读', cacheWrite: '缓存写' },
    strengths: '能力分（0–5）', cacheHitRatio: '缓存命中率（0–1）', efforts: '思考强度列表', maxConcurrent: '并发上限',
    effortsHint: '用逗号或空格分隔，从低到高。', maxHint: '这个档案同时运行的子代理数上限，叠加在档位上限上；不写表示只受档位上限约束。',
    calls: (n: number) => `${n} 次调用`,
    effective: (pct: string, cost: number) => `按缓存命中率 ${pct} 折算后的相对成本：${cost}（选路用这个；档位不变）`,
    unmeasured: (u: { reason: string; calls: number; min: number }) => u.reason === 'no-input' ? `实测 ${u.calls} 次调用都没有输入 token，算不出命中率` : `实测调用不足 ${u.min} 次（已有 ${u.calls} 次），不采用`,
    periods: '峰谷时段（只读；价格改为手写后，在下面的「分时段计价」里编辑）', now: '当前时段',
    priceBlocked: '这个价格的峰谷时段带独立的星期时区，手写格式表达不了，不能改为手写，只能继续用在线价格。',
    tou: '分时段计价',
    touOn: '开：手写峰谷价。基础价是所有时段之外的价格，下面的时段各有自己的价格和时间窗。',
    touOff: '关：手写统一价，全天一个价格；保存时不写 periods 和 label，已有的会被删掉。',
    baseLabel: '基础价名称（label）', periodLabel: '时段名称', period: '时段', addPeriod: '添加时段', removePeriod: '删除时段',
    windows: '时间窗', addWindow: '添加时间窗', removeWindow: '删除', from: '开始 HH:MM', to: '结束 HH:MM',
    days: '星期：1–7 或 mon…sun，空 = 每天', zone: '时区，空 = UTC', noWindow: '每个时段至少要有一个时间窗。',
    routeReadOnly: '宿主没有提供子代理模型白名单或白名单无效，路由请在配置文件里改。', routeOutside: '（不在白名单里）',
    addStrength: '添加能力分…', watch: '版本监测', addWatch: '添加版本监测', removeWatch: '删除版本监测',
    watchFamily: 'family（型号基名）', watchModelsDev: 'modelsDev（提供方 id/模型 id）',
    watchHint: '写进 leaderboards.versions.watch；只在启用上游版本监测时生效。family 必填。',
    invalid: { number: '请填不小于 0 的数', ratio: '请填 0 到 1 之间的数', natural: '请填非负整数', score: '请填 0 到 5 之间的数', text: '必填', other: '填写不对' },
    save: '保存模型档案', saving: '保存中…', discard: '放弃', hasInvalid: '有填写不对的项，改好才能保存。',
    blocked: '「开关与数值」有未保存的改动，请先保存那一块。', failed: '保存被拒绝：',
    punct: { colon: '：', semi: '；', stop: '。' },
    reason: (code: string, p: SaveParams): string | undefined => {
      switch (code) {
        case 'bad-json': return '请求内容不是有效的 JSON。'
        case 'bad-op': return '无效的修改项。'
        case 'bad-key': return `无效的配置键：${p.key}。`
        case 'replace-profiles': return '不能整体替换 profiles。'
        case 'profiles-not-list': return '配置里的 profiles 不是列表（可能是表达式），请直接在配置文件里改。'
        case 'profile-exists': return `档案 ${p.id} 已在配置里，不能整体覆盖。`
        case 'new-profile-needs-route': return `新档案 ${p.id} 需要 id 和 route（provider、model）。`
        case 'profile-extra-key': return `设置页不写档案的 ${p.key}。`
        case 'profile-missing': return `档案 ${p.id} 不在配置里。`
        case 'profile-id-locked': return '档案 id 不能在设置页改。'
        case 'profile-key-forbidden': return `设置页不改档案的 ${p.key}。`
        case 'route-required': return 'route 是必填项，不能清除。'
        case 'watch-keys': return `版本监测在设置页只改 ${keyList(p.keys, '、')}。`
        case 'watch-needs-family': return '版本监测需要 family（型号基名）。'
        case 'watch-keys-write': return `版本监测在设置页只写 ${keyList(p.keys, '、')}。`
        case 'watch-exists': return `档案 ${p.id} 已有版本监测设置，不能整体覆盖。`
        case 'watch-value-text': return `版本监测的 ${p.key} 要填非空文字。`
        case 'bad-path': return `档案设置只改 profiles 和 ${p.allowed}，不改 ${p.path === '' || p.path === undefined ? '（空路径）' : p.path}。`
        case 'no-editor': return '这个 profile 不能保存配置：宿主没有提供 configEditor，或 dsh-swarm 不是 profile 里的条目。'
        case 'no-ops': return '没有可保存的修改。'
        case 'too-many-ops': return `一次保存最多 ${p.max} 项修改。`
        default: return undefined
      }
    },
    log: {
      title: '插件日志',
    on: (path: string, size: string, total: string) => `日志文件：${path}。记插件自己的提示和警告，比如价格表、榜单、版本监测、用量记账、设置保存。同一条警告 24 小时内只记一次。只显示最近 ${LOG_LIMIT} 条，最新的在上。文件超过 ${size} 就改名为 .1，只留一个旧文件，新文件从空开始，合计最多约 ${total}。标题旁的警告数是最近 24 小时内不同警告的条数。`,
      off: '日志文件已关闭（log.file 为空）：消息只交给宿主日志，这里没有内容。',
      all: '全部', warnOnly: '只看警告',
      count: (n: number, warnings: number) => `共 ${n} 条，警告 ${warnings} 条`,
      none: '还没有日志。', noWarn: '没有警告。',
      info: '信息', warn: '警告',
      badge: (n: number) => `警告 ${n} 条`,
    },
    notice: {
      badge: (n: number) => `路由问题 ${n} 项`,
      allowlist: (id: string, route: string) => `档案 ${id}（写在 dsh-swarm 配置里）的路由 ${route} 不在 DSH 子代理模型白名单里，派发时会被跳过，所有任务落到其他档案。`,
      allowlistSuggest: (to: string, provider: string) => `建议：白名单里有 ${to}，把这个档案的 provider 改成 ${provider}（在下面的卡片里改路由并保存，插件会自动重新加载）。`,
      allowlistAdd: (route: string) => `建议：把 ${route} 加进 DSH 子代理模型白名单，或在配置里删掉这个档案。`,
      allowlistInvalid: (error: string) => `DSH 子代理模型白名单设置已开启但无效：${error}。dsh-swarm 不会派发子代理，派发会直接报错。`,
      allowlistInvalidAdvice: '建议：在 DSH 的子代理设置里至少加一个允许的模型，或关闭模型选择；改完后插件会自动重新加载。',
      catalog: (id: string, route: string, error: string) => `档案 ${id}（${route}）在模型目录里查不到：${error}。思考强度、上下文长度暂按未知处理，派发时不传强度参数。`,
      retrying: (k: number, max: number, at: string | undefined) => `第 ${k}/${max} 次重试${at === undefined ? '进行中' : `在 ${at}`}。`,
      gaveUp: (n: number) => `已重试 ${n} 次仍失败。`,
      retryAdvice: '通常是 DSH 刚启动或插件刚重新加载，供应商还没就绪，会自动恢复，不需要操作。',
      gaveUpAdvice: '建议：① 确认对应的供应商插件已启用；② 核对 provider/model 写法与 DSH 模型设置一致；③ 处理后在会话里运行 /swarm-scores 重新加载档案，或重启 DSH。',
    },
    files: '文件位置', filesIntro: '插件读写的文件。显示的是展开 $DSH_HOME 和 ~ 之后的真实路径。',
    fileNames: { home: 'DSH 数据目录（$DSH_HOME）', patch: '当前 profile 的配置补丁（cordis.patch.yml）', usage: '全局用量累计（usage.json）', ledger: '调度台账', log: '插件日志（plugin.log.jsonl）', litellm: 'LiteLLM 价格缓存', modelsdev: 'models.dev 模型身份缓存', epoch: 'Epoch 缓存', terminalbench: 'Terminal-Bench 缓存', arcprize: 'ARC Prize 缓存', lechmazur: 'lechmazur 写作榜缓存', opencompass: 'OpenCompass 缓存', versions: '版本监测缓存' },
    otherFiles: '其他文件',
    exists: '存在', missing: '不存在',
    notes: { memory: '没有配置文件，只记在内存里。', off: '日志文件已关闭（log.file 为空），不写文件。', relative: '相对路径，按每个会话根代理的工作目录解析；这次运行还没有会话用到它。', unknown: '宿主没有报告这个路径。' },
    written: '配置写法：', copy: '复制路径', open: '打开',
    notices: { 'copied': '已复制', 'copy-failed': '复制失败', 'opened': '已打开', 'open-failed': '打不开' },
  },
  en: {
    title: 'Model profiles',
    changed: (n: number) => `${n} changed`,
    unsaved: 'Unsaved',
    legend: {
      title: 'Source tag legend',
      intro: 'The tag after each value on a card says where the value came from. A hand-written value can be edited in place; for an automatic one, use Make hand-written first, which writes its current value into the config.',
      meaning: 'Meaning', edit: 'Editable?',
    },
    cards: 'Profile cards', configuredGroup: 'Profiles written in the config', generatedGroup: 'Generated profiles (not in the config)',
    blocks: { route: 'Route and tier', price: 'Price and time-of-use periods', strengths: 'Strengths', cache: 'Cache hit ratio', limits: 'Effort and concurrency', watch: 'Version watch' },
    intro: 'One card per model profile; every value shows its source. Hand-written values can be edited in place; for an automatic value, "Make hand-written" writes its current value into the config. Profile edits are saved in this section on their own, and saving reloads the plugin.',
    generated: 'The config has no hand-written profile; the ones below are generated from the Host subagent model whitelist. The first save writes their ids and routes into the config, after which whitelist changes no longer reach the profiles. To follow the whitelist automatically, turn on "Profiles follow the Host allowlist" under the switches above.',
    followNote: '"Profiles follow the Host allowlist" is on: every whitelist route has a profile, and a written profile overrides the generated one for the same route (provider and model both equal). For a generated card, use Make hand-written first; saving then writes only that profile\'s id and route into the config, and the others keep following the whitelist. A written profile whose route is not in the whitelist is marked Offline and listed last.',
    routing: 'Task types live under the taskTypes key of the dsh-swarm config; preferred and fallback profiles and the default tier per task type live under routing (keyed by task type id). Neither is edited on this page; see the plugin examples/.',
    unavailable: 'Profile data is unavailable: the plugin is off or reloading, or this is a remote page. The switches above still work.',
    loading: 'Loading profiles…',
    none: 'No profiles: the config has none and the Host whitelist is empty.',
    adopt: 'Make hand-written', reset: 'Back to automatic', cancel: 'Cancel', notSet: 'Not set', resetting: 'Automatic again after saving', removing: 'Removed after saving',
    offline: 'Offline', offlineHint: 'The route of this profile is not in the Host subagent model whitelist, so it is not used for dispatch; the config is untouched. Change the route to a whitelisted model, or delete the profile.',
    duplicate: 'Repeated route', duplicateHint: 'An earlier profile already uses this route; while following the whitelist this profile is ignored. Give it another route, or delete it.',
    remove: 'Delete profile', removeToAuto: 'Delete (back to generated)', removeAfterSave: 'Deleted after saving', removeToAutoAfterSave: 'Back to generated after saving', undo: 'Undo',
    removeAllOffline: (n: number) => `Delete all offline profiles (${n})`,
    confirmTitle: (n: number) => `Delete these ${n} profile(s)?`,
    confirmToAuto: 'A profile whose route is in the whitelist comes back as a generated one.',
    confirmNote: 'Their version-watch settings are deleted too. After Delete, the change still takes effect only when you save.',
    confirmYes: 'Delete', confirmNo: 'Keep',
    addTitle: 'Add a profile', addRoute: 'Pick a whitelist route without a profile…', addId: 'Profile id', addButton: 'Add', addAfterSave: 'Added after saving',
    addIdError: { 'no-route': 'Pick a route first.', 'empty': 'The id cannot be empty.', 'taken': 'This id is already in use.' } as Record<string, string>,
    on: 'On', off: 'Off', disabled: 'Disabled', auto: 'Generated',
    route: 'Route', enabled: 'Enabled', tier: 'Tier', cost: 'Relative cost', price: 'Price (USD per million tokens)',
    priceKeys: { input: 'Input', output: 'Output', cacheRead: 'Cache read', cacheWrite: 'Cache write' },
    strengths: 'Strengths (0–5)', cacheHitRatio: 'Cache hit ratio (0–1)', efforts: 'Reasoning efforts', maxConcurrent: 'Concurrency cap',
    effortsHint: 'Separate with commas or spaces, least to greatest.', maxHint: 'Subagents this profile may run at once, on top of the tier cap; unset means only the tier cap applies.',
    calls: (n: number) => `${n} calls`,
    effective: (pct: string, cost: number) => `Relative cost folded at cache hit ratio ${pct}: ${cost} (routing uses this; the tier stays)`,
    unmeasured: (u: { reason: string; calls: number; min: number }) => u.reason === 'no-input' ? `${u.calls} recorded calls carry no input tokens; no ratio can be computed` : `Fewer than ${u.min} measured calls (${u.calls} so far); not used`,
    periods: 'Time-of-use periods (read only; once the price is hand-written, edit them under "Time-of-use pricing" below)', now: 'Now',
    priceBlocked: 'This price has periods with a separate weekday time zone, which a hand-written price cannot express; it can only keep using the online price.',
    tou: 'Time-of-use pricing',
    touOn: 'On: a hand-written price with periods. The base price applies outside every period; each period below has its own prices and time windows.',
    touOff: 'Off: one hand-written price all day; saving writes no periods or label and removes any that exist.',
    baseLabel: 'Base price name (label)', periodLabel: 'Period name', period: 'Period', addPeriod: 'Add period', removePeriod: 'Remove period',
    windows: 'Time windows', addWindow: 'Add time window', removeWindow: 'Remove', from: 'From HH:MM', to: 'To HH:MM',
    days: 'Weekdays: 1–7 or mon…sun, empty = every day', zone: 'Time zone, empty = UTC', noWindow: 'Each period needs at least one time window.',
    routeReadOnly: 'The Host reports no subagent model whitelist, or it is invalid; change the route in the config file.', routeOutside: ' (not in the whitelist)',
    addStrength: 'Add a strength…', watch: 'Version watch', addWatch: 'Add version watch', removeWatch: 'Remove version watch',
    watchFamily: 'family (model base name)', watchModelsDev: 'modelsDev (provider id/model id)',
    watchHint: 'Stored under leaderboards.versions.watch; only used while upstream version watch is enabled. family is required.',
    invalid: { number: 'Enter a number ≥ 0', ratio: 'Enter a number from 0 to 1', natural: 'Enter a whole number ≥ 0', score: 'Enter a number from 0 to 5', text: 'Required', other: 'Not valid' },
    save: 'Save model profiles', saving: 'Saving…', discard: 'Discard', hasInvalid: 'Some values are not valid; fix them to save.',
    blocked: 'Switches and numbers has unsaved changes; save that block first.', failed: 'The save was refused: ',
    punct: { colon: ': ', semi: '; ', stop: '. ' },
    reason: (code: string, p: SaveParams): string | undefined => {
      switch (code) {
        case 'bad-json': return 'The request body is not valid JSON.'
        case 'bad-op': return 'Invalid edit.'
        case 'bad-key': return `Invalid config key: ${p.key}.`
        case 'replace-profiles': return 'The whole profiles list cannot be replaced.'
        case 'profiles-not-list': return 'profiles in the config is not a list (it may be an expression); edit the config file directly.'
        case 'profile-exists': return `Profile ${p.id} is already in the config and cannot be replaced as a whole.`
        case 'new-profile-needs-route': return `New profile ${p.id} needs an id and a route (provider, model).`
        case 'profile-extra-key': return `The settings page does not write ${p.key} of a profile.`
        case 'profile-missing': return `Profile ${p.id} is not in the config.`
        case 'profile-id-locked': return 'A profile id cannot be changed on the settings page.'
        case 'profile-key-forbidden': return `The settings page does not change ${p.key} of a profile.`
        case 'route-required': return 'route is required and cannot be cleared.'
        case 'watch-keys': return `The settings page only changes ${keyList(p.keys, ', ')} of a version watch.`
        case 'watch-needs-family': return 'A version watch needs family (the model base name).'
        case 'watch-keys-write': return `The settings page only writes ${keyList(p.keys, ', ')} of a version watch.`
        case 'watch-exists': return `Profile ${p.id} already has a version watch and it cannot be replaced as a whole.`
        case 'watch-value-text': return `${p.key} of a version watch must be non-empty text.`
        case 'bad-path': return `Profile settings only change profiles and ${p.allowed}, not ${p.path === '' || p.path === undefined ? '(empty path)' : p.path}.`
        case 'no-editor': return 'This profile cannot save its config: the Host provides no configEditor, or dsh-swarm is not an entry of the profile.'
        case 'no-ops': return 'There is nothing to save.'
        case 'too-many-ops': return `A save takes at most ${p.max} edits.`
        default: return undefined
      }
    },
    log: {
      title: 'Plugin log',
    on: (path: string, size: string, total: string) => `Log file: ${path}. It records the plugin's own notices and warnings, such as price tables, boards, version watch, usage accounting and settings saves. The same warning is recorded once per 24 hours. Only the latest ${LOG_LIMIT} are shown, newest first. When the file passes ${size} it is renamed to .1; one old file is kept and a new file starts empty, so the log holds about ${total} at most. The warning count beside the title counts distinct warnings of the last 24 hours.`,
      off: 'The log file is off (log.file is empty): messages go to the Host log only, so there is nothing to show here.',
      all: 'All', warnOnly: 'Warnings only',
      count: (n: number, warnings: number) => `${n} ${n === 1 ? 'entry' : 'entries'}, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`,
      none: 'No log entries yet.', noWarn: 'No warnings.',
      info: 'Info', warn: 'Warning',
      badge: (n: number) => `${n} ${n === 1 ? 'warning' : 'warnings'}`,
    },
    notice: {
      badge: (n: number) => `${n} route ${n === 1 ? 'issue' : 'issues'}`,
      allowlist: (id: string, route: string) => `Profile ${id} (written in the dsh-swarm config) has route ${route}, which is not in the DSH subagent model allowlist. Dispatch skips it, so every task goes to other profiles.`,
      allowlistSuggest: (to: string, provider: string) => `Suggestion: the allowlist has ${to}; change this profile's provider to ${provider} (change the route in the card below and save; the plugin reloads by itself).`,
      allowlistAdd: (route: string) => `Suggestion: add ${route} to the DSH subagent model allowlist, or remove this profile in the config.`,
      allowlistInvalid: (error: string) => `The DSH subagent model allowlist setting is on but invalid: ${error}. dsh-swarm will not dispatch subagents; dispatching fails right away.`,
      allowlistInvalidAdvice: 'Suggestion: in the DSH subagent settings, allow at least one model or turn model selection off; the plugin reloads by itself afterwards.',
      catalog: (id: string, route: string, error: string) => `Profile ${id} (${route}) cannot be resolved in the model catalog: ${error}. Reasoning efforts and context length are treated as unknown for now, and no effort is passed when dispatching.`,
      retrying: (k: number, max: number, at: string | undefined) => `Retry ${k}/${max} ${at === undefined ? 'is running' : `at ${at}`}.`,
      gaveUp: (n: number) => `Still failing after ${n} retries.`,
      retryAdvice: 'This usually means DSH has just started or the plugin has just reloaded and the provider is not ready yet. It recovers by itself; nothing to do.',
      gaveUpAdvice: 'Suggestion: (1) check that the provider plugin is enabled; (2) check that provider/model match the DSH model settings; (3) after fixing, run /swarm-scores in a session to reload the profiles, or restart DSH.',
    },
    files: 'File locations', filesIntro: 'Files the plugin reads and writes, as real paths with $DSH_HOME and ~ expanded.',
    fileNames: { home: 'DSH data directory ($DSH_HOME)', patch: 'Config patch of the active profile (cordis.patch.yml)', usage: 'Global usage totals (usage.json)', ledger: 'Dispatch ledger', log: 'Plugin log (plugin.log.jsonl)', litellm: 'LiteLLM price cache', modelsdev: 'models.dev identity cache', epoch: 'Epoch cache', terminalbench: 'Terminal-Bench cache', arcprize: 'ARC Prize cache', lechmazur: 'lechmazur Writing cache', opencompass: 'OpenCompass cache', versions: 'Version-watch cache' },
    otherFiles: 'Other files',
    exists: 'Exists', missing: 'Missing',
    notes: { memory: 'No file configured; kept in memory only.', off: 'The log file is off (log.file is empty); nothing is written.', relative: 'Relative path, resolved against each session\'s root working directory; no session has used it in this run.', unknown: 'The Host did not report this path.' },
    written: 'In the config: ', copy: 'Copy path', open: 'Open',
    notices: { 'copied': 'Copied', 'copy-failed': 'Copy failed', 'opened': 'Opened', 'open-failed': 'Could not open' },
  },
} as const

/** Element ids of the two sections, for the page's jump links. */
export const PROFILES_ANCHOR = 'dsh-swarm-profiles'
export const FILES_ANCHOR = 'dsh-swarm-files'
/** Class of the profile save; the page's stylesheet draws it like the Host form's save. */
export const SAVE_CLASS = 'dsh-swarm-save'
export const LOG_ANCHOR = 'dsh-swarm-log'

const routeText = (r: RouteValue | undefined): string => r ? `${r.provider}/${r.model}` : ''

/** Local time to the second, `2026-12-15 23:33:08`; a time that does not parse is shown as written. */
export function formatLogTime(at: string): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return at
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

/** `1048576` → `1 MiB`; below 1 KiB the bytes as they are. */
export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${Number((n / 1024 / 1024).toFixed(1))} MiB`
  if (n >= 1024) return `${Number((n / 1024).toFixed(1))} KiB`
  return `${n} B`
}

/** Local time of day to the second, `23:33:08`. */
export function formatClock(ms: number): string {
  const d = new Date(ms)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

/** What a route notice says and what to do about it, in the page language. */
export function routeNoticeLines(n: RouteNotice, l: Lang): { what: string; advice: string } {
  const t = PROFILE_COPY[l].notice
  if (n.kind === 'allowlist-invalid') return { what: t.allowlistInvalid(n.error), advice: t.allowlistInvalidAdvice }
  const route = routeText(n.route)
  if (n.kind === 'allowlist') return { what: t.allowlist(n.profile, route), advice: n.suggest ? t.allowlistSuggest(routeText(n.suggest), n.suggest.provider) : t.allowlistAdd(route) }
  const state = n.gaveUp ? t.gaveUp(n.attempt) : t.retrying(n.attempt + 1, n.max, n.nextAt === undefined ? undefined : formatClock(n.nextAt))
  return { what: `${t.catalog(n.profile, route, n.error)}${l === 'zh' ? '' : ' '}${state}`, advice: n.gaveUp ? t.gaveUpAdvice : t.retryAdvice }
}

export function createProfileSections(h: H, tokens: SectionTokens) {
  const { C, F, kit } = tokens
  const field = { fontSize: F.body, padding: '2px 6px', borderRadius: 6, border: `1px solid ${C.border2}`, background: C.field, color: C.fieldText, boxSizing: 'border-box' }
  const S = {
    intro: { fontSize: F.small, color: C.secondary, margin: '0 0 8px', lineHeight: 1.6 },
    card: { border: `1px solid ${C.border1}`, borderRadius: 8, padding: '8px 12px', margin: '8px 0' },
    head: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', paddingBottom: 4 },
    sub: { fontSize: F.small, color: C.tertiary },
    row: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', padding: '4px 0', borderTop: `1px solid ${C.border1}` },
    legendTag: { margin: 0, paddingTop: 2 },
    legendText: { margin: 0, fontSize: F.small, color: C.secondary, lineHeight: 1.5 },
    name: { fontSize: F.body, minWidth: '9em' },
    indent: { fontSize: F.body, minWidth: '8em', paddingLeft: '1em', boxSizing: 'border-box' },
    value: { fontSize: F.body },
    badge: { fontSize: F.tiny, color: C.secondary, padding: '0 6px', borderRadius: 4, border: `1px solid ${C.border2}`, whiteSpace: 'nowrap' },
    link: { fontSize: F.small, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: C.link },
    input: { ...field, width: '6em' },
    wide: { ...field, width: '18em', maxWidth: '100%' },
    select: { ...field },
    option: { background: C.field, color: C.fieldText },
    hint: { fontSize: F.small, color: C.tertiary, lineHeight: 1.5, flexBasis: '100%' },
    warn: { fontSize: F.small, color: C.warn },
    notice: { border: `1px solid ${C.warn}`, borderRadius: 8, padding: '8px 12px', margin: '0 0 8px' },
    noticeItem: { padding: '2px 0' },
    noticeWhat: { fontSize: F.small, color: C.warn, lineHeight: 1.5 },
    noticeAdvice: { fontSize: F.small, color: C.secondary, lineHeight: 1.5 },
    path: { fontFamily: 'var(--font-mono, monospace)', fontSize: F.code, wordBreak: 'break-all' },
    actions: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '16px 0 8px' },
    tabOn: { fontSize: F.small, background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: C.fieldText, fontWeight: 600, textDecoration: 'underline' },
    logList: { listStyle: 'none', margin: 0, padding: 0, maxHeight: '32em', overflowY: 'auto' },
    logRow: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', padding: '4px 0 4px 8px', borderTop: `1px solid ${C.border1}`, borderLeft: `3px solid ${C.border1}` },
    logRowWarn: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', padding: '4px 0 4px 8px', borderTop: `1px solid ${C.border1}`, borderLeft: `3px solid ${C.warn}` },
    logTime: { fontSize: F.small, color: C.tertiary, whiteSpace: 'nowrap', fontFamily: 'var(--font-mono, monospace)' },
    logTagWarn: { fontSize: F.tiny, color: C.warn, padding: '0 6px', borderRadius: 4, border: `1px solid ${C.warn}`, whiteSpace: 'nowrap' },
    logText: { fontSize: F.small, color: C.fieldText, flex: '1 1 20em', minWidth: 0, wordBreak: 'break-word' },
  } as const

  type Copy = typeof PROFILE_COPY[Lang]

  function badge(v: ProfileFieldView, l: Lang, t: Copy): unknown {
    const parts = [SOURCE_LABELS[v.source][l === 'zh' ? 0 : 1]]
    if (v.detail) parts.push(v.detail)
    if (v.calls !== undefined) parts.push(t.calls(v.calls))
    if (v.unmeasured) parts.push(t.unmeasured(v.unmeasured))
    return h('span', { key: 'source', style: S.badge, 'data-source': v.source }, parts.join(' · '))
  }

  function shown(kind: ProfileFieldKind | undefined, value: unknown, t: Copy): string {
    if (value === undefined || value === null) return t.notSet
    if (kind === 'boolean') return value === true ? t.on : t.off
    if (kind === 'route') return routeText(value as RouteValue)
    if (Array.isArray(value)) return value.length > 0 ? value.join(', ') : t.notSet
    if (kind === 'ratio' && typeof value === 'number') return formatPercent(value)
    return String(value)
  }

  function invalidText(kind: ProfileFieldKind | undefined, t: Copy): string {
    return kind === 'number' || kind === 'ratio' || kind === 'natural' || kind === 'score' || kind === 'text' ? t.invalid[kind] : t.invalid.other
  }

  /** The control of one typed field: a select for the tier, a text input otherwise (switches are drawn by `fieldRow`). */
  function control(form: ProfileForm, id: string, key: string, label: string, v: ProfileFieldView, disabled: boolean, reactKey = 'control'): unknown {
    const kind = fieldKind(key)
    if (kind === 'tier') {
      return h('select', { key: reactKey, 'aria-label': label, style: S.select, value: String(v.value ?? ''), disabled, onChange: (e: TextEvent) => form.edit(id, key, e.target.value) },
        ...TIERS.map(o => h('option', { key: o, value: o, style: S.option }, o)))
    }
    const numeric = kind === 'number' || kind === 'ratio' || kind === 'natural' || kind === 'score'
    return h('input', {
      key: reactKey, type: 'text', inputMode: numeric ? 'decimal' : 'text', 'aria-label': label, style: numeric ? S.input : S.wide, value: v.text, disabled,
      spellCheck: false, 'aria-invalid': v.invalid || undefined, onChange: (e: TextEvent) => form.edit(id, key, e.target.value),
    })
  }

  /** Links after a value: reset a written key, cancel a draft, or adopt an automatic value. */
  function actions(form: ProfileForm, row: ProfileRow, key: string, v: ProfileFieldView, disabled: boolean, t: Copy, resetKey = key): unknown[] {
    if (disabled) return []
    const written = row.fields[key]?.written === true
    const draft = form.hasDraft(row.id, key)
    return [
      v.editable && written && !v.resetting ? h('button', { key: 'reset', type: 'button', style: S.link, onClick: () => form.reset(row.id, resetKey) }, t.reset) : null,
      draft ? h('button', { key: 'cancel', type: 'button', style: S.link, onClick: () => form.unstage(row.id, key) }, t.cancel) : null,
      !v.editable && !v.resetting && form.canAdopt(row.id, key) ? h('button', { key: 'adopt', type: 'button', style: S.link, 'data-adopt': key, onClick: () => form.adopt(row.id, key) }, t.adopt) : null,
    ]
  }

  function fieldRow(form: ProfileForm, row: ProfileRow, key: string, label: string, disabled: boolean, l: Lang, t: Copy, opts: { hint?: string; indent?: boolean } = {}): unknown {
    const v = form.view(row.id, key)
    const kind = fieldKind(key)
    const state = row.fields[key]
    // A switch is always a control: flipping it is the edit. Flipping an unwritten switch back to its
    // automatic value drops the draft, so the default is not written into the config.
    const direct = kind === 'boolean'
    const toggle = (value: boolean): void => {
      if (state?.written !== true && value === state?.value) form.unstage(row.id, key)
      else form.edit(row.id, key, value)
    }
    const body = v.resetting ? h('span', { key: 'value', style: S.sub }, t.resetting)
      : direct ? h(tokens.Switch, { key: 'control', label, checked: v.value === true, disabled, onChange: toggle })
        : v.editable ? control(form, row.id, key, label, v, disabled)
          : h('span', { key: 'value', style: S.value }, shown(kind, v.value, t))
    return h('div', { key, style: S.row, 'data-profile-field': key },
      h('span', { key: 'name', style: opts.indent ? S.indent : S.name }, label),
      body,
      v.resetting ? null : badge(v, l, t),
      ...actions(form, row, key, direct ? { ...v, editable: true } : v, disabled, t),
      v.invalid ? h('span', { key: 'invalid', style: S.warn }, invalidText(kind, t)) : null,
      opts.hint ? h('div', { key: 'hint', style: S.hint }, opts.hint) : null)
  }

  function routeRow(form: ProfileForm, row: ProfileRow, routes: readonly RouteValue[] | null, disabled: boolean, l: Lang, t: Copy): unknown {
    const v = form.view(row.id, 'route')
    const current = v.value as RouteValue | undefined
    let body: unknown
    if (!v.editable || routes === null) body = h('span', { key: 'value', style: S.value }, shown('route', current, t))
    else {
      const list = routes
      const listed = list.findIndex(r => r.provider === current?.provider && r.model === current?.model)
      // The option value is the list position: model ids may contain any character, including `/`.
      const options = list.map((r, i) => h('option', { key: String(i), value: String(i), style: S.option }, routeText(r)))
      if (listed < 0 && current) options.unshift(h('option', { key: 'current', value: '-1', style: S.option }, routeText(current) + t.routeOutside))
      body = h('select', {
        key: 'control', 'aria-label': t.route, style: S.select, value: String(listed), disabled,
        onChange: (e: TextEvent) => { const pick = list[Number(e.target.value)]; if (pick) form.edit(row.id, 'route', pick) },
      }, ...options)
    }
    return h('div', { key: 'route', style: S.row, 'data-profile-field': 'route' },
      h('span', { key: 'name', style: S.name }, t.route),
      body,
      badge(v, l, t),
      // A route cannot be reset (it is required); a generated profile's route is adopted like any automatic value.
      !disabled && form.hasDraft(row.id, 'route') ? h('button', { key: 'cancel', type: 'button', style: S.link, onClick: () => form.unstage(row.id, 'route') }, t.cancel) : null,
      !disabled && !v.editable && routes !== null ? h('button', { key: 'adopt', type: 'button', style: S.link, 'data-adopt': 'route', onClick: () => form.adopt(row.id, 'route') }, t.adopt) : null,
      routes === null ? h('div', { key: 'hint', style: S.hint }, t.routeReadOnly) : null)
  }

  /** The mode switch of a hand-written price and, with it on, the base label and the editable periods. */
  function touEditor(form: ProfileForm, row: ProfileRow, _l: Lang, t: Copy): unknown {
    const id = row.id
    const d = form.touDraft(id)
    const text = (key: string, label: string, value: string, ok: boolean, onChange: (v: string) => void, style: unknown = S.input): unknown =>
      h('input', { key, type: 'text', 'aria-label': label, title: label, placeholder: label, style, value, spellCheck: false, 'aria-invalid': ok ? undefined : true, onChange: (e: TextEvent) => onChange(e.target.value) })
    const link = (key: string, label: string, onClick: () => void): unknown => h('button', { key, type: 'button', style: S.link, onClick }, label)
    const body = !d.on ? [h('div', { key: 'off', style: S.hint }, t.touOff)] : [
      h('div', { key: 'on', style: S.hint }, t.touOn),
      h('div', { key: 'base', style: S.row }, h('span', { key: 'name', style: S.sub }, t.baseLabel), text('base', t.baseLabel, d.label, true, v => form.setTouLabel(id, v))),
      ...d.periods.map((p, i) => {
        const ok = periodOk(p)
        return h('div', { key: `period-${i}`, style: S.row, 'data-profile-period': String(i) },
          h('span', { key: 'name', style: S.sub }, `${t.period} ${i + 1}`),
          text('label', t.periodLabel, p.label, true, v => form.setPeriod(id, i, 'label', v), S.wide),
          ...PRICE_KEYS.flatMap(k => [h('span', { key: `${k}-name`, style: S.sub }, t.priceKeys[k]), text(k, `${t.period} ${i + 1} ${t.priceKeys[k]}`, p[k], ok[k], v => form.setPeriod(id, i, k, v))]),
          link('remove', t.removePeriod, () => form.removePeriod(id, i)),
          ...p.windows.map((w, j) => {
            const wk = windowOk(w)
            return h('div', { key: `window-${j}`, style: S.row, 'data-profile-window': `${i}-${j}` },
              h('span', { key: 'name', style: S.indent }, `${t.windows} ${j + 1}`),
              text('from', t.from, w.from, wk.from, v => form.setWindow(id, i, j, 'from', v)),
              text('to', t.to, w.to, wk.to, v => form.setWindow(id, i, j, 'to', v)),
              text('days', t.days, w.days, wk.days, v => form.setWindow(id, i, j, 'days', v)),
              text('zone', t.zone, w.timezone, wk.timezone, v => form.setWindow(id, i, j, 'timezone', v)),
              link('remove', t.removeWindow, () => form.removeWindow(id, i, j)))
          }),
          !ok.windows ? h('span', { key: 'no-window', style: S.warn }, t.noWindow) : null,
          link('add-window', t.addWindow, () => form.addWindow(id, i)))
      }),
      h('div', { key: 'add', style: S.row }, link('add-period', t.addPeriod, () => form.addPeriod(id))),
    ]
    return h('div', { key: 'tou', style: S.row, 'data-profile-tou': d.on ? 'on' : 'off' },
      h(tokens.Switch, { key: 'switch', label: t.tou, checked: d.on, disabled: false, onChange: (on: boolean) => form.setTou(id, on) }),
      ...body)
  }

  /** The four prices on one row: they share a source and are adopted or reset together. */
  function priceRow(form: ProfileForm, row: ProfileRow, disabled: boolean, l: Lang, t: Copy): unknown {
    const views = PRICE_KEYS.map(k => ({ k, v: form.view(row.id, `price.${k}`) }))
    const first = views[0]!.v
    const written = row.fields['price.input']?.written === true
    const cells = first.resetting ? [h('span', { key: 'value', style: S.sub }, t.resetting)] : views.flatMap(({ k, v }) => [
      h('span', { key: `${k}-name`, style: S.sub }, t.priceKeys[k]),
      first.editable ? control(form, row.id, `price.${k}`, `${t.price} ${t.priceKeys[k]}`, v, disabled, `${k}-control`) : h('span', { key: `${k}-value`, style: S.value }, shown('number', v.value, t)),
    ])
    const invalid = views.find(x => x.v.invalid)
    const periods = row.periods.map(p => `${p.label} ${p.input}/${p.output} · ${p.windows.join('; ')}`)
    return h('div', { key: 'price', style: S.row, 'data-profile-field': 'price' },
      h('span', { key: 'name', style: S.name }, t.price),
      ...cells,
      first.resetting ? null : badge(first, l, t),
      !disabled && written && !first.resetting ? h('button', { key: 'reset', type: 'button', style: S.link, onClick: () => form.reset(row.id, 'price') }, t.reset) : null,
      !disabled && form.hasDraft(row.id, 'price') ? h('button', { key: 'cancel', type: 'button', style: S.link, onClick: () => form.unstage(row.id, 'price') }, t.cancel) : null,
      !disabled && !first.editable && !first.resetting && form.canAdopt(row.id, 'price.input') ? h('button', { key: 'adopt', type: 'button', style: S.link, 'data-adopt': 'price', onClick: () => form.adopt(row.id, 'price.input') }, t.adopt) : null,
      invalid ? h('span', { key: 'invalid', style: S.warn }, t.invalid.number) : null,
      periods.length > 0 && !(first.editable && !first.resetting && !disabled) ? h('div', { key: 'periods', style: S.hint, 'data-profile-periods': '' }, `${t.periods}${t.punct.colon}${row.baseLabel ?? ''} ${shown('number', row.fields['price.input']?.value, t)}/${shown('number', row.fields['price.output']?.value, t)}${t.punct.semi}${periods.join(t.punct.semi)}${row.now ? `${t.punct.stop}${t.now}${t.punct.colon}${row.now.label} ${row.now.input}/${row.now.output}` : ''}`) : null,
      !disabled && first.editable && !first.resetting ? touEditor(form, row, l, t) : null,
      row.priceBlocked ? h('div', { key: 'blocked', style: S.hint }, t.priceBlocked) : null)
  }

  function strengthRows(form: ProfileForm, row: ProfileRow, known: readonly string[], disabled: boolean, l: Lang, t: Copy): unknown[] {
    const keys = [...Object.keys(row.fields).filter(k => k.startsWith('strengths.')), ...form.added(row.id, 'strengths.')]
    const free = known.filter(k => !keys.includes(`strengths.${k}`))
    return [
      h('div', { key: 'strengths', style: S.row, 'data-profile-field': 'strengths' },
        h('span', { key: 'name', style: S.name }, t.strengths),
        free.length > 0 && !disabled ? h('select', {
          key: 'add', 'aria-label': t.addStrength, style: S.select, value: '',
          onChange: (e: TextEvent) => { if (e.target.value) form.edit(row.id, `strengths.${e.target.value}`, '') },
        }, h('option', { key: '', value: '', style: S.option }, t.addStrength), ...free.map(k => h('option', { key: k, value: k, style: S.option }, k))) : null),
      ...keys.map(k => fieldRow(form, row, k, k.slice('strengths.'.length), disabled, l, t, { indent: true })),
    ]
  }

  function watchRow(form: ProfileForm, row: ProfileRow, disabled: boolean, t: Copy): unknown {
    const family = form.view(row.id, 'watch.family')
    const dev = form.view(row.id, 'watch.modelsDev')
    const open = row.watch !== undefined || form.hasDraft(row.id, 'watch')
    let body: unknown[]
    if (!open) body = disabled ? [] : [h('button', { key: 'add', type: 'button', style: S.link, onClick: () => form.edit(row.id, 'watch.family', '') }, t.addWatch)]
    else if (family.resetting) body = [h('span', { key: 'value', style: S.sub }, t.removing), disabled ? null : h('button', { key: 'cancel', type: 'button', style: S.link, onClick: () => form.unstage(row.id, 'watch') }, t.cancel)]
    else {
      body = [
        h('span', { key: 'family-name', style: S.sub }, t.watchFamily),
        control(form, row.id, 'watch.family', t.watchFamily, family, disabled, 'family'),
        h('span', { key: 'dev-name', style: S.sub }, t.watchModelsDev),
        h('input', { key: 'dev', type: 'text', 'aria-label': t.watchModelsDev, style: S.wide, value: dev.text, disabled, spellCheck: false, onChange: (e: TextEvent) => form.edit(row.id, 'watch.modelsDev', e.target.value) }),
        disabled ? null : row.watch !== undefined
          ? h('button', { key: 'remove', type: 'button', style: S.link, onClick: () => form.reset(row.id, 'watch') }, t.removeWatch)
          : h('button', { key: 'cancel', type: 'button', style: S.link, onClick: () => form.unstage(row.id, 'watch') }, t.cancel),
        family.invalid ? h('span', { key: 'invalid', style: S.warn }, t.invalid.text) : null,
        h('div', { key: 'hint', style: S.hint }, t.watchHint),
      ]
    }
    return h('div', { key: 'watch', style: S.row, 'data-profile-field': 'watch' }, h('span', { key: 'name', style: S.name }, t.watch), ...body)
  }

  /** A fifth-level block of a card: a small heading over the rows that belong together. */
  function sub(key: string, title: string, ...children: unknown[]): unknown {
    return h('div', { key, style: kit.styles.block5, 'data-profile-block': key }, kit.heading(5, title), ...children)
  }

  function card(form: ProfileForm, row: ProfileRow, routes: readonly RouteValue[] | null, known: readonly string[], disabled: boolean, l: Lang, t: Copy): unknown {
    const enabled = form.view(row.id, 'enabled').value !== false
    const removing = form.isRemoving(row.id)
    // Following the allowlist, deleting a written profile whose route is listed brings back the generated one.
    const toAuto = form.snapshot()?.followHost === true && row.configured && !row.offline && !row.duplicate
    const head = h('div', { key: 'head', style: S.head },
      kit.heading(4, row.label, { key: 'title' }),
      row.label !== row.id ? h('span', { key: 'id', style: S.sub }, row.id) : null,
      enabled ? null : h('span', { key: 'off', style: S.badge }, t.disabled),
      row.configured ? null : h('span', { key: 'auto', style: S.badge }, t.auto),
      row.offline ? h('span', { key: 'offline', style: { ...S.badge, color: C.warn, borderColor: C.warn }, 'data-profile-offline': '' }, t.offline) : null,
      row.duplicate ? h('span', { key: 'duplicate', style: { ...S.badge, color: C.warn, borderColor: C.warn }, 'data-profile-duplicate': '' }, t.duplicate) : null,
      row.configured && !removing && !disabled ? h('button', { key: 'remove', type: 'button', style: S.link, 'data-remove-profile': row.id, onClick: () => form.askRemove([row.id]) }, toAuto ? t.removeToAuto : t.remove) : null)
    if (removing) {
      return h('div', { key: row.id, style: { ...S.card, opacity: 0.7 }, 'data-profile': row.id, 'data-profile-removing': '' }, head,
        h('div', { key: 'removing', style: S.row },
          h('span', { key: 'text', style: S.sub }, toAuto ? t.removeToAutoAfterSave : t.removeAfterSave),
          disabled ? null : h('button', { key: 'undo', type: 'button', style: S.link, onClick: () => form.unremove(row.id) }, t.undo)))
    }
    return h('div', { key: row.id, style: S.card, 'data-profile': row.id },
      head,
      row.offline ? h('div', { key: 'offline-hint', style: S.hint, 'data-profile-offline-hint': '' }, t.offlineHint) : null,
      row.duplicate ? h('div', { key: 'duplicate-hint', style: S.hint }, t.duplicateHint) : null,
      sub('route', t.blocks.route,
        fieldRow(form, row, 'enabled', t.enabled, disabled, l, t),
        routeRow(form, row, routes, disabled, l, t),
        fieldRow(form, row, 'tier', t.tier, disabled, l, t),
        fieldRow(form, row, 'cost', t.cost, disabled, l, t),
        row.effective ? h('div', { key: 'effective', style: S.hint, 'data-profile-effective': '' }, t.effective(formatPercent(row.effective.hitRatio), row.effective.cost)) : null),
      sub('price', t.blocks.price, priceRow(form, row, disabled, l, t)),
      sub('strengths', t.blocks.strengths, ...strengthRows(form, row, known, disabled, l, t)),
      sub('cache', t.blocks.cache, fieldRow(form, row, 'cacheHitRatio', t.cacheHitRatio, disabled, l, t)),
      sub('limits', t.blocks.limits,
        fieldRow(form, row, 'efforts', t.efforts, disabled, l, t, { hint: t.effortsHint }),
        fieldRow(form, row, 'maxConcurrent', t.maxConcurrent, disabled, l, t, { hint: t.maxHint })),
      sub('watch', t.blocks.watch, watchRow(form, row, disabled, t)))
  }

  /** What every source tag on a card means and whether its value can be edited, in three clusters. */
  function legend(l: Lang, t: Copy): unknown {
    const i = l === 'zh' ? 0 : 1
    return kit.fold({
      key: 'legend', level: 2, title: t.legend.title, attrs: { 'data-source-legend-section': '' },
      children: [
        h('p', { key: 'intro', style: S.intro }, t.legend.intro),
        ...LEGEND_GROUPS.map(g => h('div', { key: g.id, style: kit.styles.block3, 'data-legend-group': g.id },
          kit.heading(3, i === 0 ? g.zh : g.en),
          h('dl', { key: 'list', style: kit.styles.facts },
            ...g.ids.flatMap(id => [
              h('dt', { key: id + '-tag', style: S.legendTag, 'data-source-legend': id }, h('span', { style: S.badge }, SOURCE_LABELS[id][i])),
              h('dd', { key: id + '-text', style: S.legendText },
                h('div', { key: 'meaning' }, `${t.legend.meaning}${t.punct.colon}${SOURCE_LEGEND[id].meaning[i]}`),
                h('div', { key: 'edit' }, `${t.legend.edit}${t.punct.colon}${SOURCE_LEGEND[id].edit[i]}`)),
            ])))),
      ],
    })
  }

  /** Delete-all button for the offline profiles, and the open delete confirmation with the ids it lists. */
  function removeBar(form: ProfileForm, disabled: boolean, t: Copy): unknown {
    const ids = form.confirmingIds()
    const pending = form.offlineIds().filter(id => !form.isRemoving(id))
    const restores = ids?.some(id => form.row(id)?.offline !== true) === true && form.snapshot()?.followHost === true
    return h('div', { key: 'remove-bar', 'data-profile-remove-bar': '' },
      ids === undefined && pending.length > 0 && !disabled
        ? h('div', { key: 'all', style: S.actions }, h('button', { key: 'button', type: 'button', style: S.link, 'data-remove-all-offline': '', onClick: () => form.askRemove(pending) }, t.removeAllOffline(pending.length)))
        : null,
      ids === undefined ? null : h('div', { key: 'confirm', style: S.notice, role: 'alertdialog', 'data-profile-confirm': '' },
        h('div', { key: 'title', style: S.noticeWhat }, t.confirmTitle(ids.length)),
        h('ul', { key: 'ids', style: { margin: '4px 0', paddingLeft: '1.4em', fontSize: F.small } }, ...ids.map(id => h('li', { key: id, 'data-confirm-id': id }, id))),
        restores ? h('div', { key: 'auto', style: S.noticeAdvice }, t.confirmToAuto) : null,
        h('div', { key: 'note', style: S.noticeAdvice }, t.confirmNote),
        h('div', { key: 'buttons', style: { display: 'flex', gap: 12, paddingTop: 4 } },
          h('button', { key: 'yes', type: 'button', style: { ...S.link, color: C.warn, fontWeight: 600 }, disabled, 'data-confirm-yes': '', onClick: () => form.confirmRemove() }, t.confirmYes),
          h('button', { key: 'no', type: 'button', style: S.link, 'data-confirm-no': '', onClick: () => form.cancelRemove() }, t.confirmNo))))
  }

  /** New profiles staged for saving, and the form that stages one: a route from the allowlist that has no profile, and an id. */
  function addForm(form: ProfileForm, disabled: boolean, t: Copy): unknown {
    const staged = form.additionsStaged()
    const routes = form.addable()
    const d = form.newDraft()
    const err = form.newError()
    const picked = d.route ? routes.findIndex(r => r.provider === d.route!.provider && r.model === d.route!.model) : -1
    return h('div', { key: 'add', 'data-profile-add': '' },
      ...staged.map(a => h('div', { key: `added-${a.id}`, style: S.row, 'data-profile-added': a.id },
        h('span', { key: 'name', style: S.name }, a.id), h('span', { key: 'route', style: S.value }, routeText(a.route)), h('span', { key: 'text', style: S.sub }, t.addAfterSave),
        disabled ? null : h('button', { key: 'undo', type: 'button', style: S.link, onClick: () => form.removeAddition(a.id) }, t.undo))),
      routes.length === 0 ? null : h('div', { key: 'form', style: S.row, 'data-profile-add-form': '' },
        h('span', { key: 'name', style: S.name }, t.addTitle),
        h('select', { key: 'route', 'aria-label': t.addRoute, style: S.select, value: String(picked), disabled, onChange: (e: TextEvent) => { const pick = routes[Number(e.target.value)]; if (pick) form.setNewRoute(pick) } },
          h('option', { key: 'none', value: '-1', style: S.option }, t.addRoute), ...routes.map((r, i) => h('option', { key: String(i), value: String(i), style: S.option }, routeText(r)))),
        h('input', { key: 'id', type: 'text', 'aria-label': t.addId, title: t.addId, placeholder: t.addId, style: S.wide, value: d.id, disabled, spellCheck: false, 'aria-invalid': err === 'empty' || err === 'taken' ? true : undefined, onChange: (e: TextEvent) => form.setNewId(e.target.value) }),
        h('button', { key: 'commit', type: 'button', style: S.link, disabled: disabled || err !== undefined, 'data-profile-add-commit': '', onClick: () => form.commitNew() }, t.addButton),
        err === undefined || (err === 'no-route' && d.route === undefined && d.id === '') ? null : h('span', { key: 'error', style: S.warn }, t.addIdError[err])))
  }

  /**
   * The profile cards with their own save bar. `blocked` = the switches above have unsaved edits: saving
   * here would move the row's revision under them, so the profile save waits until they are saved or dropped.
   */
  function profilesSection(form: ProfileForm, l: Lang, blocked: boolean): unknown {
    const t = PROFILE_COPY[l]
    const shell = form.shell()
    const data = form.snapshot()
    const attrs = { 'data-anchor': PROFILES_ANCHOR, 'data-swarm-section': 'profiles' }
    const note = h('p', { key: 'routing', style: S.intro, 'data-profile-routing-note': '' }, t.routing)
    if (shell.status !== 'ready' || !data) {
      return kit.fold({ key: 'profiles', level: 1, title: t.title, attrs, children: [
        h('p', { key: 'state', style: S.intro, 'data-profile-state': shell.status }, shell.status === 'loading' ? t.loading : t.unavailable), note] })
    }
    const disabled = shell.saving
    const notices = data.routeNotices ?? []
    // At the top of the section: a profile whose route cannot be used changes every dispatch, so it comes before the cards.
    const noticeBox = notices.length === 0 ? null : h('div', { key: 'route-notices', style: S.notice, role: 'status', 'data-route-notices': '' },
      ...notices.map((n, i) => {
        const lines = routeNoticeLines(n, l)
        return h('div', { key: i, style: S.noticeItem, 'data-route-notice': n.kind, 'data-route-notice-profile': 'profile' in n ? n.profile : undefined },
          h('div', { key: 'what', style: S.noticeWhat }, lines.what),
          h('div', { key: 'advice', style: S.noticeAdvice }, lines.advice))
      }))
    const written = data.profiles.reduce((n, row) => n + Object.values(row.fields).filter(x => x.written).length, 0)
    const configured = data.profiles.filter(r => r.configured && !r.offline)
    const generated = data.profiles.filter(r => !r.configured)
    const offline = data.profiles.filter(r => r.offline)
    const listing = (key: string, title: string, rows: ProfileRow[], extra?: unknown): unknown => h('div', { key, style: kit.styles.block3, 'data-profile-group': key },
      kit.heading(3, title), extra ?? null, ...rows.map(row => card(form, row, data.routes, data.strengthKeys, disabled, l, t)))
    return kit.fold({
      key: 'profiles', level: 1, title: t.title, count: written > 0 ? t.changed(written) : undefined, pending: [shell.dirty ? t.unsaved : '', notices.length > 0 ? t.notice.badge(notices.length) : ''].filter(Boolean).join(' · ') || undefined, attrs,
      children: [
        noticeBox,
        h('p', { key: 'intro', style: S.intro }, t.intro),
        legend(l, t),
        kit.fold({ key: 'cards', level: 2, title: t.cards, attrs: { 'data-profile-cards': '' }, children: [
          removeBar(form, disabled, t),
          addForm(form, disabled, t),
          data.profiles.length === 0 ? h('p', { key: 'none', style: S.intro }, t.none) : null,
          configured.length > 0 ? listing('configured', t.configuredGroup, configured) : null,
          generated.length > 0 ? listing('generated', t.generatedGroup, generated, h('p', { key: 'generated', style: S.intro, 'data-profile-generated': '' }, data.followHost === true ? t.followNote : t.generated)) : null,
          // Offline profiles come last, without a heading of their own: the card says it.
          offline.length > 0 ? h('div', { key: 'offline', style: kit.styles.block3, 'data-profile-group': 'offline' }, ...offline.map(row => card(form, row, data.routes, data.strengthKeys, disabled, l, t))) : null,
        ] }),
        h('div', { key: 'actions', style: S.actions, 'data-profile-actions': '' },
          h('button', { key: 'save', type: 'button', className: SAVE_CLASS, disabled: !shell.dirty || shell.invalid || shell.saving || blocked, onClick: () => { void form.save() } }, shell.saving ? t.saving : t.save),
          shell.staged || shell.error !== undefined ? h('button', { key: 'discard', type: 'button', style: S.link, disabled: shell.saving, onClick: () => form.discard() }, t.discard) : null,
          shell.invalid ? h('span', { key: 'invalid', style: S.warn }, t.hasInvalid) : null,
          blocked && shell.dirty ? h('span', { key: 'blocked', style: S.warn }, t.blocked) : null),
        shell.error !== undefined ? h('div', { key: 'error', style: S.warn, role: 'alert', 'data-profile-error': '' }, t.failed + ((shell.errorCode !== undefined ? t.reason(shell.errorCode, shell.errorParams ?? {}) : undefined) ?? shell.error)) : null,
        note,
      ],
    })
  }

  /**
   * The plugin log: filter, counts and the entries (newest first, as the Host sent them). The filter
   * lives in the form and only changes what is listed; the counts always cover every entry read.
   */
  function logSection(form: ProfileForm, l: Lang): unknown {
    const t = PROFILE_COPY[l]
    const lt = t.log
    const log = form.snapshot()?.log
    if (!log) return null
    const shell = form.shell()
    const filter = form.logFilter()
    const warnings = log.entries.filter(e => e.level === 'warn').length
    const shown = filter === 'warn' ? log.entries.filter(e => e.level === 'warn') : log.entries
    const tab = (id: 'all' | 'warn', label: string): unknown => h('button', {
      key: id, type: 'button', style: filter === id ? S.tabOn : S.link, 'aria-pressed': String(filter === id), 'data-log-filter': id, onClick: () => form.setLogFilter(id),
    }, label)
    const entry = (e: { at: string; level: string; text: string }, i: number): unknown => {
      const warn = e.level === 'warn'
      return h('li', { key: i, style: warn ? S.logRowWarn : S.logRow, 'data-log-entry': '', 'data-level': e.level },
        h('span', { key: 'time', style: S.logTime }, formatLogTime(e.at)),
        h('span', { key: 'level', style: warn ? S.logTagWarn : S.badge, 'data-log-level': e.level }, warn ? lt.warn : lt.info),
        h('span', { key: 'text', style: S.logText }, e.text))
    }
    return kit.fold({
      key: 'log', level: 1, title: lt.title, count: log.recentWarnings > 0 ? lt.badge(log.recentWarnings) : undefined,
      attrs: { 'data-anchor': LOG_ANCHOR, 'data-swarm-section': 'log' },
      children: [
    h('p', { key: 'intro', style: S.intro, 'data-log-intro': '' }, log.path === undefined ? lt.off : lt.on(log.path, formatBytes(log.maxBytes), formatBytes(log.maxBytes * 2))),
        h('div', { key: 'bar', style: S.actions, 'data-log-bar': '' },
          tab('all', lt.all), tab('warn', lt.warnOnly),
          h('span', { key: 'count', style: S.sub, 'data-log-count': '' }, lt.count(log.entries.length, warnings))),
        shown.length === 0
          ? h('p', { key: 'none', style: S.intro, 'data-log-empty': '' }, filter === 'warn' && log.entries.length > 0 ? lt.noWarn : lt.none)
          : h('ol', { key: 'list', style: S.logList, 'data-log-list': '' }, ...shown.map(entry)),
      ],
    })
  }

  function fileRow(form: ProfileForm, row: FileRow, index: number, l: Lang, t: Copy): unknown {
    const key = `${row.id}:${index}`
    const notice: Notice | undefined = form.notice(key)
    const path = row.path
    return h('div', { key, style: S.row, 'data-file': row.id },
      h('span', { key: 'name', style: S.name }, t.fileNames[row.id]),
      path === undefined ? null : h('span', { key: 'state', style: row.exists ? S.badge : { ...S.badge, color: C.warn }, 'data-file-exists': String(row.exists === true) }, row.exists ? t.exists : t.missing),
      path === undefined ? null : h('button', { key: 'copy', type: 'button', style: S.link, onClick: () => { void form.copy(key, path) } }, t.copy),
      path !== undefined && row.exists && form.canOpen() ? h('button', { key: 'open', type: 'button', style: S.link, onClick: () => { void form.reveal(key, path) } }, t.open) : null,
      notice ? h('span', { key: 'notice', style: S.sub, role: 'status' }, t.notices[notice]) : null,
      path === undefined ? null : h('div', { key: 'path', style: { ...S.path, flexBasis: '100%' } }, path),
      h('div', { key: 'purpose', style: S.hint, 'data-file-note': row.id }, FILE_NOTES[row.id][l === 'zh' ? 0 : 1]),
      row.note ? h('div', { key: 'note', style: S.hint }, t.notes[row.note]) : null,
      row.configured !== '' && row.configured !== path ? h('div', { key: 'written', style: S.hint }, t.written + row.configured) : null)
  }

  function filesSection(form: ProfileForm, l: Lang): unknown {
    const t = PROFILE_COPY[l]
    const data = form.snapshot()
    if (!data) return null
    const indexed = data.files.map((row, i) => ({ row, i }))
    const known = new Set<string>(FILE_GROUPS.flatMap(g => g.ids))
    const groups = [
      ...FILE_GROUPS.map(g => ({ id: g.id, title: l === 'zh' ? g.zh : g.en, items: indexed.filter(x => g.ids.includes(x.row.id)) })),
      { id: 'other', title: t.otherFiles, items: indexed.filter(x => !known.has(x.row.id)) },
    ].filter(g => g.items.length > 0)
    return kit.fold({
      key: 'files', level: 1, title: t.files, attrs: { 'data-anchor': FILES_ANCHOR, 'data-swarm-section': 'files' },
      children: [
        h('p', { key: 'intro', style: S.intro }, t.filesIntro),
        ...groups.map(g => kit.fold({ key: g.id, level: 2, title: g.title, attrs: { 'data-file-group': g.id }, children: g.items.map(x => fileRow(form, x.row, x.i, l, t)) })),
      ],
    })
  }

  return { profilesSection, logSection, filesSection }
}
