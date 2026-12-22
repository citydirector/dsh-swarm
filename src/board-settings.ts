/**
 * Settings-page entries for the per-dimension score boards (Terminal-Bench, ARC Prize, lechmazur Writing,
 * OpenCompass). Every board has the same three fields as `leaderboards.epoch` (enabled, refresh, match), so
 * their rows, value hints, help trees and option names are generated from one description per board.
 * The descriptions follow src/leaderboard/<board>.ts and the board's block in src/config.ts.
 */
import type { SettingField } from './settings-fields.ts'
import type { FieldHelp, HelpNode } from './settings-help.ts'

type Pair = [zh: string, en: string]

export interface BoardDoc {
  /** Config key under `leaderboards`, equal to the adapter id. */
  id: string
  name: Pair
  /** One-line hint of the enabled switch. */
  hint: Pair
  /** Value hint of the switch when on. */
  on: Pair
  /** What the board reads and how it is converted. */
  what: { zh: HelpNode[]; en: HelpNode[] }
  /** Ability keys written, with what they replace. */
  keys: { zh: HelpNode[]; en: HelpNode[] }
  license: Pair
  /** Data quality notes, when there are some worth knowing before turning it on. */
  caveats?: { zh: HelpNode[]; en: HelpNode[] }
  /** Form of a model name in `aliases`. */
  aliasForm: Pair
  advice: { zh: HelpNode[]; en: HelpNode[] }
  /** Approximate download per refresh, for the refresh help. */
  size: Pair
  /** What the board's heading on the settings page says about the source; keys and license are taken from above. */
  facts: { publisher: Pair; measures: Pair; cadence: Pair }
}

/** The five facts every score source states under its heading on the settings page. */
export interface SourceFacts { publisher: Pair; measures: Pair; keys: Pair; license: Pair; cadence: Pair }

/** What the plugin does on its side of every online source: cache age and the manual refresh. */
export const CACHE_CADENCE: Pair = [
  '插件侧：缓存超过 maxAgeDays（默认 7 天）就自动重拉，也可以用 /swarm-scores refresh 立即拉。',
  'Plugin side: a cache older than maxAgeDays (default 7) is fetched again, or fetch now with /swarm-scores refresh.',
]

