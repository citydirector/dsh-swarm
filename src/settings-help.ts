/**
 * Long-form help for the settings page: for every field in SETTING_FIELDS, what it controls
 * (`what`, including what the plugin does for each value and which other settings it interacts with)
 * and when to change it (`advice`), plus short display names for enum options.
 * Each entry was written against the implementation (config.ts, swarm.ts, select.ts, effort.ts,
 * prompt.ts, profiles.ts, isolation.ts, leaderboard/*), not against the field name.
 * Kept apart from settings-fields.ts so the one-line hints and the long help can change independently.
 * Keys are `field.path.join('.')` and must cover SETTING_FIELDS exactly (checked in the tests).
 */
export interface HelpText { what: string; advice: string }
export interface FieldHelp { zh: HelpText; en: HelpText }

const h = (zhWhat: string, zhAdvice: string, enWhat: string, enAdvice: string): FieldHelp => ({
  zh: { what: zhWhat, advice: zhAdvice },
  en: { what: enWhat, advice: enAdvice },
})

/** key = field.path.join('.'); covers every field in SETTING_FIELDS. */
export const FIELD_HELP: Record<string, FieldHelp> = {
  // ── General ──
  'enabled': h(
    '总开关。关闭后插件在启动时直接返回：不注入任何提示，不注册 swarm_delegate 和 swarm_merge，不检查原生 subagent 调用，也不写面板记录。设置页本身仍可用，能再把它打开。',
    '一般保持开启。只在想对比“没有插件时”的行为，或排查问题时关闭。',
    'Master switch. When off, the plugin returns at startup: no prompt injection, no swarm_delegate or swarm_merge tool, no check of native subagent calls, no panel records. This page keeps working, so you can turn it back on.',
    'Keep it on. Turn it off only to compare against a run without the plugin, or to rule it out while debugging.',
  ),
  'rootPolicy': h(
    '决定根代理（最上层的主代理）是否收到委派策略：任务类型、各档位、可用档案和选档规则。下级子代理不受这项影响，它们始终收到一段简短的下级须知。关闭后 swarm_delegate 仍然可用，但主代理只能靠工具说明来用它。',
    '一般保持开启，主代理才知道什么时候拆分、派给哪一档。只有你已在自己的提示词里写了同样规则时才关。',
    'Controls whether the root agent (the top-level lead) receives the delegation policy: task types, tiers, profiles and selection rules. Subagents are not affected and always get a short child note. With it off, swarm_delegate still works, but the lead only has the tool description to go on.',
    'Keep it on so the lead knows when to split work and which tier to use. Turn it off only if your own prompt already states these rules.',
  ),
  'depthContext': h(
    '每次请求都给每个代理附上当前委派深度、还能往下派几层、子代理树的并发占用；中文版还附各档位占用和思考强度上限。价格峰谷切换的提醒也走这条通道，关闭后一并消失。英文版的这段文字更短，不含档位占用。',
    '一般保持开启：代理看得到占用，才不容易派满或派过头。想省提示词长度，或不使用价格提醒时可以关。',
    'Adds the current delegation depth, remaining depth and subagent-tree occupancy to every request for every agent. The Chinese text also lists tier occupancy and the effort ceiling. Price-switch notices travel through this channel too and stop when it is off. The English text is shorter and omits tier occupancy.',
    'Keep it on so agents can see occupancy and avoid over-dispatching. Turn it off only to save prompt length when you do not use price notices.',
  ),
  'language': h(
    '注入提示用的语言：委派策略、深度与占用文字，以及 /swarm-status 的输出。选路说明、原生调用提醒和启动警告目前固定为中文，不随这项变化。',
    '选和你与主代理对话一致的语言。默认中文。',
    'Language of the injected prompt text: the delegation policy, the depth and occupancy text, and the /swarm-status output. Routing notes, native-call reminders and startup warnings are currently Chinese only and do not follow this setting.',
    'Pick the language you talk to the lead in. Default is Chinese.',
  ),

  // ── Native subagent guard ──
  'nativeSubagent': h(
    '处理 DSH 自带的 subagent 工具调用。违规时提醒（warn）、违规时拦截（guard）、不检查（allow）这三项只看违反档案规则的调用：路由不在档案里、strong 档、强度超上限、所在档位已满、继承 strong 模型、高强度名额已满。warn 让调用照常执行，下一次请求附上提醒；guard 拦截并返回原因。合规的调用在这三项下都照常执行，模型由调用方或 DSH 决定，不经过插件选档。全部改用 swarm_delegate（takeover）则拒绝所有原生 subagent 调用，委派策略和子代理须知里也写明不要用它，子代理全部由插件按任务类型选档、限流。subagent_fork（继承当前对话的分叉）不受这项影响。',
    '先用默认 warn。主代理反复绕过档位限制时改 guard；希望每个子代理都按档案选模型时用 takeover；不使用档位限制就选 allow。takeover 下模型仍看得到 subagent 工具，偶尔会先调一次被拒再改用 swarm_delegate；想彻底去掉，在 Agent 预设里禁用 subagent 工具。',
    'Handles calls to DSH\'s native subagent tool. Remind on violation (warn), block on violation (guard) and no checks (allow) act only on calls that break profile rules: route not in the profiles, strong tier, effort above the ceiling, tier full, inherited strong model, high-effort slots full. warn lets the call run and attaches a reminder to the next request; guard denies it with the reason. Compliant calls run in all three, with the model chosen by the caller or DSH, not by the plugin. Use swarm_delegate only (takeover) denies every native subagent call and the delegation policy and subagent notes say not to use it, so every subagent is routed and limited by the plugin. subagent_fork (a fork that inherits the conversation) is not affected.',
    'Start with the default warn. Switch to guard if the lead keeps bypassing tier limits; use takeover if every subagent should be routed by the profiles; choose allow if you do not rely on tier limits. Under takeover the model still sees the subagent tool and may try it once before switching; to remove it entirely, disable the subagent tool in the agent preset.',
  ),
  'denyInheritedStrong': h(
    '原生 subagent 调用不写模型时，子代理会继承父级的模型。父级对应 strong 档的档案时，按上一项处理（warn 提醒或 guard 拦截）。DSH 设置里指定了默认子代理路由，或没有任何档案时，这项不检查。关闭后不再检查继承；nativeSubagent 为 allow 或 takeover 时这项无效。',
    '一般保持开启，免得最贵的模型被悄悄继承下去。主代理本身就要用 strong 且你接受成本时可以关。',
    'A native subagent call without a model inherits the parent\'s model. When the parent maps to a strong-tier profile, it is handled as set in the previous option (warn reminds, guard denies). Nothing is checked when DSH settings define a default subagent route or when there are no profiles. Off: inheritance is not checked. It has no effect when nativeSubagent is allow or takeover.',
    'Keep it on so the most expensive model is not inherited silently. Turn it off only if the lead itself runs on strong and you accept the cost.',
  ),
  'effort.nativeInheritedHigh': h(
    '原生 subagent 调用没写 reasoning_effort、会继承父级的高思考强度（达到 effort.highThreshold，默认 high）时怎么办。allow：不检查；deny：一律按 nativeSubagent 的方式处理；deny-when-full：只在 effort.highConcurrency 的高强度名额已满时才处理。明确写了高强度而名额已满的调用，不论这项取值都会被检查。nativeSubagent 为 allow 或 takeover 时整项无效。',
    '默认 allow。想控制高强度开销又不想全禁，用 deny-when-full。',
    'What to do when a native subagent call names no reasoning_effort and would inherit the parent\'s high effort (at or above effort.highThreshold, default high). allow: not checked; deny: always handled as nativeSubagent says; deny-when-full: handled only when the high-effort slots from effort.highConcurrency are used up. A call that names a high effort while slots are full is checked whatever this is set to. No effect when nativeSubagent is allow or takeover.',
    'Default is allow. Use deny-when-full to limit high-effort spend without banning it outright.',
  ),

  // ── Routing and tiers ──
  'selection.onTierFull': h(
    '所选档案所在档位的并发已满（或档案自己的 maxConcurrent 已满）时怎么办。queue-then-downgrade：先排队，等待超过 queue.downgradeAfterMs（默认 2 分钟）仍满就降到更便宜的档启动；downgrade：立即降档，所有档都满时仍会排队；queue：只排队，不降档；reject：直接报错。凡是排队的情形都要求 queue.enabled 打开。',
    '一般保持默认：任务不会立刻失败，也不会无限等。成本敏感、不想让任务落到弱模型时用 queue；要由主代理自己重试时用 reject。',
    'What happens when the chosen profile\'s tier is full (or the profile\'s own maxConcurrent is). queue-then-downgrade: wait first, and after queue.downgradeAfterMs (default 2 min) start on a cheaper tier; downgrade: go to a cheaper tier at once, still queue if every tier is full; queue: wait only, never downgrade; reject: fail with an error. Every case that queues needs queue.enabled on.',
    'The default is usually right: tasks neither fail at once nor wait forever. Use queue if you never want work to land on a weaker model; use reject if the lead should retry by itself.',
  ),
  'tiers.cheap.maxConcurrent': h(
    'cheap 档同时运行的子代理数，按一棵子代理树计算。思考强度很高的便宜模型可能按更高一档占名额（见 effort.costTierAccounting）。各档加起来也不会超过 DSH 原生的 subagent.maxActiveSubagents，树满时新任务排队。',
    '默认 6。便宜档适合检索、机械改动，可以放得最宽；总数还要看 DSH 的并发上限。',
    'Number of cheap-tier subagents that may run at once, counted per subagent tree. A cheap model at high effort may take a slot of a higher tier (see effort.costTierAccounting). All tiers together never exceed DSH\'s native subagent.maxActiveSubagents; when the tree is full, new tasks queue.',
    'Default 6. The cheap tier suits search and mechanical edits, so it can be the widest; the total is still bounded by the DSH concurrency limit.',
  ),
  'tiers.standard.maxConcurrent': h(
    'standard 档同时运行的子代理数，按一棵子代理树计算。受 DSH 原生 subagent.maxActiveSubagents 约束，各档加起来不会超过它。满额时的行为由 selection.onTierFull 决定。',
    '默认 4，适合日常编码、测试、调研。机器或额度吃紧时调低。',
    'Number of standard-tier subagents that may run at once, counted per subagent tree. Bounded by DSH\'s native subagent.maxActiveSubagents; all tiers together never exceed it. What happens when full is set by selection.onTierFull.',
    'Default 4, fits everyday coding, tests and research. Lower it if the machine or your quota is tight.',
  ),
  'tiers.strong.maxConcurrent': h(
    'strong 档同时运行的子代理数，按一棵子代理树计算。strong 最贵，另有规则：选 strong 必须在 reason 里写够字数的理由，否则降到 standard。受 DSH 原生 subagent.maxActiveSubagents 约束。',
    '默认 2。想控制开销就保持小值，设成 1 可强制 strong 任务逐个做。',
    'Number of strong-tier subagents that may run at once, counted per subagent tree. Strong is the most expensive tier and has extra rules: choosing it needs a long enough reason, otherwise the task drops to standard. Bounded by DSH\'s native subagent.maxActiveSubagents.',
    'Default 2. Keep it small to control spend; 1 makes strong tasks run one at a time.',
  ),
  'queue.enabled': h(
    '总开关：满额时能不能排队。关闭后，selection.onTierFull 为 queue-then-downgrade 时直接降档；为 queue，或各档都满、子代理树已满时，派发直接失败并提示“排队已关闭”。',
    '一般保持开启。想让失败立刻暴露、由主代理自己安排时关闭。',
    'Whether a full tier may queue at all. Off: with selection.onTierFull set to queue-then-downgrade the task downgrades at once; with queue, or when every tier or the whole tree is full, the dispatch fails with a "queueing is off" message.',
    'Keep it on. Turn it off only if you want failures to show up immediately so the lead can plan around them.',
  ),
  'health.autoRetry': h(
    '子代理因供应商故障（限流、额度、服务不可用等）结束时，插件把这条路由标为暂不可用（health.cooldownMs，默认 10 分钟），换另一个档案重新派发，最多 health.maxRetries 次（默认 2），并通知主代理。关闭后结果原样交回，路由仍会被标记，之后的派发会绕开它。启动失败的重试不受这项控制。',
    '有两个以上档案时保持开启。只有一个档案时没有可换的，开不开都一样。',
    'When a subagent ends because of a provider failure (rate limit, quota, outage), the plugin marks that route unavailable for health.cooldownMs (default 10 min), re-dispatches to another profile up to health.maxRetries times (default 2) and tells the lead. Off: the result is returned as is; the route is still marked, so later dispatches avoid it. Retry after a failed start is not controlled by this option.',
    'Keep it on when you have two or more profiles. With a single profile there is nothing to switch to.',
  ),

  // ── Reasoning effort ──
  'effort.deriveFromPrice': h(
    '决定各思考强度的成本系数（medium = 1）从哪来。开启：对有价格、且没写 effortCost 的档案，用输入价和输出价估算，思考 token 按输出价计费；关闭：所有档案用统一的 effort.costFactors。系数会影响“有效成本”，进而影响选档排序和档位占用。',
    '一般保持开启，前提是档案有价格（手写或在线价格）；没有价格时这项不起作用。',
    'Sets where the cost factor of each effort level (medium = 1) comes from. On: for profiles that have a price and no effortCost, it is estimated from input and output price, with thinking tokens billed as output. Off: every profile uses the shared effort.costFactors. The factor drives effective cost, which affects candidate ranking and tier occupancy.',
    'Keep it on if profiles have prices (handwritten or online); without prices it has no effect.',
  ),
  'effort.costTierAccounting': h(
    '开启：用“成本 × 强度系数”对照 effort.costBands（默认 standard 2、strong 6），便宜模型开高强度时按更高一档占名额；那一档满了，就先降低强度再派。关闭：名额只按档案自己的档位计算，不看强度。',
    '一般保持开启，能防止便宜模型开高强度时悄悄超出预算。只想要简单计数时关闭。',
    'On: cost times effort factor is compared with effort.costBands (default standard 2, strong 6); a cheap model at high effort then takes a slot of the higher tier, and if that tier is full the effort is lowered first. Off: slots follow the profile\'s own tier and ignore effort.',
    'Keep it on so cheap models at high effort cannot exceed the budget unnoticed. Turn it off if you want plain counting.',
  ),
  'effort.childNotAboveParent': h(
    '开启：子代理的思考强度不超过派它的代理自己的强度，超过的按父级强度派并写明原因。这条对第 1 层及更深的子代理派下级时生效；根代理的直接下级是否受限看下一项。与 effort.ceilingByDepth（默认第 2 层最高 medium）各自独立。',
    '一般保持开启，避免下级比上级更费钱。',
    'On: a subagent\'s effort never exceeds its parent\'s; anything higher is dispatched at the parent\'s level with a note. It applies when a subagent at depth 1 or deeper delegates; whether the root\'s direct children are limited is decided by the next option. It is independent of effort.ceilingByDepth (default: depth 2 and deeper at most medium).',
    'Keep it on so children do not cost more than their parents.',
  ),
  'effort.parentCapAppliesToRoot': h(
    '让上一项也管根代理的直接下级：开启后，它们的强度不能高于根代理当前的强度。关闭（默认）时，根代理可以自己用低强度，却派出按任务类型默认强度运行的下级。上一项关闭时这项无效。',
    '默认关闭。根代理常跑在低强度、又想让所有下级都不高于它时才开。',
    'Extends the previous option to the root agent\'s direct children: when on, their effort cannot exceed the root\'s current effort. Off (default): the root may run at low effort while its children run at the task-type default. No effect if the previous option is off.',
    'Leave it off by default. Turn it on if the root usually runs at low effort and you want every child capped by it.',
  ),
  'effort.onHighFull': h(
    '高强度子代理（强度达到 effort.highThreshold，默认 high）已有 effort.highConcurrency 个在运行时，新的高强度派发怎么办。lower：降到档案支持的、低于阈值的最高强度再启动；档案没有更低强度就换下一个档案；queue：排队；reject：直接失败。',
    '一般保持 lower，任务照常进行只是少想一点。必须保证高强度的任务用 queue。',
    'What to do with a new high-effort dispatch (effort at or above effort.highThreshold, default high) when effort.highConcurrency high-effort subagents already run. lower: start at the highest level the profile supports below the threshold, or try the next profile if it has none; queue: wait; reject: fail.',
    'Keep lower so work continues with a little less thinking. Use queue for tasks that must run at high effort.',
  ),
  'effort.tieBreak': h(
    '档案不支持所要的思考强度时，插件取最接近的一个。两边一样近时，down 取较低的，up 取较高的。选路估算成本时用同样的结果。固定了强度的档案不受影响。',
    '一般保持 down，省钱；强度偏低影响质量时改 up。',
    'When a profile does not support the asked effort, the plugin takes the nearest supported level. If two are equally near, down takes the lower one and up the higher one. Cost estimates in routing use the same result. Profiles with a pinned effort are not affected.',
    'Keep down to save cost; switch to up if too little thinking hurts quality.',
  ),
  'effort.highConcurrency': h(
    '同一棵子代理树里，同时运行的高强度子代理上限（强度达到 effort.highThreshold，默认 high），原生 subagent 派出的也计入。0 表示不限。超出时按 effort.onHighFull 处理。属于 DSH 原生 subagent.maxActiveSubagents 能容纳的范围。',
    '默认 3。高强度最费钱，想限制开销就调小；不想限制设 0。',
    'Maximum number of high-effort subagents (effort at or above effort.highThreshold, default high) running at once in one subagent tree, native subagent calls included. 0 means unlimited. Beyond it, effort.onHighFull applies. It sits within what DSH\'s native subagent.maxActiveSubagents allows.',
    'Default 3. High effort is the most expensive; lower it to limit spend, or set 0 for no limit.',
  ),

  // ── Prices and leaderboards ──
  'prices.litellm.enabled': h(
    '从 LiteLLM 公开价格表（默认来自 GitHub）拉价格，缓存到本地，超过 7 天视为过期。只给没有手写价格的档案定价，包括峰谷时段；档位和相对成本若也是默认值，会按价格重新推算。手写 price 始终优先。需要联网。',
    '默认关闭。档案没有价格、又想按成本选路或收到峰谷提醒时再开；开启后看启动警告里的匹配结果。',
    'Fetches the public LiteLLM price table (from GitHub by default) and caches it locally; a cache older than 7 days counts as stale. It prices only profiles without a handwritten price, peak and off-peak windows included; tier and relative cost are re-derived from the price if they were still defaults. A handwritten price always wins. Uses the network.',
    'Off by default. Turn it on when profiles have no price and you want cost-aware routing or peak notices; then check the startup warnings for what matched.',
  ),
  'prices.litellm.refresh': h(
    '什么时候联网更新价格表。manual：启动时只在没有缓存或缓存过期时拉，其余用 /swarm-scores refresh 手动更新；startup：每次启动都拉。仅在价格表启用时有效。',
    '一般保持 manual，启动更快也不依赖网络。需要价格始终最新时用 startup。',
    'When to update the price table over the network. manual: on start only if there is no cache or it is stale, otherwise via /swarm-scores refresh; startup: on every start. Only matters when online prices are enabled.',
    'Keep manual for faster, network-independent starts. Use startup if prices must always be current.',
  ),
  'prices.litellm.match': h(
    '档案没写别名、价格表里又没有同名项时怎么找。segment：接受名字片段唯一命中的一行；exact：只认同名或别名，其余档案不定价。别名优先于这里。',
    '默认 segment 省事。启动警告里出现张冠李戴的匹配时，写别名或改 exact。',
    'How to look up a profile that has no alias and no same-name row in the table. segment: accept the one row whose name segment matches uniquely; exact: only the same name or an alias, other profiles stay unpriced. Aliases take precedence.',
    'segment is convenient. If a startup warning shows a wrong match, add an alias or switch to exact.',
  ),
  'prices.litellm.aliases': h(
    '手工指定档案对应的价格表键，格式是 JSON 对象：档案 id → 键名数组，例如 {"my-profile": ["deepseek/deepseek-flash"]}。写了别名的档案按别名取价。',
    '只在自动匹配找不到、或匹配错了时填。留空 {} 即可。',
    'Pins profiles to specific price-table keys, as a JSON object: profile id → array of keys, for example {"my-profile": ["deepseek/deepseek-flash"]}. A profile with an alias is priced from it.',
    'Fill it only when automatic matching finds nothing or the wrong row. Leave {} otherwise.',
  ),
  'prices.notice.leadMinutes': h(
    '仅对有峰谷价格的档案有意义。距下一次价格切换不到这么多分钟时，运行时上下文会预告切换后的价格、档位和相对成本变化，让主代理重新比对。需要 depthContext 开启，且只提醒还能继续委派的代理。',
    '默认 15。任务通常很短就调小，常常长时间运行就调大。',
    'Only meaningful for profiles with peak and off-peak prices. Within this many minutes of the next price switch, the runtime context previews the new price, tier and relative cost so the lead can re-compare. Needs depthContext on, and only reaches agents that can still delegate.',
    'Default 15. Lower it for short tasks, raise it if tasks run long.',
  ),
  'prices.notice.afterMinutes': h(
    '价格切换后的这么多分钟内，运行时上下文会提示：此前对话和工具结果里看到的成本、档位已过时，以新的为准；新派的任务已按新价格选路。需要 depthContext 开启。',
    '默认 30，保持即可。',
    'For this many minutes after a price switch, the runtime context says costs and tiers seen earlier in the conversation are out of date and new dispatches already use the new price. Needs depthContext on.',
    'Default 30; keep it.',
  ),
  'leaderboards.livebench.enabled': h(
    '从 LiveBench 榜单拉分数，按类别换算成 0–5 的能力分写进匹配到的档案，选路时用来在同一档里挑更合适的模型。手写的能力分不会被覆盖。还可补价格（见“用 LiveBench 补价格”）。缓存超过 7 天视为过期。需要联网。',
    '默认关闭。档案没写能力分、想让选路有依据时再开。',
    'Fetches LiveBench scores, converts them to 0–5 strengths per category and writes them into matched profiles; routing uses them to pick the better model within a tier. Handwritten strengths are never overwritten. It can also fill prices (see "Price from LiveBench"). A cache older than 7 days counts as stale. Uses the network.',
    'Off by default. Turn it on when profiles have no strengths and you want routing to rest on data.',
  ),
  'leaderboards.livebench.refresh': h(
    '什么时候联网更新 LiveBench 数据。manual：启动时只在没有缓存或缓存过期时拉，其余用 /swarm-scores refresh；startup：每次启动都拉。仅在 LiveBench 启用时有效。',
    '一般保持 manual。',
    'When to update LiveBench data over the network. manual: on start only if there is no cache or it is stale, otherwise via /swarm-scores refresh; startup: on every start. Only matters when LiveBench is enabled.',
    'Keep manual.',
  ),
  'leaderboards.livebench.generation': h(
    '选 LiveBench 的哪一代榜单。v2 是 livebench.ai 上当前的 2.0；v1 是已冻结的 1.0（最后一版在 2026 年 6 月）。价格数据来自 v2 的 cost 表，v1 一般没有。',
    '用默认 v2。只有要对照旧结果时才选 v1。',
    'Which LiveBench generation to use. v2 is the current LiveBench 2.0 on livebench.ai; v1 is the frozen 1.0 (last release June 2026). Price data comes from the v2 cost table; v1 generally has none.',
    'Use the default v2. Pick v1 only to compare with older results.',
  ),
  'leaderboards.livebench.match': h(
    '档案没写别名、榜单里又没有同名模型时怎么找。segment：接受名字片段唯一命中的一行，例如 opus-5.5 对上 claude-opus-5.5；exact：只认同名或别名。',
    '默认 segment。出现匹配错误时写别名或改 exact。',
    'How to look up a profile that has no alias and no same-name model on the board. segment: accept the one row whose name segment matches uniquely, for example opus-5.5 to claude-opus-5.5; exact: same name or alias only.',
    'Default segment. On a wrong match, add an alias or switch to exact.',
  ),
  'leaderboards.livebench.fillPrice': h(
    '开启：档案既没有手写价格也没有在线价格时，用 LiveBench 的固定价补上；档位和相对成本若还是默认值，也按这个价格推算。在线价格表先应用，这里只补它没覆盖的档案。LiveBench 未启用时无效。',
    '一般保持开启。你想让没有价格的档案保持“按档位默认成本”时才关。',
    'On: a profile with neither a handwritten nor an online price gets LiveBench\'s fixed price, and its tier and relative cost are re-derived from it if they were still defaults. Online prices are applied first, so this only fills profiles they did not cover. No effect while LiveBench is off.',
    'Keep it on. Turn it off if you want unpriced profiles to keep the default cost of their tier.',
  ),
  'leaderboards.livebench.aliases': h(
    '手工指定档案对应的 LiveBench 模型名，JSON 对象：档案 id → 模型名数组。写了别名的档案按别名取数据。',
    '只在自动匹配不到或匹配错时填，否则留空 {}。',
    'Pins profiles to specific LiveBench model names, as a JSON object: profile id → array of names. A profile with an alias takes its data from those names.',
    'Fill it only when automatic matching fails or is wrong; otherwise leave {}.',
  ),
  'catalogAutofill': h(
    '启动时向 DSH 的模型目录查询每个档案：补上下文窗口，不支持图片输入就把看图能力记为 0，补可选的思考强度列表和默认强度。手写的值不会被覆盖。目录不提供价格。关闭后这些只能手写；没有强度列表的档案不传 reasoning_effort，用模型默认。',
    '一般保持开启，省去手写，也能避免传出模型不支持的强度。',
    'At startup, asks the DSH model catalog about each profile: fills the context window, sets vision strength to 0 for models without image input, and fills the list of selectable efforts and the default effort. Handwritten values are never overwritten. The catalog has no prices. Off: these must be written by hand; a profile without an effort list gets no reasoning_effort and uses the model default.',
    'Keep it on: it saves writing them by hand and avoids passing efforts a model does not support.',
  ),

  // ── Isolation and panel ──
  'isolation.enabled': h(
    '开启后，swarm_delegate 多出 isolation 参数，并注册 swarm_merge；主代理在某次派发里写 isolation=worktree，那个子代理才会在独立的 git worktree（默认放在 .dsh-swarm/worktrees，分支前缀 swarm/）里工作，不是所有改代码的任务都自动隔离。完成后用 swarm_merge 按派发顺序逐个 --no-ff 合并；合并要求主工作区没有未提交的已跟踪改动，冲突的分支会中止合并并列出冲突文件。',
    '默认关闭。多个子代理要并行改代码、又怕互相覆盖时再开；工作区必须是 git 仓库。',
    'On: swarm_delegate gains an isolation parameter and swarm_merge is registered. Only a dispatch where the lead passes isolation=worktree runs in its own git worktree (default under .dsh-swarm/worktrees, branch prefix swarm/); code tasks are not isolated automatically. Afterwards swarm_merge merges them one by one with --no-ff in dispatch order. It requires the main checkout to have no uncommitted tracked changes; a conflicting branch is aborted and its files are listed.',
    'Off by default. Turn it on when several subagents edit code in parallel and could overwrite each other; the workspace must be a git repository.',
  ),
  'isolation.commitDirty': h(
    '合并每个 worktree 分支前，开启时插件先在该 worktree 里 git add -A 并提交残留改动（提交者记为 dsh-swarm），再合并。关闭时只合并已提交的内容，没有新提交的分支会被跳过，未提交的改动留在 worktree 里。仅在 isolation.enabled 开启时有意义。',
    '一般保持开启，免得子代理忘了提交而丢结果。想让子代理自己写提交信息时关闭。',
    'Before merging each worktree branch: on, the plugin runs git add -A and commits leftovers in that worktree (author dsh-swarm), then merges. Off: only commits already made are merged; a branch with no new commits is skipped and uncommitted changes stay in the worktree. Only matters when isolation.enabled is on.',
    'Keep it on so a forgotten commit does not lose results. Turn it off if you want subagents to write their own commits.',
  ),
  'panel.enabled': h(
    '会话里的 swarm 标签页，显示排队中、运行中和刚结束的子代理以及档位占用。关闭后不再往根会话写面板记录，标签页隐藏；/swarm-status 仍然可用。',
    '一般保持开启，方便看进度。只在不想往会话里写这些记录时关闭。',
    'The swarm tab in a conversation shows queued, running and recently ended subagents and tier occupancy. Off: no panel records are written to the root session and the tab is hidden; /swarm-status keeps working.',
    'Keep it on to follow progress. Turn it off only if you do not want these records written into sessions.',
  ),
}

