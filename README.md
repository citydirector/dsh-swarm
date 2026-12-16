# dsh-swarm（原型，0.1.0-alpha.0）

DeepSeek Harness 0.3.0-rc.1 的 Host 级插件。目标是用户无感：不需要 `/swarm` 命令，也不需要用户提醒，主 Agent 自己判断什么时候拆分、派给什么档位的模型。

- **自动委派策略**：给任意 preset（包括 Skadi）的根 Agent 注入一段提示，讲清什么时候自己做、什么时候拆分派发，主 Agent 只负责规划、分派、验收，不为琐碎问题停下来问用户。子代理另有一段说明。
- **`swarm_delegate` 工具**：参数是 `task_type + difficulty + reason`（可选 `profile`），不含模型名。插件根据「模型能力档案」、档位上限、Host 白名单和供应商健康状况选出具体路由，再用 DSH 原生 `ctx.subagents.startActivation` 启动子代理，所以子代理会出现在子代理树 UI 里。
- **分档与供应商无关**：三档 cheap / standard / strong，可类比 Gemini 的 Flash-Lite / Flash / Pro。默认同时最多 6 / 4 / 2 个。档位满了**先排队**，排队超过 `queue.downgradeAfterMs`（默认 2 分钟）仍满就**降档**启动（`selection.onTierFull: queue-then-downgrade`；也可改成 `downgrade` / `queue` / `reject`），结果里写明实际用了哪一档。每次分派都记入台账，默认写到项目里的 `.dsh-swarm/dispatch.jsonl`（相对根 Agent 的工作目录；该目录自带 `.gitignore`，不会进版本库）。
- **思考强度（reasoning effort）**：`swarm_delegate` 可选 `reasoning_effort`，不填按任务类型 × 难度给默认；模型不支持时就近映射。有效成本 = 档案成本 × 强度系数，参与选路和档位占用；strong + 高强度要写理由，高强度有并发上限（先降强度），子代理有深度上限和「不高于父级」约束。详见 REPORT.md 第 11 节。
- **深度感知**：每个 Agent 都能看到当前深度、上限和剩余层数（`maxDepth` 每次实时读取），并知道自己还能不能再委派。
- **原生 `subagent` 守卫**：针对档案外的路由、未写理由的 strong 档、「不写模型就继承 strong 父级模型」等调用。默认 `nativeSubagent: warn`：**只提醒、不拦截**，调用照常执行，提醒随下一次模型请求送达（`tools/post-execute` 的 `additionalContexts`），台账记 `native-warned`；改成 `guard` 才拦截，`allow` 完全不管。这三项只处理违规调用，合规的原生调用照常执行；要让所有子代理都经过插件选档，用 `takeover`：原生 `subagent` 调用一律拒绝，委派策略和子代理须知写明只用 `swarm_delegate`（`subagent_fork` 不受影响）。
- **可选隔离**：默认关闭。`isolation.enabled` 打开后，子代理先在独立 git worktree 里工作（默认在仓库内 `.dsh-swarm/worktrees/`，自动写进 `.git/info/exclude`），之后由 `swarm_merge` 串行合并，遇到冲突返回结构化清单。
- **可选 Epoch AI 校准（推荐的能力分来源）**：默认关闭（`leaderboards.epoch.enabled`，用户同意后才联网）。从 Epoch AI Benchmarking Hub 的公开数据包 `https://epoch.ai/data/benchmark_data.zip`（约 2.4 MB 的 ZIP，用 `node:zlib` 解压，不加依赖）读五个基准，各自按榜内百分位换算成 0–5：MirrorCode → `coding`、`agentic`；FrontierMath Tiers 1–3 v2 → `math`；ARC-AGI-2 → `reasoning`；Furniture Assembly → `vision`；SimpleQA Verified → `knowledge`（新增的能力键，默认任务类型里只有 web-research 用到）。`toolUse`、`longContext`、`chinese`、`writing`、`instruction`、`dataAnalysis`、`research` 在 Epoch 里没有对应基准，不写。映射可用 `leaderboards.epoch.mapping`（基准名 → 能力键与权重）整体替换。数据按 **CC BY 4.0** 发布，使用时须署名：Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks。基准表的 `Model version` 形如 `deepseek-v4.1-flash-1017_high`：末尾 `_思考强度` 去掉后，同一名字的多个强度取最高分；名字不同（包括日期版本不同）各自成行。缓存在 `$DSH_HOME/.dsh-swarm/cache/epoch.json`（`DSH_HOME` 是 DSH 数据目录，宿主没设置时退回 `~/.dsh`）；`/swarm-scores refresh` 手动拉取并同时刷新其他榜单。启用后启动时没有缓存就自动拉一次，不必先手动 refresh；缓存按天过期：`maxAgeDays`（默认 7，0 = 永不过期），超过就自动重拉一次，失败则继续用旧缓存并在日志里提醒；`refresh: manual / startup` 决定启动时是否总是重拉。没写 `aliases` 时先按完全同名、再按名字片段匹配（`match: segment`，唯一命中才采用；`exact` 只认同名）。多个榜单写同一能力键时按 Epoch、Terminal-Bench、ARC Prize、lechmazur、OpenCompass 的顺序套用，后面的为准，手写值永远不动。没有启用任何榜单时 `/swarm-scores refresh` 会明确说没有拉取。
- **日期版本守卫（对所有榜单生效）**：模型名最后一段是 4 位（MMDD）、6 位或 8 位（YYYYMMDD）纯数字时视为日期版本，同一模型的不同日期版本当作不同模型，分数不混用。没写别名时，档案名不带日期版本而榜上同一基名有多个版本（含不带后缀的那一行），不匹配并列出全部版本；片段匹配不会让不带版本的档案名对上带版本的行。别名只按全名精确匹配。别名或匹配命中的行带版本 V、榜上又有同位数且更新的版本 W 时，这次不套用并提醒（厂商可能已在同一 API 名下换成 W）：API 已换就把别名改成 W，确认仍用 V 就把档案 id 写进 `leaderboards.<源>.pinned`（照常套用，仍给提示）。位数不同的版本号不比较新旧，只提醒人工确认；MMDD 不含年份，只按版本号比较时跨年会比错。启用「上游版本监测」（见下）后，被监测型号的各版本有发布日期，新旧一律按日期比较，不再有这个问题。价格匹配（`prices.litellm`）不受这条守卫影响。
- **在线价格与峰谷时段**：默认关闭。`prices.litellm.enabled` 打开后从 LiteLLM 公开价格表（MIT）拉价格，含 `off_peak_pricing` 峰谷时段，缓存在 `$DSH_HOME/.dsh-swarm/cache/litellm-prices.json`（首次自动拉取、按天过期，同 Epoch）。手写档案的 `price` 也能写 `periods`（时间窗带时区、星期，可跨午夜）。手写 `price` 整体优先：手写固定价不混入在线时段，手写时段也不被在线固定价覆盖。没手写的 tier / cost 随当前时段的价格变化；选路总按派发时刻的价格。策略段只写档位和成本的范围（不随切换变化），当前价格写在每次请求都重新生成的运行时上下文里；切换前 `prices.notice.leadMinutes`（默认 15）分钟起提醒主代理重新比对（哪些档案变贵变便宜、各档最便宜的档案怎么变、哪些运行中的子代理受影响），切换后 `afterMinutes`（默认 30）分钟内提醒此前看到的成本已过时。到点由定时器切换，定时器迟到时下一次选路或组装上下文前补上。中国法定节假日不建模（与 LiteLLM 一致），节假日峰时段会按峰价估。
- **会话内观察面板（swarm 标签页）**：默认开启。web / 桌面版每个会话的视图栏里多一个 `swarm` 标签页（和 dsh-pwsh-plugin 的 SSH 标签页同一个扩展点 `conversation.view`），实时显示：子代理列表（profile、模型、思考强度、档位、状态：排队 / 运行 / 结束 / 降档、耗时）、各档位占用 / 上限 / 排队数、子代理树和高强度占用、原生守卫提醒（`native-warned` / `native-denied`）、上游版本提醒、最近 N 条分派台账。数据取自插件内存里的状态（不读 `dispatch.jsonl`），以「插件记录」（`plugin:dsh-swarm/status`，可忽略事件，模型看不到）写进根会话，由 `swarmStatus` 会话投影推给前端，不轮询。子代理会话的标签页是空的，整棵树显示在主会话里。关掉：`config: { panel: { enabled: false } }`（标签页随之隐藏）。其他可调：`panel.recent`（台账条数，默认 10）、`panel.keepEnded`（保留的已结束行，默认 10）、`panel.debounceMs`（合并更新间隔，默认 500）。限制和风险见 REPORT.md 第 14 节。
- **缓存价与按实际用量记账**：`price` 可写 `cacheRead`、`cacheWrite`（美元/百万 token，峰谷 `periods` 里也能写）。配置分两处：价格来源在 `prices`，命中率与用量记账在 `usage`；LiteLLM 价格表的 `cache_read_input_token_cost`、`cache_creation_input_token_cost` 有就读，没有就按 `input` 计（缺数据不会显得更便宜）。有效输入价 = (1−h)·input + h·cacheRead，用于相对成本、按价格定档和思考强度系数。命中率 h 的取值顺序（**手写优先**，与其他字段同一规则）：① 档案手写 `cacheHitRatio` → ② 全局手写 `usage.cacheHitRatio`（没有默认值；写 0 也算写了，会压过实测）→ ③ 本会话该档案的实测滚动窗口（最近 `usage.windowCalls` 次调用，默认 50，样本 ≥ `usage.minCalls`，默认 20）→ ④ 全局该档案的实测累计（同样 ≥ minCalls）→ ⑤ 0（即改动前的数值）。手写 `cost` 的档案完全不做缓存折算。委派结果的 `cache_hit` 写明命中率和来源（`user-profile` / `user-global` / `session` / `global` / `default`），命中率大于 0 时 notes 里也有一句。实测数据来自子会话的 `assistant/message` usage 和 `assistant/attempt`（重试、失败尝试）流内 usage，按「已折叠到的事件序号」增量读取：运行中的子代理每完成一步，下一次选路前就会计入，同一事件不会计两次。会话级窗口在根会话释放时一起清掉；全局按档案的累计原子写入 `usage.file`（默认 `$DSH_HOME/.dsh-swarm/usage.json`，空字符串只记内存，文件损坏时从空开始并记 warn）。外部后端的子代理读不到会话，记为「用量未知」。面板 swarm 标签页新增「子代理用量」表：每个子代理一行加合计，含调用数、输入、缓存读/写、输出、命中率（cacheRead /（input + cacheRead + cacheWrite））和花费；没有价格的模型只计 token、不估钱，列在「未计价」里。`minCalls` 大于 `windowCalls` 时会话窗口永远不够样本，只会用到全局累计。
- **结构化回报（`result.structured`，默认关）**：打开后，若子代理提供方声明支持 `outputSchema`（spawn / fork 进程内提供方支持，进程外不支持），委派时传一份对象根 JSON Schema（`status` done/partial/blocked/failed、`summary`、`changes`、`evidence`、`unverified`、`next`），并在任务末尾提示子代理用 `structured_output` 工具交结果；结算通知会附 `Structured result: <json>`。提供方不支持时不传，委派结果 notes 里说明这次按普通文本回报。注意：子代理没按 schema 交结果时，提供方可能以 `error` 结束这次运行。
- **设置界面**：宿主不会按插件的 Config 自动生成表单，所以插件自己注册设置页：插件管理里 dsh-swarm 这一行的配置页（`plugins.row.config`，key `dsh-swarm#dsh-swarm`），以及「设置」里的「委派与模型分档」一节（`settings.section`）。页面列出全部 19 个开关、13 个选项，加上档位并发上限、高强度上限、峰谷提醒分钟数、别名表和版本数据源列表（JSON），每项有中英文说明。页面分三大块（开关与数值、模型档案、文件位置），一级和二级块可折叠，打开时全部折起（页首的跳转链接会展开目标块）；页面打开且可见时每 5 秒重新读一次档案、日志和文件数据（内容不变不重绘，读失败时保留已显示的数据），没有刷新按钮；标题逐级变小；「开关与数值」的保存按钮在这一块底部，写作「保存开关与数值」，「模型档案」有自己的「保存模型档案」，两个按钮样式相同，有未保存改动的块在标题旁显示「未保存」；开关按「价格来源」「能力分来源」等分组，每个分组、每个能力分来源（Epoch AI、Terminal-Bench、ARC Prize、lechmazur 写作、OpenCompass 司南、上游版本监测）和模型档案里的每个来源标签都有说明，`/swarm-scores refresh` 的作用写在「能力分来源」分组里。保存只写改过的那几项；某项点「恢复默认」会从 profile 里删掉它，而不是写入默认值。模型档案本身（档位、价格、峰谷时段、擅长项）是列表，仍写在 profile 补丁里。控件来自宿主的 `@deepseek-ai/dsh-client-ui-primitives`（在 `package.json` 的 `dsh.client.inject` 里声明，连同提供配置表单服务的 `@deepseek-ai/dsh-client-ui-settings`）。
- **子代理名字后缀**：`naming.suffix`（默认开启，设置页「隔离与面板」里可以关）。开启后名字拼成「工作名-模型缩写-强度」，如 `search-sonnet-55-med`：工作名取 `name`，没给就用 `task_type`；模型缩写是档案 id 去掉所有档案共有的前缀段（只有一个档案时不去）再删点号；强度缩写 minimal→min、medium→med、high→hi、xhigh→xhi，其余原样；继承父级模型或用模型默认强度时对应段省略；重试改派写成 `工作名-r1-模型-强度`；最长 32 字符，超长只截短工作名；同一个父代理下撞名时在工作名后补 `-2`、`-3`（宿主不允许同一父代理下重名）。worktree 的分支和目录名不受影响。
- **插件日志**：插件发给宿主日志的每条 info / warn（价格表、榜单、版本监测、用量记账、设置保存失败等）同时追加写进自己的文件，默认 `$DSH_HOME/.dsh-swarm/plugin.log.jsonl`（`log.file`，空字符串表示不写文件）。每行一个 JSON：`{ at, level, text }`，`at` 是 ISO 时间，`level` 是 `info` 或 `warn`。单个文件再写一行会超过 `log.maxBytes`（默认 256 KiB，最小 1024）时，先改名为 `<file>.1`（只留这一个旧文件，覆盖上一个），新文件从空开始，所以两个文件合计最多约 512 KiB；追加写，不整文件重写。每次加载都会重发同样的提醒，所以同一条 warn 在文件里 24 小时内只写一次，超过 24 小时仍存在就再写一次；宿主日志照常每次都收到。写入失败不抛错、不影响插件，只在宿主日志里警告一次。设置页有一块「插件日志」（在「文件位置」之前）：显示 `<file>.1` 和当前文件合起来的最近 200 条（最新在上，本地时间到秒，警告用主题的警告色），「全部 / 只看警告」在页面上过滤、不发请求；最近 24 小时内有警告时，标题旁显示「警告 N 条」（N 按不同的警告正文算）；「文件位置」里也列出这个文件。日志只记插件自己写的消息，不含密钥。
- **`/swarm-status` 命令**：用文本输出和面板同一份数据，CLI、TUI 等没有面板的环境也能看；在子代理会话里执行时显示整棵树。`/swarm-status json` 输出原始 JSON。
- **和 dsh-skadi 一起用**：推荐把 `swarm_delegate` 加进 skadi-council 的 `delegateTools`，并调大 council 的 `maxConcurrent`，由 dsh-swarm 管并发。写法见 `examples/skadi-council.patch.yml`（是 dsh-skadi 行的配置，要并进已有配置）。

