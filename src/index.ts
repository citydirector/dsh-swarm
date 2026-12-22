/**
 * dsh-swarm — Host-level plugin.
 *
 * Install with `dsh plugin --profile <p> add <path>`; the bundle patch inserts
 * one Host row (`dsh-swarm`). Because every piece is registered at Host level,
 * it works with any preset, Skadi included, without editing that preset, so
 * the plugin ships no presets of its own.
 * @module dsh-swarm
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Config, HostConfig, plainConfig } from './config.ts'
import { Swarm, SECTION_ORDER, DEPTH_ORDER_FALLBACK, depthOf } from './swarm.ts'
import type { DelegateArgs } from './swarm.ts'
import { EFFORT_LEVELS, offeredEfforts } from './effort.ts'
import { PROJECTION_KEY, formatStatus, statusProjection } from './status.ts'
import type { Appender } from './panel.ts'
import type { SessionLike, SessionLog } from './usage.ts'
import type { Profile } from './types.ts'
import { formatScores } from './scores-text.ts'
import { tr as trFor } from './i18n.ts'
import { ESCALATE_TOOL, NOTICE_MAX_ITEMS } from './escalation.ts'
import { SETTINGS_ROUTE, SETTINGS_SAVE_ROUTE } from './profile-fields.ts'
import { SETTINGS_WAIT_MS, saveProfileOps, settingsData } from './settings-data.ts'
import { DEFAULT_LOG_FILE, DEFAULT_LOG_MAX_BYTES, PluginLog } from './plugin-log.ts'
import type { ConfigEditorLike } from './settings-data.ts'

// The loader reads `Config`: the variant whose settings-page fields are volatile, so the Host's Settings
// service serves the `dsh-swarm` namespace. Code and tests use the plain schema from config.ts.
export { HostConfig as Config }
export { Swarm } from './swarm.ts'
export * from './types.ts'
export { select, rankCandidates, scoreFor, shiftTier } from './select.ts'
export * from './effort.ts'
export { normalizeProfiles, autofillFromCatalog, withCacheHit, userWrittenCost } from './profiles.ts'
export type { CatalogFailure } from './profiles.ts'
export { ADAPTERS, calibrate, matchProfiles, loadSnapshot } from './leaderboard/calibrate.ts'
export type { ServedVersion, VersionDates } from './leaderboard/calibrate.ts'
export { loadVersions, resolveServed } from './versions.ts'
export type { Release, VersionSourceId, WatchSpec } from './versions.ts'
export { applyClock, applyOnlinePrices, liteLlmAdapter, nextChange, priceAt, rowsFromLiteLlm, scheduleFromInput, windowActive } from './pricing.ts'
export type { PriceSchedule, PricePeriod, PriceWindow, PriceNow } from './pricing.ts'
export type { LeaderboardAdapter, BoardSnapshot, BoardRow } from './leaderboard/types.ts'
export { PROJECTION_KEY, STATUS_RECORD, applyStatusEvent, formatStatus, isSwarmStatus, statusProjection } from './status.ts'
export type { SwarmStatus, RunRow, RunState, TierRow, LedgerRow, WarningRow } from './status.ts'
export { StatusPublisher } from './panel.ts'
export { UsageBook, UsageStore, HitWindow, chooseHitRatio, foldUsage, hitRatio, priceRoutes, spend, streamUsage, validUsage } from './usage.ts'
export type { HitChoice, HitSource, UsageTotals, SessionLike, SessionLog } from './usage.ts'
export { RESULT_SCHEMA, structuredPromptSuffix } from './structured.ts'
export { ESCALATE_TOOL, EscalationBook, escalationKey, escalationListNotice, escalationMergedNotice, normalizeRequests } from './escalation.ts'
export type { EscalationItem } from './escalation.ts'
export type { UsageRow, UsageStatus } from './status.ts'
export { SETTINGS_ROUTE, SETTINGS_SAVE_ROUTE, applyProfileOps, fieldSource, hitSource } from './profile-fields.ts'
export { formatScores } from './scores-text.ts'
export type { FieldOrigin, FieldState, FileRow, ProfileOp, ProfileRow, ProfileSettingsData, RouteNotice, SourceId } from './profile-fields.ts'
export { fileRows, profileRows, saveProfileOps, settingsData } from './settings-data.ts'
export { PluginLog, logView, parseLog, readLog } from './plugin-log.ts'

export const name = 'dsh-swarm'
export const inject = ['tools', 'systemPrompt', 'subagents']

type ToolCtx = Parameters<ToolDefinition['execute']>[1]

/** The swarm_delegate tool (default name; configurable via toolName); its schema lists the task types and the profiles in force as enums. */
export function delegateDefinition(swarm: Swarm): ToolDefinition {
  const cfg = swarm.config
  const tr = trFor(cfg.language)
  // Built on every read of `parameters` (the Host projects the schema per request): the profile enum and the
  // per-profile effort lists follow the profiles in force (generated from the Host allowlist, filled from the
  // catalog), not the config as written.
  const parameters = () => {
    const profileIds = swarm.profiles.map(p => p.id)
    const configured = offeredEfforts(swarm.profiles)
    const effortEnum = [...EFFORT_LEVELS, ...configured.filter(id => !(EFFORT_LEVELS as readonly string[]).includes(id))]
    const perProfile = swarm.profiles.map(p => `${p.id}: ${p.pinnedEffort ? `${tr('固定', 'pinned')} ${p.pinnedEffort}` : p.efforts?.length ? p.efforts.join('/') : p.efforts ? tr('不支持', 'unsupported') : tr('见系统提示', 'see system prompt')}`).join(tr('；', '; '))
    return {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'prompt', 'task_type', 'reason'],
      properties: {
        description: { type: 'string', description: tr('3–5 个词的任务标题，用于界面显示。', 'Task title of 3–5 words, shown in the UI.') },
        prompt: { type: 'string', description: tr('完整、自包含的任务：目标、相关路径、约束、完成标准、回报格式。子代理看不到这个对话。', 'The complete, self-contained task: goal, relevant paths, constraints, done criteria, report format. The subagent cannot see this conversation.') },
        task_type: { type: 'string', enum: swarm.taskTypes.map(t => t.id), description: tr('任务类型，决定首选模型和默认档位。', 'Task type; decides the preferred model and the default tier.') },
        difficulty: { type: 'string', enum: ['low', 'medium', 'high'], description: tr('难度。默认 medium；high 升一档，low 降一档。', 'Difficulty. Default medium; high moves one tier up, low one tier down.') },
        reason: { type: 'string', description: tr('为什么派出去、为什么是这个难度。用 strong 档或指定 profile 时必须写清为什么便宜档不行；strong 档用 high 及以上强度时还要写清为什么需要深思考。', 'Why you delegate and why this difficulty. When using the strong tier or pinning a profile, state why a cheaper tier will not do; for strong at high effort or above, also state why deep reasoning is needed.') },
        reasoning_effort: {
          type: 'string',
          enum: effortEnum,
          description: tr('可选：子代理的思考强度。不填按任务类型 × 难度给默认值（见系统提示）。选中的档案不支持时就近映射，结果里写明实际强度；超过深度上限会压到上限。', 'Optional: the subagent\'s reasoning effort. If omitted, the default for task type × difficulty applies (see the system prompt). If the chosen profile does not support it, the nearest level is used and the result states the effort actually used; values above the depth ceiling are capped.')
            + (perProfile ? tr(`各档案支持：${perProfile}。`, ` Supported per profile: ${perProfile}.`) : ''),
        },
        ...profileIds.length > 0 ? { profile: { type: 'string', enum: profileIds, description: tr('可选：指定模型档案 id。只在 reason 里说清原因时使用。', 'Optional: pin a model profile id. Use only when the reason explains why.') } } : {},
        name: { type: 'string', description: tr('可选：子代理名字，小写字母、数字、连字符，以字母开头，最多 32 字符。', 'Optional: subagent name; lowercase letters, digits and hyphens, starting with a letter, at most 32 characters.') },
        ...cfg.isolation.enabled ? { isolation: { type: 'string', enum: ['none', 'worktree'], description: tr('改代码的任务用 worktree：在独立 git worktree 里工作，之后用 swarm_merge 合并。', 'Use worktree for tasks that change code: the subagent works in a separate git worktree, merged later with swarm_merge.') } } : {},
      },
    }
  }
  return {
    name: cfg.toolName,
    host: 'independent',
    description: tr('派一个子代理（独立上下文）去做一项自包含的任务，立即返回它的名字；完成后运行时自动把结果通知你。', 'Delegate a self-contained task to a subagent with its own context. Returns its name at once; the runtime notifies you with the result when it finishes. ')
      + tr('不写模型名：填 task_type、difficulty、reason，由 dsh-swarm 按模型档案、档位上限和供应商可用性选具体模型。', 'Do not name a model: pass task_type, difficulty and reason, and dsh-swarm picks one from the model profiles, tier limits and provider availability. ')
      + tr('档位类比 Gemini：strong≈Pro，standard≈Flash，cheap≈Flash-Lite。档位满了会降档或排队，结果里写明实际档位。', 'Tiers map to Gemini: strong≈Pro, standard≈Flash, cheap≈Flash-Lite. When a tier is full the task is downgraded or queued, and the result states the tier actually used.'),
    // A getter: the Host reads `parameters` each time it projects the tool schema, so the enum is never older than the profiles.
    get parameters() { return parameters() },
    output: {
      schema: { type: 'object' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: renderDelegate(value, cfg.language) }],
    },
    isConcurrencySafe: () => true,
    async execute(args: unknown, exec: ToolCtx) {
      if (!exec.agent) throw new Error(tr(`${cfg.toolName} 需要调用方 Agent`, `${cfg.toolName} requires a calling agent`))
      return swarm.delegate(args as DelegateArgs, exec.agent, exec.signal)
    },
  } as unknown as ToolDefinition
}