export const BOARD_DOCS: readonly BoardDoc[] = [
  {
    id: 'terminalbench',
    name: ['Terminal-Bench', 'Terminal-Bench'],
    hint: ['用 Terminal-Bench 4.1 的公开提交记录补 agentic（智能体）能力分。会联网（GitHub）。', 'Fill agentic from public Terminal-Bench 4.1 submissions. Uses the network (GitHub).'],
    on: ['会联网读 Terminal-Bench 提交记录，按最高准确率补 agentic；与 Epoch 同时开时 agentic 以它为准。', 'Fetches Terminal-Bench submissions; wins agentic over Epoch.'],
    what: {
      zh: [
        '读 GitHub 仓库 harbor-framework/terminal-bench 里 Terminal-Bench 4.1 榜的提交记录，每个模型取最高准确率，按榜内百分位换算成 0–5。',
        '含作弊试验（harness_cheating）的提交整条丢弃；奖励投机（reward_hacking）的试验榜单本身已按 0 分计，这类提交保留。',
        '同一模型的不同日期版本是不同的模型，分数不混用。',
      ],
      en: [
        'Reads Terminal-Bench 4.1 submissions from the GitHub repository harbor-framework/terminal-bench, takes each model\'s best accuracy and converts it to 0–5 by in-board percentile.',
        'A submission with a harness_cheating trial is dropped whole; reward_hacking trials already score 0 on the board, so those submissions stay.',
        'Different date versions are different models and never share scores.',
      ],
    },
    keys: { zh: ['agentic（智能体）。与 Epoch 同时启用时，agentic 以 Terminal-Bench 为准。'], en: ['agentic. With Epoch also on, Terminal-Bench wins agentic.'] },
    license: ['仓库按 Apache-2.0 发布。', 'The repository is Apache-2.0.'],
    aliasForm: ['提交里的 API 名去掉提供方前缀（如 claude-opus-5-5）；没写 API 名时是显示名的小写连字符形式（如 deepseek-v4.1-flash-1017）', 'the API name without its provider prefix (e.g. claude-opus-5-5), or the display name in lower-case hyphen form (e.g. deepseek-v4.1-flash-1017)'],
    advice: {
      zh: ['默认关闭。', '想让 agentic 跟上新模型时开启；它比 Epoch 的 MirrorCode 收录得快。'],
      en: ['Off by default.', 'Turn it on to keep agentic current; it lists new models sooner than Epoch\'s MirrorCode.'],
    },
    size: ['一次刷新请求一个目录列表和全部提交文件，同一个 timeoutMs 期限内完成；GitHub 匿名请求每小时限 60 次。', 'One refresh lists the directory and reads every submission within one timeoutMs budget; anonymous GitHub requests are limited to 60 an hour.'],
    facts: {
      publisher: ['Terminal-Bench 项目（主页 tbench.ai）；数据是 GitHub 仓库 harbor-framework/terminal-bench 里 leaderboard/submissions 的提交记录；GitHub 连不上时改读 tbench.ai 首页的榜单。', 'The Terminal-Bench project (tbench.ai); the data is the submission files in leaderboard/submissions of the GitHub repository harbor-framework/terminal-bench, or the board on the tbench.ai home page when GitHub is unreachable.'],
      measures: ['Terminal-Bench 4.1 榜上每条提交的准确率（得 1 分的试验占比，0–100），每个模型取最高的一条。', 'The accuracy of each submission on the Terminal-Bench 4.1 board (share of trials with reward 1, 0–100); each model keeps its best one.'],
      cadence: ['来源侧：随仓库里的新提交更新，收录新模型比 Epoch 的 MirrorCode 快。', 'Source side: follows new submissions to the repository; new models arrive sooner than in Epoch\'s MirrorCode.'],
    },
  },
  {
    id: 'arcprize',
    name: ['ARC Prize', 'ARC Prize'],
    hint: ['用 ARC Prize 榜单的 ARC-AGI-3 Standard 成绩补 reasoning（推理）能力分。会联网。', 'Fill reasoning from the ARC Prize ARC-AGI-3 Standard column. Uses the network.'],
    on: ['会联网读 ARC Prize 榜单页，补 reasoning；与 Epoch 同时开时 reasoning 以它为准。', 'Fetches the ARC Prize board; wins reasoning over Epoch.'],
    what: {
      zh: [
        '读 arcprize.org/leaderboard 页面上每个模型卡片的 ARC-AGI-3 Standard 一列（只读汇总行），按榜内百分位换算成 0–5。',
        '没有成绩（—）不算 0 分；人类组等非模型卡片不参与。',
      ],
      en: [
        'Reads the ARC-AGI-3 Standard column of each model card on arcprize.org/leaderboard (summary row only) and converts it to 0–5 by in-board percentile.',
        'No result (—) is not a score of 0; the human panel and other non-model cards are skipped.',
      ],
    },
    keys: { zh: ['reasoning（推理）。与 Epoch 同时启用时，reasoning 以 ARC Prize 为准。'], en: ['reasoning. With Epoch also on, ARC Prize wins reasoning.'] },
    license: ['榜单数据没有写明许可证；评测代码 arcprize/arc-agi-benchmarking 是 MIT。', 'No license is stated for the board data; the benchmarking code arcprize/arc-agi-benchmarking is MIT.'],
    caveats: {
      zh: ['这一栏大约一半模型得分低于 1%，换成百分位后这些模型之间的差别主要是噪声。', '较新的模型可能还没有成绩，这时保持 Epoch 的值。'],
      en: ['About half the models score under 1% in this column; their percentile differences are mostly noise.', 'Newer models may have no result yet; Epoch\'s value then stays.'],
    },
    aliasForm: ['榜上的显示名（如 DeepSeek V4.1 Flash 1017）', 'the display name on the board (e.g. DeepSeek V4.1 Flash 1017)'],
    advice: {
      zh: ['默认关闭，建议保持关闭，reasoning 继续用 Epoch 的 ARC-AGI-2。', '等 ARC-AGI-3 的分数拉开、覆盖到你在用的模型后再开。'],
      en: ['Off by default; keep it off and let Epoch\'s ARC-AGI-2 supply reasoning.', 'Turn it on once ARC-AGI-3 scores spread out and cover the models you use.'],
    },
    size: ['一次刷新下载约 2 MB 的榜单页。', 'One refresh downloads the board page, about 2 MB.'],
    facts: {
      publisher: ['ARC Prize（arcprize.org/leaderboard 榜单页，约 2 MB 的 HTML；站点没有这张表的 JSON 接口）。', 'ARC Prize (the arcprize.org/leaderboard page, about 2 MB of HTML; the site has no JSON endpoint for the table).'],
      measures: ['每个模型卡片上 ARC-AGI-3 Standard（半私有题集）的成绩；没有成绩（—）不算 0 分。', 'The ARC-AGI-3 Standard result (semi-private set) on each model card; no result (—) is not a score of 0.'],
      cadence: ['来源侧：页面没有写更新周期；较新的模型可能还没有成绩。', 'Source side: the page states no update schedule; newer models may have no result yet.'],
    },
  },
  {
    id: 'lechmazur',
    name: ['lechmazur 写作', 'lechmazur Writing'],
    hint: ['用 Lech Mazur 的短篇写作榜补 writing（写作）能力分。会联网（GitHub）。', 'Fill writing from Lech Mazur\'s short-story writing board. Uses the network (GitHub).'],
    on: ['会联网读 lechmazur/writing 的排行表，补 writing。', 'Fetches the lechmazur/writing table for writing.'],
    what: {
      zh: [
        '读 GitHub 仓库 lechmazur/writing 的 README 排行表（多个模型写同一组短篇，再由评审模型盲评），按榜内百分位换算成 0–5。',
        '同一模型的多个思考强度取最高分。榜上的名字不带日期版本。',
      ],
      en: [
        'Reads the ranking table in the README of the GitHub repository lechmazur/writing (models write the same short stories, graded blind by judge models) and converts it to 0–5 by in-board percentile.',
        'Several effort levels of one model count as their best score. Names on the board carry no date version.',
      ],
    },
    keys: { zh: ['writing（写作）。其他来源都不写这个键。'], en: ['writing. No other source writes it.'] },
    license: ['仓库没有声明许可证；这里只读分数用于选路，不转发数据。', 'The repository states no license; scores are only read for routing, not redistributed.'],
    aliasForm: ['榜上的显示名，去掉括号里的思考强度（如 Claude Opus 5.5）', 'the display name without the effort in brackets (e.g. Claude Opus 5.5)'],
    advice: {
      zh: ['默认关闭。', '派写作类任务、想按写作能力挑模型时开启。'],
      en: ['Off by default.', 'Turn it on when writing tasks should go to the better writer.'],
    },
    size: ['一次刷新下载一个 README 文件。', 'One refresh downloads one README file.'],
    facts: {
      publisher: ['Lech Mazur（个人研究者）维护的 GitHub 仓库 lechmazur/writing，榜单在它的 README 里。', 'The GitHub repository lechmazur/writing, maintained by an individual researcher, Lech Mazur; the board is in its README.'],
      measures: ['创意短篇写作：多个模型写同一组短篇，评审模型盲评；取 Comparison score（由两两评判算出的 Thurstone 评分）。', 'Creative short-story writing: models write the same stories and judge models grade them blind; the Comparison score is a Thurstone rating from pairwise judgments.'],
      cadence: ['来源侧：随 README 更新，“Recent Updates” 按日期记录新增的模型。', 'Source side: follows README edits; “Recent Updates” lists additions by date.'],
    },
  },
  {
    id: 'opencompass',
    name: ['OpenCompass 司南', 'OpenCompass'],
    hint: ['用 OpenCompass 司南官方榜补 chinese（中文）能力分。会联网。', 'Fill chinese from the OpenCompass official board. Uses the network.'],
    on: ['会联网读 OpenCompass 司南榜单数据，补 chinese。', 'Fetches OpenCompass board data for chinese.'],
    what: {
      zh: [
        '读 OpenCompass 司南（上海人工智能实验室）官方自建榜在 CDN 上的 JSON，取总分按榜内百分位换算成 0–5。',
        '榜单没有单列中文维度；评测以中文题为主，用总分代表中文能力。',
        '榜单按期更新，新模型要等下一期才收录。',
      ],
      en: [
        'Reads the JSON of the OpenCompass official board (Shanghai AI Laboratory) from its CDN and converts the overall score to 0–5 by in-board percentile.',
        'The board has no Chinese-only dimension; its items are mostly Chinese, so the overall score stands for Chinese ability.',
        'The board is published in rounds; a new model appears in the next round.',
      ],
    },
    keys: { zh: ['chinese（中文）。其他来源都不写这个键。'], en: ['chinese. No other source writes it.'] },
    license: ['榜单数据的许可证未确认；评测工具 OpenCompass 是 Apache-2.0。', 'The board data\'s license is unconfirmed; the OpenCompass toolkit is Apache-2.0.'],
    aliasForm: ['榜单 JSON 里的模型名', 'the model name in the board JSON'],
    advice: {
      zh: ['默认关闭。', '派中文任务、想按中文能力挑模型时开启。'],
      en: ['Off by default.', 'Turn it on when Chinese-language tasks should go to the stronger model.'],
    },
    size: ['一次刷新下载榜单 JSON（gzip 压缩）。', 'One refresh downloads the board JSON (gzip).'],
    facts: {
      publisher: ['OpenCompass 司南（上海人工智能实验室）官方榜 V3.0，数据是它 CDN 上的 JSON 文件（约 87 KB）。', 'The OpenCompass official board V3.0 (Shanghai AI Laboratory); the data is a JSON file on its CDN (about 87 KB).'],
      measures: ['榜单的总分（OverallTable 的 Average，0–100）。榜单没有单列的中文维度，评测题以中文为主，所以用总分代表中文能力。', 'The overall score (Average of OverallTable, 0–100). The board has no Chinese-only dimension; its items are mostly Chinese, so the overall score stands for Chinese ability.'],
      cadence: ['来源侧：按期发布，新模型要等下一期才收录。', 'Source side: published in rounds; a new model appears in the next round.'],
    },
  },
]

