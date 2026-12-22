/**
 * How the settings page is laid out and explained, shared by the browser page and the tests: the one-line
 * purpose of every group, the sub-blocks inside a group (third heading level), the five facts every score
 * source states, the legend of the source tags on the profile cards, and what each file the plugin uses is for.
 * Group ids are those of SETTING_GROUPS in settings-fields.ts; block keys are field paths joined with `.`.
 * Facts of a source follow src/leaderboard/<source>.ts and src/board-settings.ts; a fact the source does not
 * state is not written here.
 */
import { BOARD_DOCS, CACHE_CADENCE, boardFacts } from './board-settings.ts'
import type { SourceFacts } from './board-settings.ts'
import type { FileId, SourceId } from './profile-fields.ts'

export type Pair = [zh: string, en: string]

/** A sub-block of a group: heading, optional paragraphs, the fields it holds and, for a score source, its facts. */
export interface SettingBlock {
  id: string
  zh: string
  en: string
  note?: Pair[]
  keys: string[]
  facts?: SourceFacts
}

/** Paragraphs under each group heading: the first says what the group is for. */
export const GROUP_NOTES: Record<string, Pair[]> = {
  general: [
    ['插件的总开关和提示注入：插件是否运行、主代理收到什么提示、提示用什么语言。', 'The master switch and prompt injection: whether the plugin runs, what the root agent is told, and in which language.'],
  ],
  guard: [
    ['管原生 subagent 调用：违反档案规则的调用是提醒、拦截还是放行，以及要不要让所有子代理都改走 swarm_delegate。', 'Controls native subagent calls: remind, block or allow a call that breaks the profile rules, and whether every subagent must go through swarm_delegate.'],
  ],
  routing: [
    ['选档和排队：每档同时能跑几个子代理，档位满了怎么办，供应商出故障时怎么改派，档案缺的信息从哪里补。', 'Picking and queueing: how many subagents each tier runs at once, what happens when a tier is full, how a provider failure is handled, and where missing profile data is filled from.'],
  ],
  effort: [
    ['管思考强度（reasoning effort）：强度怎么折成成本，下级强度怎么限制，高强度子代理有几个名额。', 'Controls reasoning effort: how an effort turns into cost, how the effort of a child is capped, and how many high-effort subagents may run.'],
  ],
  prices: [
    ['决定档案的价格从哪来。价格用来定档位（cheap / standard / strong）和相对成本；手写的价格永远优先于在线价格。', 'Decides where the price of a profile comes from. Prices set the tier (cheap / standard / strong) and the relative cost; a handwritten price always wins over an online one.'],
  ],
  scores: [
    ['能力分是 0–5 的数，选路按它挑模型。来自榜单的能力分 = 模型在榜内的百分位 × 5，保留一位小数：只看名次，不看榜单原来的分数尺度。', 'A strength is a number from 0 to 5 that routing uses to pick a model. A board score is the in-board percentile of the model × 5, to one decimal: only the rank counts, not the scale of the board.'],
    ['优先级：手写的能力分永远不被覆盖。多个来源写同一个能力键时，按 Epoch、Terminal-Bench、ARC Prize、lechmazur、OpenCompass 的顺序套用，后面的覆盖前面的。所有来源默认关闭，开启后会联网。', 'Priority: a handwritten strength is never overwritten. When several sources write one key they apply in the order Epoch, Terminal-Bench, ARC Prize, lechmazur, OpenCompass, and the later one wins. Every source is off by default and uses the network once on.'],
    ['/swarm-scores refresh（宿主不会在设置页显示这条命令）：立即重新拉取所有已启用的价格表、能力榜单和版本监测，不管缓存多旧、拉取时机选了什么；关闭的来源不拉。', '/swarm-scores refresh (the Host does not list this command on the settings page): fetches every enabled price table, score board and version watch at once, whatever the cache age or fetch timing; a source that is off is not fetched.'],
  ],
  more: [
    ['两个可选功能：git worktree 隔离，以及会话里的 swarm 标签页。', 'Two optional features: git worktree isolation and the swarm tab in conversations.'],
  ],
}

export const FACT_LABELS: Record<keyof SourceFacts, Pair> = {
  publisher: ['发布方', 'Publisher'],
  measures: ['测什么', 'What it measures'],
  keys: ['写哪些能力键', 'Ability keys written'],
  license: ['许可', 'License'],
  cadence: ['更新', 'Updates'],
}