export function renderDelegate(value: unknown, language: 'zh' | 'en' = 'zh'): string {
  const v = value as { kind: string; name?: string; tier?: string; profile?: string; requested_tier?: string; notes?: string[]; ticket?: string; position?: number; worktree?: string; branch?: string; effort?: string; requested_effort?: string; effort_source?: string; effective_cost?: number; accounting_tier?: string }
  const notes = v.notes?.length ? `\n${v.notes.join('\n')}` : ''
  if (language === 'en') return renderDelegateEn(v, notes)
  if (v.kind === 'queued') return `已排队 ${v.ticket}（第 ${v.position} 位，目标档 ${v.requested_tier}）。${notes}`
  const eff = v.effort || v.requested_effort
    ? `，思考强度 ${v.effort ?? '模型默认'}（${v.effort_source === 'explicit' ? '指定' : '默认'} ${v.requested_effort ?? '-'}）${v.effective_cost !== undefined ? `，有效成本 ${v.effective_cost}` : ''}${v.accounting_tier && v.accounting_tier !== v.tier ? `，按有效成本占 ${v.accounting_tier} 档名额` : ''}`
    : ''
  return `已启动子代理 ${v.name}：档位 ${v.tier}（申请 ${v.requested_tier}），档案 ${v.profile}${eff}${v.worktree ? `，worktree ${v.worktree}（${v.branch}）` : ''}。${notes}`
}

