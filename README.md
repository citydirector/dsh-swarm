# dsh-swarm

**English** · [简体中文](README.zh-CN.md)

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE) ![DSH](https://img.shields.io/badge/DSH-0.3.x%20to%200.4.0--rc.1-blue) ![status](https://img.shields.io/badge/status-alpha-orange)

Automatic subagent delegation for DeepSeek Harness. The root agent decides on its own when to split work and which kind of model each part needs. It asks for a **task type, a difficulty and a reason**, never a model name; the plugin picks the route from your model profiles, cost tiers and concurrency limits.

dsh-swarm registers at Host level, so it reaches the agents of every preset (official, [Skadi](https://github.com/citydirector/dsh-skadi-presets) or your own) without editing them.

> Alpha (`0.1.0-alpha.1`). Requires DSH `>=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-alpha.0 <=0.4.0-rc.1`.

## Features

- **Delegation policy.** Root agents get a prompt section on when to do the work themselves and when to split and delegate; subagents get their own section. Every agent also sees its depth, the depth limit and whether it may delegate further.
- **`swarm_delegate`.** Takes `task_type`, `difficulty` and `reason` (optionally `reasoning_effort`, `profile`, `name`, and `isolation` when it is enabled). The plugin chooses a profile and starts the child through the native subagent service, so it shows in the subagent tree.
- **Vendor-neutral tiers.** `cheap`, `standard` and `strong` (think Flash-Lite, Flash and Pro), with 6 / 4 / 2 concurrent children by default. A full tier queues first and downgrades after two minutes; the result says which tier was actually used.
- **Cost-aware effort.** Effective cost = profile cost × effort factor, and it drives routing and tier accounting. Defaults come from task type × difficulty; strong + high effort needs a written reason; high-effort children have their own concurrency cap and a depth ceiling.
- **Cache-aware pricing and measured usage.** Prices may include `cacheRead` / `cacheWrite` and peak/off-peak periods. The cache hit ratio comes from your settings or from measured child usage, and every child's tokens and spend are shown per session.
- **Capability scores from public leaderboards (opt-in).** Epoch AI, Terminal-Bench, ARC Prize, lechmazur and OpenCompass fill the 0–5 strengths you did not write. Hand-written values always win. A version guard keeps scores of different dated releases apart.
- **Native `subagent` guard.** Out-of-profile routes, unexplained strong picks and children that silently inherit a strong parent model are reminded (`warn`, default), blocked (`guard`), ignored (`allow`), or all native calls go through `swarm_delegate` (`takeover`).
- **Optional worktree isolation.** Children work in their own git worktrees; `swarm_merge` merges them serially and returns a conflict list.
- **Escalation relay.** A child that is denied an elevated operation records it with `swarm_escalate`; the list is merged level by level and reaches the root agent as one reminder. No permission is relaxed.
- **Session panel and commands.** A `swarm` tab in each conversation (web and desktop) shows children, tier occupancy, queues, usage and recent dispatches. `/swarm-status` prints the same data; `/swarm-scores` lists profiles, prices and score sources.
- **Settings page.** All switches and limits in Settings → Delegation (swarm) and on the plugin row, in Chinese and English. Saving writes only the fields you changed. A warning box on top of the model profiles section appears when a profile's route is not in the Host subagent model allowlist (a config problem, with the suggested fix) or the model catalog cannot resolve it (retried 5 times at 5, 15, 30, 60 and 120 s; efforts and context length stay unknown meanwhile). The profile cards can add and delete profiles: with `followHost` off, a route of the allowlist that has no profile can be added with an editable id; with it on, deleting a written profile whose route is listed brings back the generated one. Offline cards come last, and one button deletes them all (a confirmation lists the ids; deleting also removes the profile's version-watch entry). If the Host allowlist setting is on but unusable (error or empty list), the box says so first, and swarm_delegate refuses to dispatch because the Host would reject every subagent that names a model.

## Install

In DSH, open **Plugins → Add plugin**, enter the repository and enable the row:

```text
git+https://github.com/citydirector/dsh-swarm.git
```

Append `#<commit>` to pin a version. With the CLI, pass the same target to `dsh plugin --profile <profile> add`. The bundle inserts one Host-level row, `dsh-swarm`, and no presets: keep using the preset you already have.

Start a new session after installing; the root agent's tool list should include `swarm_delegate`.

## Model profiles

A profile describes one route: tier, price, speed, context window and 0–5 strengths. Write them in the `dsh-swarm` row's config in your profile patch. Take provider ids, model ids and supported efforts from the output of `list_subagent_models`.

```yaml
- id: dsh-swarm
  config:
    language: en                      # language of injected prompt text (default zh)
    profiles:
      - id: fast
        route: { provider: <provider>, model: <cheap-model> }
        tier: cheap
        strengths: { coding: 3, toolUse: 3 }
      - id: main
        route: { provider: <provider>, model: <standard-model> }
        tier: standard
        price: { input: 3, output: 15, cacheRead: 0.3 }   # USD per million tokens
      - id: deep
        route: { provider: <provider>, model: <strong-model> }
        tier: strong
    routing:
      design: { preferred: [deep] }
```

Profiles follow the Host subagent model allowlist by default (`followHost: true`). Every allowlist route without a profile of yours gets a neutral generated one, and a profile you wrote overrides the generated one for the same route (provider and model both equal; of several profiles for one route, the first counts; `enabled: false` keeps the route out). Adding or removing a model in the allowlist adds or removes its profile, with no restart. A profile of yours whose route is not in the allowlist is shown as **offline**: it is not used for dispatch and your config is untouched. With `followHost: false`, only the profiles you wrote are used, and the allowlist generates neutral ones only when you wrote none. With the allowlist off or invalid there is nothing to follow, and the profiles load from the config. [`examples/mixed.patch.yml`](examples/mixed.patch.yml) shows a multi-vendor layout with placeholder names, including off-peak prices and per-model efforts. [`docs/tiers-gemini.md`](docs/tiers-gemini.md) explains the three tiers through the Gemini lineup.

Built-in task types: `search`, `mechanical-edit`, `summarize` (cheap); `code-edit`, `test`, `web-research`, `long-read`, `vision`, `chinese-writing`, `review` (standard); `refactor`, `debug-hard`, `design`, `math` (strong). `routing` overrides preferred and fallback profiles per task type.

## Tools and commands

| Name | Kind | Purpose |
| --- | --- | --- |
| `swarm_delegate` | tool | Delegate a self-contained task by type, difficulty and reason. |
| `swarm_escalate` | tool | For subagents: record denied operations that need a higher permission. On unless `escalation.relay: false`. |
| `swarm_merge` | tool | Merge worktree branches serially. Only with `isolation.enabled`. |
| `/swarm-status [json]` | command | Subagent tree, tier occupancy, queue, guard reminders and recent dispatches. |
| `/swarm-scores [refresh]` | command | Profiles with tier sources, current prices and the next price switch. `refresh` reloads prices, leaderboards and version data. |

## Configuration

Most fields are also on the settings page. Defaults:

| Key | Default | Meaning |
| --- | --- | --- |
| `rootPolicy` / `depthContext` | `true` | Inject the delegation policy into root agents and depth facts into every agent. |
| `tiers.<tier>.maxConcurrent` | `6` / `4` / `2` | Concurrent children per tier. |
| `selection.onTierFull` | `queue-then-downgrade` | Also `downgrade`, `queue`, `reject`. |
| `queue.downgradeAfterMs` / `queue.maxWaitMs` | 2 min / 30 min | Wait before downgrading; wait before cancelling. |
| `effort.highConcurrency` | `3` | High-effort children running at once in one tree (`0` = unlimited). |
| `effort.ceilingByDepth` | `{ 2: medium }` | Highest effort from that depth down. |
| `nativeSubagent` | `warn` | `warn`, `guard`, `allow` or `takeover`. |
| `isolation.enabled` | `false` | Git worktree per child under `.dsh-swarm/worktrees/`. |
| `panel.enabled` | `true` | The `swarm` conversation tab. |
| `naming.suffix` | `true` | Child names like `search-sonnet-55-med` (work name, model, effort). |
| `result.structured` | `false` | Ask children for a structured report when the provider supports `outputSchema`. |
| `result.reportFile` | `true` | Give each child a report file path under `.dsh-swarm/reports/` (see below). |
| `escalation.relay` | `true` | Register `swarm_escalate` and relay requests upward. |
| `usage.cacheHitRatio` | unset | Global cache hit ratio. Unset means measured (`usage.minCalls` 20, `usage.windowCalls` 50). |
| `prices.litellm.enabled` | `false` | Fill missing prices, including off-peak windows, from the LiteLLM price table. |
| `prices.identity.enabled` | `true` | Identify models renamed by a gateway through models.dev. Online only while online prices, or a board together with the version watch, are on. |
| `leaderboards.<source>.enabled` | `false` | Pull capability scores from that source (see below). |
| `leaderboards.versions.enabled` | `false` | Check which dated release each watched API name serves now. |
| `language` | `zh` | Language of prompt text and log messages: `zh` or `en`. |

The full schema with descriptions is in [`src/config.ts`](src/config.ts).

**Report files.** With `result.reportFile` on, each child's prompt ends with a path under `<its working directory>/.dsh-swarm/reports/` (inside the worktree for `isolation=worktree` children). Only the directory is created; the child writes the file when it has a lot to report and ends its final answer with a section index (line range, topic, one-line summary). When the child settles, the lead gets a separate notice with the path, the actual line count and the line numbers of the file's Markdown headings (read from the file, so they hold even when the child's index has none), so it reads only the lines it needs. A report inside a worktree is deleted with the worktree by `swarm_merge` cleanup. With the switch off, no path is given. A structured report may carry the same path and index in an optional `report` field.

**Runtime context.** Besides depth and occupancy, an agent that can still delegate sees one line about itself: its profile, and its effective cost at its own effort (relative cost when the effort is unknown). It is computed like the `effective_cost` in a dispatch result, so the two are comparable.

## Online data sources

All sources are off by default; enabling one allows network access. Results are cached under `$DSH_HOME/.dsh-swarm/cache/` (written atomically, refreshed after `maxAgeDays`, 7 by default). A failed fetch keeps the old cache and logs a warning.

| Source | Fills | Data license |
| --- | --- | --- |
| [Epoch AI Benchmarking Hub](https://epoch.ai/benchmarks) | `coding`, `agentic`, `math`, `reasoning`, `vision`, `knowledge` | CC BY 4.0 |
| [Terminal-Bench](https://github.com/harbor-framework/terminal-bench) 4.1 submissions | `agentic` | Apache-2.0 (repository) |
| [ARC Prize leaderboard](https://arcprize.org/leaderboard), ARC-AGI-3 Standard | `reasoning` | not stated |
| [lechmazur/writing](https://github.com/lechmazur/writing), Creative Writing | `writing` | not stated |
| OpenCompass official leaderboard, overall score | `chinese` | not stated |
| [LiteLLM price table](https://github.com/BerriAI/litellm) | prices, cache prices, off-peak windows | MIT |
| [models.dev](https://models.dev) | identity of renamed models, maker list prices | MIT |
| models.dev, OpenRouter, Hugging Face (optional) | current release behind an API name | — |

The files of LiteLLM and lechmazur are kept on GitHub and are read from the jsDelivr mirror when GitHub is unreachable; for Terminal-Bench the board on the tbench.ai home page is read instead.

**Renamed models.** Gateways often rename models (`group/opus-5.5`, `reseller/deepseek-v4.1-flash-1214`). When a name does not match the price table, dsh-swarm identifies it by the canonical model ids of models.dev and takes the maker's price: from LiteLLM first (with off-peak windows), else from models.dev (without them). A reseller price never stands in, and an unknown name is not priced.

When several boards write the same key, they apply in the order Epoch, Terminal-Bench, ARC Prize, lechmazur, OpenCompass; the later one wins. Map profile ids to board names with `leaderboards.<source>.aliases`. A board row with a different date version (`-1017`, `-20261214`) never counts for a profile on another version; `pinned` keeps a profile on its matched version.

Vendors sometimes move an API name to a new release without renaming it. With `leaderboards.versions.watch`, dsh-swarm asks models.dev which release a profile's API name serves (verified), falling back to the newest release on OpenRouter or Hugging Face (inferred), and applies board scores only when the versions match. A profile without a watch entry that models.dev identifies as a dated release is matched to that release too:

```yaml
leaderboards:
  versions:
    enabled: true
    watch:
      main:                                    # profile id
        modelsDev: <provider-id>/<model-id>    # the API name the route calls
        family: <model-family>                 # board name without the date suffix
```

## Files

| Path | Contents |
| --- | --- |
| `.dsh-swarm/dispatch.jsonl` | Dispatch ledger, relative to the root agent's working directory. The folder carries its own `.gitignore`. |
| `.dsh-swarm/worktrees/` | Worker worktrees when isolation is on; added to `.git/info/exclude`. |
| `$DSH_HOME/.dsh-swarm/usage.json` | Measured usage per profile. |
| `$DSH_HOME/.dsh-swarm/plugin.log.jsonl` | The plugin's own log, rolled over at 256 KiB; shown on the settings page. |
| `$DSH_HOME/.dsh-swarm/cache/*.json` | Price, leaderboard and version caches. |

`$DSH_HOME` is the DSH data directory (`~/.dsh` when unset). Each path is configurable; an empty string keeps the data in memory.

## With dsh-skadi

Add `swarm_delegate` to skadi-council's `delegateTools` and raise its `maxConcurrent` so dsh-swarm manages concurrency. See [`examples/skadi-council.patch.yml`](examples/skadi-council.patch.yml); merge it into your existing `skadi` row config.

## Development

```sh
npm install
npm run typecheck
npm run build      # lib/ via tsc, client/index.js via esbuild
npm test           # vitest
npm run mutate     # mutation check of routing and cost rules
```

`lib/` and `client/` are committed because DSH loads the package as is. The client bundle uses the Host's React and declares `@deepseek-ai/dsh-client-ui-settings` and `@deepseek-ai/dsh-client-ui-primitives` in `dsh.client.inject`. Tests run with `DSH_HOME` and the temp directory inside one scratch folder that is removed afterwards.

## Related projects

[dsh-skadi](https://github.com/citydirector/dsh-skadi) · [dsh-skadi-presets](https://github.com/citydirector/dsh-skadi-presets) · [dsh-pwsh-plugin](https://github.com/citydirector/dsh-pwsh-plugin)

## License

[Apache License 2.0](LICENSE); see also [NOTICE](NOTICE). Releases up to and including commit `3fd6a13` were published under the MIT License and remain available under it. Capability data from Epoch AI is used under CC BY 4.0: Epoch AI, ‘Capabilities & benchmarking’, https://epoch.ai/benchmarks. Third-party data in `tests/fixtures/` stays under its sources' terms.
