/**
 * Plugin configuration. Vendor neutral: no provider or model name is built in.
 * Profiles and task-type routing come from the user's profile patch (see
 * examples/). With no profiles at all, the plugin derives neutral profiles
 * from the Host subagent model whitelist and warns.
 */
import z from '@deepseek-ai/schemastery'
import type { ProfileInput, SelectionPolicy, TaskType, Tier, TierSpec } from './types.ts'
import type { EffortPolicy } from './effort.ts'
import { DEFAULT_COST_FACTORS, DEFAULT_EFFORT_BY_TASK, DEFAULT_THINKING_RATIO, EFFORT_LEVELS } from './effort.ts'
import { SETTING_FIELDS } from './settings-fields.ts'

export interface IsolationConfig {
  enabled: boolean
  /** Worktree directory, relative to the repository root. Added to .git/info/exclude. */
  root: string
  branchPrefix: string
  base: string
  /** Commit leftover changes in a worker worktree before merging (done by the Host, not the worker). */
  commitDirty: boolean
}

export interface LiveBenchConfig {
  enabled: boolean
  /** `manual` refreshes only through /swarm-scores; `startup` also refreshes once when the plugin starts. */
  refresh: 'manual' | 'startup'
  /** Cache age limit in days, checked at startup (enabled only): an older cache is re-fetched once; 0 = never expires. */
  maxAgeDays: number
  /** `v2` = LiveBench 2.0 (livebench.ai, current); `v1` = frozen LiveBench 1.0 (last release 2026-06-25). */
  generation: 'v2' | 'v1'
  /** Release id; `latest` discovers it from the site and falls back to the newest known release. */
  release: string
  cacheFile: string
  /** profile id → LiveBench model names. Matching never guesses beyond exact normalized names. */
  aliases: Record<string, string[]>
  /** `segment` (default): without an alias, also accept a unique contiguous-token match; `exact`: exact names only. */
  match: 'segment' | 'exact'
  /** Fill price from LiveBench cost.csv (v2) when the profile has none. */
  fillPrice: boolean
  /** Profile ids kept on their matched dated row even when the board lists a newer date version. */
  pinned: string[]
  timeoutMs: number
}

/** Epoch AI Benchmarking Hub data package (CC BY 4.0): several benchmarks → several strength keys. */
export interface EpochConfig {
  enabled: boolean
  /** Same semantics as LiveBenchConfig.refresh. */
  refresh: 'manual' | 'startup'
  maxAgeDays: number
  cacheFile: string
  /** profile id → Epoch model names (effort suffix stripped, date version kept). */
  aliases: Record<string, string[]>
  match: 'segment' | 'exact'
  /** Profile ids kept on their matched dated row even when the board lists a newer date version. */
  pinned: string[]
  /** Benchmark name (benchmark_metadata.csv) → strength keys with weights; replaces the built-in mapping. */
  mapping?: Record<string, Record<string, number>>
  timeoutMs: number
}

/**
 * Terminal-Bench 4.1 leaderboard submissions (repository Apache-2.0): accuracy → agentic. Same fields as
 * EpochConfig; `aliases` name the submission's model id, `mapping` is keyed by `Terminal-Bench 4.1`, and
 * `timeoutMs` bounds the whole refresh (one listing plus one request per submission).
 */
export type TerminalBenchConfig = EpochConfig

/**
 * ARC Prize leaderboard page (data license not stated): ARC-AGI-3 Standard → reasoning. Same fields as
 * EpochConfig; `aliases` name the board's display name and `mapping` is keyed by `ARC-AGI-3 Standard`.
 */
export type ArcPrizeConfig = EpochConfig

/**
 * lechmazur creative-writing board (README table, no license stated): comparison score → writing. Same fields as
 * EpochConfig; `aliases` name the model without its reasoning setting (Claude Opus 5.5) and `mapping` is keyed by
 * `Creative Writing`.
 */
export type LechmazurConfig = EpochConfig

/**
 * OpenCompass 司南 official leaderboard (JSON, data license not stated): the two language sub-scores → chinese. Same
 * fields as EpochConfig; `aliases` name the model without its reasoning setting (Claude Opus 5.5, DeepSeek-V4.1-Flash-1017)
 * and `mapping` is keyed by `Language Understanding`, `Language Expression and Pragmatics` or `Overall`.
 */
export type OpenCompassConfig = EpochConfig

/** How one profile's upstream version is watched (see versions.ts). */
export interface VersionWatch {
  /** `providerId/modelId` on models.dev: the API name the profile's route really calls. */
  modelsDev?: string
  /** Model family whose dated releases are the candidates (the board name without its date suffix). */
  family: string
  /** Hugging Face listing, read only when `huggingface` is among the sources. */
  huggingface?: { author?: string; search?: string }
}

/** Upstream version watch: which dated release each watched profile's API name serves now. */
export interface VersionsConfig {
  enabled: boolean
  /** Sources in fallback order. */
  sources: Array<'models.dev' | 'openrouter' | 'huggingface'>
  /** profile id → watch settings. */
  watch: Record<string, VersionWatch>
  cacheFile: string
  /** A cached answer older than this is resolved again at startup; 0 = never expires. */
  maxAgeDays: number
  timeoutMs: number
}