const REFRESH_HINT: Pair = ['manual：没有缓存或缓存过期时拉；startup：每次启动都拉。', 'manual: when missing or stale; startup: on every start.']
const MATCH_HINT: Pair = ['segment 还接受名字片段唯一最贴近的一行；exact 只认同名。不带日期版本的名字不会对上带日期版本的行。', 'segment or exact, as for Epoch; undated names never match dated rows.']

const firstLine = (nodes: readonly HelpNode[]): string => nodes.find((n): n is string => typeof n === 'string') ?? ''

/** What a board's heading states: publisher, what is measured, keys, license and update cadence (source side, then plugin side). */
export function boardFacts(b: BoardDoc): SourceFacts {
  return {
    publisher: b.facts.publisher,
    measures: b.facts.measures,
    keys: [firstLine(b.keys.zh), firstLine(b.keys.en)],
    license: b.license,
    cadence: [`${b.facts.cadence[0]}${CACHE_CADENCE[0]}`, `${b.facts.cadence[1]} ${CACHE_CADENCE[1]}`],
  }
}

/** The three rows of a board in the settings table. */
export function boardFields(b: BoardDoc): SettingField[] {
  const path = (leaf: string): string[] => ['leaderboards', b.id, leaf]
  return [
    { path: path('enabled'), kind: 'boolean', default: false, zh: [`${b.name[0]} 能力分`, b.hint[0]], en: [`${b.name[1]} scores`, b.hint[1]] },
    { path: path('refresh'), kind: 'enum', default: 'manual', options: ['manual', 'startup'], zh: [`${b.name[0]} 拉取时机`, REFRESH_HINT[0]], en: [`When to fetch ${b.name[1]}`, REFRESH_HINT[1]] },
    { path: path('match'), kind: 'enum', default: 'segment', options: ['segment', 'exact'], zh: [`${b.name[0]} 名字匹配`, MATCH_HINT[0]], en: [`${b.name[1]} name matching`, MATCH_HINT[1]] },
  ]
}