/** Display names for enum options: [Chinese (short), English]. Covers every option of every `enum` field. */
export const OPTION_LABELS: Record<string, Record<string, [zh: string, en: string]>> = {
  'language': { zh: ['中文', 'Chinese'], en: ['英文', 'English'] },
  'nativeSubagent': { warn: ['违规时提醒', 'Remind on violation'], guard: ['违规时拦截', 'Block on violation'], allow: ['不检查', 'No checks'], takeover: ['全部改用 swarm_delegate', 'Use swarm_delegate only'] },
  'effort.nativeInheritedHigh': { allow: ['放行', 'Allow'], deny: ['拒绝', 'Deny'], 'deny-when-full': ['满额时拒绝', 'Deny when full'] },
  'selection.onTierFull': { 'queue-then-downgrade': ['先排队再降档', 'Queue, then downgrade'], downgrade: ['立即降档', 'Downgrade now'], queue: ['只排队', 'Queue only'], reject: ['直接拒绝', 'Reject'] },
  'effort.onHighFull': { lower: ['降低强度', 'Lower effort'], queue: ['排队等待', 'Queue'], reject: ['直接拒绝', 'Reject'] },
  'effort.tieBreak': { down: ['取较低强度', 'Pick lower'], up: ['取较高强度', 'Pick higher'] },
  'prices.litellm.refresh': { manual: ['缺失或过期时拉', 'When missing or stale'], startup: ['每次启动都拉', 'Every start'] },
  'prices.litellm.match': { segment: ['允许片段匹配', 'Allow partial match'], exact: ['只认同名', 'Exact name only'] },
  'leaderboards.livebench.refresh': { manual: ['缺失或过期时拉', 'When missing or stale'], startup: ['每次启动都拉', 'Every start'] },
  'leaderboards.livebench.generation': { v2: ['v2（当前版）', 'v2 (current)'], v1: ['v1（已冻结）', 'v1 (frozen)'] },
  'leaderboards.livebench.match': { segment: ['允许片段匹配', 'Allow partial match'], exact: ['只认同名', 'Exact name only'] },
}
