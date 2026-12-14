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
                    "注入提示用的语言。"
                ],
                en: [
                    "Prompt language",
                    "Language of the injected prompt text."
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
                    "allow"
                ],
                zh: [
                    "原生 subagent 调用",
                    "warn 放行并提醒；guard 拦截；allow 不管。"
                ],
                en: [
                    "Native subagent calls",
                    "warn: allow and remind; guard: deny; allow: ignore."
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
                    "关闭后档位满额时直接降档。"
                ],
                en: [
                    "Queueing",
                    "Off: a full tier downgrades at once."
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
                    "有价格的档案按输出价推算各强度的成本系数。"
                ],
                en: [
                    "Effort cost from price",
                    "Derive effort cost factors from the output price when known."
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
                    "用 LiveBench 补档案的能力分，必要时补价格和档位。会联网。"
                ],
                en: [
                    "LiveBench scores",
                    "Fill strengths (and price, tier when missing) from LiveBench. Uses the network."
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
                    "改代码的子任务在独立 worktree 里做，之后用 swarm_merge 串行合并。"
                ],
                en: [
                    "git worktree isolation",
                    "Code tasks work in their own worktree, merged later with swarm_merge."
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