type DelegateView = { kind: string; name?: string; tier?: string; profile?: string; requested_tier?: string; ticket?: string; position?: number; worktree?: string; branch?: string; effort?: string; requested_effort?: string; effort_source?: string; effective_cost?: number; accounting_tier?: string }

function renderDelegateEn(v: DelegateView, notes: string): string {
  if (v.kind === 'queued') return `Queued ${v.ticket} (position ${v.position}, requested tier ${v.requested_tier}).${notes}`
  const eff = v.effort || v.requested_effort
    ? `, reasoning effort ${v.effort ?? 'model default'} (${v.effort_source === 'explicit' ? 'explicit' : 'default'} ${v.requested_effort ?? '-'})${v.effective_cost !== undefined ? `, effective cost ${v.effective_cost}` : ''}${v.accounting_tier && v.accounting_tier !== v.tier ? `, counted against the ${v.accounting_tier} tier by effective cost` : ''}`
    : ''
  return `Started subagent ${v.name}: tier ${v.tier} (requested ${v.requested_tier}), profile ${v.profile}${eff}${v.worktree ? `, worktree ${v.worktree} (${v.branch})` : ''}.${notes}`
}

export function mergeDefinition(swarm: Swarm): ToolDefinition {
  const tr = trFor(swarm.config.language)
  return {
    name: 'swarm_merge',
    host: 'independent',
    description: tr('把本会话 isolation=worktree 派出的子代理分支按派发顺序串行合并进主工作区（--no-ff）。冲突的分支会中止合并并返回冲突文件清单，其余分支照常合并。子代理都完成并验收后再调用。', 'Merge the branches of subagents dispatched with isolation=worktree into the main workspace (--no-ff), serially in dispatch order. A conflicting branch aborts its merge and returns the conflicting files; the other branches merge as usual. Call it once all subagents have finished and their work is accepted.'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        names: { type: 'array', items: { type: 'string' }, description: tr('可选：只合并这些子代理名或分支名；省略表示全部。', 'Optional: merge only these subagent or branch names; omit to merge all.') },
        cleanup: { type: 'boolean', description: tr('合并成功后删除 worktree 和分支，默认 true。', 'Delete the worktree and branch after a successful merge. Default true.') },
      },
    },
    output: {
      schema: { type: 'object' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
    },
    async execute(args: unknown, exec: ToolCtx) {
      if (!exec.agent) throw new Error(tr('swarm_merge 需要调用方 Agent', 'swarm_merge requires a calling agent'))
      const a = (args ?? {}) as { names?: string[]; cleanup?: boolean }
      return swarm.merge(exec.agent, a.names, a.cleanup ?? true)
    },
  } as unknown as ToolDefinition
}