/** Online price catalog (LiteLLM price table), including off-peak windows. */
export interface PriceSourceConfig {
  enabled: boolean
  refresh: 'manual' | 'startup'
  maxAgeDays: number
  url: string
  cacheFile: string
  /** profile id → catalog keys (e.g. `deepseek/deepseek-flash`). */
  aliases: Record<string, string[]>
  match: 'segment' | 'exact'
  timeoutMs: number
}

export interface PricesConfig {
  litellm: PriceSourceConfig
  /** Runtime-context notice around a price switch. */
  notice: { leadMinutes: number; afterMinutes: number }
}

/** Cache-aware cost folding and measured usage (see usage.ts). */
export interface UsageConfig {
  /**
   * Hand-written global cache hit ratio (0–1). Optional on purpose: undefined = not written (measurements
   * may apply), 0 = written as 0 (wins over measurements). A profile's own `cacheHitRatio` wins over it.
   */
  cacheHitRatio?: number
  /** Measured samples needed before a session window or the global total is used. */
  minCalls: number
  /** Calls kept in each root-session × profile rolling window. */
  windowCalls: number
  /** Global per-profile usage totals; `$DSH_HOME/` and `~/` expand; empty = memory only. */
  file: string
}

export interface Config {
  enabled: boolean
  /** Inject the delegation policy into root agents of every preset. */
  rootPolicy: boolean
  /** Inject depth facts into every agent. */
  depthContext: boolean
  toolName: string
  /** Subagent provider used by the swarm_delegate tool. */
  provider: string
  profiles: ProfileInput[]
  tiers: Record<Tier, TierSpec>
  taskTypes: TaskType[]
  /** Per-task-type overrides merged onto `taskTypes` (so a profile patch need not restate every task type). */
  routing: Record<string, Partial<Pick<TaskType, 'preferred' | 'fallback' | 'defaultTier' | 'description'>>>
  selection: SelectionPolicy
  /** Reasoning effort: defaults by task type × difficulty, cost factors, ceilings, high-effort cap. */
  effort: EffortPolicy
  /** Native `subagent` calls: warn = allow but remind (default), guard = deny, allow = untouched. */
  nativeSubagent: 'warn' | 'guard' | 'allow' | 'takeover'
  /** Native calls without a route inherit the parent's model; when that model is strong, remind (warn) or deny (guard) and point at swarm_delegate. */
  denyInheritedStrong: boolean
  nativeToolNames: string[]
  queue: { enabled: boolean; maxWaitMs: number; downgradeAfterMs: number }
  health: { cooldownMs: number; autoRetry: boolean; maxRetries: number }
  isolation: IsolationConfig
  ledger: { file: string; keep: number }
  /** Per-session `swarm` tab (web client) fed by plugin records on the root Session. */
  panel: { enabled: boolean; recent: number; keepEnded: number; debounceMs: number }
  catalogAutofill: boolean
  leaderboards: { livebench: LiveBenchConfig; epoch: EpochConfig; terminalbench: TerminalBenchConfig; arcprize: ArcPrizeConfig; lechmazur: LechmazurConfig; opencompass: OpenCompassConfig; versions: VersionsConfig }
  prices: PricesConfig
  /** Measured subagent usage and the cache hit ratio used for cost folding (price sources live in `prices`). */
  usage: UsageConfig
  /** Structured child reports through the subagent `outputSchema` (providers that support it). */
  result: { structured: boolean }
  escalation: { relay: boolean }
  /** Reply language of injected prompt text. */
  language: 'zh' | 'en'
}

const tierNames = ['cheap', 'standard', 'strong'] as const
const TierSchema = z.union(tierNames)

const RouteSchema = z.object({
  provider: z.string().required(),
  model: z.string().required(),
  reasoningEffort: z.string(),
})

const ProfileSchema = z.object({
  id: z.string().required(),
  route: RouteSchema.required(),
  label: z.string(),
  tier: TierSchema,
  cost: z.number().min(0),
  // Optional object: keep omission as undefined instead of materializing `{}`.
  price: z.object({
    input: z.number().min(0).required(),
    output: z.number().min(0).required(),
    cacheRead: z.number().min(0).description('缓存命中的输入单价（美元/百万 token）。不写按 input 计，不会因为缺数据显得更便宜。'),
    cacheWrite: z.number().min(0).description('写入缓存的输入单价（美元/百万 token）。不写按 input 计。'),
    label: z.string(),
    periods: z.array(z.object({
      label: z.string(),
      input: z.number().min(0).required(),
      output: z.number().min(0).required(),
      cacheRead: z.number().min(0),
      cacheWrite: z.number().min(0),
      windows: z.array(z.object({
        from: z.string().required(),
        to: z.string().required(),
        days: z.array(z.union([z.natural(), z.string()])).default(undefined as never),
        timezone: z.string(),
      })).required(),
    })).default(undefined as never),
  }).default(undefined as never).description('美元/每百万 token。可加 periods 写峰谷：periods 里每段有自己的价格和时间窗（from/to 为 HH:MM，timezone 默认 UTC，days 为 1–7 或 mon…sun）。手写 price 整体优先于在线价格。'),
  speed: z.union(['fast', 'medium', 'slow'] as const),
  contextWindow: z.natural(),
  strengths: z.dict(z.number().min(0).max(5)),
  weaknesses: z.array(z.string()),
  notes: z.string(),
  maxConcurrent: z.natural(),
  efforts: z.array(z.string()).default(undefined as never),
  defaultEffort: z.string(),
  effortCost: z.dict(z.number().min(0)).default(undefined as never),
  cacheHitRatio: z.number().min(0).max(1).description('手写的缓存命中率（0–1），只用于成本折算。优先级最高：压过全局 usage.cacheHitRatio 和实测值。手写 cost 的档案不做缓存折算。'),
  enabled: z.boolean(),
})

