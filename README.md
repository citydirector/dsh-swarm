# dsh-swarm（原型，0.1.0-alpha.0）

DeepSeek Harness 0.3.0-rc.1 的 Host 级插件。目标是用户无感：不需要 `/swarm` 命令，也不需要用户提醒，主 Agent 自己判断什么时候拆分、派给什么档位的模型。

- **自动委派策略**：给任意 preset（包括 Skadi）的根 Agent 注入一段提示，讲清什么时候自己做、什么时候拆分派发，主 Agent 只负责规划、分派、验收，不为琐碎问题停下来问用户。子代理另有一段说明。
- **`swarm_delegate` 工具**：参数是 `task_type + difficulty + reason`（可选 `profile`），不含模型名。插件根据「模型能力档案」、档位上限、Host 白名单和供应商健康状况选出具体路由，再用 DSH 原生 `ctx.subagents.startActivation` 启动子代理，所以子代理会出现在子代理树 UI 里。
- **分档与供应商无关**：三档 cheap / standard / strong，可类比 Gemini 的 Flash-Lite / Flash / Pro。默认同时最多 6 / 4 / 2 个。档位满了**先排队**，排队超过 `queue.downgradeAfterMs`（默认 2 分钟）仍满就**降档**启动（`selection.onTierFull: queue-then-downgrade`；也可改成 `downgrade` / `queue` / `reject`），结果里写明实际用了哪一档。每次分派都记入台账，默认写到项目里的 `.dsh-swarm/dispatch.jsonl`（相对根 Agent 的工作目录；该目录自带 `.gitignore`，不会进版本库）。
- **思考强度（reasoning effort）**：`swarm_delegate` 可选 `reasoning_effort`，不填按任务类型 × 难度给默认；模型不支持时就近映射。有效成本 = 档案成本 × 强度系数，参与选路和档位占用；strong + 高强度要写理由，高强度有并发上限（先降强度），子代理有深度上限和「不高于父级」约束。详见 REPORT.md 第 11 节。
- **深度感知**：每个 Agent 都能看到当前深度、上限和剩余层数（`maxDepth` 每次实时读取），并知道自己还能不能再委派。
- **原生 `subagent` 守卫**：针对档案外的路由、未写理由的 strong 档、「不写模型就继承 strong 父级模型」等调用。默认 `nativeSubagent: warn`：**只提醒、不拦截**，调用照常执行，提醒随下一次模型请求送达（`tools/post-execute` 的 `additionalContexts`），台账记 `native-warned`；改成 `guard` 才拦截，`allow` 完全不管。
- **可选隔离**：默认关闭。`isolation.enabled` 打开后，子代理先在独立 git worktree 里工作（默认在仓库内 `.dsh-swarm/worktrees/`，自动写进 `.git/info/exclude`），之后由 `swarm_merge` 串行合并，遇到冲突返回结构化清单。
- **可选 LiveBench 校准**：默认关闭；用 LiveBench 2.0（`generation: v2`），各类别按榜内百分位换算成 0–5。用 `/swarm-scores refresh` 手动拉取，结果缓存在 `~/.dsh-swarm/cache/livebench.json`。缓存按天过期：`maxAgeDays`（默认 7，0 = 永不过期）只在 LiveBench 启用时生效，启动时缓存超过这个天数就自动重拉一次，失败则继续用旧缓存并在日志里提醒；`refresh: manual / startup` 的语义不变。用户手填的值永远优先。没写别名时先按完全同名、再按名字片段匹配（`match: segment`，取片段外多余部分最少且唯一的那一行；`exact` 只认同名）。从 Host 白名单自动生成的档案不再写死 standard，可以由 LiveBench 价格定档。LiveBench 未启用时 `/swarm-scores refresh` 会明确说没有拉取。
- **在线价格与峰谷时段**：默认关闭。`prices.litellm.enabled` 打开后从 LiteLLM 公开价格表（MIT）拉价格，含 `off_peak_pricing` 峰谷时段，缓存在 `~/.dsh-swarm/cache/litellm-prices.json`（按天过期，同 LiveBench）。手写档案的 `price` 也能写 `periods`（时间窗带时区、星期，可跨午夜）。手写 `price` 整体优先：手写固定价不混入在线时段，手写时段也不被在线固定价覆盖。没手写的 tier / cost 随当前时段的价格变化；选路总按派发时刻的价格。策略段只写档位和成本的范围（不随切换变化），当前价格写在每次请求都重新生成的运行时上下文里；切换前 `prices.notice.leadMinutes`（默认 15）分钟起提醒主代理重新比对（哪些档案变贵变便宜、各档最便宜的档案怎么变、哪些运行中的子代理受影响），切换后 `afterMinutes`（默认 30）分钟内提醒此前看到的成本已过时。到点由定时器切换，定时器迟到时下一次选路或组装上下文前补上。中国法定节假日不建模（与 LiteLLM 一致），节假日峰时段会按峰价估。
- **会话内观察面板（swarm 标签页）**：默认开启。web / 桌面版每个会话的视图栏里多一个 `swarm` 标签页（和 dsh-pwsh-plugin 的 SSH 标签页同一个扩展点 `conversation.view`），实时显示：子代理列表（profile、模型、思考强度、档位、状态：排队 / 运行 / 结束 / 降档、耗时）、各档位占用 / 上限 / 排队数、子代理树和高强度占用、原生守卫提醒（`native-warned` / `native-denied`）、最近 N 条分派台账。数据取自插件内存里的状态（不读 `dispatch.jsonl`），以「插件记录」（`plugin:dsh-swarm/status`，可忽略事件，模型看不到）写进根会话，由 `swarmStatus` 会话投影推给前端，不轮询。子代理会话的标签页是空的，整棵树显示在主会话里。关掉：`config: { panel: { enabled: false } }`（标签页随之隐藏）。其他可调：`panel.recent`（台账条数，默认 10）、`panel.keepEnded`（保留的已结束行，默认 10）、`panel.debounceMs`（合并更新间隔，默认 500）。限制和风险见 REPORT.md 第 14 节。
- **`/swarm-status` 命令**：用文本输出和面板同一份数据，CLI、TUI 等没有面板的环境也能看；在子代理会话里执行时显示整棵树。`/swarm-status json` 输出原始 JSON。
- **和 dsh-skadi 一起用**：推荐把 `swarm_delegate` 加进 skadi-council 的 `delegateTools`，并调大 council 的 `maxConcurrent`，由 dsh-swarm 管并发。写法见 `examples/skadi-council.patch.yml`（是 dsh-skadi 行的配置，要并进已有配置）。

安装：`dsh plugin --profile <p> add <dsh-swarm 目录的绝对路径>`。配置示例见 `examples/`：skadi-council 的推荐配置是 `skadi-council.patch.yml`；多家混用的 `mixed.patch.yml` 是**结构示意**（provider / model 全是 `REPLACE-…` 占位名，profile id 是 `cheap-fast`、`std-code`、`strong-a` 这类中性名，要按 `list_subagent_models` 的输出替换后才能用）。只用 Gemini 时的三档类比见 `docs/tiers-gemini.md`，那是参考文档，不是可用配置，也不推荐具体型号。完整说明、诊断和实测清单见 `REPORT.md`。

开发：`npm install && npm run typecheck && npm run build && npm test`（Node 22）。`npm run build` 同时生成 `lib/`（tsc）和前端产物 `client/index.js`（`scripts/build-client.mjs` 用 esbuild 把 `client-src/` 打成 DSH web 模块格式，React 由宿主提供，不打包）。`lib/` 和 `client/` 都要提交。