export function escalateDefinition(swarm: Swarm): ToolDefinition {
  const tr = trFor(swarm.config.language)
  const item = {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'why'],
    properties: {
      action: { type: 'string', description: tr('确切的命令或路径。', 'The exact command or path.') },
      why: { type: 'string', description: tr('为什么需要。', 'Why it is needed.') },
      changes: { type: 'string', description: tr('会改动什么。', 'What it will change.') },
      access: { type: 'string', description: tr('需要的权限，如工作区外写入、danger-full-access、联网。', 'The access needed, e.g. writes outside the workspace, danger-full-access, network.') },
    },
  }
  return {
    name: ESCALATE_TOOL,
    host: 'independent',
    description: tr('子代理专用：登记被拒绝、需要上级用更高权限执行的操作。一次调用交齐全部需求，相关的合并成一条。', 'Subagents only: register operations that were denied and need a higher permission level from the parent. Submit all needs in one call and merge related ones into one entry. ')
      + tr('dsh-swarm 在你结束时把清单交给上级（中间层会逐层并上去），所以报告里不必重抄。主代理不用这个工具。', 'dsh-swarm hands the list to your parent when you finish (middle layers pass it up), so do not repeat it in your report. The lead agent does not use this tool.'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['requests'],
      properties: {
        requests: { type: 'array', minItems: 1, maxItems: NOTICE_MAX_ITEMS, items: item, description: tr('提权申请清单。', 'List of escalation requests.') },
      },
    },
    output: {
      schema: { type: 'object' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: (value as { note: string }).note }],
    },
    isConcurrencySafe: () => true,
    async execute(args: unknown, exec: ToolCtx) {
      if (!exec.agent) throw new Error(tr(`${ESCALATE_TOOL} 需要调用方 Agent`, `${ESCALATE_TOOL} requires a calling agent`))
      return swarm.escalate(exec.agent, (args as { requests?: unknown } | undefined)?.requests)
    },
  } as unknown as ToolDefinition
}