const EPOCH_FACTS: SourceFacts = {
  publisher: ['Epoch AI，Benchmarking Hub 的公开数据包（epoch.ai/data/benchmark_data.zip，约 2.4 MB）。', 'Epoch AI, from the public data package of its Benchmarking Hub (epoch.ai/data/benchmark_data.zip, about 2.4 MB).'],
  measures: ['五个基准：MirrorCode、FrontierMath Tiers 1–3 v2、ARC-AGI-2、Furniture Assembly、SimpleQA Verified；同一模型的多个思考强度取最高分。', 'Five benchmarks: MirrorCode, FrontierMath Tiers 1–3 v2, ARC-AGI-2, Furniture Assembly, SimpleQA Verified; several effort levels of one model count as the best score.'],
  keys: ['coding、agentic、math、reasoning、vision、knowledge。toolUse、longContext、chinese、writing、instruction、dataAnalysis、research 没有对应基准，Epoch 不写。', 'coding, agentic, math, reasoning, vision, knowledge. toolUse, longContext, chinese, writing, instruction, dataAnalysis and research have no benchmark; Epoch does not write them.'],
  license: ['CC BY 4.0，使用须署名：Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks。', 'CC BY 4.0; credit: Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks.'],
  cadence: [`来源侧：没有写明更新周期。${CACHE_CADENCE[0]}`, `Source side: no update schedule is stated. ${CACHE_CADENCE[1]}`],
}

const VERSIONS_FACTS: SourceFacts = {
  publisher: ['models.dev、OpenRouter 和 Hugging Face（可选）三个公开目录，不需要密钥。', 'Three public catalogs: models.dev, OpenRouter and Hugging Face (optional); no key is needed.'],
  measures: ['不是能力榜：查被监测档案的 API 名现在对应哪个日期版本，榜单分数只在版本对得上时套用。', 'Not a score board: it finds which dated release the API name of a watched profile serves now; board scores apply only when the release matches.'],
  keys: ['不写任何能力键。', 'Writes no ability key.'],
  license: ['来源没有写明（未确认）。', 'Not stated by the sources (unconfirmed).'],
  cadence: ['结果缓存在 versions.json，超过 maxAgeDays（默认 1 天）重新查；只查 leaderboards.versions.watch 里列出的档案，榜单一个都没启用时不查。', 'Answers are cached in versions.json and resolved again after maxAgeDays (default 1); only profiles in leaderboards.versions.watch are covered, and nothing is queried unless a board is enabled.'],
}

const boardKeys = (id: string): string[] => ['enabled', 'refresh', 'match'].map(leaf => `leaderboards.${id}.${leaf}`)