// Object defaults stay empty: the Host's settings writer fills a missing parent from its schema default,
// so a populated default would drag non-volatile siblings (note) into a settings-page save.
const TierSpecSchema = (max: number, note: string) => z.object({
  maxConcurrent: z.natural().default(max),
  note: z.string().default(note),
}).default({} as never)

const TaskTypeSchema = z.object({
  id: z.string().required(),
  description: z.string().required(),
  needs: z.dict(z.number().min(0)).default({}),
  defaultTier: TierSchema.default('standard'),
  preferred: z.array(z.string()).default([]),
  fallback: z.array(z.string()).default([]),
})

/** Vendor-neutral default task types. Profile preferences are left empty on purpose. */
export const DEFAULT_TASK_TYPES: TaskType[] = [
  { id: 'search', description: '查找代码/文件、读日志、收集事实', needs: { toolUse: 1, longContext: 1 }, defaultTier: 'cheap', preferred: [], fallback: [] },
  { id: 'mechanical-edit', description: '机械改动：重命名、格式、批量替换、照样板改', needs: { coding: 1, instruction: 1 }, defaultTier: 'cheap', preferred: [], fallback: [] },
  { id: 'summarize', description: '摘要、整理、翻译已有材料', needs: { writing: 1, longContext: 1 }, defaultTier: 'cheap', preferred: [], fallback: [] },
  { id: 'code-edit', description: '范围清楚的实现或修 bug', needs: { coding: 2, toolUse: 1 }, defaultTier: 'standard', preferred: [], fallback: [] },
  { id: 'test', description: '写测试、跑测试、修红', needs: { coding: 2, toolUse: 1 }, defaultTier: 'standard', preferred: [], fallback: [] },
  { id: 'web-research', description: '联网调研并给出来源', needs: { research: 2, toolUse: 1, reasoning: 1, knowledge: 1 }, defaultTier: 'standard', preferred: [], fallback: [] },
  { id: 'long-read', description: '大文档、长日志、大量文件通读', needs: { longContext: 2, reasoning: 1 }, defaultTier: 'standard', preferred: [], fallback: [] },
  { id: 'vision', description: '截图、图片、界面理解', needs: { vision: 2, reasoning: 1 }, defaultTier: 'standard', preferred: [], fallback: [] },
  { id: 'chinese-writing', description: '中文写作、文档、文案', needs: { chinese: 2, writing: 1 }, defaultTier: 'standard', preferred: [], fallback: [] },
  { id: 'review', description: '审查改动、验收、找漏洞', needs: { reasoning: 2, coding: 1 }, defaultTier: 'standard', preferred: [], fallback: [] },
  { id: 'refactor', description: '跨模块重构、迁移', needs: { coding: 2, reasoning: 1, longContext: 1, agentic: 1 }, defaultTier: 'strong', preferred: [], fallback: [] },
  { id: 'debug-hard', description: '疑难调试、根因定位', needs: { reasoning: 2, coding: 2 }, defaultTier: 'strong', preferred: [], fallback: [] },
  { id: 'design', description: '架构/方案设计、权衡取舍', needs: { reasoning: 2 }, defaultTier: 'strong', preferred: [], fallback: [] },
  { id: 'math', description: '数学推导、算法证明', needs: { math: 2, reasoning: 1 }, defaultTier: 'strong', preferred: [], fallback: [] },
]

export const DEFAULT_TIERS: Record<Tier, TierSpec> = {
  cheap: { maxConcurrent: 6, note: '≈ Flash-Lite：便宜、快，适合检索、机械改动、摘要' },
  standard: { maxConcurrent: 4, note: '≈ Flash：日常主力，适合范围清楚的编码、测试、调研' },
  strong: { maxConcurrent: 2, note: '≈ Pro：最贵最强，只给设计、疑难调试、跨模块推理' },
}