/** Per-value hints of a board's switch and choices, keyed like VALUE_HINTS. */
export function boardValueHints(b: BoardDoc): Record<string, Record<string, Pair>> {
  const key = (leaf: string): string => `leaderboards.${b.id}.${leaf}`
  return {
    [key('enabled')]: { true: b.on, false: [`不从 ${b.name[0]} 取分。`, `No ${b.name[1]} data.`] },
    [key('refresh')]: {
      manual: [`启动时只在没有缓存或缓存过期时拉 ${b.name[0]}；其余用 /swarm-scores refresh。`, `Fetch ${b.name[1]} on start only when missing or stale.`],
      startup: [`每次启动都重新拉一次 ${b.name[0]}。`, `Fetch ${b.name[1]} on every start.`],
    },
    [key('match')]: {
      segment: ['没写别名、又没有完全同名时，接受名字片段唯一命中的那一行（不跨日期版本）。', 'Unique segment match allowed, never across date versions.'],
      exact: [`只认 ${b.name[0]} 里完全同名或别名。`, `Exact ${b.name[1]} name or alias only.`],
    },
  }
}

/** Option names of a board's choices, keyed like OPTION_LABELS. */
export function boardOptionLabels(b: BoardDoc): Record<string, Record<string, Pair>> {
  return {
    [`leaderboards.${b.id}.refresh`]: { manual: ['缺失或过期时拉', 'When missing or stale'], startup: ['每次启动都拉', 'Every start'] },
    [`leaderboards.${b.id}.match`]: { segment: ['允许片段匹配', 'Allow partial match'], exact: ['只认同名', 'Exact name only'] },
  }
}