export function apply(ctx: Context, input: Config, options: { appender?: Appender; sessionOf?: (childId: string) => SessionLike | undefined; readLog?: (childId: string) => Promise<SessionLog | undefined> } = {}): Swarm | undefined {
  const config = plainConfig(input)
  // One log for the whole plugin: the Host logger plus the file the settings page reads.
  const log = new PluginLog(() => ctx.logger, { file: config.log?.file ?? DEFAULT_LOG_FILE, maxBytes: config.log?.maxBytes ?? DEFAULT_LOG_MAX_BYTES, language: config.language })
  // A settings-page save changes only volatile fields: the loader then keeps this fiber running and announces
  // the change instead of remounting. Everything here was built from a plain copy, so reload to pick it up,
  // as an ordinary config edit would. Registered before the `enabled` check so the switch can turn it back on.
  // One reload for a burst of saves, and none once this plugin is unmounted.
  ctx.effect(() => {
    let reload: ReturnType<typeof setTimeout> | undefined
    const off = (ctx as unknown as { on(name: string, fn: () => void): () => void }).on('loader/volatile-update', () => {
      clearTimeout(reload)
      reload = setTimeout(() => {
        const fiber = (ctx as unknown as { fiber?: { restart?: () => Promise<unknown> } }).fiber
        fiber?.restart?.().catch((e: unknown) => log.warn(trFor(config.language)(`dsh-swarm: 设置保存后重新加载失败：${String(e)}`, `dsh-swarm: reloading after a settings save failed: ${String(e)}`)))
      }, 0)
    })
    return () => { clearTimeout(reload); off() }
  }, 'dsh-swarm.reload-on-settings')
  if (!config.enabled) return undefined
  const swarm = new Swarm(ctx, config, undefined, { ...options, log })
  swarm.start()
  ctx.effect(() => () => swarm.dispose(), 'dsh-swarm timers')

  ctx.systemPrompt.section({
    name: 'dsh-swarm:policy',
    order: SECTION_ORDER,
    interpolate: false,
    text: context => swarm.policyText(context.agent),
  })
  let depthOrder = DEPTH_ORDER_FALLBACK
  try { depthOrder = ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 1 } catch { /* older host */ }
  ctx.systemPrompt.context({
    name: 'dsh-swarm:depth',
    order: depthOrder,
    interpolate: false,
    required: true,
    text: context => swarm.depthText(context.agent),
  })

  // The schema depends on config only (task types, configured profile ids), so it registers synchronously;
  // execution awaits the asynchronous profile load.
  // Registered once, synchronously (re-registering would leave a gap where `swarm_delegate` is missing, and
  // duplicate names in one scope are rejected). The schema lists user-configured efforts; efforts filled
  // from the DSH catalog appear in the root policy's profile lines, which are rebuilt on every assembly.
  ctx.effect(() => ctx.tools.register(delegateDefinition(swarm)), 'dsh-swarm swarm_delegate')
  if (config.isolation.enabled) ctx.effect(() => ctx.tools.register(mergeDefinition(swarm)), 'dsh-swarm merge')
  if (config.escalation?.relay !== false) ctx.effect(() => ctx.tools.register(escalateDefinition(swarm)), 'dsh-swarm escalate')

  // Native subagent calls: `guard` and `takeover` deny; `warn` (default) lets the call run and attaches the
  // reminder to the next model request through tools/post-execute `additionalContexts`. A call that would pass
  // an unchecked model on to the child is denied in every mode but `allow` (see inheritedOffAllowlist).
  const reminders = new WeakMap<object, string>()
  const remindersById = new Map<string, string>()
  ctx.on('tools/pre-execute', async (exec, next) => {
    const offAllowlist = swarm.inheritedOffAllowlist(exec.name, exec.arguments, exec.agent)
    const reason = offAllowlist ?? swarm.guardNative(exec.name, exec.arguments, exec.agent)
    if (reason !== undefined) {
      const deny = offAllowlist !== undefined || config.nativeSubagent === 'guard' || config.nativeSubagent === 'takeover'
      swarm.ledger.add({ at: new Date(swarm.now()).toISOString(), root: exec.agent ? swarm.rootId(exec.agent) : '-', parent: exec.agent?.id ?? '-', depth: exec.agent ? depthOf(exec.agent) + 1 : 1, taskType: '(native)', difficulty: '-', requestedTier: '-', reason: '', outcome: deny ? 'native-denied' : 'native-warned', notes: [reason] }, swarm.ledgerCwd(exec.agent))
      if (deny) return { kind: 'deny', reason }
      reminders.set(exec, reason)
      remindersById.set(String(exec.callId), reason)
    }
    return next()
  })
  ctx.on('tools/post-execute', async (exec, _result, next) => {
    const reason = reminders.get(exec) ?? remindersById.get(String(exec.callId))
    remindersById.delete(String(exec.callId))
    const downstream = await next()
    if (reason === undefined) return downstream
    const notice = {
      id: randomUUID(), role: 'user' as const,
      content: [{ type: 'text' as const, text: trFor(config.language)(`[dsh-swarm 提醒] 这次原生 subagent 调用已放行（nativeSubagent=warn，只提醒不拦截）。${reason.replace(/^dsh-swarm：/, '')}`, `[dsh-swarm reminder] This native subagent call was allowed (nativeSubagent=warn: remind only, do not block). ${reason.replace(/^dsh-swarm: ?/, '')}`) }],
      source: { kind: 'dsh-swarm', form: 'notice', summary: trFor(config.language)('dsh-swarm 提醒', 'dsh-swarm reminder') },
    }
    return { ...downstream, additionalContexts: [...downstream.additionalContexts ?? [], notice as never] }
  })
  ctx.on('subagent/start', info => swarm.onChildStart(info))
  ctx.on('subagent/end', info => swarm.onChildEnd(info))

  // Session panel: the `swarmStatus` projection folds the plugin records the publisher appends to root Sessions.
  if (swarm.publisher) {
    const register = async (child: Context) => {
      try {
        await (child as unknown as { sessionProjections: { register(def: unknown): PromiseLike<unknown> } }).sessionProjections.register(statusProjection())
      } catch (error) {
        log.warn(trFor(config.language)(`dsh-swarm: ${PROJECTION_KEY} 投影注册失败，swarm 标签页将保持为空：${String((error as Error)?.message ?? error)}`, `dsh-swarm: ${PROJECTION_KEY} projection registration failed; the swarm tab stays empty: ${String((error as Error)?.message ?? error)}`), child.logger)
      }
      // Resolve to undefined: Cordis treats a plugin body's resolved value as an effect.
    }
    ctx.inject(['sessionProjections'], register)
  }
  // Root agent gone: release its panel rows and its session-level usage (hit windows, cursors). Registered
  // with the panel off too, so session-level usage never outlives its root.
  ;(ctx as unknown as { on(name: string, cb: (p: { agent?: { id: string } }) => void): void })
    .on('agent/disposed', ({ agent }) => { if (agent) swarm.forgetRoot(agent.id) })

  // Settings page: profile cards and file list read their data here, and a profile save is one call of the
  // Host config editor. Both routes sit on the Host's authenticated /api channel, which only owner peers
  // reach. Without a connection service (or with the plugin switched off) the page keeps its switches and
  // reports the profile data as unavailable.
  ctx.inject(['connection'], (child: Context) => {
    const fetchRoutes = (child as unknown as { connection?: { fetch?: { register?(route: unknown): unknown } } }).connection?.fetch
    if (!fetchRoutes || typeof fetchRoutes.register !== 'function') return
    const host = ctx as unknown as { get(name: string): unknown; fiber?: { entry?: unknown } }
    const editor = (): ConfigEditorLike | undefined => host.get('configEditor') as ConfigEditorLike | undefined
    const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
    child.effect(() => {
      const disposers = [
        fetchRoutes.register!({
          path: SETTINGS_ROUTE, methods: ['GET'], requestBody: 'buffered',
          fetch: async () => {
            // A read during startup waits briefly for the profile load, so sources are those of the loaded profiles.
            await swarm.waitReady(SETTINGS_WAIT_MS)
            // The Host does not reload the plugin when its allowlist changes; the page poll is one of the places that notice.
            await swarm.reloadIfAllowlistChanged(SETTINGS_WAIT_MS)
            return reply(settingsData(swarm, { patch: editor()?.documentPath, measured: id => swarm.usage.store.get(id) }))
          },
        }),
        fetchRoutes.register!({
          path: SETTINGS_SAVE_ROUTE, methods: ['POST'], requestBody: 'buffered',
          fetch: async (request: Request) => {
            let body: unknown
            try { body = await request.json() } catch { return reply({ ok: false, error: '请求体不是 JSON。', code: 'bad-json' }, 400) }
            return reply(await saveProfileOps(editor(), host.fiber?.entry, (body as { ops?: unknown } | null)?.ops))
          },
        }),
      ]
      return () => { for (const off of disposers) void Promise.resolve(typeof off === 'function' ? (off as () => unknown)() : undefined).catch(() => {}) }
    }, 'dsh-swarm settings routes')
  })

  ctx.inject(['commands'], (child: Context) => {
    const commands = (child as unknown as { commands: { register(def: unknown): () => void } }).commands
    child.effect(() => commands.register({
      name: 'swarm-scores',
      description: trFor(config.language)('dsh-swarm：查看模型档案（档位来源、当前价格与下次峰谷切换）；refresh 拉取价格表、能力榜单和上游版本并重新校准', 'dsh-swarm: show the model profiles (tier sources, current prices and the next peak/off-peak switch); refresh fetches price tables, capability leaderboards and upstream versions, then recalibrates'),
      input: { hint: '[refresh]' },
      handler: async (invocation: { rawInput?: string; agent?: Agent }) => {
        const refresh = isRefreshArg(invocation.rawInput)
        const warnings = refresh ? await swarm.refresh() : await swarm.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })
        const folded = invocation.agent ? swarm.profilesFor(swarm.rootId(invocation.agent)) : undefined
        return { kind: 'success', text: formatScores({ profiles: swarm.profiles, folded, origins: swarm.boardOrigins, warnings, attention: swarm.attention, language: swarm.config.language }) }
      },
    }), 'dsh-swarm swarm-scores')
    child.effect(() => commands.register({
      name: 'swarm-status',
      description: trFor(config.language)('dsh-swarm：本会话子代理树的状态（子代理、档位占用与排队、原生守卫提醒、最近分派台账）；json 输出原始数据', 'dsh-swarm: state of this session\'s subagent tree (subagents, tier occupancy and queue, native guard reminders, recent dispatch ledger); json prints the raw data'),
      input: { hint: '[json]' },
      handler: (invocation: { rawInput?: string; agent?: Agent }) => statusCommand(swarm, invocation),
    }), 'dsh-swarm swarm-status')
  })
  return swarm
}