export const Config: z<Config> = z.object({
  enabled: z.boolean().default(true),
  rootPolicy: z.boolean().default(true).description('给每个 preset 的根 Agent 注入委派策略。'),
  depthContext: z.boolean().default(true).description('给每个 Agent 注入当前深度、剩余深度。'),
  toolName: z.string().default('swarm_delegate'),
  provider: z.string().default('spawn'),
  profiles: z.array(ProfileSchema).default([]).description('模型能力档案，每个路由一条。'),
  tiers: z.object({
    cheap: TierSpecSchema(DEFAULT_TIERS.cheap.maxConcurrent, DEFAULT_TIERS.cheap.note),
    standard: TierSpecSchema(DEFAULT_TIERS.standard.maxConcurrent, DEFAULT_TIERS.standard.note),
    strong: TierSpecSchema(DEFAULT_TIERS.strong.maxConcurrent, DEFAULT_TIERS.strong.note),
  }).default({} as never),
  taskTypes: z.array(TaskTypeSchema).default(DEFAULT_TASK_TYPES as never),
  routing: z.dict(z.object({
    preferred: z.array(z.string()),
    fallback: z.array(z.string()),
    defaultTier: TierSchema,
    description: z.string(),
  })).default({}).description('按任务类型覆盖首选/备选档案和默认档位。'),
  selection: z.object({
    minStrongReasonChars: z.natural().default(12),
    minOverrideReasonChars: z.natural().default(12),
    onTierFull: z.union(['queue-then-downgrade', 'downgrade', 'queue', 'reject'] as const).default('queue-then-downgrade')
      .description('档位满额时：queue-then-downgrade 先排队，等待超过 queue.downgradeAfterMs 再降档；downgrade 立即降档；queue 只排队；reject 拒绝。'),
    defaultStrength: z.number().min(0).max(5).default(2.5),
    tierThresholds: z.object({ standard: z.number().default(1), strong: z.number().default(6) }).default({ standard: 1, strong: 6 }),
  }).default({} as never),
  effort: z.object({
    byTask: z.dict(z.object({ low: z.string(), medium: z.string(), high: z.string() })).default(DEFAULT_EFFORT_BY_TASK as never)
      .description('任务类型 × 难度 → 默认思考强度。写进补丁的条目按任务类型合并到内置表上。'),
    fallback: z.object({ low: z.string().default('low'), medium: z.string().default('medium'), high: z.string().default('high') }).default({} as never),
    costFactors: z.dict(z.number().min(0)).default(DEFAULT_COST_FACTORS as never).description('各强度的成本系数（medium=1）。档案的 effortCost 优先。'),
    thinkingRatio: z.dict(z.number().min(0)).default(DEFAULT_THINKING_RATIO as never).description('按价格推系数时用：每个回答 token 对应的思考 token 数（估计值）。'),
    deriveFromPrice: z.boolean().default(true),
    highThreshold: z.union(EFFORT_LEVELS).default('high'),
    minStrongHighReasonChars: z.natural().default(20),
    highConcurrency: z.natural().default(3).description('同一棵子代理树里同时运行的高强度（≥highThreshold）子代理上限；0 表示不限。'),
    onHighFull: z.union(['lower', 'queue', 'reject'] as const).default('lower'),
    ceilingByDepth: z.dict(z.union(EFFORT_LEVELS)).default({ 2: 'medium' } as never).description('子代理深度 → 最高思考强度，对该深度及更深生效。'),
    childNotAboveParent: z.boolean().default(true),
    parentCapAppliesToRoot: z.boolean().default(false),
    costTierAccounting: z.boolean().default(true),
    costBands: z.object({ standard: z.number().default(2), strong: z.number().default(6) }).default({ standard: 2, strong: 6 }),
    tieBreak: z.union(['down', 'up'] as const).default('down'),
    nativeInheritedHigh: z.union(['allow', 'deny', 'deny-when-full'] as const).default('allow'),
  }).default({} as never),
  nativeSubagent: z.union(['warn', 'guard', 'allow', 'takeover'] as const).default('warn')
    .description('原生 subagent 调用：warn 违规时放行并提醒（默认）；guard 违规时拦截；allow 不检查；takeover 全部拒绝，只能用 swarm_delegate。'),
  denyInheritedStrong: z.boolean().default(true),
  nativeToolNames: z.array(z.string()).default(['subagent']),
  queue: z.object({
    enabled: z.boolean().default(true),
    maxWaitMs: z.natural().default(30 * 60_000).description('排队最长等待；超时取消并通知父级。'),
    downgradeAfterMs: z.natural().default(2 * 60_000).description('onTierFull=queue-then-downgrade 时，因档位满额排队超过这么久就降档启动。'),
  }).default({} as never),
  health: z.object({
    cooldownMs: z.natural().default(10 * 60_000),
    autoRetry: z.boolean().default(true),
    maxRetries: z.natural().default(2),
  }).default({} as never),
  isolation: z.object({
    enabled: z.boolean().default(false),
    root: z.string().default('.dsh-swarm/worktrees').description('worktree 目录，相对仓库根；自动写进 .git/info/exclude。'),
    branchPrefix: z.string().default('swarm/'),
    base: z.string().default('HEAD'),
    commitDirty: z.boolean().default(true),
  }).default({} as never),
  ledger: z.object({
    file: z.string().default('.dsh-swarm/dispatch.jsonl').description('台账 JSONL。相对路径按根 Agent 的工作目录解析；`~/` 开头为用户目录；空字符串表示只记内存。'),
    keep: z.natural().default(500),
  }).default({} as never),
  panel: z.object({
    enabled: z.boolean().default(true).description('会话内 swarm 观察面板（web/desktop 的会话标签页）。关闭后不再往根会话写面板记录，标签页也会隐藏；/swarm-status 不受影响。'),
    recent: z.natural().default(10).description('面板和 /swarm-status 显示的最近分派台账条数（取内存台账，不读文件）。'),
    keepEnded: z.natural().default(10).description('每棵子代理树在面板上保留的已结束子代理行数。'),
    debounceMs: z.natural().default(500).description('合并更新的间隔（毫秒）：一阵变化只写一条面板记录，内容没变不写。'),
  }).default({} as never),
  catalogAutofill: z.boolean().default(true),
  leaderboards: z.object({
    livebench: z.object({
      enabled: z.boolean().default(false),
      refresh: z.union(['manual', 'startup'] as const).default('manual'),
      maxAgeDays: z.natural().default(7).description('缓存按天过期：启用 LiveBench 时，启动发现没有缓存、或缓存超过这么多天，就自动拉取一次，失败则继续用旧缓存并提醒。0 表示缓存永不过期（没有缓存时仍拉一次）。'),
      generation: z.union(['v2', 'v1'] as const).default('v2'),
      release: z.string().default('latest'),
      cacheFile: z.string().default('$DSH_HOME/.dsh-swarm/cache/livebench.json').description('缓存文件。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录。'),
      aliases: z.dict(z.array(z.string())).default({}),
      match: z.union(['segment', 'exact'] as const).default('segment').description('没写别名、又没有完全同名时，segment 接受名字片段唯一命中的那一行（如 opus-5.5 → claude-opus-5.5）；exact 只认完全同名。'),
      fillPrice: z.boolean().default(true),
      pinned: z.array(z.string()).default([]).description('档案 id 列表：别名或匹配命中带日期版本的行、榜上又有更新的日期版本时，列在这里的档案照常套用旧版本分数（仍给提示）；不在列表里的不套用。'),
      timeoutMs: z.natural().default(15_000),
    }).default({} as never),
    epoch: z.object({
      enabled: z.boolean().default(false).description('从 Epoch AI 公开数据包（CC BY 4.0）拉多个基准的分数，换算成 0–5 的能力分写进匹配到的档案。会联网。'),
      refresh: z.union(['manual', 'startup'] as const).default('manual'),
      maxAgeDays: z.natural().default(7).description('缓存按天过期：启用 Epoch 时，启动发现没有缓存、或缓存超过这么多天，就自动拉取一次，失败则继续用旧缓存并提醒。0 表示缓存永不过期（没有缓存时仍拉一次）。'),
      cacheFile: z.string().default('$DSH_HOME/.dsh-swarm/cache/epoch.json').description('缓存文件。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录。'),
      aliases: z.dict(z.array(z.string())).default({}).description('档案 id → Epoch 里的模型名（去掉末尾的 _思考强度，保留日期版本，如 deepseek-v4.1-flash-1017）。'),
      match: z.union(['segment', 'exact'] as const).default('segment').description('没写别名、又没有完全同名时，segment 接受名字片段唯一命中的那一行；exact 只认完全同名。不带日期版本的档案名不会命中带日期版本的行。'),
      pinned: z.array(z.string()).default([]).description('档案 id 列表：榜上出现更新的日期版本时，列在这里的档案照常套用所绑定版本的分数（仍给提示）。'),
      mapping: z.dict(z.dict(z.number().min(0))).description('基准名（benchmark_metadata.csv 的 benchmark 列）→ 能力键与权重，整体替换内置映射。不写用内置的五个基准。'),
      timeoutMs: z.natural().default(30_000),
    }).default({} as never),
    terminalbench: z.object({
      enabled: z.boolean().default(false).description('从 Terminal-Bench 4.1 榜单的公开提交记录（GitHub 仓库 harbor-framework/terminal-bench，Apache-2.0）读每个模型的最高准确率，换算成 0–5 写进匹配档案的 agentic。会联网。与 Epoch 同时启用时，agentic 以它为准。'),
      refresh: z.union(['manual', 'startup'] as const).default('manual'),
      maxAgeDays: z.natural().default(7).description('缓存按天过期：启用后，启动发现没有缓存、或缓存超过这么多天，就自动拉取一次，失败则继续用旧缓存并提醒。0 表示缓存永不过期（没有缓存时仍拉一次）。'),
      cacheFile: z.string().default('$DSH_HOME/.dsh-swarm/cache/terminalbench.json').description('缓存文件（原子写）。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录。拉取失败时不写。'),
      aliases: z.dict(z.array(z.string())).default({}).description('档案 id → 榜上的模型名：提交里的 API 名去掉提供方前缀（如 claude-opus-5-5、deepseek-v4-pro-0813）；提交没写 API 名时是显示名的小写连字符形式（如 deepseek-v4.1-flash-1017）。'),
      match: z.union(['segment', 'exact'] as const).default('segment').description('没写别名、又没有完全同名时，segment 接受名字片段唯一命中的那一行；exact 只认完全同名。不带日期版本的档案名不会命中带日期版本的行。'),
      pinned: z.array(z.string()).default([]).description('档案 id 列表：榜上出现更新的日期版本时，列在这里的档案照常套用所绑定版本的分数（仍给提示）。'),
      mapping: z.dict(z.dict(z.number().min(0))).description('榜单类别（Terminal-Bench 4.1）→ 能力键与权重，整体替换内置映射。不写就是 agentic。'),
      timeoutMs: z.natural().default(30_000).description('一次刷新的总时限（毫秒）：目录列表和全部提交文件的请求共用这一个期限。'),
    }).default({} as never),
    arcprize: z.object({
      enabled: z.boolean().default(false).description('从 ARC Prize 榜单页（arcprize.org/leaderboard）读 ARC-AGI-3 Standard 一列的成绩，换算成 0–5 写进匹配档案的 reasoning。会联网。与 Epoch 同时启用时，reasoning 以它为准。榜单数据没有写明许可证。'),
      refresh: z.union(['manual', 'startup'] as const).default('manual'),
      maxAgeDays: z.natural().default(7).description('缓存按天过期：启用后，启动发现没有缓存、或缓存超过这么多天，就自动拉取一次，失败则继续用旧缓存并提醒。0 表示缓存永不过期（没有缓存时仍拉一次）。'),
      cacheFile: z.string().default('$DSH_HOME/.dsh-swarm/cache/arcprize.json').description('缓存文件（原子写）。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录。拉取失败时不写。'),
      aliases: z.dict(z.array(z.string())).default({}).description('档案 id → 榜上的显示名（如 DeepSeek V4.1 Flash 1017、Claude Fable 5.2）。名字末尾的 YYYY-MM-DD 写成连在一起的八位数字（GPT-5.6 Luna 20260730）。'),
      match: z.union(['segment', 'exact'] as const).default('segment').description('没写别名、又没有完全同名时，segment 接受名字片段唯一命中的那一行；exact 只认完全同名。不带日期版本的档案名不会命中带日期版本的行。'),
      pinned: z.array(z.string()).default([]).description('档案 id 列表：榜上出现更新的日期版本时，列在这里的档案照常套用所绑定版本的分数（仍给提示）。'),
      mapping: z.dict(z.dict(z.number().min(0))).description('榜单类别（ARC-AGI-3 Standard）→ 能力键与权重，整体替换内置映射。不写就是 reasoning。'),
      timeoutMs: z.natural().default(30_000),
    }).default({} as never),
    lechmazur: z.object({
      enabled: z.boolean().default(false).description('从 lechmazur 的创意写作榜（GitHub 仓库 lechmazur/writing 的 README 排行表）读每个模型各思考强度中的最高分，换算成 0–5 写进匹配档案的 writing。会联网。个人研究者维护，仓库没有声明许可证。'),
      refresh: z.union(['manual', 'startup'] as const).default('manual'),
      maxAgeDays: z.natural().default(7).description('缓存按天过期：启用后，启动发现没有缓存、或缓存超过这么多天，就自动拉取一次，失败则继续用旧缓存并提醒。0 表示缓存永不过期（没有缓存时仍拉一次）。'),
      cacheFile: z.string().default('$DSH_HOME/.dsh-swarm/cache/lechmazur.json').description('缓存文件（原子写）。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录。拉取失败时不写。'),
      aliases: z.dict(z.array(z.string())).default({}).description('档案 id → 榜上的模型名，不带括号里的思考强度和脚注符号（如 Claude Opus 5.5、DeepSeek V4.1 Flash）。榜上的名字不带日期版本。'),
      match: z.union(['segment', 'exact'] as const).default('segment').description('没写别名、又没有完全同名时，segment 接受名字片段唯一命中的那一行；exact 只认完全同名。不带日期版本的档案名不会命中带日期版本的行。'),
      pinned: z.array(z.string()).default([]).description('档案 id 列表：榜上出现更新的日期版本时，列在这里的档案照常套用所绑定版本的分数（仍给提示）。'),
      mapping: z.dict(z.dict(z.number().min(0))).description('榜单类别（Creative Writing）→ 能力键与权重，整体替换内置映射。不写就是 writing。'),
      timeoutMs: z.natural().default(30_000),
    }).default({} as never),
    opencompass: z.object({
      enabled: z.boolean().default(false).description('从司南 OpenCompass 官方榜单的数据文件（cdn.opencompass.org.cn）读语言理解、语言表达与语用两项分数，换算成 0–5 写进匹配档案的 chinese。会联网。榜单没有单列中文维度，这两项是最接近的；数据没有写明许可证。'),
      refresh: z.union(['manual', 'startup'] as const).default('manual'),
      maxAgeDays: z.natural().default(7).description('缓存按天过期：启用后，启动发现没有缓存、或缓存超过这么多天，就自动拉取一次，失败则继续用旧缓存并提醒。0 表示缓存永不过期（没有缓存时仍拉一次）。'),
      cacheFile: z.string().default('$DSH_HOME/.dsh-swarm/cache/opencompass.json').description('缓存文件（原子写）。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录。拉取失败时不写。'),
      aliases: z.dict(z.array(z.string())).default({}).description('档案 id → 榜上的模型名，不带括号里的思考强度（如 Claude Opus 5.5、DeepSeek-V4.1-Flash-1017）。名字里的日期版本要写上。'),
      match: z.union(['segment', 'exact'] as const).default('segment').description('没写别名、又没有完全同名时，segment 接受名字片段唯一命中的那一行；exact 只认完全同名。不带日期版本的档案名不会命中带日期版本的行。'),
      pinned: z.array(z.string()).default([]).description('档案 id 列表：榜上出现更新的日期版本时，列在这里的档案照常套用所绑定版本的分数（仍给提示）。'),
      mapping: z.dict(z.dict(z.number().min(0))).description('榜单类别（Language Understanding、Language Expression and Pragmatics、Overall）→ 能力键与权重，整体替换内置映射。不写就是前两项各占一份写进 chinese；想改用总分写 { "Overall": { "chinese": 1 } }。'),
      timeoutMs: z.natural().default(30_000),
    }).default({} as never),
    versions: z.object({
      enabled: z.boolean().default(false).description('上游版本监测：查出被监测档案的 API 名当前对应哪个发布版本，榜单分数只在版本对得上时套用。会联网。只对 watch 里列出的档案生效。'),
      sources: z.array(z.union(['models.dev', 'openrouter', 'huggingface'] as const)).default(['models.dev', 'openrouter']).description('数据源，按顺序回退。models.dev 直接给出 API 名当前的版本；openrouter 和 huggingface 只列出有哪些日期版本，取最新一版当作当前版本（推断，未直接核实）。前一个失败或没有该档案的条目时用下一个，并给出提示。'),
      watch: z.dict(z.object({
        modelsDev: z.string().description('models.dev 上的「提供方 id/模型 id」，写档案路由实际调用的官方 API 名，如 deepseek/deepseek-flash。不写就不查 models.dev。'),
        family: z.string().description('型号基名：榜单上去掉日期后缀的名字，如 deepseek-v4.1-flash。必填。'),
        huggingface: z.object({
          author: z.string().description('Hugging Face 上的作者，如 deepseek-ai。'),
          search: z.string().description('搜索词，如 DeepSeek-V4.1-Flash。'),
        }).description('可选，只有开源权重的模型才有；sources 里列了 huggingface 才会查。'),
      })).default({}).description('档案 id → 监测设置。只在配置文件里写，例：{ flash: { modelsDev: "deepseek/deepseek-flash", family: "deepseek-v4.1-flash" } }。'),
      cacheFile: z.string().default('$DSH_HOME/.dsh-swarm/cache/versions.json').description('缓存文件（原子写）。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录。各来源都失败时读它，失败的结果不会写进去。'),
      maxAgeDays: z.natural().default(1).description('缓存按天过期：启动时发现某个被监测档案没有缓存、或缓存超过这么多天，就重新查询一次；查询失败继续用旧缓存并提醒。0 表示永不过期（没有缓存时仍查一次）。'),
      timeoutMs: z.natural().default(15_000).description('每个来源单次请求的超时（毫秒）。各来源同时请求，总等待不超过这个值。'),
    }).default({} as never),
  }).default({} as never),
  prices: z.object({
    litellm: z.object({
      enabled: z.boolean().default(false).description('从 LiteLLM 公开价格表拉价格（含峰谷时段），给没有手写价格的档案定价、定档。会联网。'),
      refresh: z.union(['manual', 'startup'] as const).default('manual'),
      maxAgeDays: z.natural().default(7),
      url: z.string().default('https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'),
      cacheFile: z.string().default('$DSH_HOME/.dsh-swarm/cache/litellm-prices.json').description('缓存文件。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录。'),
      aliases: z.dict(z.array(z.string())).default({}).description('档案 id → 价格表里的键，如 deepseek/deepseek-flash。'),
      match: z.union(['segment', 'exact'] as const).default('segment'),
      timeoutMs: z.natural().default(30_000),
    }).default({} as never),
    notice: z.object({
      leadMinutes: z.natural().default(15).description('价格切换前这么多分钟起，在运行时上下文里提醒主代理重新比对。'),
      afterMinutes: z.natural().default(30).description('价格切换后这么多分钟内，提醒主代理此前看到的成本已过时。'),
    }).default({} as never),
  }).default({} as never),
  usage: z.object({
    // No schema default: undefined (not written) must stay distinguishable from a written 0.
    cacheHitRatio: z.number().min(0).max(1).description('手写的全局缓存命中率（0–1），用于成本折算。不写时按实测：本会话该档案的滚动窗口样本够 minCalls 用它，否则用全局该档案的累计，都不够按 0。写了（包括写 0）就压过实测；档案自己的 cacheHitRatio 又压过这一项。手写 cost 的档案不折算。'),
    minCalls: z.natural().default(20).description('实测命中率至少要这么多次模型调用才采用（会话窗口和全局累计各自判断）。'),
    windowCalls: z.natural().default(50).description('每个「根会话 × 档案」滚动窗口保留的最近调用数；命中率按 token 加权。'),
    file: z.string().default('$DSH_HOME/.dsh-swarm/usage.json').description('全局按档案的用量累计（原子写）。$DSH_HOME 是 DSH 数据目录，~/ 是用户目录；空字符串表示只记内存。'),
  }).default({} as never),
  result: z.object({
    structured: z.boolean().default(false).description('子代理用 structured_output 交结构化结果（status/summary/changes/evidence/unverified/next）。只在子代理提供方支持 outputSchema 时生效，不支持时照常文本回报并在委派结果里注明。'),
  }).default({} as never),
  escalation: z.object({
    relay: z.boolean().default(true).description('子代理用 swarm_escalate 工具一次登记被拒绝的提权需求；子代理结束时 swarm 把清单逐层并给上级，到主代理发一条带完整清单的提醒。不放宽任何权限，与所用审批插件无关。'),
  }).default({} as never),
  language: z.union(['zh', 'en'] as const).default('zh'),
}) as never