## 上游版本监测

默认关闭（`leaderboards.versions.enabled`，会联网）。厂商会在同一个 API 名下换版本而不改名（例：DeepSeek 官方 API 名 `deepseek-flash` 在 2026-12-14 从 V4.1-Flash-1017 换成 V4.1-Flash-1214），榜单按版本逐个收录、而且滞后。这一项查出被监测档案的 API 名**现在**对应哪个发布版本，各榜单的分数只在版本对得上时套用。没有启用任何榜单时不查询。

配置（`watch` 只在配置文件里写，其余两项设置页也能改）：

```yaml
leaderboards:
  versions:
    enabled: true
    sources: [models.dev, openrouter]        # 按顺序回退，可在末尾加 huggingface
    watch:
      flash:                                 # 档案 id
        modelsDev: deepseek/deepseek-flash   # models.dev 上的「提供方 id/模型 id」：档案路由实际调用的 API 名
        family: deepseek-v4.1-flash          # 型号基名：榜单上去掉日期后缀的名字（必填）
        huggingface: { author: deepseek-ai, search: DeepSeek-V4.1-Flash }   # 可选，只有开源权重才有
    maxAgeDays: 1                            # 缓存超过这么多天，启动时重新查；0 = 永不过期
```

- **数据源与顺序**（都是公开接口，不需要密钥；每次刷新各请求一次，同时发出）：
  1. **models.dev**（`https://models.dev/api.json`）：每个提供方 API 名一条，带当前的显示名和发布日期，**直接给出**当前版本。用显示名末尾的日期标记（没有就用发布日期）对上发布列表。
  2. **OpenRouter**（`https://openrouter.ai/api/v1/models`）：列出同一型号的各个日期版本（日期取 `canonical_slug` 末尾 8 位；`:batch` 这类变体算同一版本，`~` 开头的浮动别名不算版本），但不说明官方 API 名指向哪一版，所以取 `family` 下日期最新的发布。
  3. **Hugging Face**（可选）：按 `author` + `search` 列出仓库，取最新的；只适用于开源权重。