/** Sub-blocks per group, in display order. Fields of a group that no block lists are drawn first, outside any block. */
export const GROUP_BLOCKS: Record<string, SettingBlock[]> = {
  routing: [
    {
      id: 'tiers', zh: '档位并发上限', en: 'Tier concurrency limits',
      note: [['每档同时运行的子代理数。实际上限还受 DSH 子代理设置里的并发上限约束：它管一个主代理下所有层级的子代理，三档加起来也不会超过它。', 'How many subagents of each tier run at once. The subagent capacity of DSH also applies: it covers all children under one main agent, and the three tiers together never exceed it.']],
      keys: ['tiers.cheap.maxConcurrent', 'tiers.standard.maxConcurrent', 'tiers.strong.maxConcurrent'],
    },
    {
      id: 'full', zh: '满额与排队', en: 'When a tier is full',
      note: [['档位满了怎么办：先排队再降档、立即降档、只排队，或拒绝；排队本身也可以关掉。', 'What happens when a tier is full: queue then downgrade, downgrade now, queue only, or reject; queueing itself can be turned off.']],
      keys: ['selection.onTierFull', 'queue.enabled'],
    },
    { id: 'health', zh: '供应商故障', en: 'Provider failures', keys: ['health.autoRetry'] },
    {
      id: 'follow', zh: '档案来源', en: 'Profile source',
      note: [['模型档案要不要跟着 DSH 子代理模型白名单走。白名单是 DSH 子代理设置里允许选用的模型列表。', 'Whether the model profiles follow the DSH subagent model allowlist, the list of models the DSH subagent settings let a subagent name.']],
      keys: ['followHost'],
    },
    {
      id: 'catalog', zh: '档案补全', en: 'Profile fill-in',
      note: [['档案缺上下文窗口、看图支持和可选思考强度时，从 DSH 模型目录补上。', 'Fills the missing context window, vision support and supported efforts of a profile from the DSH model catalog.']],
      keys: ['catalogAutofill'],
    },
  ],
  effort: [
    {
      id: 'cost', zh: '强度与成本', en: 'Effort and cost',
      note: [['思考强度越高越贵：这里决定怎么折算成本，以及档案不支持所填强度时怎么就近取。', 'A higher effort costs more: these decide how cost is derived and how the nearest supported effort is picked.']],
      keys: ['effort.deriveFromPrice', 'effort.costTierAccounting', 'effort.tieBreak'],
    },
    {
      id: 'cap', zh: '上下级约束', en: 'Parent and child',
      note: [['子代理的思考强度不能高过派它的代理；这条是否也管根代理的直接下级。', 'The effort of a child may not exceed that of the agent that dispatched it; whether that also covers the direct children of the root agent.']],
      keys: ['effort.childNotAboveParent', 'effort.parentCapAppliesToRoot'],
    },
    {
      id: 'high', zh: '高强度名额', en: 'High-effort slots',
      note: [['同一棵树里同时运行的高强度子代理有上限，名额满了怎么办。', 'High-effort subagents in one tree are capped; what happens when the slots are full.']],
      keys: ['effort.highConcurrency', 'effort.onHighFull'],
    },
  ],
  prices: [
    {
      id: 'litellm', zh: 'LiteLLM', en: 'LiteLLM',
      note: [
        ['LiteLLM 价格表：LiteLLM 项目公开的模型价格表（MIT 许可，默认从 GitHub 拉取，连不上时改用 jsDelivr 镜像，缓存在本地）。表里有输入价、输出价、缓存价和 off_peak_pricing 峰谷时段；价格单位是美元，这里按美元/百万 token 显示。', 'The LiteLLM price table: the public model price list of the LiteLLM project (MIT, fetched from GitHub by default, or from its jsDelivr mirror when GitHub is unreachable, and cached locally). It holds input, output and cache prices and off_peak_pricing windows; prices are in USD, shown here per million tokens.'],
        ['价格用来定档位和相对成本。只给没有手写价格的档案定价，手写的价格永远优先；缓存超过 7 天重拉。默认关闭，开启会联网。', 'Prices set the tier and the relative cost. Only profiles without a handwritten price are priced, and a handwritten price always wins; a cache older than 7 days is fetched again. Off by default; turning it on uses the network.'],
      ],
      keys: ['prices.litellm.enabled', 'prices.litellm.refresh', 'prices.litellm.match', 'prices.litellm.aliases'],
    },
    {
      id: 'identity', zh: '识别中转模型', en: 'Renamed models',
      note: [['经网关中转的模型常被改名（如 group/opus-5.5），价格表和榜单里找不到。这里用 models.dev 的标准模型 ID 认出它是哪家的哪个版本，再取厂商官方价；认不出就不定价。', 'Models behind a gateway are often renamed (group/opus-5.5), so price tables and boards do not list them. The canonical model ids of models.dev tell which model and release a name stands for, and the price of its maker is used; an unknown name is not priced.']],
      keys: ['prices.identity.enabled'],
    },
    {
      id: 'notice', zh: '峰谷切换提醒', en: 'Peak and off-peak notices',
      note: [['价格按峰谷时段切换时，在切换前和切换后提醒主代理重新比对成本。', 'When a price switches between peak and off-peak, the root agent is reminded before and after to compare costs again.']],
      keys: ['prices.notice.leadMinutes', 'prices.notice.afterMinutes'],
    },
  ],
  scores: [
    { id: 'epoch', zh: 'Epoch AI', en: 'Epoch AI', keys: boardKeys('epoch'), facts: EPOCH_FACTS },
    ...BOARD_DOCS.map((b): SettingBlock => ({ id: b.id, zh: b.name[0], en: b.name[1], keys: boardKeys(b.id), facts: boardFacts(b) })),
    { id: 'versions', zh: '上游版本监测', en: 'Upstream version watch', keys: ['leaderboards.versions.enabled', 'leaderboards.versions.sources'], facts: VERSIONS_FACTS },
  ],
  more: [
    {
      id: 'isolation', zh: 'git worktree 隔离', en: 'git worktree isolation',
      note: [['子任务在独立的 worktree 里做，之后用 swarm_merge 串行合并。', 'A task works in its own worktree and is merged later, one at a time, with swarm_merge.']],
      keys: ['isolation.enabled', 'isolation.commitDirty'],
    },
    { id: 'panel', zh: '会话面板', en: 'Session panel', keys: ['panel.enabled'] },
    {
      id: 'naming', zh: '子代理命名', en: 'Child naming',
      note: [['在子代理名字后加模型缩写和思考强度，方便在卡片上区分。', 'Appends the model abbreviation and effort to child names so cards tell them apart.']],
      keys: ['naming.suffix'],
    },
  ],
}