/** Task types with `routing` overrides applied. Unknown routing keys add nothing (and are reported). */
export function effectiveTaskTypes(config: Pick<Config, 'taskTypes' | 'routing'>): { taskTypes: TaskType[]; warnings: string[] } {
  const warnings: string[] = []
  const known = new Set(config.taskTypes.map(t => t.id))
  for (const id of Object.keys(config.routing ?? {})) if (!known.has(id)) warnings.push(`routing 里的任务类型 ${id} 不存在，已忽略。`)
  const taskTypes = config.taskTypes.map((t) => {
    const r = config.routing?.[t.id]
    if (!r) return t
    return {
      ...t,
      ...r.description ? { description: r.description } : {},
      ...r.defaultTier ? { defaultTier: r.defaultTier } : {},
      ...r.preferred?.length ? { preferred: [...r.preferred] } : {},
      ...r.fallback?.length ? { fallback: [...r.fallback] } : {},
    }
  })
  return { taskTypes, warnings }
}

/** Merge user `effort.byTask` entries over the built-in table (a patch need not restate every task type). */
export function effectivePolicy(config: Pick<Config, 'effort'>): EffortPolicy {
  const byTask: EffortPolicy['byTask'] = {}
  for (const [k, v] of Object.entries(DEFAULT_EFFORT_BY_TASK)) byTask[k] = { ...v }
  for (const [k, v] of Object.entries(config.effort?.byTask ?? {})) {
    const clean = Object.fromEntries(Object.entries(v ?? {}).filter(([, x]) => typeof x === 'string' && x.length > 0))
    byTask[k] = { ...byTask[k], ...clean }
  }
  return { ...config.effort, byTask, costFactors: { ...DEFAULT_COST_FACTORS, ...config.effort?.costFactors }, thinkingRatio: { ...DEFAULT_THINKING_RATIO, ...config.effort?.thinkingRatio } }
}