- **核实与推断**：models.dev 的结果算**核实**；OpenRouter 和 Hugging Face 的结果是按「API 名指向最新发布」得出的**推断**，所有相关提示都会写明「按最新发布推断，未直接核实」。厂商发了新版但 API 名还没切换时，推断会偏新，这时榜上通常还没有新版的行，结果是不套用，而不是套错。
- **回退提示**：前一个来源不可用（网络、非 200、内容无法解析）或没有该档案的条目，就用下一个，并说明原因，例：`models.dev 不可用（HTTP 503），已改用 OpenRouter 的版本数据；当前版本按最新发布推断，未直接核实。` 全部失败时读本地缓存（`$DSH_HOME/.dsh-swarm/cache/versions.json`，原子写）并写明缓存日期；没有缓存就记为**未核实**：不阻断，该档案按原有的日期版本守卫处理。失败的结果不写进缓存。同一原因在一次刷新里只提示一次。
- **一致性比对**：models.dev 给出的版本早于另一个来源上同型号的最新发布时，提示「models.dev 可能还没更新」；仍按 models.dev 的结果处理。
- **自动绑定规则**（设当前版本为 C）：
  - 榜上有同一型号、版本为 C 的行（不带后缀的行按它的发布日期对应初版）→ 自动绑定到这一行，等同别名，并提示「档案 X 按 <来源> 确认当前为 C，已对上榜上的 <行名>」。
  - 榜上还没有 C 的行 → 这个榜单的任何行都不套用，提示「档案 X 当前为 C（来源…），榜上还没有 C 的成绩，保持原值」。
  - 手写了别名（`leaderboards.<源>.aliases`）→ 以别名为准；别名不是 C 时不套用并提示，除非档案在该榜单的 `pinned` 里。
  - 版本新旧一律按发布日期比较（0105 发布于 2027-01-05，比 1214 新），拿不到日期才退回按版本号比较。
- **提示出现在三处**：`/swarm-scores`（含 `refresh`）的输出、会话 swarm 标签页和 `/swarm-status` 的「上游版本提醒」、Host 日志（warn 级）。

安装：`dsh plugin --profile <p> add <dsh-swarm 目录的绝对路径>`。配置示例见 `examples/`：skadi-council 的推荐配置是 `skadi-council.patch.yml`；多家混用的 `mixed.patch.yml` 是**结构示意**（provider / model 全是 `REPLACE-…` 占位名，profile id 是 `cheap-fast`、`std-code`、`strong-a` 这类中性名，要按 `list_subagent_models` 的输出替换后才能用）。只用 Gemini 时的三档类比见 `docs/tiers-gemini.md`，那是参考文档，不是可用配置，也不推荐具体型号。完整说明、诊断和实测清单见 `REPORT.md`。

开发：`npm install && npm run typecheck && npm run build && npm test`（Node 22）。`npm run build` 同时生成 `lib/`（tsc）和前端产物 `client/index.js`（`scripts/build-client.mjs` 用 esbuild 把 `client-src/` 打成 DSH web 模块格式，React 由宿主提供，不打包）。`lib/` 和 `client/` 都要提交。