/** `/swarm-scores refresh`: `refresh` as a word of its own, so `norefresh` or `refreshing` do not start a network fetch. */
export function isRefreshArg(rawInput: string | undefined): boolean {
  return /(^|\s)refresh(\s|$)/i.test(rawInput ?? '')
}

/** `/swarm-status [json]`: the panel's snapshot as text, for CLI/TUI or when the tab is unavailable. */
export function statusCommand(swarm: Swarm, invocation: { rawInput?: string; agent?: Agent }): { kind: 'success' | 'error'; text: string } {
  const language = swarm.config.language
  const agent = invocation.agent
  if (!agent) return { kind: 'error', text: trFor(language)('dsh-swarm：这个命令需要在会话里执行。', 'dsh-swarm: this command must run inside a session.') }
  const root = swarm.rootId(agent)
  const status = swarm.status(root)
  const arg = (invocation.rawInput ?? '').trim()
  if (arg === 'json') return { kind: 'success', text: JSON.stringify(status, null, 1) }
  if (arg && arg !== 'text') return { kind: 'error', text: trFor(language)('用法：/swarm-status [json]', 'Usage: /swarm-status [json]') }
  const lines = [formatStatus(status, { language })]
  if (root !== agent.id) lines.push('', language === 'zh' ? `（当前是子代理会话，显示的是整棵树，树根 ${root}。）` : `(This is a subagent session; showing the whole tree rooted at ${root}.)`)
  const p = swarm.publisher
  if (!p) lines.push('', language === 'zh' ? '会话面板已关闭（panel.enabled=false）。' : 'Session panel is off (panel.enabled=false).')
  else if (p.state.error) lines.push('', language === 'zh' ? `会话面板最近一次更新失败：${p.state.error}` : `Last panel update failed: ${p.state.error}`)
  return { kind: 'success', text: lines.join('\n') }
}