/**
 * Return a copy of `schema` whose leaf at `path` is volatile. Only the object nodes along the path are
 * cloned (Schema(this) copies the node but shares its `dict`), so the plain schema stays untouched.
 */
function markVolatile(schema: z, path: readonly string[]): z {
  if (path.length === 0) return schema.volatile() as z
  const [head, ...rest] = path
  const child = schema.dict?.[head!]
  if (!child) throw new Error(`dsh-swarm: Config has no field ${path.join('.')}`)
  const copy = z(schema)
  copy.dict = { ...schema.dict, [head!]: markVolatile(child, rest) }
  return copy
}

/**
 * The schema handed to the Host. The Settings service only describes, and only accepts writes to,
 * volatile fields, so every field on the settings page is marked volatile here. Volatile values arrive as
 * references; `plainConfig` turns them back into plain values at the plugin entry, and the plugin reloads
 * itself on `loader/volatile-update`, so the rest of the code keeps reading an ordinary Config.
 */
export const HostConfig: z<Config> = SETTING_FIELDS.reduce<z>((schema, field) => markVolatile(schema, field.path), Config as z) as never

/** Same protocol as cosmokit's isVolatile, without depending on a second copy of the library. */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')
function isVolatileRef(value: unknown): value is { get(): unknown } {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value
}

/** Detached plain copy of a resolved config: volatile references replaced by their current values. */
export function plainConfig<T>(value: T): T {
  if (isVolatileRef(value)) return plainConfig(value.get()) as T
  if (Array.isArray(value)) return value.map(plainConfig) as T
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainConfig(v)])) as T
  }
  return value
}
