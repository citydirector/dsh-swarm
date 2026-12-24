# dsh-swarm

[English](README.md) · **简体中文**

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE) ![DSH](https://img.shields.io/badge/DSH-0.3.x%20to%200.4.0--rc.1-blue) ![status](https://img.shields.io/badge/status-alpha-orange)

为 DeepSeek Harness 提供自动委派。主代理自己判断什么时候拆分任务、每一块需要什么样的模型。委派时只给**任务类型、难度和理由**，不写模型名；插件按你的模型档案、成本档位和并发上限选出具体路由。

dsh-swarm 注册在 Host 层，对所有预设的代理都生效（官方预设、[Skadi](https://github.com/citydirector/dsh-skadi-presets) 或你自己的），不需要改预设。

> Alpha 版（`0.1.0-alpha.1`）。需要 DSH `>=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-alpha.0 <=0.4.0-rc.1`。

## 功能

- **委派策略**：给根代理注入一段提示，讲清什么时候自己做、什么时候拆分派发；子代理另有一段说明。每个代理都能看到自己所在的深度、深度上限，以及还能不能再往下派。
- **`swarm_delegate`**：参数是 `task_type`、`difficulty`、`reason`（可选 `reasoning_effort`、`profile`、`name`，开启隔离时还有 `isolation`）。插件选好档案后，用原生子代理服务启动，子代理照常出现在子代理树里。
- **与供应商无关的分档**：`cheap`、`standard`、`strong` 三档（可类比 Flash-Lite、Flash、Pro），默认同时最多 6 / 4 / 2 个。档位满了先排队，排队超过 2 分钟就降档启动；结果里写明实际用了哪一档。
- **按成本选思考强度**：有效成本 = 档案成本 × 强度系数，参与选路和档位占用。默认强度按任务类型 × 难度给出；strong 档配高强度要写理由；高强度子代理有单独的并发上限，深层子代理有强度上限。
- **缓存价与实测用量**：价格可以写 `cacheRead`、`cacheWrite` 和峰谷时段。缓存命中率取自你的设置或子代理的实测用量；每个子代理的 token 数和花费按会话展示。
- **公开榜单的能力分（需手动开启）**：Epoch AI、Terminal-Bench、ARC Prize、lechmazur、OpenCompass 司南补上你没写的 0–5 能力分。手写的值永远优先。日期版本守卫让不同发布版本的分数互不混用。
- **原生 `subagent` 守卫**：档案外的路由、没写理由的 strong 档、不写模型就继承 strong 父级模型的调用，可以只提醒（`warn`，默认）、拦截（`guard`）、不管（`allow`），或者所有原生调用都必须改走 `swarm_delegate`（`takeover`）。
- **可选的 worktree 隔离**：子代理在各自的 git worktree 里工作，`swarm_merge` 串行合并，冲突时返回清单。
- **提权转交**：子代理被拒绝的提权操作用 `swarm_escalate` 登记，清单逐层合并，最后作为一条提醒交给主代理。不放宽任何权限。
- **会话面板与命令**：每个会话（web 和桌面版）多一个 `swarm` 标签页，显示子代理、档位占用、排队、用量和最近的分派。`/swarm-status` 输出同一份数据；`/swarm-scores` 列出档案、价格和能力分来源。
- **设置页**：「设置 → 委派与模型分档」和插件行的配置页里能改全部开关和上限，中英文界面。保存只写改过的字段。某个档案的路由不在宿主子代理模型白名单里（配置问题，页面给出改法），或模型目录暂时查不到它（按 5、15、30、60、120 秒重试 5 次，期间思考强度和上下文长度按未知处理）时，「模型档案」顶部会出现警告框。档案卡片可以增删：`followHost` 关闭时，白名单里还没有档案的路由可以添加（id 可改）；开启时，删除一张路由在白名单里的手写卡，等于恢复为自动生成。离线卡片排在最后，一个按钮可全部删除（确认框列出将删除的 id，同时删掉对应的版本监测设置）。宿主的白名单设置已开启但不可用（报错或列表为空）时，警告框最先提示这一条，swarm_delegate 也不会派发：宿主会拒绝所有指定了模型的子代理。

## 安装

在 DSH 的**插件 → 添加插件**里填入仓库地址，然后启用这一行：

```text
git+https://github.com/citydirector/dsh-swarm.git
```

末尾加 `#<commit>` 可以固定版本。用 CLI 时，把同样的地址传给 `dsh plugin --profile <profile> add`。bundle 只插入一个 Host 级的 `dsh-swarm` 行，不带预设，继续用你原来的预设就行。

装好后新建会话，根代理的工具列表里应该有 `swarm_delegate`。

## 模型档案

一个档案描述一条路由：档位、价格、速度、上下文长度和 0–5 的能力分。写在 profile 补丁里 `dsh-swarm` 行的 config 下。provider id、model id 和模型支持的思考强度，以 `list_subagent_models` 的输出为准。

```yaml
- id: dsh-swarm
  config:
    language: zh                      # 注入的提示文字用什么语言（默认 zh）
    profiles:
      - id: fast
        route: { provider: <provider>, model: <cheap-model> }
        tier: cheap
        strengths: { coding: 3, toolUse: 3 }
      - id: main
        route: { provider: <provider>, model: <standard-model> }
        tier: standard
        price: { input: 3, output: 15, cacheRead: 0.3 }   # 美元/百万 token
      - id: deep
        route: { provider: <provider>, model: <strong-model> }
        tier: strong
    routing:
      design: { preferred: [deep] }
```

档案默认跟随 Host 的子代理模型白名单（`followHost: true`）：白名单里每条没有档案的路由自动生成一个中性档案；你手写的档案按路由（provider 和 model 都相同）覆盖生成的，同一路由写了多条只认第一条，`enabled: false` 表示这条路由不用。白名单里增删模型，档案随之增删，不用重启。路由不在白名单里的手写档案标为「离线」：不参与派发，配置不动。`followHost: false` 时只用手写的档案，一个都没写才从白名单生成。白名单没开或无效时没有可跟随的名单，档案按配置加载。[`examples/mixed.patch.yml`](examples/mixed.patch.yml) 是多家混用的结构示意（全部用占位名），包括峰谷价和各模型的思考强度写法。[`docs/tiers-gemini.md`](docs/tiers-gemini.md) 用 Gemini 系列解释三个档位。

内置任务类型：`search`、`mechanical-edit`、`summarize`（cheap）；`code-edit`、`test`、`web-research`、`long-read`、`vision`、`chinese-writing`、`review`（standard）；`refactor`、`debug-hard`、`design`、`math`（strong）。`routing` 可以按任务类型覆盖首选和备选档案。

## 工具与命令

| 名称 | 类型 | 作用 |
| --- | --- | --- |
| `swarm_delegate` | 工具 | 按任务类型、难度和理由委派一项自包含的任务。 |
| `swarm_escalate` | 工具 | 子代理专用：登记被拒绝、需要更高权限的操作。除非设置 `escalation.relay: false`，否则默认可用。 |
| `swarm_merge` | 工具 | 串行合并 worktree 分支。只在 `isolation.enabled` 时注册。 |
| `/swarm-status [json]` | 命令 | 子代理树、档位占用、排队、守卫提醒和最近的分派记录。 |
| `/swarm-scores [refresh]` | 命令 | 档案及档位来源、当前价格和下一次价格切换。`refresh` 重新拉取价格、榜单和版本数据。 |

## 配置

大部分字段在设置页里也能改。默认值：

| 配置键 | 默认值 | 含义 |
| --- | --- | --- |
| `rootPolicy` / `depthContext` | `true` | 给根代理注入委派策略，给每个代理注入深度信息。 |
| `tiers.<档位>.maxConcurrent` | `6` / `4` / `2` | 每个档位同时运行的子代理数。 |
| `selection.onTierFull` | `queue-then-downgrade` | 也可以是 `downgrade`、`queue`、`reject`。 |
| `queue.downgradeAfterMs` / `queue.maxWaitMs` | 2 分钟 / 30 分钟 | 排队多久后降档；排队多久后取消。 |
| `effort.highConcurrency` | `3` | 同一棵子代理树里同时运行的高强度子代理数（`0` 表示不限）。 |
| `effort.ceilingByDepth` | `{ 2: medium }` | 从该深度起的最高思考强度。 |
| `nativeSubagent` | `warn` | `warn`、`guard`、`allow` 或 `takeover`。 |
| `isolation.enabled` | `false` | 每个子代理一个 git worktree，放在 `.dsh-swarm/worktrees/` 下。 |
| `panel.enabled` | `true` | 会话里的 `swarm` 标签页。 |
| `naming.suffix` | `true` | 子代理名字形如 `search-sonnet-55-med`（工作名、模型、强度）。 |
| `result.structured` | `false` | 提供方支持 `outputSchema` 时，让子代理交结构化结果。 |
| `result.reportFile` | `true` | 给每个子代理一个 `.dsh-swarm/reports/` 下的报告文件路径（见下）。 |
| `escalation.relay` | `true` | 注册 `swarm_escalate` 并逐层转交。 |
| `usage.cacheHitRatio` | 不写 | 全局缓存命中率。不写就用实测值（`usage.minCalls` 20，`usage.windowCalls` 50）。 |
| `prices.litellm.enabled` | `false` | 用 LiteLLM 价格表补上没写的价格，包括峰谷时段。 |
| `prices.identity.enabled` | `true` | 用 models.dev 认出中转改过名的模型。只在开启了在线价格，或同时开启了榜单和版本监测时联网。 |
| `leaderboards.<来源>.enabled` | `false` | 从该来源拉能力分（见下文）。 |
| `leaderboards.versions.enabled` | `false` | 查出被监测的 API 名当前对应哪个发布版本。 |
| `language` | `zh` | 提示文字和日志的语言：`zh` 或 `en`。 |

完整的配置结构和说明见 [`src/config.ts`](src/config.ts)。

**报告文件。** 开启 `result.reportFile` 后，每个子代理的 prompt 末尾带一个 `<它的工作目录>/.dsh-swarm/reports/` 下的路径（`isolation=worktree` 的子代理在 worktree 里）。派发时只建目录；内容多时由子代理自己写文件，最终回答末尾附分段索引（行号范围、主题、一句摘要）。子代理结算时，主代理另收到一条通知，写明路径、实际行数和文件里 Markdown 标题所在的行号（行号由插件从文件读出，子代理的索引漏写行号时也有），按需读相关行即可。worktree 里的报告会被 `swarm_merge` 清理 worktree 时一起删掉。关掉开关就不给路径。结构化回报可用可选的 `report` 字段带同样的路径和索引。

**运行时上下文。** 除深度和占用外，还能往下派的代理会多看到一行「你自己」：自己的档案，以及按自己强度算的有效成本（强度未知时写相对成本）。算法和派发结果里的 `effective_cost` 一致，可以直接比较。

## 在线数据来源

所有来源默认关闭，开启后才会联网。结果缓存在 `$DSH_HOME/.dsh-swarm/cache/`（原子写入，超过 `maxAgeDays` 天后重新拉取，默认 7 天）。拉取失败时继续用旧缓存，并在日志里警告。

| 来源 | 补充的内容 | 数据许可 |
| --- | --- | --- |
| [Epoch AI Benchmarking Hub](https://epoch.ai/benchmarks) | `coding`、`agentic`、`math`、`reasoning`、`vision`、`knowledge` | CC BY 4.0 |
| [Terminal-Bench](https://github.com/harbor-framework/terminal-bench) 4.1 提交记录 | `agentic` | Apache-2.0（仓库） |
| [ARC Prize 榜单](https://arcprize.org/leaderboard)，ARC-AGI-3 Standard | `reasoning` | 未声明 |
| [lechmazur/writing](https://github.com/lechmazur/writing)，创意写作榜 | `writing` | 未声明 |
| OpenCompass 司南官方榜单，总分 | `chinese` | 未声明 |
| [LiteLLM 价格表](https://github.com/BerriAI/litellm) | 价格、缓存价、峰谷时段 | MIT |
| [models.dev](https://models.dev) | 改名模型的身份、厂商官方价 | MIT |
| models.dev、OpenRouter、Hugging Face（可选） | API 名背后的当前发布版本 | — |

LiteLLM 和 lechmazur 的文件放在 GitHub 上，连不上时改从 jsDelivr 镜像读取；Terminal-Bench 改读 tbench.ai 首页的榜单。

**中转改名的模型。** 网关常给模型改名（`group/opus-5.5`、`reseller/deepseek-v4.1-flash-1214`）。名字在价格表里直接对不上时，dsh-swarm 用 models.dev 的标准模型 ID 认出它，再取厂商官方价：先查 LiteLLM（含峰谷时段），没有再用 models.dev（不含峰谷）。转售商的价格不会拿来代替，认不出的名字也不定价。

多个榜单写同一个能力键时，按 Epoch、Terminal-Bench、ARC Prize、lechmazur、OpenCompass 的顺序套用，后面的为准。档案 id 和榜上名字的对应关系写在 `leaderboards.<来源>.aliases`。日期版本不同的行（`-1017`、`-20261214`）不会算到另一个版本的档案上；`pinned` 让档案固定在已匹配的版本上。

厂商有时会在同一个 API 名下换成新版本而不改名。写了 `leaderboards.versions.watch` 后，dsh-swarm 先问 models.dev 这个 API 名当前对应哪个发布版本（已核实），不可用时退回 OpenRouter 或 Hugging Face 上最新的发布（推断），版本对得上时才套用榜单分数。没写 watch 的档案，如果 models.dev 认出它是某个日期版本，也按这个版本套用：

```yaml
leaderboards:
  versions:
    enabled: true
    watch:
      main:                                    # 档案 id
        modelsDev: <provider-id>/<model-id>    # 路由实际调用的 API 名
        family: <model-family>                 # 榜上去掉日期后缀的名字
```

## 文件

| 路径 | 内容 |
| --- | --- |
| `.dsh-swarm/dispatch.jsonl` | 分派台账，相对根代理的工作目录。该目录自带 `.gitignore`。 |
| `.dsh-swarm/worktrees/` | 开启隔离时子代理的 worktree，自动写进 `.git/info/exclude`。 |
| `$DSH_HOME/.dsh-swarm/usage.json` | 按档案累计的实测用量。 |
| `$DSH_HOME/.dsh-swarm/plugin.log.jsonl` | 插件自己的日志，超过 256 KiB 时轮换；设置页里能看。 |
| `$DSH_HOME/.dsh-swarm/cache/*.json` | 价格、榜单和版本数据的缓存。 |

`$DSH_HOME` 是 DSH 数据目录（没设置时为 `~/.dsh`）。每个路径都可以改；写空字符串则只记在内存里。

## 和 dsh-skadi 一起用

把 `swarm_delegate` 加进 skadi-council 的 `delegateTools`，并调大它的 `maxConcurrent`，让 dsh-swarm 管并发。写法见 [`examples/skadi-council.patch.yml`](examples/skadi-council.patch.yml)，要合并进你现有的 `skadi` 行配置。

## 开发

```sh
npm install
npm run typecheck
npm run build      # tsc 生成 lib/，esbuild 生成 client/index.js
npm test           # vitest
npm run mutate     # 对选路和成本规则做反向验证（mutation）
```

`lib/` 和 `client/` 都要提交，因为 DSH 直接加载这个包。前端产物使用宿主提供的 React，并在 `dsh.client.inject` 里声明 `@deepseek-ai/dsh-client-ui-settings` 和 `@deepseek-ai/dsh-client-ui-primitives`。测试把 `DSH_HOME` 和临时目录都放进一个专用目录，跑完整个删除。

## 相关项目

[dsh-skadi](https://github.com/citydirector/dsh-skadi) · [dsh-skadi-presets](https://github.com/citydirector/dsh-skadi-presets) · [dsh-pwsh-plugin](https://github.com/citydirector/dsh-pwsh-plugin)

## 许可证

[Apache License 2.0](LICENSE)，另见 [NOTICE](NOTICE)。提交 `3fd6a13` 及以前的版本按 MIT 协议发布，这些版本仍可按 MIT 使用。Epoch AI 的能力数据按 CC BY 4.0 使用：Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks。`tests/fixtures/` 里的第三方数据仍遵循各自来源的条款。
