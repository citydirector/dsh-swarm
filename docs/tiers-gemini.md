# 参考：用 Gemini 的三档理解 cheap / standard / strong

> **这是参考文档，不是可用配置。** dsh-swarm 不附带 Gemini 的示例配置：写死的模型 id 很快会过时，不符合可持续维护的要求。
> 本文不推荐任何具体型号。实际可用的 provider id、model id 和每个模型支持的 reasoning effort，一律以 DSH 里 `list_subagent_models` 的输出为准（不带参数列 provider；带 `provider` 列模型；带 `provider` + `model` 列该模型的 effort）。

## 1. 三档类比

dsh-swarm 的档位与供应商无关。Gemini 恰好有一套对应得很整齐的系列，可以拿来理解每一档该放什么：

| dsh-swarm 档位 | Gemini 系列 | 定位 | 适合的任务类型 | 思考强度搭配（建议） |
|---|---|---|---|---|
| strong | Pro 系列 | 最强、最贵、最慢 | design、debug-hard、refactor、math，跨模块推理 | 默认 high；只有确实需要长链推理时才用最高档，并在 reason 里写清理由。简单问题不要派到这一档 |
| standard | Flash 系列 | 日常主力，性价比高 | code-edit、test、web-research、long-read、review、vision | 默认 medium；范围清楚的改动用 low；难度 high 时可给 high（会按有效成本占 strong 名额） |
| cheap | Flash-Lite 系列 | 便宜、快 | search、mechanical-edit、summarize | low 或 minimal 就够；不要给 high，深思考会抵掉它的价格优势 |

几条通用原则：

- **先选档，再选强度。** 档位决定模型的能力上限，强度决定在这个上限内想多深。「便宜档 + 高强度」常常不如「标准档 + 中强度」。
- **有效成本 = 档案成本 × 强度系数。** dsh-swarm 用它参与选路和档位占用（见 REPORT.md 第 11 节）。思考 token 按输出计费，所以输出价高的模型，强度系数也更陡。
- **并发上限**可以照这个比例设：strong 少（例如 2）、standard 中（例如 4）、cheap 多（例如 6）。这正是 dsh-swarm 的默认值。
- **新系列出来时**，只需要按「最强 / 主力 / 便宜」重新对号入座，把档案里的 route 换成 `list_subagent_models` 列出的新 id，档位和策略不用改。

## 2. effort 是怎么变成 Gemini 的 thinking 参数的

依据：DSH 0.3.0-rc.1 的 llm-pi-ai 适配器及其依赖的 pi-ai（`dist/api/google-shared.js` 的 `usesGoogleThinkingLevel` / `getGoogleBudget`；llm-pi-ai `src/adapter.ts` 的 `reasoningInfo` / `resolveReasoningLevel`）。以下是机制说明，不同 DSH / pi-ai 版本可能不同。

- DSH 里的 effort id 就是 pi-ai 的 thinking level 名：`off / minimal / low / medium / high / xhigh / max`，每个模型只开放其中一部分。传了不支持的值，DSH 直接拒绝（`UNSUPPORTED_REASONING_EFFORT`），不会自动夹紧；dsh-swarm 会先按档案支持的值就近映射。
- Google 模型分两种发送方式：
  - **走 thinkingLevel**：发送 `thinkingConfig.thinkingLevel`（MINIMAL / LOW / MEDIUM / HIGH / XHIGH），不发 token 预算。effort 直接生效。
  - **走 thinkingBudget**：发送 `thinkingConfig.thinkingBudget`（token 数）。预算由 pi-ai 内置表给出，可以在 llm-pi-ai 的 provider 配置里用 `thinkingBudgets`（按 minimal / low / medium / high 分别给值）覆盖。这是 llm-pi-ai 的配置，不归 dsh-swarm 管。xhigh 按 high 的预算发，off 发 0。
- 请求不带 effort 时，llm-pi-ai 用 provider 配置的 `reasoning`；没有就关思考（走 budget 的发 0，走 level 的发该模型最低一档）。所以「不传 effort」不等于「供应商默认的动态思考」，dsh-swarm 对已知 effort 的档案总是显式传值。

### 坑：强度设置可能不生效（通用规律）

**带 `-latest` 别名、或者走 thinkingBudget 的型号，强度设置可能不生效。** 原因是 pi-ai 只对认识的型号使用 thinkingLevel 或内置预算表；对不认识的 id，`getGoogleBudget` 一律返回 `-1`（动态预算）。这时目录里虽然列出了多个 effort，发出去的请求却完全一样。

例子：rc.1 目录里的 `gemini-pro-latest` 列出 low / medium / high，但它不走 thinkingLevel，三档都发 `thinkingBudget: -1`（`tests/examples.spec.ts` 直接查 catalog 断言过）。

**要求**：给某个 Gemini 型号写档案之前，先确认下面两条至少满足一条：

1. 所选型号走 thinkingLevel（可以在 DSH 里派一个 high 和一个 low 的子代理，查请求里的 `thinkingConfig.thinkingLevel` 是否不同）；
2. 已经在 llm-pi-ai 的 provider 配置里为它设置了 `thinkingBudgets`。

两条都不满足时，不要指望 dsh-swarm 的强度规则能影响这个模型的思考量，强度系数也应设为常数。

### DSH 0.3.0-rc.1 内置目录快照，含旧型号，仅用于说明映射机制

下表只用来说明「同一个 effort 在不同型号上会变成什么参数」，**不代表推荐，也不代表这些型号当前可用或仍是新型号**。

| 型号（rc.1 目录中的条目） | 目录列出的 effort | 实际发送 |
|---|---|---|
| gemini-flash-latest | minimal / low / medium / high | `thinkingLevel` MINIMAL … HIGH（生效） |
| gemini-pro-latest | low / medium / high | `thinkingBudget: -1`，三档相同（**不生效**） |
| gemini-2.5-pro | off / minimal / low / medium / high | `thinkingBudget` 0 / 128 / 2048 / 8192 / 32768 |
| gemini-2.5-flash | off / minimal / low / medium / high | `thinkingBudget` 0 / 128 / 2048 / 8192 / 24576 |
| gemini-2.5-flash-lite | off / minimal / low / medium / high | `thinkingBudget` 0 / 512 / 2048 / 8192 / 24576 |

## 3. 落到配置上

本文刻意不给可复制的配置块。要配 Gemini 档案时：

1. 用 `list_subagent_models` 查到真实的 provider id、model id 和 efforts；
2. 按第 1 节把它们分到 strong / standard / cheap；
3. 按第 2 节的「坑」确认强度会生效；
4. 字段写法参考 `examples/mixed.patch.yml`（多家混用的示例）和 REPORT.md 第 3、11 节。
