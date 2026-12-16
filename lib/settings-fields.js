/**
 * The settings page's field table, shared by the browser page and the tests.
 * Paths address the plugin row's config; defaults mirror `Config` and are
 * checked against it in tests/settings.spec.ts. Model profiles are lists of
 * entries, so the page edits them in cards with their own data and save
 * (profile-fields.ts, settings-data.ts). Task types and task-type routing
 * are not edited on the page: they stay in the profile patch, where
 * examples/ shows their shape.
 */
import { BOARD_DOCS, boardFields, boardValueHints } from "./board-settings.js";
export const SETTING_GROUPS = [
    {
        id: "general",
        zh: "总开关",
        en: "General",
        fields: [
            {
                path: [
                    "enabled"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "启用 dsh-swarm",
                    "关闭后不注入委派策略、不注册 swarm_delegate。"
                ],
                en: [
                    "Enable dsh-swarm",
                    "Off: no delegation policy and no swarm_delegate tool."
                ]
            },
            {
                path: [
                    "rootPolicy"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "给根代理注入委派策略",
                    "让主代理知道什么时候拆分、派给哪一档。"
                ],
                en: [
                    "Delegation policy for root agents",
                    "Tells the lead when to split work and which tier to use."
                ]
            },
            {
                path: [
                    "depthContext"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "注入深度与档位占用",
                    "每次请求附上当前深度、各档占用和价格时段。"
                ],
                en: [
                    "Depth and occupancy context",
                    "Adds depth, tier occupancy and price periods to every request."
                ]
            },
            {
                path: [
                    "escalation",
                    "relay"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "提权申请转交",
                    "子代理用 swarm_escalate 一次登记被拒绝的操作，结束时清单逐层交给上级。不放宽任何权限。"
                ],
                en: [
                    "Relay escalation requests",
                    "Children register denied operations once with swarm_escalate; the list goes up when they finish. Grants no access."
                ]
            },
            {
                path: [
                    "language"
                ],
                kind: "enum",
                default: "zh",
                options: [
                    "zh",
                    "en"
                ],
                zh: [
                    "提示语言",
                    "委派策略、深度与占用文字的语言；选路说明和提醒目前只有中文。"
                ],
                en: [
                    "Prompt language",
                    "Language of the policy and depth text; routing notes and reminders are Chinese only."
                ]
            }
        ]
    },
    {
        id: "guard",
        zh: "原生 subagent 守卫",
        en: "Native subagent guard",
        fields: [
            {
                path: [
                    "nativeSubagent"
                ],
                kind: "enum",
                default: "warn",
                options: [
                    "warn",
                    "guard",
                    "allow",
                    "takeover"
                ],
                zh: [
                    "原生 subagent 调用",
                    "前三项只管违反档案规则的调用；takeover 拒绝全部原生调用，只能用 swarm_delegate。"
                ],
                en: [
                    "Native subagent calls",
                    "The first three act only on calls that break profile rules; takeover denies every native call so only swarm_delegate is used."
                ]
            },
            {
                path: [
                    "denyInheritedStrong"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "继承 strong 模型时提醒或拦截",
                    "不写模型的原生调用会继承父级模型；父级是 strong 档时按上一项处理。"
                ],
                en: [
                    "Inherited strong model",
                    "A native call without a model inherits the parent's; when that is strong, warn or deny as above."
                ]
            },
            {
                path: [
                    "effort",
                    "nativeInheritedHigh"
                ],
                kind: "enum",
                default: "allow",
                options: [
                    "allow",
                    "deny",
                    "deny-when-full"
                ],
                zh: [
                    "继承高强度时",
                    "原生调用继承父级的高思考强度时：allow 放行；deny 拒绝；deny-when-full 高强度名额满时拒绝。"
                ],
                en: [
                    "Inherited high effort",
                    "allow; deny; deny-when-full (only when high-effort slots are full)."
                ]
            }
        ]
    },
    {
        id: "routing",
        zh: "选路与档位",
        en: "Routing and tiers",
        fields: [
            {
                path: [
                    "selection",
                    "onTierFull"
                ],
                kind: "enum",
                default: "queue-then-downgrade",
                options: [
                    "queue-then-downgrade",
                    "downgrade",
                    "queue",
                    "reject"
                ],
                zh: [
                    "档位满额时",
                    "先排队再降档、立即降档、只排队，或拒绝。"
                ],
                en: [
                    "When a tier is full",
                    "Queue then downgrade, downgrade, queue only, or reject."
                ]
            },
            {
                path: [
                    "tiers",
                    "cheap",
                    "maxConcurrent"
                ],
                kind: "number",
                default: 6,
                zh: [
                    "cheap 档并发上限",
                    "同时运行的 cheap 档子代理数。"
                ],
                en: [
                    "cheap tier limit",
                    "Concurrent cheap-tier children."
                ]
            },
            {
                path: [
                    "tiers",
                    "standard",
                    "maxConcurrent"
                ],
                kind: "number",
                default: 4,
                zh: [
                    "standard 档并发上限",
                    "同时运行的 standard 档子代理数。"
                ],
                en: [
                    "standard tier limit",
                    "Concurrent standard-tier children."
                ]
            },
            {
                path: [
                    "tiers",
                    "strong",
                    "maxConcurrent"
                ],
                kind: "number",
                default: 2,
                zh: [
                    "strong 档并发上限",
                    "同时运行的 strong 档子代理数。"
                ],
                en: [
                    "strong tier limit",
                    "Concurrent strong-tier children."
                ]
            },
            {
                path: [
                    "queue",
                    "enabled"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "启用排队",
                    "关闭后，原本要排队的派发改为降档；无档可降时直接失败。"
                ],
                en: [
                    "Queueing",
                    "Off: a dispatch that would queue downgrades, or fails when nothing cheaper is free."
                ]
            },
            {
                path: [
                    "health",
                    "autoRetry"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "供应商失败时自动改派",
                    "子代理因供应商故障结束时，换一个档案重试。"
                ],
                en: [
                    "Retry on provider failure",
                    "Re-dispatch to another profile when a provider fails."
                ]
            }
        ]
    },
    {
        id: "effort",
        zh: "思考强度",
        en: "Reasoning effort",
        fields: [
            {
                path: [
                    "effort",
                    "deriveFromPrice"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "按价格推算强度成本",
                    "有价格的档案按输入价、输出价推算各强度的成本系数（思考按输出价计）。"
                ],
                en: [
                    "Effort cost from price",
                    "Derive effort cost factors from input and output prices (thinking billed as output)."
                ]
            },
            {
                path: [
                    "effort",
                    "costTierAccounting"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "按有效成本占档位",
                    "便宜模型开高强度时，按有效成本占更高一档的名额。"
                ],
                en: [
                    "Count tiers by effective cost",
                    "A cheap model at high effort takes a slot of the tier its cost reaches."
                ]
            },
            {
                path: [
                    "effort",
                    "childNotAboveParent"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "子代理强度不高于父级",
                    "下级的思考强度不超过派它的代理。"
                ],
                en: [
                    "Child not above parent",
                    "A child's effort never exceeds its parent's."
                ]
            },
            {
                path: [
                    "effort",
                    "parentCapAppliesToRoot"
                ],
                kind: "boolean",
                default: false,
                zh: [
                    "根代理也受上一条限制",
                    "打开后根代理的直接下级也不能高于根代理的强度。"
                ],
                en: [
                    "Cap applies to root",
                    "Also cap the root agent's direct children."
                ]
            },
            {
                path: [
                    "effort",
                    "onHighFull"
                ],
                kind: "enum",
                default: "lower",
                options: [
                    "lower",
                    "queue",
                    "reject"
                ],
                zh: [
                    "高强度名额满时",
                    "lower 先降强度；queue 排队；reject 拒绝。"
                ],
                en: [
                    "When high-effort slots are full",
                    "lower, queue or reject."
                ]
            },
            {
                path: [
                    "effort",
                    "tieBreak"
                ],
                kind: "enum",
                default: "down",
                options: [
                    "down",
                    "up"
                ],
                zh: [
                    "强度就近映射平局时",
                    "档案不支持所填强度时，两边一样近取低一档（down）或高一档（up）。"
                ],
                en: [
                    "Effort tie-break",
                    "When the asked effort is unsupported and two are equally near: down or up."
                ]
            },
            {
                path: [
                    "effort",
                    "highConcurrency"
                ],
                kind: "number",
                default: 3,
                zh: [
                    "高强度子代理上限",
                    "同一棵树里同时运行的高强度子代理数，0 表示不限。"
                ],
                en: [
                    "High-effort children",
                    "Concurrent high-effort children per tree; 0 = unlimited."
                ]
            }
        ]
    },
    {
        id: "prices",
        zh: "价格与榜单",
        en: "Prices and leaderboards",
        fields: [
            {
                path: [
                    "prices",
                    "litellm",
                    "enabled"
                ],
                kind: "boolean",
                default: false,
                zh: [
                    "在线价格（LiteLLM 价格表）",
                    "给没有手写价格的档案定价、定档，含峰谷时段。会联网。"
                ],
                en: [
                    "Online prices (LiteLLM table)",
                    "Prices and tiers for profiles without a written price, off-peak windows included. Uses the network."
                ]
            },
            {
                path: [
                    "prices",
                    "litellm",
                    "refresh"
                ],
                kind: "enum",
                default: "manual",
                options: [
                    "manual",
                    "startup"
                ],
                zh: [
                    "价格拉取时机",
                    "manual：没有缓存或缓存过期时拉；startup：每次启动都拉。"
                ],
                en: [
                    "When to fetch prices",
                    "manual: when missing or stale; startup: on every start."
                ]
            },
            {
                path: [
                    "prices",
                    "litellm",
                    "match"
                ],
                kind: "enum",
                default: "segment",
                options: [
                    "segment",
                    "exact"
                ],
                zh: [
                    "价格表名字匹配",
                    "segment 还接受名字片段唯一最贴近的一行；exact 只认同名。"
                ],
                en: [
                    "Price name matching",
                    "segment also accepts the unique closest segment match; exact: same name only."
                ]
            },
            {
                path: [
                    "prices",
                    "litellm",
                    "aliases"
                ],
                kind: "json",
                default: {},
                zh: [
                    "价格表别名",
                    "档案 id → 价格表里的键，JSON 对象，例如 {\"group-deepseek-v4.1-flash\": [\"deepseek/deepseek-flash\"]}。"
                ],
                en: [
                    "Price table aliases",
                    "Profile id → table keys, as a JSON object."
                ]
            },
            {
                path: [
                    "prices",
                    "notice",
                    "leadMinutes"
                ],
                kind: "number",
                default: 15,
                zh: [
                    "切换前提醒（分钟）",
                    "峰谷切换前这么多分钟起，在运行时上下文提醒主代理重新比对。"
                ],
                en: [
                    "Notice before a switch (min)",
                    "Warn the lead this many minutes before a price switch."
                ]
            },
            {
                path: [
                    "prices",
                    "notice",
                    "afterMinutes"
                ],
                kind: "number",
                default: 30,
                zh: [
                    "切换后提醒（分钟）",
                    "切换后这么多分钟内，提醒此前看到的成本已过时。"
                ],
                en: [
                    "Notice after a switch (min)",
                    "Flag stale costs for this many minutes after a switch."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "livebench",
                    "enabled"
                ],
                kind: "boolean",
                default: false,
                zh: [
                    "LiveBench 能力分",
                    "不再推荐，改用 Epoch。用 LiveBench 补档案的能力分，必要时补价格和档位。会联网。"
                ],
                en: [
                    "LiveBench scores",
                    "Not recommended; use Epoch. Fill strengths (and price, tier when missing) from LiveBench. Uses the network."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "livebench",
                    "refresh"
                ],
                kind: "enum",
                default: "manual",
                options: [
                    "manual",
                    "startup"
                ],
                zh: [
                    "LiveBench 拉取时机",
                    "manual：没有缓存或缓存过期时拉；startup：每次启动都拉。"
                ],
                en: [
                    "When to fetch LiveBench",
                    "manual: when missing or stale; startup: on every start."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "livebench",
                    "generation"
                ],
                kind: "enum",
                default: "v2",
                options: [
                    "v2",
                    "v1"
                ],
                zh: [
                    "LiveBench 版本",
                    "v2 是当前的 LiveBench 2.0；v1 是已冻结的 1.0。"
                ],
                en: [
                    "LiveBench generation",
                    "v2: LiveBench 2.0 (current); v1: frozen 1.0."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "livebench",
                    "match"
                ],
                kind: "enum",
                default: "segment",
                options: [
                    "segment",
                    "exact"
                ],
                zh: [
                    "LiveBench 名字匹配",
                    "segment 还接受名字片段唯一最贴近的一行；exact 只认同名。"
                ],
                en: [
                    "LiveBench name matching",
                    "segment or exact, as for prices."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "livebench",
                    "fillPrice"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "用 LiveBench 补价格",
                    "档案没有任何价格时，用 LiveBench 的固定价补上。"
                ],
                en: [
                    "Price from LiveBench",
                    "Use LiveBench's fixed price when a profile has none."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "livebench",
                    "aliases"
                ],
                kind: "json",
                default: {},
                zh: [
                    "LiveBench 别名",
                    "档案 id → LiveBench 里的模型名，JSON 对象。"
                ],
                en: [
                    "LiveBench aliases",
                    "Profile id → LiveBench model names, as a JSON object."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "epoch",
                    "enabled"
                ],
                kind: "boolean",
                default: false,
                zh: [
                    "Epoch 能力分",
                    "用 Epoch AI 公开数据包（CC BY 4.0）补编码、智能体、数学、推理、看图、知识六项能力分。会联网。"
                ],
                en: [
                    "Epoch scores",
                    "Fill coding, agentic, math, reasoning, vision and knowledge from Epoch AI data (CC BY 4.0). Uses the network."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "epoch",
                    "refresh"
                ],
                kind: "enum",
                default: "manual",
                options: [
                    "manual",
                    "startup"
                ],
                zh: [
                    "Epoch 拉取时机",
                    "manual：没有缓存或缓存过期时拉；startup：每次启动都拉。"
                ],
                en: [
                    "When to fetch Epoch",
                    "manual: when missing or stale; startup: on every start."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "epoch",
                    "match"
                ],
                kind: "enum",
                default: "segment",
                options: [
                    "segment",
                    "exact"
                ],
                zh: [
                    "Epoch 名字匹配",
                    "segment 还接受名字片段唯一最贴近的一行；exact 只认同名。不带日期版本的名字不会对上带日期版本的行。"
                ],
                en: [
                    "Epoch name matching",
                    "segment or exact, as for LiveBench; undated names never match dated rows."
                ]
            },
            ...BOARD_DOCS.flatMap(boardFields),
            {
                path: [
                    "leaderboards",
                    "versions",
                    "enabled"
                ],
                kind: "boolean",
                default: false,
                zh: [
                    "上游版本监测",
                    "查出被监测档案的 API 名现在对应哪个发布版本，榜单分数只在版本对得上时套用。会联网；监测哪些档案写在配置文件的 leaderboards.versions.watch。"
                ],
                en: [
                    "Upstream version watch",
                    "Finds which dated release a watched profile's API name serves now; board scores apply only to that release. Uses the network; the watched profiles are listed in leaderboards.versions.watch in the config file."
                ]
            },
            {
                path: [
                    "leaderboards",
                    "versions",
                    "sources"
                ],
                kind: "json",
                default: [
                    "models.dev",
                    "openrouter"
                ],
                options: [
                    "models.dev",
                    "openrouter",
                    "huggingface"
                ],
                zh: [
                    "版本数据源（按顺序回退）",
                    "JSON 数组，可用 models.dev、openrouter、huggingface。前一个失败就用下一个并提示；只有 models.dev 直接给出当前版本，其余按最新发布推断。"
                ],
                en: [
                    "Version sources (fallback order)",
                    "A JSON array of models.dev, openrouter, huggingface. The next one is used when one fails, with a notice; only models.dev states the current version, the others infer it from the newest release."
                ]
            },
            {
                path: [
                    "catalogAutofill"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "从 DSH 模型目录补全",
                    "补上下文窗口、是否支持看图、可选思考强度。"
                ],
                en: [
                    "Fill from the DSH catalog",
                    "Context window, vision and supported efforts."
                ]
            }
        ]
    },
    {
        id: "more",
        zh: "隔离与面板",
        en: "Isolation and panel",
        fields: [
            {
                path: [
                    "isolation",
                    "enabled"
                ],
                kind: "boolean",
                default: false,
                zh: [
                    "git worktree 隔离",
                    "允许派发时指定 isolation=worktree，让子任务在独立 worktree 里做，之后用 swarm_merge 串行合并。"
                ],
                en: [
                    "git worktree isolation",
                    "Lets a dispatch ask for isolation=worktree; the task works in its own worktree and swarm_merge merges it later."
                ]
            },
            {
                path: [
                    "isolation",
                    "commitDirty"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "合并前提交残留改动",
                    "合并前把子代理 worktree 里没提交的改动先提交。"
                ],
                en: [
                    "Commit leftovers before merge",
                    "Commit uncommitted worker changes before merging."
                ]
            },
            {
                path: [
                    "panel",
                    "enabled"
                ],
                kind: "boolean",
                default: true,
                zh: [
                    "会话里的 swarm 标签页",
                    "关闭后标签页隐藏；/swarm-status 不受影响。"
                ],
                en: [
                    "swarm tab in conversations",
                    "Off hides the tab; /swarm-status keeps working."
                ]
            }
        ]
    }
];
export const SETTING_FIELDS = SETTING_GROUPS.flatMap(g => g.fields);
/**
 * The explanation for the value currently selected, keyed by field path then by value (`true`/`false`
 * for switches, the option for choices). The page shows it under the control and swaps it as the value
 * changes; the static hint in the field remains the fallback.
 */