/** Details trees of a board's three fields, keyed like FIELD_HELP. */
export function boardHelp(b: BoardDoc): Record<string, FieldHelp> {
  const [zhName, enName] = b.name
  const pinned = `leaderboards.${b.id}.pinned`
  const aliases = `leaderboards.${b.id}.aliases`
  const enabled: FieldHelp = {
    zh: [
      ['作用', b.what.zh],
      ['取值', ['开：联网拉取；缓存超过 maxAgeDays（默认 7 天）视为过期，拉取失败继续用旧缓存并提醒。', `关：不从 ${zhName} 取分。`]],
      ['能力键', b.keys.zh],
      ...(b.caveats ? [['数据质量', b.caveats.zh] as const] : []),
      ['授权', [b.license[0]]],
      ['关联', [
        '手写的能力分不会被覆盖。',
        '多个榜单写同一能力键时，按 Epoch、Terminal-Bench、ARC Prize、lechmazur 写作、OpenCompass 的顺序套用，后面的为准。',
        `别名绑定的日期版本在榜上已有更新版本时，不套用并提醒；确认仍用旧版本就写进 ${pinned}。`,
      ]],
      ['建议', b.advice.zh],
    ],
    en: [
      ['What it does', b.what.en],
      ['Values', ['On: uses the network; a cache older than maxAgeDays (default 7) is stale, and a failed fetch keeps the old cache with a warning.', `Off: no ${enName} data.`]],
      ['Keys', b.keys.en],
      ...(b.caveats ? [['Data quality', b.caveats.en] as const] : []),
      ['License', [b.license[1]]],
      ['Related', [
        'Handwritten strengths are never overwritten.',
        'When several boards write one key they apply in the order Epoch, Terminal-Bench, ARC Prize, lechmazur Writing, OpenCompass; the later one wins.',
        `When the board lists a newer date version than the one an alias binds, that row is not applied and a warning says so; list the profile in ${pinned} to keep the old version.`,
      ]],
      ['Advice', b.advice.en],
    ],
  }
  const refresh: FieldHelp = {
    zh: [
      ['作用', [`什么时候联网更新 ${zhName} 的数据。`]],
      ['取值', ['缺失或过期时拉（manual）：启动时只在没有缓存或缓存过期时拉，其余用 /swarm-scores refresh。', `每次启动都拉（startup）：${b.size[0]}`]],
      ['关联', [`仅在 ${zhName} 启用时有效；/swarm-scores refresh 总会重新拉。`]],
      ['建议', ['一般保持 manual。']],
    ],
    en: [
      ['What it does', [`When to update the ${enName} data over the network.`]],
      ['Values', ['When missing or stale (manual): on start only if there is no cache or it is stale, otherwise via /swarm-scores refresh.', `Every start (startup): ${b.size[1]}`]],
      ['Related', [`Only matters when ${enName} is enabled; /swarm-scores refresh always re-fetches.`]],
      ['Advice', ['Keep manual.']],
    ],
  }
  const match: FieldHelp = {
    zh: [
      ['作用', [`档案没写别名、${zhName} 里又没有同名模型时怎么找。`]],
      ['取值', ['允许片段匹配（segment）：接受名字片段唯一命中的一行。', '只认同名（exact）：只认同名或别名。']],
      ['版本守卫', ['不带日期版本的档案名不会对上带日期版本的行。', '榜上同一基名有多个版本时，不靠名字猜，提示写别名。']],
      ['建议', ['默认 segment。', `出现匹配或版本提醒时，在 ${aliases} 里写准确的名字：${b.aliasForm[0]}。`]],
    ],
    en: [
      ['What it does', [`How to look up a profile that has no alias and no same-name model on ${enName}.`]],
      ['Values', ['Allow partial match (segment): accept the one row whose name segment matches uniquely.', 'Exact name only (exact): same name or alias only.']],
      ['Version guard', ['An undated profile name never matches a dated row.', 'When the board has several versions of one base name, nothing is guessed; add an alias.']],
      ['Advice', ['Default segment.', `On a matching or version warning, write the exact name in ${aliases}: ${b.aliasForm[1]}.`]],
    ],
  }
  return { [`leaderboards.${b.id}.enabled`]: enabled, [`leaderboards.${b.id}.refresh`]: refresh, [`leaderboards.${b.id}.match`]: match }
}
