/**
 * Help for the settings page, one entry per field in SETTING_FIELDS.
 * Each entry is a tree per language: a leaf is one line of text, a branch is [heading, children].
 * The page draws it like the `tree` command, collapsed under the field's one-line hint.
 * Top-level branches, in order, only the ones that apply: What it does, Values, extra term branches,
 * Related, Not affected, and Advice, which is required and always last. Branches nest at most two levels.
 * Each entry was written against the implementation (config.ts, swarm.ts, select.ts, effort.ts,
 * prompt.ts, profiles.ts, isolation.ts, leaderboard/*), not against the field name.
 * Kept apart from settings-fields.ts so the one-line hints and the long help can change independently.
 * Keys are `field.path.join('.')` and must cover SETTING_FIELDS exactly (checked in the tests).
 */
import { BOARD_DOCS, boardHelp, boardOptionLabels } from "./board-settings.js";
/** key = field.path.join('.'); covers every field in SETTING_FIELDS. */
export const FIELD_HELP = {
    'enabled': {
        zh: [
            ['作用', [
                    '总开关。',
                ]],
            ['取值', [
                    '开：插件正常运行。',
                    '关：插件在启动时直接返回：不注入任何提示，不注册 swarm_delegate 和 swarm_merge，不检查原生 subagent 调用，也不写面板记录。',
                ]],
            ['例外', [
                    '设置页本身仍可用，能再把它打开。',
                ]],
            ['建议', [
                    '一般保持开启。',
                    '只在想对比“没有插件时”的行为，或排查问题时关闭。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Master switch.',
                ]],
            ['Values', [
                    'On: the plugin runs normally.',
                    'Off: the plugin returns at startup. No prompt injection, no swarm_delegate or swarm_merge tool, no check of native subagent calls, no panel records.',
                ]],
            ['Not affected', [
                    'This page keeps working, so you can turn it back on.',
                ]],
            ['Advice', [
                    'Keep it on.',
                    'Turn it off only to compare against a run without the plugin, or to rule it out while debugging.',
                ]],
        ],
    },
    'rootPolicy': {
        zh: [
            ['作用', [
                    '决定根代理（最上层的主代理）是否收到委派策略。',
                    '策略内容：任务类型、各档位、可用档案和选档规则。',
                ]],
            ['取值', [
                    '开：根代理收到委派策略。',
                    '关：根代理不收委派策略；swarm_delegate 仍然可用，但主代理只能靠工具说明来用它。',
                ]],
            ['例外', [
                    '下级子代理不受这项影响，它们始终收到一段简短的下级须知。',
                ]],
            ['建议', [
                    '一般保持开启，主代理才知道什么时候拆分、派给哪一档。',
                    '只有你已在自己的提示词里写了同样规则时才关。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Controls whether the root agent (the top-level lead) receives the delegation policy.',
                    'The policy covers task types, tiers, profiles and selection rules.',
                ]],
            ['Values', [
                    'On: the root agent receives the policy.',
                    'Off: no policy; swarm_delegate still works, but the lead only has the tool description to go on.',
                ]],
            ['Not affected', [
                    'Subagents are not affected. They always get a short child note.',
                ]],
            ['Advice', [
                    'Keep it on so the lead knows when to split work and which tier to use.',
                    'Turn it off only if your own prompt already states these rules.',
                ]],
        ],
    },
    'depthContext': {
        zh: [
            ['作用', [
                    '每次请求给每个代理附上当前委派深度、还能往下派几层、子代理树的并发占用。',
                ]],
            ['取值', [
                    '开：附上上述内容。中文版还附各档位占用和思考强度上限；英文版更短，不含档位占用。',
                    '关：不附；价格峰谷切换的提醒也随之消失。',
                ]],
            ['关联', [
                    'prices.notice.leadMinutes 和 prices.notice.afterMinutes 的提醒走这条通道，需要本项开启。',
                ]],
            ['建议', [
                    '一般保持开启：代理看得到占用，才不容易派满或派过头。',
                    '想省提示词长度，或不使用价格提醒时可以关。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Adds the current delegation depth, remaining depth and subagent-tree occupancy to every request for every agent.',
                ]],
            ['Values', [
                    'On: adds the text above. The Chinese text also lists tier occupancy and the effort ceiling; the English text is shorter and omits tier occupancy.',
                    'Off: nothing is added, and price-switch notices stop too.',
                ]],
            ['Related', [
                    'The notices from prices.notice.leadMinutes and prices.notice.afterMinutes travel through this channel and need it on.',
                ]],
            ['Advice', [
                    'Keep it on so agents can see occupancy and avoid over-dispatching.',
                    'Turn it off only to save prompt length when you do not use price notices.',
                ]],
        ],
    },
    'escalation.relay': {
        zh: [
            ['作用', [
                    '子代理遇到需要更高权限的操作（工作区外读写、被沙箱拦下的命令、联网等）时，不逐条申请，而是用 swarm_escalate 工具一次登记；它结束时由 dsh-swarm 把清单交给上级。',
                ]],
            ['取值', [
                    '开：注册 swarm_escalate 工具；主代理和子代理的委派策略里各加一段提权说明；子代理结束时，清单并入仍在运行的上级的清单，到主代理时发一条带完整清单的提醒。',
                    '关：不注册这个工具，策略里不加提权说明，子代理结束时也不转交任何清单。',
                ]],
            ['不受影响', [
                    '任何权限都不会因此放宽：清单只是告诉上级有哪些操作被拒绝，是否执行仍由主代理按它自己的审批流程决定。',
                    '与所用的审批插件无关。',
                ]],
            ['建议', [
                    '一般保持开启：子代理的权限在派出时已固定，没有这条通道，被拒绝的操作只能靠读报告发现。',
                    '不派子代理，或子代理从不需要更高权限时，关掉可以少一个工具和一段提示。',
                ]],
        ],
        en: [
            ['What it does', [
                    'When a subagent needs wider access for an operation (writes outside the workspace, a command the sandbox blocked, network access), it registers all such operations once with the swarm_escalate tool instead of asking one by one; dsh-swarm hands the list to its parent when it finishes.',
                ]],
            ['Values', [
                    'On: the swarm_escalate tool is registered; the lead and child delegation policies each gain an escalation paragraph; when a child finishes, its list is merged into a still-running parent\'s list, and the lead receives one notice with the full list.',
                    'Off: the tool is not registered, the policies carry no escalation paragraph, and nothing is relayed when a child finishes.',
                ]],
            ['Not affected', [
                    'No access is widened: the list only tells the parent which operations were denied, and the lead still decides through its own approval path.',
                    'Independent of the approval plugin in use.',
                ]],
            ['Advice', [
                    'Keep it on: a subagent\'s access is fixed when it starts, and without this channel a denied operation is only found by reading reports.',
                    'Turn it off to save one tool and one prompt paragraph when you do not delegate, or when children never need wider access.',
                ]],
        ],
    },
    'language': {
        zh: [
            ['作用', [
                    '注入提示用的语言。',
                ]],
            ['取值', [
                    '中文（zh）：提示用中文，默认。',
                    '英文（en）：提示用英文。',
                ]],
            ['影响', [
                    '委派策略。',
                    '深度与占用文字。',
                    '/swarm-status 的输出。',
                ]],
            ['例外', [
                    '选路说明、原生调用提醒和启动警告目前固定为中文，不随这项变化。',
                ]],
            ['建议', [
                    '选和你与主代理对话一致的语言。',
                    '默认中文。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Language of the injected prompt text.',
                ]],
            ['Values', [
                    'Chinese (zh): prompts in Chinese. This is the default.',
                    'English (en): prompts in English.',
                ]],
            ['Applies to', [
                    'The delegation policy.',
                    'The depth and occupancy text.',
                    'The /swarm-status output.',
                ]],
            ['Not affected', [
                    'Routing notes, native-call reminders and startup warnings are currently Chinese only and do not follow this setting.',
                ]],
            ['Advice', [
                    'Pick the language you talk to the lead in.',
                    'Default is Chinese.',
                ]],
        ],
    },
    'nativeSubagent': {
        zh: [
            ['作用', [
                    '处理 DSH 自带 subagent 工具的调用。',
                ]],
            ['取值', [
                    '违规时提醒（warn）：违规调用照常执行，下一次请求附上提醒。',
                    '违规时拦截（guard）：违规调用被拒绝，返回原因。',
                    '不检查（allow）：不看原生调用。',
                    '全部改用 swarm_delegate（takeover）：所有原生调用都拒绝；委派策略和子代理须知里写明不要用它，子代理全部由插件选档、限流。',
                ]],
            ['“违规”指', [
                    '路由不在档案里',
                    'strong 档',
                    '强度超上限',
                    '所在档位已满',
                    '继承 strong 模型',
                    '高强度名额已满',
                ]],
            ['关联', [
                    '前三项下合规的调用都照常执行，模型由调用方或 DSH 决定，不经过插件选档。',
                    'denyInheritedStrong 和 effort.nativeInheritedHigh 在 allow 或 takeover 下无效。',
                ]],
            ['例外', [
                    'subagent_fork（继承当前对话的分叉）不受影响。',
                ]],
            ['建议', [
                    '先用默认 warn。',
                    '主代理反复绕过档位限制时改 guard。',
                    '希望每个子代理都按档案选模型时用 takeover。',
                    '不使用档位限制就选 allow。',
                    'takeover 下模型仍看得到 subagent 工具，偶尔会先调一次被拒再改用 swarm_delegate；想彻底去掉，在 Agent 预设里禁用 subagent 工具。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Handles calls to DSH\'s native subagent tool.',
                ]],
            ['Values', [
                    'Remind on violation (warn): a violating call runs, and the next request carries a reminder.',
                    'Block on violation (guard): a violating call is denied with the reason.',
                    'No checks (allow): native calls are not looked at.',
                    'Use swarm_delegate only (takeover): every native call is denied; the delegation policy and subagent notes say not to use it, so every subagent is routed and limited by the plugin.',
                ]],
            ['“Violation” means', [
                    'route not in the profiles',
                    'strong tier',
                    'effort above the ceiling',
                    'tier full',
                    'inherited strong model',
                    'high-effort slots full',
                ]],
            ['Related', [
                    'Under the first three, compliant calls run as usual, with the model chosen by the caller or DSH, not by the plugin.',
                    'denyInheritedStrong and effort.nativeInheritedHigh have no effect under allow or takeover.',
                ]],
            ['Not affected', [
                    'subagent_fork (a fork that inherits the conversation) is not affected.',
                ]],
            ['Advice', [
                    'Start with the default warn.',
                    'Switch to guard if the lead keeps bypassing tier limits.',
                    'Use takeover if every subagent should be routed by the profiles.',
                    'Choose allow if you do not rely on tier limits.',
                    'Under takeover the model still sees the subagent tool and may try it once before switching to swarm_delegate; to remove it entirely, disable the subagent tool in the agent preset.',
                ]],
        ],
    },
    'denyInheritedStrong': {
        zh: [
            ['作用', [
                    '原生 subagent 调用不写模型时，子代理继承父级的模型。',
                    '本项管父级对应 strong 档时怎么办。',
                ]],
            ['取值', [
                    '开：父级对应 strong 档的档案时，按 nativeSubagent 处理（warn 提醒或 guard 拦截）。',
                    '关：不检查继承。',
                ]],
            ['关联', [
                    'nativeSubagent 为 allow 或 takeover 时无效。',
                    'DSH 设置里指定了默认子代理路由，或没有任何档案时，不检查。',
                ]],
            ['建议', [
                    '一般保持开启，免得最贵的模型被悄悄继承下去。',
                    '主代理本身就要用 strong 且你接受成本时可以关。',
                ]],
        ],
        en: [
            ['What it does', [
                    'A native subagent call without a model inherits the parent\'s model.',
                    'This option decides what happens when the parent maps to a strong tier.',
                ]],
            ['Values', [
                    'On: when the parent maps to a strong-tier profile, handle it as nativeSubagent says (warn reminds, guard denies).',
                    'Off: inheritance is not checked.',
                ]],
            ['Related', [
                    'No effect when nativeSubagent is allow or takeover.',
                    'Nothing is checked when DSH settings define a default subagent route or when there are no profiles.',
                ]],
            ['Advice', [
                    'Keep it on so the most expensive model is not inherited silently.',
                    'Turn it off only if the lead itself runs on strong and you accept the cost.',
                ]],
        ],
    },
    'effort.nativeInheritedHigh': {
        zh: [
            ['作用', [
                    '原生 subagent 调用没写 reasoning_effort、会继承父级的高思考强度时怎么办。',
                    '“高”指达到 effort.highThreshold（默认 high）。',
                ]],
            ['取值', [
                    '放行（allow）：不检查。',
                    '拒绝（deny）：一律按 nativeSubagent 的方式处理。',
                    '满额时拒绝（deny-when-full）：只在 effort.highConcurrency 的高强度名额已满时才处理。',
                ]],
            ['关联', [
                    'nativeSubagent 为 allow 或 takeover 时整项无效。',
                ]],
            ['例外', [
                    '明确写了高强度而名额已满的调用，不论这项取值都会被检查。',
                ]],
            ['建议', [
                    '默认 allow。',
                    '想控制高强度开销又不想全禁，用 deny-when-full。',
                ]],
        ],
        en: [
            ['What it does', [
                    'What to do when a native subagent call names no reasoning_effort and would inherit the parent\'s high effort.',
                    '“High” means at or above effort.highThreshold (default high).',
                ]],
            ['Values', [
                    'Allow (allow): not checked.',
                    'Deny (deny): always handled as nativeSubagent says.',
                    'Deny when full (deny-when-full): handled only when the high-effort slots from effort.highConcurrency are used up.',
                ]],
            ['Related', [
                    'No effect when nativeSubagent is allow or takeover.',
                ]],
            ['Not affected', [
                    'A call that names a high effort while slots are full is checked whatever this is set to.',
                ]],
            ['Advice', [
                    'Default is allow.',
                    'Use deny-when-full to limit high-effort spend without banning it outright.',
                ]],
        ],
    },
    'selection.onTierFull': {
        zh: [
            ['作用', [
                    '所选档案所在档位的并发已满（或档案自己的 maxConcurrent 已满）时怎么办。',
                ]],
            ['取值', [
                    '先排队再降档（queue-then-downgrade）：先排队，等待超过 queue.downgradeAfterMs（默认 2 分钟）仍满就降到更便宜的档启动。',
                    '立即降档（downgrade）：立即降到更便宜的档；所有档都满时仍会排队。',
                    '只排队（queue）：只排队，不降档。',
                    '直接拒绝（reject）：直接报错。',
                ]],
            ['关联', [
                    '凡是排队的情形都要求 queue.enabled 打开。',
                ]],
            ['建议', [
                    '一般保持默认：任务不会立刻失败，也不会无限等。',
                    '成本敏感、不想让任务落到弱模型时用 queue。',
                    '要由主代理自己重试时用 reject。',
                ]],
        ],
        en: [
            ['What it does', [
                    'What happens when the chosen profile\'s tier is full (or the profile\'s own maxConcurrent is).',
                ]],
            ['Values', [
                    'Queue, then downgrade (queue-then-downgrade): wait first; after queue.downgradeAfterMs (default 2 min) still full, start on a cheaper tier.',
                    'Downgrade now (downgrade): go to a cheaper tier at once; still queue if every tier is full.',
                    'Queue only (queue): wait only, never downgrade.',
                    'Reject (reject): fail with an error.',
                ]],
            ['Related', [
                    'Every case that queues needs queue.enabled on.',
                ]],
            ['Advice', [
                    'The default is usually right: tasks neither fail at once nor wait forever.',
                    'Use queue if you never want work to land on a weaker model.',
                    'Use reject if the lead should retry by itself.',
                ]],
        ],
    },
    'tiers.cheap.maxConcurrent': {
        zh: [
            ['作用', [
                    'cheap 档同时运行的子代理数，按一棵子代理树计算。',
                ]],
            ['取值', [
                    '默认 6。',
                ]],
            ['关联', [
                    '思考强度很高的便宜模型可能按更高一档占名额（见 effort.costTierAccounting）。',
                    '各档加起来不会超过 DSH 原生的 subagent.maxActiveSubagents，树满时新任务排队。',
                ]],
            ['建议', [
                    '便宜档适合检索、机械改动，可以放得最宽。',
                    '总数还要看 DSH 的并发上限。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Number of cheap-tier subagents that may run at once, counted per subagent tree.',
                ]],
            ['Values', [
                    'Default 6.',
                ]],
            ['Related', [
                    'A cheap model at high effort may take a slot of a higher tier (see effort.costTierAccounting).',
                    'All tiers together never exceed DSH\'s native subagent.maxActiveSubagents; when the tree is full, new tasks queue.',
                ]],
            ['Advice', [
                    'The cheap tier suits search and mechanical edits, so it can be the widest.',
                    'The total is still bounded by the DSH concurrency limit.',
                ]],
        ],
    },
    'tiers.standard.maxConcurrent': {
        zh: [
            ['作用', [
                    'standard 档同时运行的子代理数，按一棵子代理树计算。',
                ]],
            ['取值', [
                    '默认 4。',
                ]],
            ['关联', [
                    '受 DSH 原生 subagent.maxActiveSubagents 约束，各档加起来不会超过它。',
                    '满额时的行为由 selection.onTierFull 决定。',
                ]],
            ['建议', [
                    '适合日常编码、测试、调研。',
                    '机器或额度吃紧时调低。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Number of standard-tier subagents that may run at once, counted per subagent tree.',
                ]],
            ['Values', [
                    'Default 4.',
                ]],
            ['Related', [
                    'Bounded by DSH\'s native subagent.maxActiveSubagents; all tiers together never exceed it.',
                    'What happens when full is set by selection.onTierFull.',
                ]],
            ['Advice', [
                    'Fits everyday coding, tests and research.',
                    'Lower it if the machine or your quota is tight.',
                ]],
        ],
    },
    'tiers.strong.maxConcurrent': {
        zh: [
            ['作用', [
                    'strong 档同时运行的子代理数，按一棵子代理树计算。',
                    'strong 是最贵的一档。',
                ]],
            ['取值', [
                    '默认 2。',
                    '1：strong 任务逐个做。',
                ]],
            ['关联', [
                    '选 strong 必须在 reason 里写够字数的理由，否则降到 standard。',
                    '受 DSH 原生 subagent.maxActiveSubagents 约束。',
                ]],
            ['建议', [
                    '想控制开销就保持小值。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Number of strong-tier subagents that may run at once, counted per subagent tree.',
                    'Strong is the most expensive tier.',
                ]],
            ['Values', [
                    'Default 2.',
                    '1: strong tasks run one at a time.',
                ]],
            ['Related', [
                    'Choosing strong needs a long enough reason, otherwise the task drops to standard.',
                    'Bounded by DSH\'s native subagent.maxActiveSubagents.',
                ]],
            ['Advice', [
                    'Keep it small to control spend.',
                ]],
        ],
    },
    'queue.enabled': {
        zh: [
            ['作用', [
                    '总开关：满额时能不能排队。',
                ]],
            ['取值', [
                    '开：满额时可以排队。',
                    '关：不排队，见“关联”。',
                ]],
            ['关联', [
                    '关闭后，selection.onTierFull 为 queue-then-downgrade 时直接降档。',
                    '关闭后，selection.onTierFull 为 queue，或各档都满、子代理树已满时，派发直接失败并提示“排队已关闭”。',
                ]],
            ['建议', [
                    '一般保持开启。',
                    '想让失败立刻暴露、由主代理自己安排时关闭。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Whether a full tier may queue at all.',
                ]],
            ['Values', [
                    'On: a full tier may queue.',
                    'Off: no queueing; see Related.',
                ]],
            ['Related', [
                    'Off: with selection.onTierFull set to queue-then-downgrade, the task downgrades at once.',
                    'Off: with queue, or when every tier or the whole tree is full, the dispatch fails with a “queueing is off” message.',
                ]],
            ['Advice', [
                    'Keep it on.',
                    'Turn it off only if you want failures to show up immediately so the lead can plan around them.',
                ]],
        ],
    },
    'health.autoRetry': {
        zh: [
            ['作用', [
                    '子代理因供应商故障（限流、额度、服务不可用等）结束时怎么办。',
                ]],
            ['取值', [
                    '开：插件把这条路由标为暂不可用（health.cooldownMs，默认 10 分钟），换另一个档案重新派发，最多 health.maxRetries 次（默认 2），并通知主代理。',
                    '关：结果原样交回；路由仍会被标记，之后的派发会绕开它。',
                ]],
            ['例外', [
                    '启动失败的重试不受这项控制。',
                ]],
            ['建议', [
                    '有两个以上档案时保持开启。',
                    '只有一个档案时没有可换的，开不开都一样。',
                ]],
        ],
        en: [
            ['What it does', [
                    'What happens when a subagent ends because of a provider failure (rate limit, quota, outage).',
                ]],
            ['Values', [
                    'On: the plugin marks that route unavailable for health.cooldownMs (default 10 min), re-dispatches to another profile up to health.maxRetries times (default 2) and tells the lead.',
                    'Off: the result is returned as is; the route is still marked, so later dispatches avoid it.',
                ]],
            ['Not affected', [
                    'Retry after a failed start is not controlled by this option.',
                ]],
            ['Advice', [
                    'Keep it on when you have two or more profiles.',
                    'With a single profile there is nothing to switch to, so on or off is the same.',
                ]],
        ],
    },
    'effort.deriveFromPrice': {
        zh: [
            ['作用', [
                    '决定各思考强度的成本系数（medium = 1）从哪来。',
                ]],
            ['取值', [
                    '开：对有价格、且没写 effortCost 的档案，用输入价和输出价估算，思考 token 按输出价计费。',
                    '关：所有档案用统一的 effort.costFactors。',
                ]],
            ['关联', [
                    '系数会影响“有效成本”，进而影响选档排序和档位占用。',
                    '没有价格时这项不起作用。',
                ]],
            ['建议', [
                    '一般保持开启，前提是档案有价格（手写或在线价格）。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Sets where the cost factor of each effort level (medium = 1) comes from.',
                ]],
            ['Values', [
                    'On: for profiles that have a price and no effortCost, estimate it from input and output price, with thinking tokens billed as output.',
                    'Off: every profile uses the shared effort.costFactors.',
                ]],
            ['Related', [
                    'The factor drives effective cost, which affects candidate ranking and tier occupancy.',
                    'Without prices it has no effect.',
                ]],
            ['Advice', [
                    'Keep it on if profiles have prices (handwritten or online).',
                ]],
        ],
    },
    'effort.costTierAccounting': {
        zh: [
            ['作用', [
                    '决定名额按什么占：档案自己的档位，还是“成本 × 强度系数”。',
                ]],
            ['取值', [
                    '开：用“成本 × 强度系数”对照 effort.costBands（默认 standard 2、strong 6）。便宜模型开高强度时，按更高一档占名额；那一档满了，就先降低强度再派。',
                    '关：名额只按档案自己的档位计算，不看强度。',
                ]],
            ['建议', [
                    '一般保持开启，能防止便宜模型开高强度时悄悄超出预算。',
                    '只想要简单计数时关闭。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Decides how slots are counted: by the profile\'s own tier, or by cost times effort factor.',
                ]],
            ['Values', [
                    'On: compare cost times effort factor with effort.costBands (default standard 2, strong 6). A cheap model at high effort takes a slot of the higher tier; if that tier is full, the effort is lowered first.',
                    'Off: slots follow the profile\'s own tier and ignore effort.',
                ]],
            ['Advice', [
                    'Keep it on so cheap models at high effort cannot exceed the budget unnoticed.',
                    'Turn it off if you want plain counting.',
                ]],
        ],
    },
    'effort.childNotAboveParent': {
        zh: [
            ['作用', [
                    '子代理的思考强度是否可以超过派它的代理。',
                ]],
            ['取值', [
                    '开：不超过派它的代理自己的强度；超过的按父级强度派，并写明原因。',
                    '关：不做这项限制。',
                ]],
            ['关联', [
                    '这条对第 1 层及更深的子代理派下级时生效；根代理的直接下级是否受限看 effort.parentCapAppliesToRoot。',
                    '与 effort.ceilingByDepth（默认第 2 层最高 medium）各自独立。',
                ]],
            ['建议', [
                    '一般保持开启，避免下级比上级更费钱。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Whether a subagent\'s effort may exceed that of the agent that dispatched it.',
                ]],
            ['Values', [
                    'On: never exceeds the parent\'s; anything higher is dispatched at the parent\'s level with a note.',
                    'Off: no such limit.',
                ]],
            ['Related', [
                    'It applies when a subagent at depth 1 or deeper delegates; whether the root\'s direct children are limited is decided by effort.parentCapAppliesToRoot.',
                    'It is independent of effort.ceilingByDepth (default: depth 2 and deeper at most medium).',
                ]],
            ['Advice', [
                    'Keep it on so children do not cost more than their parents.',
                ]],
        ],
    },
    'effort.parentCapAppliesToRoot': {
        zh: [
            ['作用', [
                    '让 effort.childNotAboveParent 也管根代理的直接下级。',
                ]],
            ['取值', [
                    '开：它们的强度不能高于根代理当前的强度。',
                    '关（默认）：根代理可以自己用低强度，却派出按任务类型默认强度运行的下级。',
                ]],
            ['关联', [
                    'effort.childNotAboveParent 关闭时这项无效。',
                ]],
            ['建议', [
                    '默认关闭。',
                    '根代理常跑在低强度、又想让所有下级都不高于它时才开。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Extends effort.childNotAboveParent to the root agent\'s direct children.',
                ]],
            ['Values', [
                    'On: their effort cannot exceed the root\'s current effort.',
                    'Off (default): the root may run at low effort while its children run at the task-type default.',
                ]],
            ['Related', [
                    'No effect if effort.childNotAboveParent is off.',
                ]],
            ['Advice', [
                    'Leave it off by default.',
                    'Turn it on if the root usually runs at low effort and you want every child capped by it.',
                ]],
        ],
    },
    'effort.onHighFull': {
        zh: [
            ['作用', [
                    '高强度子代理（强度达到 effort.highThreshold，默认 high）已有 effort.highConcurrency 个在运行时，新的高强度派发怎么办。',
                ]],
            ['取值', [
                    '降低强度（lower）：降到档案支持的、低于阈值的最高强度再启动；档案没有更低强度就换下一个档案。',
                    '排队等待（queue）：排队。',
                    '直接拒绝（reject）：直接失败。',
                ]],
            ['建议', [
                    '一般保持 lower，任务照常进行只是少想一点。',
                    '必须保证高强度的任务用 queue。',
                ]],
        ],
        en: [
            ['What it does', [
                    'What to do with a new high-effort dispatch (effort at or above effort.highThreshold, default high) when effort.highConcurrency high-effort subagents already run.',
                ]],
            ['Values', [
                    'Lower effort (lower): start at the highest level the profile supports below the threshold, or try the next profile if it has none.',
                    'Queue (queue): wait.',
                    'Reject (reject): fail.',
                ]],
            ['Advice', [
                    'Keep lower so work continues with a little less thinking.',
                    'Use queue for tasks that must run at high effort.',
                ]],
        ],
    },
    'effort.tieBreak': {
        zh: [
            ['作用', [
                    '档案不支持所要的思考强度时，插件取最接近的一个。',
                    '本项管两边一样近时取哪个。',
                ]],
            ['取值', [
                    '取较低强度（down）：取较低的。',
                    '取较高强度（up）：取较高的。',
                ]],
            ['关联', [
                    '选路估算成本时用同样的结果。',
                ]],
            ['例外', [
                    '固定了强度的档案不受影响。',
                ]],
            ['建议', [
                    '一般保持 down，省钱。',
                    '强度偏低影响质量时改 up。',
                ]],
        ],
        en: [
            ['What it does', [
                    'When a profile does not support the asked effort, the plugin takes the nearest supported level.',
                    'This option decides which one when two are equally near.',
                ]],
            ['Values', [
                    'Pick lower (down): take the lower one.',
                    'Pick higher (up): take the higher one.',
                ]],
            ['Related', [
                    'Cost estimates in routing use the same result.',
                ]],
            ['Not affected', [
                    'Profiles with a pinned effort are not affected.',
                ]],
            ['Advice', [
                    'Keep down to save cost.',
                    'Switch to up if too little thinking hurts quality.',
                ]],
        ],
    },
    'effort.highConcurrency': {
        zh: [
            ['作用', [
                    '同一棵子代理树里，同时运行的高强度子代理上限。',
                    '“高强度”指达到 effort.highThreshold（默认 high）；原生 subagent 派出的也计入。',
                ]],
            ['取值', [
                    '默认 3。',
                    '0：不限。',
                ]],
            ['关联', [
                    '超出时按 effort.onHighFull 处理。',
                    '属于 DSH 原生 subagent.maxActiveSubagents 能容纳的范围。',
                ]],
            ['建议', [
                    '高强度最费钱，想限制开销就调小。',
                    '不想限制设 0。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Maximum number of high-effort subagents running at once in one subagent tree.',
                    '“High-effort” means at or above effort.highThreshold (default high); native subagent calls count too.',
                ]],
            ['Values', [
                    'Default 3.',
                    '0: unlimited.',
                ]],
            ['Related', [
                    'Beyond the limit, effort.onHighFull applies.',
                    'It sits within what DSH\'s native subagent.maxActiveSubagents allows.',
                ]],
            ['Advice', [
                    'High effort is the most expensive; lower it to limit spend.',
                    'Set 0 for no limit.',
                ]],
        ],
    },
    'prices.litellm.enabled': {
        zh: [
            ['作用', [
                    '从 LiteLLM 公开价格表（默认来自 GitHub）拉价格，缓存到本地。',
                ]],
            ['取值', [
                    '开：联网拉取；缓存超过 7 天视为过期。只给没有手写价格的档案定价，包括峰谷时段；档位和相对成本若也是默认值，会按价格重新推算。',
                    '关：不联网取价。',
                ]],
            ['关联', [
                    '手写 price 始终优先。',
                    '价格表里的缓存价（cache_read / cache_creation）也会读入。成本按缓存命中率折算，命中率取值顺序：档案手写 cacheHitRatio → 全局手写 usage.cacheHitRatio（写 0 也算写了）→ 本会话该档案实测（样本 ≥ usage.minCalls）→ 全局该档案实测累计 → 0。手写 cost 的档案不折算。这几项在配置文件里改，不在设置页。',
                    '模型档案卡片的档位和相对成本是按标价算的；命中率折算后两者有变化时，卡片会另起一行写出折算后的值，选路用折算后的值。实测调用数不足 usage.minCalls 时命中率按默认值 0，卡片的来源标签会写明。',
                ]],
            ['建议', [
                    '默认关闭。',
                    '档案没有价格、又想按成本选路或收到峰谷提醒时再开。',
                    '开启后看启动警告里的匹配结果。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Fetches the public LiteLLM price table (from GitHub by default) and caches it locally.',
                ]],
            ['Values', [
                    'On: uses the network; a cache older than 7 days counts as stale. It prices only profiles without a handwritten price, peak and off-peak windows included; tier and relative cost are re-derived from the price if they were still defaults.',
                    'Off: no online prices.',
                ]],
            ['Related', [
                    'A handwritten price always wins.',
                    'Cache prices in the table (cache_read / cache_creation) are read too. Cost is folded with a cache hit ratio taken in this order: the profile\'s written cacheHitRatio → the written global usage.cacheHitRatio (0 counts as written) → this session\'s measured ratio for the profile (≥ usage.minCalls samples) → the global measured total → 0. Profiles with a written cost are never folded. These are config-file settings, not on this page.',
                    'A profile card\'s tier and relative cost are computed from the list price. When folding the cache hit ratio changes either, the card adds a line with the folded values, and routing uses those. With fewer measured calls than usage.minCalls the ratio stays at the default 0, and the card\'s source label says so.',
                ]],
            ['Advice', [
                    'Off by default.',
                    'Turn it on when profiles have no price and you want cost-aware routing or peak notices.',
                    'Then check the startup warnings for what matched.',
                ]],
        ],
    },
    'prices.litellm.refresh': {
        zh: [
            ['作用', [
                    '什么时候联网更新价格表。',
                ]],
            ['取值', [
                    '缺失或过期时拉（manual）：启动时只在没有缓存或缓存过期时拉，其余用 /swarm-scores refresh 手动更新。',
                    '每次启动都拉（startup）：每次启动都拉。',
                ]],
            ['关联', [
                    '仅在价格表启用（prices.litellm.enabled）时有效。',
                ]],
            ['建议', [
                    '一般保持 manual，启动更快也不依赖网络。',
                    '需要价格始终最新时用 startup。',
                ]],
        ],
        en: [
            ['What it does', [
                    'When to update the price table over the network.',
                ]],
            ['Values', [
                    'When missing or stale (manual): on start only if there is no cache or it is stale, otherwise update by hand with /swarm-scores refresh.',
                    'Every start (startup): on every start.',
                ]],
            ['Related', [
                    'Only matters when online prices (prices.litellm.enabled) are on.',
                ]],
            ['Advice', [
                    'Keep manual for faster, network-independent starts.',
                    'Use startup if prices must always be current.',
                ]],
        ],
    },
    'prices.litellm.match': {
        zh: [
            ['作用', [
                    '档案没写别名、价格表里又没有同名项时怎么找。',
                ]],
            ['取值', [
                    '允许片段匹配（segment）：接受名字片段唯一命中的一行。',
                    '只认同名（exact）：只认同名或别名，其余档案不定价。',
                ]],
            ['关联', [
                    '别名（prices.litellm.aliases）优先于这里。',
                ]],
            ['建议', [
                    '默认 segment 省事。',
                    '启动警告里出现张冠李戴的匹配时，写别名或改 exact。',
                ]],
        ],
        en: [
            ['What it does', [
                    'How to look up a profile that has no alias and no same-name row in the table.',
                ]],
            ['Values', [
                    'Allow partial match (segment): accept the one row whose name segment matches uniquely.',
                    'Exact name only (exact): only the same name or an alias; other profiles stay unpriced.',
                ]],
            ['Related', [
                    'Aliases (prices.litellm.aliases) take precedence.',
                ]],
            ['Advice', [
                    'segment is convenient.',
                    'If a startup warning shows a wrong match, add an alias or switch to exact.',
                ]],
        ],
    },
    'prices.litellm.aliases': {
        zh: [
            ['作用', [
                    '手工指定档案对应的价格表键。',
                ]],
            ['取值', [
                    'JSON 对象：档案 id → 键名数组，例如 {"my-profile": ["deepseek/deepseek-flash"]}。',
                    '{}：不指定。',
                ]],
            ['关联', [
                    '写了别名的档案按别名取价。',
                ]],
            ['建议', [
                    '只在自动匹配找不到、或匹配错了时填。',
                    '留空 {} 即可。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Pins profiles to specific price-table keys.',
                ]],
            ['Values', [
                    'A JSON object: profile id → array of keys, for example {"my-profile": ["deepseek/deepseek-flash"]}.',
                    '{}: nothing pinned.',
                ]],
            ['Related', [
                    'A profile with an alias is priced from it.',
                ]],
            ['Advice', [
                    'Fill it only when automatic matching finds nothing or the wrong row.',
                    'Leave {} otherwise.',
                ]],
        ],
    },
    'prices.notice.leadMinutes': {
        zh: [
            ['作用', [
                    '距下一次价格切换不到这么多分钟时，运行时上下文预告切换后的价格、档位和相对成本变化，让主代理重新比对。',
                ]],
            ['取值', [
                    '默认 15。',
                ]],
            ['关联', [
                    '仅对有峰谷价格的档案有意义。',
                    '需要 depthContext 开启。',
                    '只提醒还能继续委派的代理。',
                ]],
            ['建议', [
                    '任务通常很短就调小，常常长时间运行就调大。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Within this many minutes of the next price switch, the runtime context previews the new price, tier and relative cost so the lead can re-compare.',
                ]],
            ['Values', [
                    'Default 15.',
                ]],
            ['Related', [
                    'Only meaningful for profiles with peak and off-peak prices.',
                    'Needs depthContext on.',
                    'Only reaches agents that can still delegate.',
                ]],
            ['Advice', [
                    'Lower it for short tasks, raise it if tasks run long.',
                ]],
        ],
    },
    'prices.notice.afterMinutes': {
        zh: [
            ['作用', [
                    '价格切换后的这么多分钟内，运行时上下文会提示：此前对话和工具结果里看到的成本、档位已过时，以新的为准；新派的任务已按新价格选路。',
                ]],
            ['取值', [
                    '默认 30。',
                ]],
            ['关联', [
                    '需要 depthContext 开启。',
                ]],
            ['建议', [
                    '保持默认 30 即可。',
                ]],
        ],
        en: [
            ['What it does', [
                    'For this many minutes after a price switch, the runtime context says costs and tiers seen earlier in the conversation are out of date and new dispatches already use the new price.',
                ]],
            ['Values', [
                    'Default 30.',
                ]],
            ['Related', [
                    'Needs depthContext on.',
                ]],
            ['Advice', [
                    'Keep the default 30.',
                ]],
        ],
    },
    'leaderboards.livebench.enabled': {
        zh: [
            ['作用', [
                    '不再推荐：LiveBench 的排名已不可靠，能力分改用 Epoch（leaderboards.epoch）。',
                    '从 LiveBench 榜单拉分数，按类别换算成 0–5 的能力分写进匹配到的档案，选路时用来在同一档里挑更合适的模型。',
                ]],
            ['取值', [
                    '开：联网拉取；缓存超过 7 天视为过期。',
                    '关：不联网取分。',
                ]],
            ['关联', [
                    '手写的能力分不会被覆盖。',
                    '还可补价格（见 leaderboards.livebench.fillPrice「用 LiveBench 补价格」）。',
                ]],
            ['建议', [
                    '默认关闭，建议保持关闭，改开 leaderboards.epoch。',
                ]],
        ],
        en: [
            ['What it does', [
                    'No longer recommended: LiveBench rankings are no longer reliable; use Epoch (leaderboards.epoch) for strengths.',
                    'Fetches LiveBench scores, converts them to 0–5 strengths per category and writes them into matched profiles; routing uses them to pick the better model within a tier.',
                ]],
            ['Values', [
                    'On: uses the network; a cache older than 7 days counts as stale.',
                    'Off: no LiveBench data.',
                ]],
            ['Related', [
                    'Handwritten strengths are never overwritten.',
                    'It can also fill prices (see leaderboards.livebench.fillPrice, “Price from LiveBench”).',
                ]],
            ['Advice', [
                    'Off by default; keep it off and enable leaderboards.epoch instead.',
                ]],
        ],
    },
    'leaderboards.livebench.refresh': {
        zh: [
            ['作用', [
                    '什么时候联网更新 LiveBench 数据。',
                ]],
            ['取值', [
                    '缺失或过期时拉（manual）：启动时只在没有缓存或缓存过期时拉，其余用 /swarm-scores refresh。',
                    '每次启动都拉（startup）：每次启动都拉。',
                ]],
            ['关联', [
                    '仅在 LiveBench 启用时有效。',
                ]],
            ['建议', [
                    '一般保持 manual。',
                ]],
        ],
        en: [
            ['What it does', [
                    'When to update LiveBench data over the network.',
                ]],
            ['Values', [
                    'When missing or stale (manual): on start only if there is no cache or it is stale, otherwise via /swarm-scores refresh.',
                    'Every start (startup): on every start.',
                ]],
            ['Related', [
                    'Only matters when LiveBench is enabled.',
                ]],
            ['Advice', [
                    'Keep manual.',
                ]],
        ],
    },
    'leaderboards.livebench.generation': {
        zh: [
            ['作用', [
                    '选 LiveBench 的哪一代榜单。',
                ]],
            ['取值', [
                    'v2（当前版）：livebench.ai 上当前的 2.0。',
                    'v1（已冻结）：已冻结的 1.0（最后一版在 2026 年 6 月）。',
                ]],
            ['关联', [
                    '价格数据来自 v2 的 cost 表，v1 一般没有。',
                ]],
            ['建议', [
                    '用默认 v2。',
                    '只有要对照旧结果时才选 v1。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Which LiveBench generation to use.',
                ]],
            ['Values', [
                    'v2 (current): the current LiveBench 2.0 on livebench.ai.',
                    'v1 (frozen): the frozen 1.0 (last release June 2026).',
                ]],
            ['Related', [
                    'Price data comes from the v2 cost table; v1 generally has none.',
                ]],
            ['Advice', [
                    'Use the default v2.',
                    'Pick v1 only to compare with older results.',
                ]],
        ],
    },
    'leaderboards.livebench.match': {
        zh: [
            ['作用', [
                    '档案没写别名、榜单里又没有同名模型时怎么找。',
                ]],
            ['取值', [
                    '允许片段匹配（segment）：接受名字片段唯一命中的一行，例如 opus-5.5 对上 claude-opus-5.5。',
                    '只认同名（exact）：只认同名或别名。',
                ]],
            ['建议', [
                    '默认 segment。',
                    '出现匹配错误时写别名或改 exact。',
                ]],
        ],
        en: [
            ['What it does', [
                    'How to look up a profile that has no alias and no same-name model on the board.',
                ]],
            ['Values', [
                    'Allow partial match (segment): accept the one row whose name segment matches uniquely, for example opus-5.5 to claude-opus-5.5.',
                    'Exact name only (exact): same name or alias only.',
                ]],
            ['Advice', [
                    'Default segment.',
                    'On a wrong match, add an alias or switch to exact.',
                ]],
        ],
    },
    'leaderboards.livebench.fillPrice': {
        zh: [
            ['作用', [
                    '档案既没有手写价格也没有在线价格时，要不要用 LiveBench 的价格补。',
                ]],
            ['取值', [
                    '开：用 LiveBench 的固定价补上；档位和相对成本若还是默认值，也按这个价格推算。',
                    '关：不补。',
                ]],
            ['关联', [
                    '在线价格表先应用，这里只补它没覆盖的档案。',
                    'LiveBench 未启用时无效。',
                ]],
            ['建议', [
                    '一般保持开启。',
                    '你想让没有价格的档案保持“按档位默认成本”时才关。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Whether a profile with neither a handwritten nor an online price gets LiveBench\'s price.',
                ]],
            ['Values', [
                    'On: fill LiveBench\'s fixed price; tier and relative cost are re-derived from it if they were still defaults.',
                    'Off: not filled.',
                ]],
            ['Related', [
                    'Online prices are applied first, so this only fills profiles they did not cover.',
                    'No effect while LiveBench is off.',
                ]],
            ['Advice', [
                    'Keep it on.',
                    'Turn it off if you want unpriced profiles to keep the default cost of their tier.',
                ]],
        ],
    },
    'leaderboards.livebench.aliases': {
        zh: [
            ['作用', [
                    '手工指定档案对应的 LiveBench 模型名。',
                ]],
            ['取值', [
                    'JSON 对象：档案 id → 模型名数组。',
                    '{}：不指定。',
                ]],
            ['关联', [
                    '写了别名的档案按别名取数据。',
                ]],
            ['建议', [
                    '只在自动匹配不到或匹配错时填，否则留空 {}。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Pins profiles to specific LiveBench model names.',
                ]],
            ['Values', [
                    'A JSON object: profile id → array of names.',
                    '{}: nothing pinned.',
                ]],
            ['Related', [
                    'A profile with an alias takes its data from those names.',
                ]],
            ['Advice', [
                    'Fill it only when automatic matching fails or is wrong; otherwise leave {}.',
                ]],
        ],
    },
    'leaderboards.epoch.enabled': {
        zh: [
            ['作用', [
                    '从 Epoch AI 公开数据包（epoch.ai/data/benchmark_data.zip）读五个基准的分数，按榜内百分位换算成 0–5 的能力分，写进匹配到的档案。',
                    ['基准与能力键', [
                            'MirrorCode → coding（编码）、agentic（智能体）',
                            'FrontierMath Tiers 1–3 v2 → math（数学）',
                            'ARC-AGI-2 → reasoning（推理）',
                            'Furniture Assembly → vision（看图）',
                            'SimpleQA Verified → knowledge（知识）',
                        ]],
                    '同一模型的多个思考强度取最高分；不同日期版本是不同的模型，分数不混用。',
                ]],
            ['取值', [
                    '开：联网拉取；缓存超过 maxAgeDays（默认 7 天）视为过期。',
                    '关：不从 Epoch 取分。',
                ]],
            ['没有来源的能力键', [
                    'toolUse、longContext、chinese、writing、instruction、dataAnalysis、research 没有对应基准，Epoch 不写这些键。',
                ]],
            ['授权', [
                    '数据按 CC BY 4.0 发布，使用时须署名：Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks。',
                ]],
            ['关联', [
                    '手写的能力分不会被覆盖。',
                    '与 LiveBench 同时启用时先套 LiveBench、后套 Epoch，同一能力键以 Epoch 为准。',
                    '别名绑定的日期版本在榜上已有更新版本时，不套用并提醒；确认仍用旧版本就写进 leaderboards.epoch.pinned。',
                ]],
            ['建议', [
                    '默认关闭。',
                    '想让选路按能力分挑模型时开启，出现版本或匹配提醒时补别名。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Reads five benchmarks from the Epoch AI data package (epoch.ai/data/benchmark_data.zip), converts them to 0–5 strengths by in-board percentile and writes them into matched profiles.',
                    ['Benchmarks and keys', [
                            'MirrorCode → coding, agentic',
                            'FrontierMath Tiers 1–3 v2 → math',
                            'ARC-AGI-2 → reasoning',
                            'Furniture Assembly → vision',
                            'SimpleQA Verified → knowledge',
                        ]],
                    'Several effort levels of one model count as their best score; different date versions are different models and never share scores.',
                ]],
            ['Values', [
                    'On: uses the network; a cache older than maxAgeDays (default 7) counts as stale.',
                    'Off: no Epoch data.',
                ]],
            ['Keys without a source', [
                    'toolUse, longContext, chinese, writing, instruction, dataAnalysis and research have no benchmark here; Epoch does not write them.',
                ]],
            ['License', [
                    'Published under CC BY 4.0; credit: Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks.',
                ]],
            ['Related', [
                    'Handwritten strengths are never overwritten.',
                    'With LiveBench also on, LiveBench applies first and Epoch last, so Epoch wins shared keys.',
                    'When the board lists a newer date version than the one an alias binds, that row is not applied and a warning says so; list the profile in leaderboards.epoch.pinned to keep the old version.',
                ]],
            ['Advice', [
                    'Off by default.',
                    'Turn it on when routing should rest on strengths; add aliases when a version or matching warning appears.',
                ]],
        ],
    },
    'leaderboards.epoch.refresh': {
        zh: [
            ['作用', [
                    '什么时候联网更新 Epoch 数据包。',
                ]],
            ['取值', [
                    '缺失或过期时拉（manual）：启动时只在没有缓存或缓存过期时拉，其余用 /swarm-scores refresh。',
                    '每次启动都拉（startup）：每次启动都拉（约 2.4 MB）。',
                ]],
            ['关联', [
                    '仅在 Epoch 启用时有效；/swarm-scores refresh 总会重新拉。',
                ]],
            ['建议', [
                    '一般保持 manual。',
                ]],
        ],
        en: [
            ['What it does', [
                    'When to update the Epoch data package over the network.',
                ]],
            ['Values', [
                    'When missing or stale (manual): on start only if there is no cache or it is stale, otherwise via /swarm-scores refresh.',
                    'Every start (startup): on every start (about 2.4 MB).',
                ]],
            ['Related', [
                    'Only matters when Epoch is enabled; /swarm-scores refresh always re-fetches.',
                ]],
            ['Advice', [
                    'Keep manual.',
                ]],
        ],
    },
    'leaderboards.epoch.match': {
        zh: [
            ['作用', [
                    '档案没写别名、Epoch 里又没有同名模型时怎么找。',
                ]],
            ['取值', [
                    '允许片段匹配（segment）：接受名字片段唯一命中的一行。',
                    '只认同名（exact）：只认同名或别名。',
                ]],
            ['版本守卫', [
                    '不带日期版本的档案名（如 deepseek-v4.1-flash）不会对上带日期版本的行（如 deepseek-v4.1-flash-1017）。',
                    '榜上同一基名有多个版本时，不靠名字猜，提示写别名。',
                ]],
            ['建议', [
                    '默认 segment。',
                    '出现匹配或版本提醒时，在 leaderboards.epoch.aliases 里写准确的名字（去掉 _思考强度，保留日期版本）。',
                ]],
        ],
        en: [
            ['What it does', [
                    'How to look up a profile that has no alias and no same-name model in the Epoch data.',
                ]],
            ['Values', [
                    'Allow partial match (segment): accept the one row whose name segment matches uniquely.',
                    'Exact name only (exact): same name or alias only.',
                ]],
            ['Version guard', [
                    'An undated profile name (e.g. deepseek-v4.1-flash) never matches a dated row (e.g. deepseek-v4.1-flash-1017).',
                    'When the board has several versions of one base name, nothing is guessed; add an alias.',
                ]],
            ['Advice', [
                    'Default segment.',
                    'On a matching or version warning, write the exact name in leaderboards.epoch.aliases (effort suffix dropped, date version kept).',
                ]],
        ],
    },
    'leaderboards.versions.enabled': {
        zh: [
            ['作用', [
                    '厂商会在同一个 API 名下换版本而不改名，榜单按版本逐个收录、而且滞后。这一项查出被监测档案的 API 名现在对应哪个发布版本，据此决定榜单分数能不能套用。',
                    '只对配置文件里 leaderboards.versions.watch 列出的档案生效；leaderboards 下一个榜单都没启用时不查询。',
                ]],
            ['取值', [
                    '开：联网查询；结果缓存在 versions.json，超过 maxAgeDays（默认 1 天）重新查。',
                    '关：不查询，带日期版本的行只靠别名和版本守卫。',
                ]],
            ['套用规则', [
                    '榜上有当前版本的行：自动对上这一行（等同别名），并提示是哪个来源确认的。',
                    '榜上还没有当前版本的行：这个榜单的任何行都不套用，保持原值并提示。',
                    '手写了别名：以别名为准；别名不是当前版本时不套用并提示，除非档案在该榜单的 pinned 里。',
                    '各来源都失败又没有缓存：记为未核实，不阻断，按原有的版本守卫处理。',
                ]],
            ['核实与推断', [
                    'models.dev 直接给出 API 名当前的版本，算核实。',
                    'OpenRouter 和 Hugging Face 只列出有哪些版本，取最新一版当作当前版本，算推断，提示里会写明「未直接核实」。',
                ]],
            ['watch 怎么写', [
                    '每个档案写 family（榜单上去掉日期后缀的名字），可选 modelsDev（models.dev 上的「提供方 id/模型 id」）和 huggingface（author、search）。',
                    '例：flash: { modelsDev: deepseek/deepseek-flash, family: deepseek-v4.1-flash, huggingface: { author: deepseek-ai, search: DeepSeek-V4.1-Flash } }。',
                ]],
            ['关联', [
                    '有发布日期时，版本新旧一律按日期比较，4 位 MMDD 后缀跨年也不会比错。',
                    '提示同时出现在 /swarm-scores 的输出、会话 swarm 标签页的「上游版本提醒」和 Host 日志里。',
                ]],
            ['建议', [
                    '默认关闭。',
                    '档案走的是会静默换版本的 API 名、又想用榜单分数时开启，并在 watch 里写上这些档案。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Providers replace the model behind one API name without renaming it, and boards list releases one by one, later. This finds which dated release a watched profile\'s API name serves now and decides from that whether a board score may be applied.',
                    'Only profiles listed in leaderboards.versions.watch in the config file are covered; nothing is queried unless at least one board under leaderboards is enabled.',
                ]],
            ['Values', [
                    'On: uses the network; answers are cached in versions.json and resolved again after maxAgeDays (default 1).',
                    'Off: no queries; dated rows rely on aliases and the version guard.',
                ]],
            ['How scores apply', [
                    'The board has a row of the current release: that row is bound automatically (like an alias), and a notice names the source that confirmed it.',
                    'The board has no row of the current release yet: no row of that board is applied, values stay as they are, and a notice says so.',
                    'A handwritten alias decides the row; when it is not the current release it is not applied and a notice says so, unless the profile is in that board\'s pinned list.',
                    'Every source failed and there is no cache: the profile counts as unverified, nothing is blocked, and the ordinary version guard applies.',
                ]],
            ['Verified and inferred', [
                    'models.dev states the release behind an API name: verified.',
                    'OpenRouter and Hugging Face only list the releases; the newest is taken as current: inferred, and the notice says it was not verified directly.',
                ]],
            ['Writing watch', [
                    'Per profile: family (the board name without its date suffix), optionally modelsDev (provider id/model id on models.dev) and huggingface (author, search).',
                    'Example: flash: { modelsDev: deepseek/deepseek-flash, family: deepseek-v4.1-flash, huggingface: { author: deepseek-ai, search: DeepSeek-V4.1-Flash } }.',
                ]],
            ['Related', [
                    'With release dates known, versions are ordered by date, so a 4-digit MMDD suffix is not misread across a year boundary.',
                    'Notices appear in the /swarm-scores output, under Upstream versions in the swarm tab, and in the Host log.',
                ]],
            ['Advice', [
                    'Off by default.',
                    'Turn it on when a profile uses an API name that changes release silently and you want board scores for it; list those profiles in watch.',
                ]],
        ],
    },
    'leaderboards.versions.sources': {
        zh: [
            ['作用', [
                    '查询当前版本用哪些数据源、按什么顺序回退。都是公开接口，不需要密钥。',
                ]],
            ['取值', [
                    'models.dev：按 watch 里的 modelsDev 读条目，直接给出当前版本（核实）。',
                    'openrouter：按 family 取日期最新的发布（推断）。',
                    'huggingface：按 watch 里的 huggingface 查询取最新的仓库（推断），只适用于开源权重。',
                ]],
            ['回退', [
                    '前一个来源不可用（网络、非 200、内容无法解析）或没有该档案的条目，就用下一个，并提示原因，例：models.dev 不可用（HTTP 503），已改用 OpenRouter 的版本数据；当前版本按最新发布推断，未直接核实。',
                    '全部失败读本地缓存并写明缓存日期；没有缓存记为未核实。失败的结果不写进缓存。',
                    '同一原因在一次刷新里只提示一次。',
                ]],
            ['一致性', [
                    'models.dev 给出的版本早于另一个来源上同型号的最新发布时，提示 models.dev 可能还没更新。',
                ]],
            ['建议', [
                    '保持默认的 ["models.dev", "openrouter"]。',
                    '模型有开源权重、又想多一个备用来源时，在末尾加上 "huggingface"。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Which sources resolve the current release, and in what fallback order. All are public endpoints; no key is needed.',
                ]],
            ['Values', [
                    'models.dev: reads the entry named by modelsDev in watch and states the current release (verified).',
                    'openrouter: takes the newest release of the family (inferred).',
                    'huggingface: takes the newest repository of the huggingface query in watch (inferred); open weights only.',
                ]],
            ['Fallback', [
                    'When a source is unavailable (network, non-200, unreadable content) or lacks the profile, the next one is used and a notice gives the reason, for example: models.dev unavailable (HTTP 503), using OpenRouter instead; the current release is inferred from the newest one.',
                    'When all fail the local cache is read and its date is stated; without a cache the profile is unverified. Failed results are never cached.',
                    'One reason is reported once per refresh.',
                ]],
            ['Consistency', [
                    'When models.dev states a release older than the newest one another source lists for the same model, a notice says models.dev may not be updated yet.',
                ]],
            ['Advice', [
                    'Keep the default ["models.dev", "openrouter"].',
                    'Append "huggingface" when the model has open weights and you want one more fallback.',
                ]],
        ],
    },
    'catalogAutofill': {
        zh: [
            ['作用', [
                    '启动时向 DSH 的模型目录查询每个档案，补全字段。',
                ]],
            ['取值', [
                    '开：补上下文窗口；不支持图片输入就把看图能力记为 0；补可选的思考强度列表和默认强度。',
                    '关：这些只能手写；没有强度列表的档案不传 reasoning_effort，用模型默认。',
                ]],
            ['例外', [
                    '手写的值不会被覆盖。',
                    '目录不提供价格。',
                ]],
            ['建议', [
                    '一般保持开启，省去手写，也能避免传出模型不支持的强度。',
                ]],
        ],
        en: [
            ['What it does', [
                    'At startup, asks the DSH model catalog about each profile and fills in fields.',
                ]],
            ['Values', [
                    'On: fills the context window, sets vision strength to 0 for models without image input, and fills the list of selectable efforts and the default effort.',
                    'Off: these must be written by hand; a profile without an effort list gets no reasoning_effort and uses the model default.',
                ]],
            ['Not affected', [
                    'Handwritten values are never overwritten.',
                    'The catalog has no prices.',
                ]],
            ['Advice', [
                    'Keep it on: it saves writing them by hand and avoids passing efforts a model does not support.',
                ]],
        ],
    },
    'isolation.enabled': {
        zh: [
            ['作用', [
                    '让子代理可以在独立的 git worktree 里工作，并用 swarm_merge 合并。',
                ]],
            ['取值', [
                    '开：swarm_delegate 多出 isolation 参数，并注册 swarm_merge。',
                    '开：主代理在某次派发里写 isolation=worktree，那个子代理才在独立 worktree 里工作（默认放在 .dsh-swarm/worktrees，分支前缀 swarm/）。',
                    '开：完成后用 swarm_merge 按派发顺序逐个 --no-ff 合并。',
                    '关：没有 isolation 参数，也不注册 swarm_merge。',
                ]],
            ['关联', [
                    '合并要求主工作区没有未提交的已跟踪改动。',
                    '冲突的分支会中止合并并列出冲突文件。',
                    '工作区必须是 git 仓库。',
                ]],
            ['例外', [
                    '不是所有改代码的任务都自动隔离。',
                ]],
            ['建议', [
                    '默认关闭。',
                    '多个子代理要并行改代码、又怕互相覆盖时再开。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Lets subagents work in their own git worktree and merge the results with swarm_merge.',
                ]],
            ['Values', [
                    'On: swarm_delegate gains an isolation parameter and swarm_merge is registered.',
                    'On: only a dispatch where the lead passes isolation=worktree runs in its own worktree (default under .dsh-swarm/worktrees, branch prefix swarm/).',
                    'On: afterwards swarm_merge merges them one by one with --no-ff in dispatch order.',
                    'Off: no isolation parameter and no swarm_merge.',
                ]],
            ['Related', [
                    'Merging requires the main checkout to have no uncommitted tracked changes.',
                    'A conflicting branch is aborted and its files are listed.',
                    'The workspace must be a git repository.',
                ]],
            ['Not affected', [
                    'Code tasks are not isolated automatically.',
                ]],
            ['Advice', [
                    'Off by default.',
                    'Turn it on when several subagents edit code in parallel and could overwrite each other.',
                ]],
        ],
    },
    'isolation.commitDirty': {
        zh: [
            ['作用', [
                    '合并每个 worktree 分支前，要不要先提交 worktree 里的残留改动。',
                ]],
            ['取值', [
                    '开：插件先在该 worktree 里 git add -A 并提交残留改动（提交者记为 dsh-swarm），再合并。',
                    '关：只合并已提交的内容；没有新提交的分支会被跳过，未提交的改动留在 worktree 里。',
                ]],
            ['关联', [
                    '仅在 isolation.enabled 开启时有意义。',
                ]],
            ['建议', [
                    '一般保持开启，免得子代理忘了提交而丢结果。',
                    '想让子代理自己写提交信息时关闭。',
                ]],
        ],
        en: [
            ['What it does', [
                    'Whether to commit leftover changes in a worktree before merging its branch.',
                ]],
            ['Values', [
                    'On: the plugin runs git add -A and commits leftovers in that worktree (author dsh-swarm), then merges.',
                    'Off: only commits already made are merged; a branch with no new commits is skipped and uncommitted changes stay in the worktree.',
                ]],
            ['Related', [
                    'Only matters when isolation.enabled is on.',
                ]],
            ['Advice', [
                    'Keep it on so a forgotten commit does not lose results.',
                    'Turn it off if you want subagents to write their own commits.',
                ]],
        ],
    },
    'panel.enabled': {
        zh: [
            ['作用', [
                    '会话里的 swarm 标签页，显示排队中、运行中和刚结束的子代理以及档位占用。',
                ]],
            ['取值', [
                    '开：显示标签页。',
                    '关：不再往根会话写面板记录，标签页隐藏。',
                ]],
            ['例外', [
                    '/swarm-status 仍然可用。',
                ]],
            ['建议', [
                    '一般保持开启，方便看进度。',
                    '只在不想往会话里写这些记录时关闭。',
                ]],
        ],
        en: [
            ['What it does', [
                    'The swarm tab in a conversation shows queued, running and recently ended subagents and tier occupancy.',
                ]],
            ['Values', [
                    'On: the tab is shown.',
                    'Off: no panel records are written to the root session and the tab is hidden.',
                ]],
            ['Not affected', [
                    '/swarm-status keeps working.',
                ]],
            ['Advice', [
                    'Keep it on to follow progress.',
                    'Turn it off only if you do not want these records written into sessions.',
                ]],
        ],
    },
    ...Object.assign({}, ...BOARD_DOCS.map(boardHelp)),
};
/** Display names for enum options: [Chinese (short), English]. Covers every option of every `enum` field. */
export const OPTION_LABELS = {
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
    'leaderboards.epoch.refresh': { manual: ['缺失或过期时拉', 'When missing or stale'], startup: ['每次启动都拉', 'Every start'] },
    'leaderboards.epoch.match': { segment: ['允许片段匹配', 'Allow partial match'], exact: ['只认同名', 'Exact name only'] },
    ...Object.assign({}, ...BOARD_DOCS.map(boardOptionLabels)),
};