export const VALUE_HINTS = {
    "enabled": {
        "true": [
            "已启用：注入委派策略，提供 swarm_delegate。",
            "On: delegation policy and swarm_delegate are active."
        ],
        "false": [
            "已关闭：不注入任何提示，不注册 swarm_delegate；设置页仍可重新打开。",
            "Off: no prompt, no swarm_delegate; this page can turn it back on."
        ]
    },
    "rootPolicy": {
        "true": [
            "根代理会收到委派策略：什么时候拆分、派给哪一档。",
            "Root agents get the delegation policy."
        ],
        "false": [
            "根代理不再收到委派策略，只能自己决定是否派子代理。",
            "Root agents get no delegation policy."
        ]
    },
    "depthContext": {
        "true": [
            "每次请求附上深度、各档占用和价格时段。",
            "Each request carries depth, tier load and price periods."
        ],
        "false": [
            "不再附上深度、占用和价格时段；峰谷切换提醒也随之关闭。",
            "No depth/load/price context; price-switch notices stop too."
        ]
    },
    "escalation.relay": {
        "true": [
            "注册 swarm_escalate：子代理一次登记被拒绝的提权需求，结束时清单逐层并给上级，主代理收到一条带完整清单的提醒。",
            "swarm_escalate is registered: children list denied operations once, and the lead gets one notice with the full list."
        ],
        "false": [
            "不注册 swarm_escalate，子代理结束时也不转交清单；提权需求只留在子代理自己的报告里。",
            "No swarm_escalate tool and no relay; requests stay in each child's own report."
        ]
    },
    "language": {
        "zh": [
            "委派策略和深度文字用中文。",
            "Injected prompts in Chinese."
        ],
        "en": [
            "委派策略和深度文字用英文（英文版更短，不含档位占用）；选路说明和提醒仍是中文。",
            "Policy and depth text in English (shorter, no tier occupancy); routing notes and reminders stay Chinese."
        ]
    },
    "nativeSubagent": {
        "warn": [
            "违反档案规则的原生调用照常执行，下一次请求提醒改用 swarm_delegate；合规的不受影响。",
            "Calls that break profile rules run, and the next request reminds to use swarm_delegate; compliant calls are untouched."
        ],
        "guard": [
            "违反档案规则的原生调用被拦截；合规的照常执行，不经过插件选档。",
            "Calls that break profile rules are denied; compliant calls still run without the plugin choosing the route."
        ],
        "allow": [
            "不检查原生 subagent 调用。",
            "Native subagent calls are not checked."
        ],
        "takeover": [
            "所有原生 subagent 调用一律拒绝，委派策略也写明不要用它；子代理全部经 swarm_delegate 选档和限流。",
            "Every native subagent call is denied and the policy says not to use it; all subagents go through swarm_delegate for routing and limits."
        ]
    },
    "denyInheritedStrong": {
        "true": [
            "不写模型、会继承 strong 父级模型的原生调用，按上一项提醒或拦截。",
            "Calls inheriting a strong parent model are warned or denied as above."
        ],
        "false": [
            "继承 strong 父级模型的原生调用不做检查。",
            "Inheriting a strong model is not checked."
        ]
    },
    "effort.nativeInheritedHigh": {
        "allow": [
            "继承父级高思考强度的原生调用照常放行。",
            "Calls inheriting high effort are allowed."
        ],
        "deny": [
            "继承父级高思考强度的原生调用一律拒绝。",
            "Calls inheriting high effort are denied."
        ],
        "deny-when-full": [
            "只在高强度名额满时拒绝继承高强度的原生调用。",
            "Denied only when high-effort slots are full."
        ]
    },
    "selection.onTierFull": {
        "queue-then-downgrade": [
            "档位满时先排队，排队超过 queue.downgradeAfterMs（默认 2 分钟）仍满就降一档启动。",
            "Queue first, downgrade after queue.downgradeAfterMs (2 min)."
        ],
        "downgrade": [
            "档位满时立即改用更便宜的档启动；各档都满时仍会排队。",
            "Start on a cheaper tier at once; still queue when every tier is full."
        ],
        "queue": [
            "档位满时只排队，不降档。",
            "Queue only, never downgrade."
        ],
        "reject": [
            "档位满时直接拒绝，返回错误给主代理。",
            "Reject and return an error."
        ]
    },
    "queue.enabled": {
        "true": [
            "满额时可以排队（按上面「档位满额时」的规则）。",
            "Queueing allowed when a tier is full."
        ],
        "false": [
            "不排队：需要排队时改为降档；无档可降（或子代理树已满）时派发直接失败。",
            "No queue: downgrade instead; fail when nothing cheaper is free or the tree is full."
        ]
    },
    "health.autoRetry": {
        "true": [
            "子代理因供应商故障结束时，自动换一个档案重试（最多 health.maxRetries 次）。",
            "Re-dispatch on provider failure."
        ],
        "false": [
            "供应商故障时不重试，结果原样交回主代理。",
            "No retry on provider failure."
        ]
    },
    "effort.deriveFromPrice": {
        "true": [
            "有价格的档案按输入价、输出价推算各强度的成本系数（思考 token 按输出价计）。",
            "Effort cost factors derived from price."
        ],
        "false": [
            "所有档案都用固定的强度成本系数（effort.costFactors）。",
            "Fixed effort cost factors for all profiles."
        ]
    },
    "effort.costTierAccounting": {
        "true": [
            "便宜模型开高强度时，按有效成本占更高一档的名额。",
            "Slots are taken by effective cost."
        ],
        "false": [
            "名额只按档案本身的档位计算，不看强度。",
            "Slots follow the profile tier only."
        ]
    },
    "effort.childNotAboveParent": {
        "true": [
            "下级的思考强度不会超过派它的代理。",
            "Children never exceed their parent's effort."
        ],
        "false": [
            "下级可以用比父级更高的思考强度。",
            "Children may exceed their parent's effort."
        ]
    },
    "effort.parentCapAppliesToRoot": {
        "true": [
            "根代理的直接下级也不能高于根代理的强度。",
            "Root's direct children are capped too."
        ],
        "false": [
            "根代理的直接下级不受上一条限制。",
            "Root's direct children are not capped."
        ]
    },
    "effort.onHighFull": {
        "lower": [
            "高强度名额满时，先把这次的强度降到阈值以下再启动。",
            "Lower the effort below the threshold."
        ],
        "queue": [
            "高强度名额满时排队等名额。",
            "Queue for a high-effort slot."
        ],
        "reject": [
            "高强度名额满时直接拒绝。",
            "Reject."
        ]
    },
    "effort.tieBreak": {
        "down": [
            "档案不支持所填强度、两边一样近时，取较低一档（省钱）。",
            "Equal distance: pick the lower effort."
        ],
        "up": [
            "档案不支持所填强度、两边一样近时，取较高一档。",
            "Equal distance: pick the higher effort."
        ]
    },
    "prices.litellm.enabled": {
        "true": [
            "会联网拉 LiteLLM 价格表（含峰谷时段），给没有手写价格的档案定价、定档。",
            "Fetches the LiteLLM price table."
        ],
        "false": [
            "不联网取价；档案价格只来自手写配置或 LiveBench。",
            "No online prices."
        ]
    },
    "prices.litellm.refresh": {
        "manual": [
            "启动时只在没有缓存或缓存过期时拉；其余用 /swarm-scores refresh。",
            "Fetch on start only when missing or stale."
        ],
        "startup": [
            "每次启动都重新拉一次价格表。",
            "Fetch on every start."
        ]
    },
    "prices.litellm.match": {
        "segment": [
            "没写别名、又没有完全同名时，接受名字片段唯一命中的那一行。",
            "Unique segment match allowed."
        ],
        "exact": [
            "只认完全同名或别名，其余档案不定价。",
            "Exact name or alias only."
        ]
    },
    "leaderboards.livebench.enabled": {
        "true": [
            "会联网拉 LiveBench，补能力分，必要时补价格和档位。",
            "Fetches LiveBench scores."
        ],
        "false": [
            "不联网取分；能力分只来自手写配置。",
            "No LiveBench."
        ]
    },
    "leaderboards.livebench.refresh": {
        "manual": [
            "启动时只在没有缓存或缓存过期时拉；其余用 /swarm-scores refresh。",
            "Fetch on start only when missing or stale."
        ],
        "startup": [
            "每次启动都重新拉一次 LiveBench。",
            "Fetch on every start."
        ]
    },
    "leaderboards.livebench.generation": {
        "v2": [
            "用 LiveBench 2.0（当前版本）。",
            "LiveBench 2.0 (current)."
        ],
        "v1": [
            "用已冻结的 LiveBench 1.0。",
            "Frozen LiveBench 1.0."
        ]
    },
    "leaderboards.livebench.match": {
        "segment": [
            "没写别名、又没有完全同名时，接受名字片段唯一命中的那一行。",
            "Unique segment match allowed."
        ],
        "exact": [
            "只认完全同名或别名。",
            "Exact name or alias only."
        ]
    },
    "leaderboards.livebench.fillPrice": {
        "true": [
            "档案没有任何价格时，用 LiveBench 的固定价补上。",
            "Fill a missing price from LiveBench."
        ],
        "false": [
            "不用 LiveBench 的价格。",
            "Do not take prices from LiveBench."
        ]
    },
    "leaderboards.epoch.enabled": {
        "true": [
            "会联网拉 Epoch AI 数据包，补六项能力分；同一能力键压过 LiveBench 的值，手写值不动。",
            "Fetches Epoch AI scores; they win over LiveBench on shared keys."
        ],
        "false": [
            "不从 Epoch 取分。",
            "No Epoch data."
        ]
    },
    "leaderboards.epoch.refresh": {
        "manual": [
            "启动时只在没有缓存或缓存过期时拉 Epoch；其余用 /swarm-scores refresh。",
            "Fetch Epoch on start only when missing or stale."
        ],
        "startup": [
            "每次启动都重新拉一次 Epoch 数据包。",
            "Fetch Epoch on every start."
        ]
    },
    "leaderboards.epoch.match": {
        "segment": [
            "没写别名、又没有完全同名时，接受名字片段唯一命中的那一行（不跨日期版本）。",
            "Unique segment match allowed, never across date versions."
        ],
        "exact": [
            "只认 Epoch 里完全同名或别名。",
            "Exact Epoch name or alias only."
        ]
    },
    "leaderboards.versions.enabled": {
        "true": [
            "会联网查询 watch 里各档案当前对应的发布版本；榜上有这个版本就自动对上，没有就不套用旧版本的分数。",
            "Queries the release each watched profile serves; its board row is bound automatically, and other releases' scores are not applied."
        ],
        "false": [
            "不查询上游版本；带日期版本的行只靠别名和版本守卫判断。",
            "No version queries; dated rows rely on aliases and the version guard."
        ]
    },
    "catalogAutofill": {
        "true": [
            "从 DSH 模型目录补上下文窗口、是否支持看图、可选思考强度。",
            "Fill context, vision and efforts from the catalog."
        ],
        "false": [
            "不读 DSH 模型目录，这些字段只来自手写配置。",
            "No catalog autofill."
        ]
    },
    "isolation.enabled": {
        "true": [
            "派发时可以指定 isolation=worktree：该子任务在独立 git worktree 里做，之后用 swarm_merge 串行合并。",
            "A dispatch may ask for isolation=worktree and work in its own worktree."
        ],
        "false": [
            "子代理直接在当前工作目录里改文件。",
            "Children work in the current directory."
        ]
    },
    "isolation.commitDirty": {
        "true": [
            "合并前把子代理 worktree 里没提交的改动先提交。",
            "Commit worker leftovers before merging."
        ],
        "false": [
            "合并时只合已提交的内容，未提交改动留在 worktree。",
            "Only committed work is merged."
        ]
    },
    "panel.enabled": {
        "true": [
            "会话里显示 swarm 标签页。",
            "The swarm tab is shown."
        ],
        "false": [
            "隐藏 swarm 标签页；/swarm-status 不受影响。",
            "Tab hidden; /swarm-status still works."
        ]
    },
    ...Object.assign({}, ...BOARD_DOCS.map(boardValueHints)),
};
/** Numeric fields bounded by DSH's own subagent capacity (`subagent.maxActiveSubagents`). */
export const HOST_CAPPED = ['tiers.cheap.maxConcurrent', 'tiers.standard.maxConcurrent', 'tiers.strong.maxConcurrent', 'effort.highConcurrency'];