// ── legend of the source tags on the profile cards ──────────────────────────

export interface LegendEntry { meaning: Pair; edit: Pair }

const BOARD_EDIT: Pair = ['不能直接改；点「改为手写」把当前值写进配置后才能改。', 'Not editable as it is; Make hand-written writes the current value into the config, and then it can be edited.']

/** What each source tag on a card means and whether the value can be edited. Covers every SourceId. */
export const SOURCE_LEGEND: Record<SourceId, LegendEntry> = {
  'user': {
    meaning: ['你写在配置里的值，优先级最高，任何自动来源都不会覆盖它。', 'A value you wrote in the config; it has the highest priority and no automatic source overwrites it.'],
    edit: ['可以直接改；点「恢复自动」删掉这个键，回到自动来源的值。', 'Editable in place; Back to automatic removes the key and returns to the automatic value.'],
  },
  'user-global': {
    meaning: ['只用于缓存命中率：配置里 usage.cacheHitRatio 写的全局值，对所有没写自己命中率的档案生效；写 0 也算写了，会压过实测。', 'Cache hit ratio only: the global usage.cacheHitRatio from the config, used by every profile that has none of its own; 0 counts as written and beats measured values.'],
    edit: ['本页不编辑，要改请在配置文件里改 usage.cacheHitRatio；想给某个档案单独定，在它的卡片里写命中率（那是「手写」）。', 'Not edited on this page; change usage.cacheHitRatio in the config file, or write the ratio on a card (that one is Hand-written).'],
  },
  'litellm': {
    meaning: ['价格、档位和相对成本，来自 LiteLLM 在线价格表，档案名要能对上表里的一行；后面跟着匹配到的名字。需要开启「在线价格」。', 'Price, tier and relative cost from the LiteLLM online table, matched to a row of it; the matched name follows. Needs online prices on.'],
    edit: ['不能直接改；点「改为手写」后才能改。带独立星期时区的峰谷价，手写 price 的格式表达不了（设置页和配置文件都一样），这种卡片不能改为手写，只能继续用在线价格。', 'Not editable as it is; Make hand-written first. A peak price with its own weekday time zone cannot be expressed by a hand-written price, here or in the config file, so such a card cannot be made hand-written and keeps the online price.'],
  },
  'modelsdev': {
    meaning: ['价格、档位和相对成本，来自 models.dev 上的厂商官方价：先认出中转改过名的模型，LiteLLM 里又没有厂商价时用它，不含峰谷时段；后面跟着厂商的模型名。', 'Price, tier and relative cost from the list price of the maker on models.dev: used when a renamed model was identified and LiteLLM has no row of the maker; without peak periods. The model name of the maker follows.'],
    edit: BOARD_EDIT,
  },
  'epoch': {
    meaning: ['能力分来自 Epoch AI 的基准（coding、agentic、math、reasoning、vision、knowledge），按榜内百分位换算成 0–5；后面跟着匹配到的榜上名字。需要开启 Epoch。', 'Strengths from Epoch AI benchmarks (coding, agentic, math, reasoning, vision, knowledge), converted to 0–5 by in-board percentile; the matched board name follows. Needs Epoch on.'],
    edit: BOARD_EDIT,
  },
  'terminalbench': {
    meaning: ['agentic 能力分来自 Terminal-Bench 4.1 的提交记录；与 Epoch 同时开启时以它为准。需要开启 Terminal-Bench。', 'The agentic strength from Terminal-Bench 4.1 submissions; it wins over Epoch when both are on. Needs Terminal-Bench on.'],
    edit: BOARD_EDIT,
  },
  'arcprize': {
    meaning: ['reasoning 能力分来自 ARC Prize 的 ARC-AGI-3 Standard 成绩；与 Epoch 同时开启时以它为准。需要开启 ARC Prize。', 'The reasoning strength from the ARC Prize ARC-AGI-3 Standard result; it wins over Epoch when both are on. Needs ARC Prize on.'],
    edit: BOARD_EDIT,
  },
  'lechmazur': {
    meaning: ['writing 能力分来自 lechmazur 的创意写作榜。需要开启 lechmazur 写作。', 'The writing strength from the lechmazur creative-writing board. Needs lechmazur Writing on.'],
    edit: BOARD_EDIT,
  },
  'opencompass': {
    meaning: ['chinese 能力分来自 OpenCompass 司南官方榜的总分。需要开启 OpenCompass。', 'The chinese strength from the overall score of the OpenCompass official board. Needs OpenCompass on.'],
    edit: BOARD_EDIT,
  },
  'leaderboard': {
    meaning: ['能力分来自某个榜单，但没有记录是哪一个（来源不在已知榜单里时才出现）。', 'A strength from some board, but which one was not recorded (shown only when the source is not a known board).'],
    edit: BOARD_EDIT,
  },
  'catalog': {
    meaning: ['由 DSH 模型目录补上的值，例如可选的思考强度列表；由「从 DSH 模型目录补全」控制。', 'A value filled from the DSH model catalog, such as the list of supported efforts; controlled by the Fill from the DSH catalog switch.'],
    edit: ['不能直接改；点「改为手写」后才能改。', 'Not editable as it is; Make hand-written first.'],
  },
  'whitelist': {
    meaning: ['这张卡片是宿主的子代理模型白名单里一条路由自动生成的中性档案，配置里还没有这条路由的手写档案，路由来自白名单。', 'This card is a neutral profile generated from one route of the Host subagent model whitelist; the config has no hand-written profile for that route yet, and the route comes from the whitelist.'],
    edit: ['点「改为手写」后才能改；第一次保存会把档案的 id 和路由写进配置，这条路由从此按手写档案算。followHost 开启（默认）时，其他路由仍跟着白名单增删，这条路由被白名单移除后卡片标「离线」，不参与派发，可以在设置页删除；followHost 关闭时，白名单之后的变化不再反映到档案。', 'Make hand-written first; the first save writes the profile id and route into the config, and that route is then served by the hand-written profile. With followHost on (the default), the other routes keep following the whitelist, and once the whitelist drops this route the card is marked offline, is not used for dispatch and can be deleted on the settings page; with followHost off, later whitelist changes no longer reach the profiles.'],
  },
  'measured-session': {
    meaning: ['缓存命中率取自当前会话里该档案最近 usage.windowCalls 次调用（默认 50）的实测；样本不少于 usage.minCalls（默认 20）才采用。', 'The cache hit ratio measured in the current session over the last usage.windowCalls calls of the profile (default 50); used once there are at least usage.minCalls (default 20).'],
    edit: ['自动算出，不能直接改；写手写命中率会压过它。', 'Computed automatically and not editable; a hand-written ratio overrides it.'],
  },
  'measured-global': {
    meaning: ['缓存命中率取自该档案在 usage.json 里的全局累计实测（跨会话），样本不少于 usage.minCalls 才采用。', 'The cache hit ratio from the global totals of the profile in usage.json (across sessions); used once there are at least usage.minCalls calls.'],
    edit: ['自动算出，不能直接改；写手写命中率会压过它。', 'Computed automatically and not editable; a hand-written ratio overrides it.'],
  },
  'derived': {
    meaning: ['由别的值算出来的，配置里没有这个键；例如按手写价格算出的档位和相对成本，或由路由里的思考强度定出的强度列表。后面写明它依据哪个值。', 'Computed from another value; the config has no such key. Examples: the tier and relative cost computed from a hand-written price, or the effort list pinned by the effort in the route. The tag names its basis.'],
    edit: ['点「改为手写」可以把当前值写进配置，之后就不再随依据变化。', 'Make hand-written writes the current value into the config, and it no longer follows its basis.'],
  },
  'default': {
    meaning: ['没有任何来源给出值时用的默认值，例如缓存命中率 0。标签后可能写着为什么还是默认（实测样本不足、实测调用没有输入 token）。', 'The default used when no source gives a value, for example a cache hit ratio of 0. The tag may say why it is still the default (too few measured calls, calls without input tokens).'],
    edit: ['点「改为手写」后才能改。', 'Make hand-written first.'],
  },
}

export interface LegendGroup { id: string; zh: string; en: string; ids: SourceId[] }

/** The legend in three clusters; every SourceId appears in exactly one. */
export const LEGEND_GROUPS: LegendGroup[] = [
  { id: 'written', zh: '你写的', en: 'Written by you', ids: ['user', 'user-global'] },
  { id: 'external', zh: '外部来源', en: 'External sources', ids: ['litellm', 'modelsdev', 'epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass', 'leaderboard', 'catalog', 'whitelist'] },
  { id: 'computed', zh: '实测、推导与默认', en: 'Measured, derived and default', ids: ['measured-session', 'measured-global', 'derived', 'default'] },
]

// ── files ───────────────────────────────────────────────────────────────────

const cache = (zhName: string, enName: string): Pair => [
  `${zhName}数据的本地缓存。缓存超过 maxAgeDays（默认 7 天）才重新联网；拉取失败时继续用旧缓存。`,
  `The local cache of the ${enName} data. It is fetched again only after maxAgeDays (default 7); a failed fetch keeps the old cache.`,
]

/** One sentence per file: what it holds and when it is read or written. */
export const FILE_NOTES: Record<FileId, Pair> = {
  home: ['DSH 数据目录。插件的缓存和用量文件放在它下面的 .dsh-swarm/；宿主没设置 DSH_HOME 时退回 ~/.dsh。', 'The DSH data directory. The caches and the usage file of the plugin live under .dsh-swarm/ in it; ~/.dsh when the Host sets no DSH_HOME.'],
  patch: ['当前 profile 的配置补丁：插件的配置写在这个文件里，包括模型档案和 leaderboards.versions.watch。', 'The config patch of the active profile: the config of the plugin lives in this file, model profiles and leaderboards.versions.watch included.'],
  usage: ['全局用量累计：按档案记调用数和 token，用来实测缓存命中率；文件损坏时从空开始。', 'Global usage totals: calls and tokens per profile, used to measure the cache hit ratio; a damaged file starts empty.'],
  ledger: ['调度台账：每次分派记一行，默认是 .dsh-swarm/dispatch.jsonl，相对每个会话根代理的工作目录；该目录自带 .gitignore，不进版本库。', 'The dispatch ledger: one line per dispatch, by default .dsh-swarm/dispatch.jsonl relative to the root working directory of each session; that directory carries its own .gitignore.'],
  log: ['插件日志：每行一个 JSON（时间、级别、正文），记插件发给宿主日志的提示和警告，上面的「插件日志」读它。超过 log.maxBytes 时改名为 .1，只留一个旧文件。', 'The plugin log: one JSON per line (time, level, text) of the notices and warnings the plugin sends to the Host log; the Plugin log section above reads it. Past log.maxBytes it is renamed to .1 and one old file is kept.'],
  litellm: ['LiteLLM 价格表的本地缓存。缓存超过 7 天才重新联网；拉取失败时继续用旧缓存。', 'The local cache of the LiteLLM price table. It is fetched again only after 7 days; a failed fetch keeps the old cache.'],
  modelsdev: ['models.dev 模型身份的本地缓存：标准模型 ID、各家叫法和厂商官方价。超过 prices.identity.maxAgeDays（默认 1 天）才重新联网；拉取失败时继续用旧缓存。', 'The local cache of the models.dev identities: canonical model ids, the names in use and the list prices of the makers. It is fetched again only after prices.identity.maxAgeDays (default 1); a failed fetch keeps the old cache.'],
  epoch: cache('Epoch AI ', 'Epoch AI'),
  terminalbench: cache('Terminal-Bench ', 'Terminal-Bench'),
  arcprize: cache('ARC Prize ', 'ARC Prize'),
  lechmazur: cache('lechmazur 写作榜', 'lechmazur Writing'),
  opencompass: cache('OpenCompass 司南', 'OpenCompass'),
  versions: ['版本监测结果的本地缓存。超过 maxAgeDays（默认 1 天）才重新查询；失败的结果不写进缓存。', 'The local cache of the version-watch answers. It is queried again only after maxAgeDays (default 1); a failed answer is never cached.'],
}

export interface FileGroup { id: string; zh: string; en: string; ids: FileId[] }

/** Files in two groups: the own state of the plugin and the caches of online sources. */
export const FILE_GROUPS: FileGroup[] = [
  { id: 'state', zh: '配置与状态', en: 'Config and state', ids: ['home', 'patch', 'usage', 'ledger', 'log'] },
  { id: 'cache', zh: '缓存', en: 'Caches', ids: ['litellm', 'modelsdev', 'epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass', 'versions'] },
]
