#!/usr/bin/env node
/**
 * Mutation check for the routing and cost rules: each entry breaks one rule in the source,
 * runs the spec that is supposed to guard it, and expects that spec to fail.
 * A mutant that survives (spec still passes) means the rule is not really tested.
 *
 * Usage: node scripts/mutate.mjs [--only id,id] [--list]
 * The source file is restored after every mutant, also on error or Ctrl+C.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs')

/** @type {{ id: string, file: string, find: string, replace: string, spec: string | string[], rule: string }[]} */
export const MUTANTS = [
  { id: 'strong-reason', file: 'src/select.ts', find: "requested === 'strong' && reason.length < ctx.policy.minStrongReasonChars", replace: "requested === 'strong' && reason.length < 0", spec: 'tests/select.spec.ts', rule: 'strong needs a long enough reason, otherwise standard' },
  { id: 'tree-full-queues', file: 'src/select.ts', find: 'if (ctx.treeFree <= 0) {', replace: 'if (ctx.treeFree < 0) {', spec: 'tests/select.spec.ts', rule: 'a full subagent tree queues instead of starting' },
  { id: 'whitelist', file: 'src/select.ts', find: 'if (ctx.allowed && !ctx.allowed(c.profile.route))', replace: 'if (ctx.allowed && false)', spec: 'tests/select.spec.ts', rule: 'profiles outside the host whitelist are skipped' },
  { id: 'cooldown', file: 'src/select.ts', find: 'if (!ctx.healthy(c.profile))', replace: 'if (false)', spec: 'tests/select.spec.ts', rule: 'profiles in cooldown are skipped' },
  { id: 'tier-full', file: 'src/select.ts', find: 'const tierFull = ctx.tierLoad(capTier) >= ctx.tiers[capTier].maxConcurrent', replace: 'const tierFull = ctx.tierLoad(capTier) > ctx.tiers[capTier].maxConcurrent', spec: 'tests/select.spec.ts', rule: 'a tier at its concurrency limit counts as full' },
  { id: 'no-auto-strong', file: 'src/select.ts', find: "TIERS.slice(i + 1).filter(t => t !== 'strong')", replace: 'TIERS.slice(i + 1).filter(t => true)', spec: 'tests/select.spec.ts', rule: 'routing never escalates into strong on its own' },
  { id: 'cheaper-first', file: 'src/select.ts', find: 'b.s - a.s || costOf(a.p) - costOf(b.p)', replace: 'b.s - a.s || costOf(b.p) - costOf(a.p)', spec: 'tests/select.spec.ts', rule: 'equal scores prefer the cheaper effective cost' },
  { id: 'hold-in-tier', file: 'src/select.ts', find: "if (fullMode === 'hold' && capacityBlocked && c.tier !== requested) continue", replace: "if (false) continue", spec: 'tests/select.spec.ts', rule: 'queue-then-downgrade holds the requested tier until allowed to downgrade' },
  // Cache pricing and measured usage.
  { id: 'cache-missing-price', file: 'src/price-tier.ts', find: 'if (h === 0 || price.cacheRead === undefined) return price.input', replace: 'if (h === 0) return price.input; if (price.cacheRead === undefined) return (1 - h) * price.input', spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a missing cache-read price never makes a model look cheaper' },
  { id: 'hit-clamp', file: 'src/price-tier.ts', find: 'return Math.min(1, Math.max(0, hit))', replace: 'return hit', spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'hit ratios are clamped to [0, 1]' },
  { id: 'hand-profile-first', file: 'src/usage.ts', find: "if (typeof input.profile === 'number') return", replace: "if (false) return", spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a hand-written profile hit ratio wins' },
  { id: 'hand-global-first', file: 'src/usage.ts', find: "if (typeof input.global === 'number') return", replace: "if (false) return", spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a hand-written global hit ratio beats measurements' },
  { id: 'session-min-calls', file: 'src/usage.ts', find: 'if (s && s.calls >= min && s.ratio !== undefined)', replace: 'if (s && s.calls >= 0 && s.ratio !== undefined)', spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a session window below minCalls is not used' },
  { id: 'window-evicts', file: 'src/usage.ts', find: 'while (this.items.length > this.cap) {', replace: 'while (false) {', spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'the rolling window keeps only the last N calls' },
  { id: 'negative-count', file: 'src/usage.ts', find: "typeof v === 'number' && Number.isInteger(v) && v >= 0", replace: "typeof v === 'number' && Number.isInteger(v)", spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a usage record with a negative count is dropped' },
  { id: 'fold-serial', file: 'src/usage.ts', find: 'const run = c.chain.then(() => this.foldOnce(c), () => this.foldOnce(c))', replace: 'const run = this.foldOnce(c)', spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'concurrent refreshes never count an event twice' },
  { id: 'track-takes-over', file: 'src/usage.ts', find: 'r.children.set(id, { id, name: info.name, ...info.profileId', replace: 'if (!prev) r.children.set(id, { id, name: info.name, ...info.profileId', spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a child tracked by swarm replaces the placeholder from an early start event' },
  { id: 'hand-cost-kept', file: 'src/profiles.ts', find: 'if (ratio === 0 || !p.price || p.price.cacheRead === undefined || userWrittenCost(p)) return p', replace: 'if (ratio === 0 || !p.price || p.price.cacheRead === undefined) return p', spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a hand-written cost is never folded with a hit ratio' },
  { id: 'structured-off', file: 'src/swarm.ts', find: 'if (this.config.result?.structured === true) {', replace: 'if (true) {', spec: ['tests/cache-cost.spec.ts', 'tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'structured reports stay off unless enabled' },
  // Final fold after the child Agent left the registry (the Host settles after removal).
  { id: 'log-fallback', file: 'src/usage.ts', find: 'try { log = await this.options.readLog?.(id) }', replace: 'try { log = undefined }', spec: ['tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a child without a live session is read by id instead of counted as unknown' },
  { id: 'log-inherited', file: 'src/usage.ts', find: 'own = (seq: number) => seq >= inherited', replace: 'own = (seq: number) => seq >= 0', spec: ['tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a log read by id skips the fork-inherited prefix' },
  { id: 'log-cursor', file: 'src/usage.ts', find: 'events = log.events.filter(e => typeof e.seq !== \'number\' || e.seq >= from)', replace: 'events = log.events', spec: ['tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'a log read by id resumes at the cursor and never recounts' },
  { id: 'warn-once', file: 'src/usage.ts', find: '&& !c.warned) {', replace: ') {', spec: ['tests/usage.spec.ts', 'tests/usage-host.spec.ts'], rule: 'an unreadable child is reported once, not on every fold' },
  // Escalation relay.
  { id: 'esc-notice', file: 'src/swarm.ts', find: 'if (count > 0) this.notify(parent, escalationNotice(', replace: 'if (count < 0) this.notify(parent, escalationNotice(', spec: 'tests/escalation.spec.ts', rule: 'a report with escalation requests makes swarm tell the parent' },
  { id: 'esc-switch', file: 'src/swarm.ts', find: 'if (this.config.escalation?.relay !== false) this.relayEscalations(started, result)', replace: 'this.relayEscalations(started, result)', spec: 'tests/escalation.spec.ts', rule: 'escalation.relay=false turns the notice off' },
  { id: 'esc-stop-at-heading', file: 'src/escalation.ts', find: '    if (NEXT_HEADING_RE.test(line)) break', replace: '    if (false) break', spec: 'tests/escalation.spec.ts', rule: 'only items under the escalation heading are counted' },
  { id: 'esc-structured-first', file: 'src/escalation.ts', find: '  if (Array.isArray(list)) return list.length', replace: '  if (false) return list.length', spec: 'tests/escalation.spec.ts', rule: 'a structured escalations list wins over the text' },
  { id: 'esc-batch-rule', file: 'src/escalation.ts', find: '相关的操作合并成一条，别一步一申请。每条写 action', replace: '每条写 action', spec: 'tests/escalation.spec.ts', rule: 'children are told to batch escalation requests' },
  { id: 'esc-inline', file: 'src/escalation.ts', find: '  const inline = INLINE_RE.exec(text)', replace: '  const inline = null as RegExpExecArray | null', spec: 'tests/escalation.spec.ts', rule: 'the one-line form of a summarizing report is counted' },
  { id: 'esc-dedupe', file: 'src/escalation.ts', find: '      const same = list.find(x => escalationKey(x.action) === escalationKey(item.action))', replace: '      const same = undefined as EscalationItem | undefined', spec: 'tests/escalation.spec.ts', rule: 'a request registered twice is kept once, with both requesters' },
  { id: 'esc-invalid-dropped', file: 'src/escalation.ts', find: "if (!o || typeof o.action !== 'string' || typeof o.why !== 'string' || !o.action.trim() || !o.why.trim()) continue", replace: 'if (!o) continue', spec: 'tests/escalation.spec.ts', rule: 'a request without action or why is dropped' },
  { id: 'esc-lead-no-register', file: 'src/swarm.ts', find: '    if (depthOf(agent) === 0) {', replace: '    if (false) {', spec: 'tests/escalation.spec.ts', rule: 'the lead does not register requests' },
  { id: 'esc-merge-up', file: 'src/swarm.ts', find: '    if (!parentIsLead && this.started.has(parent.id)) {', replace: '    if (false) {', spec: 'tests/escalation.spec.ts', rule: 'a running intermediate parent gets the list merged into its own' },
  { id: 'esc-orphan-to-lead', file: 'src/swarm.ts', find: '    const lead = parentIsLead ? parent : this.rootAgent(started.root)', replace: '    const lead = parentIsLead ? parent : undefined', spec: 'tests/escalation.spec.ts', rule: 'the list of a child whose intermediate parent already settled goes to the lead' },
  { id: 'esc-structured-merged', file: 'src/swarm.ts', find: '    this.escalations.add(started.childId, normalizeRequests((result.structured as { escalations?: unknown } | undefined)?.escalations, started.name))', replace: '', spec: 'tests/escalation.spec.ts', rule: 'a structured escalations result is listed in full' },
  { id: 'esc-registered-listed', file: 'src/swarm.ts', find: '    const list = this.escalations.take(started.childId)', replace: '    const list: ReturnType<EscalationBook[\'take\']> = []', spec: 'tests/escalation.spec.ts', rule: 'requests registered with swarm_escalate reach the lead' },
  { id: 'esc-inline-none', file: 'src/escalation.ts', find: '  if (NONE_RE.test(body)) return 0', replace: '', spec: 'tests/escalation.spec.ts', rule: 'an escalation line that says none counts zero' },
  // Epoch adapter, source order and the date-version guard in matching.
  { id: 'epoch-best-effort', file: 'src/leaderboard/epoch.ts', find: 'if (prev === undefined || value > prev) best.set(model, value)', replace: 'best.set(model, value)', spec: 'tests/epoch.spec.ts', rule: 'several effort rows of one model keep the best score' },
  { id: 'epoch-empty-score', file: 'src/leaderboard/epoch.ts', find: "if (!version || cell === undefined || cell.trim() === '') continue", replace: 'if (!version || cell === undefined) continue', spec: 'tests/epoch.spec.ts', rule: 'an empty score cell is dropped, not read as 0' },
  { id: 'epoch-split-last', file: 'src/leaderboard/epoch.ts', find: "const i = v.lastIndexOf('_')", replace: "const i = v.indexOf('_')", spec: 'tests/epoch.spec.ts', rule: 'Model version splits at the last underscore' },
  { id: 'zip-crc', file: 'src/leaderboard/epoch.ts', find: 'if (crc32(data) !== crc)', replace: 'if (false)', spec: 'tests/epoch.spec.ts', rule: 'damaged ZIP entries are rejected by CRC' },
  { id: 'board-order', file: 'src/leaderboard/calibrate.ts', find: "export const LEADERBOARD_ORDER: readonly string[] = ['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass']", replace: "export const LEADERBOARD_ORDER: readonly string[] = ['terminalbench', 'epoch', 'arcprize', 'lechmazur', 'opencompass']", spec: 'tests/epoch.spec.ts', rule: 'Epoch calibrates first: a later board wins a shared key' },
  { id: 'version-ambiguous', file: 'src/leaderboard/calibrate.ts', find: 'return group && group.size >= 2 ? [...group.values()] : undefined', replace: 'return undefined', spec: 'tests/epoch.spec.ts', rule: 'an undated name does not match when the board has several date versions' },
  { id: 'version-segment-dated', file: 'src/leaderboard/calibrate.ts', find: 'if (guarded && outsideRun(t.tokens, needle).some(x => VERSION_TOKEN.test(x))) { dated.push(t.row.model); continue }', replace: '', spec: 'tests/epoch.spec.ts', rule: 'segment matching never takes a dated row for an undated name' },
  { id: 'version-newer', file: 'src/leaderboard/calibrate.ts', find: 'if (!pinned.has(profile.id)) {', replace: 'if (false) {', spec: 'tests/epoch.spec.ts', rule: 'a binding older than a listed date version is not applied unless pinned' },
  // Upstream version watch: which release an API name serves, and which board row that allows.
  { id: 'watch-floating-alias', file: 'src/versions.ts', find: "    if (item.id.startsWith('~')) continue", replace: '', spec: 'tests/versions.spec.ts', rule: 'a floating alias is not counted as a release' },
  { id: 'watch-newest-by-date', file: 'src/versions.ts', find: 'for (const r of list) if (!best || r.date > best.date) best = r', replace: 'for (const r of list) if (!best) best = r', spec: 'tests/versions.spec.ts', rule: 'the inferred current release is the one with the latest date' },
  { id: 'watch-no-failed-cache', file: 'src/versions.ts', find: '  if (resolved > 0) {', replace: '  if (true) {', spec: 'tests/versions.spec.ts', rule: 'a refresh that resolved nothing leaves the cache untouched' },
  { id: 'watch-missing-row', file: 'src/leaderboard/calibrate.ts', find: '    if (served && !aliased) {', replace: '    if (false) {', spec: 'tests/versions.spec.ts', rule: 'a watched profile takes the row of its served release or no row' },
  { id: 'watch-alias-conflict', file: 'src/leaderboard/calibrate.ts', find: 'if (served && !isServed(exact, served)) {', replace: 'if (false) {', spec: 'tests/versions.spec.ts', rule: 'an alias naming another release than the served one is not applied unless pinned' },
  { id: 'watch-date-order', file: 'src/leaderboard/calibrate.ts', find: 'if (a.date && b.date) return a.date < b.date ? -1 : a.date > b.date ? 1 : 0', replace: '', spec: 'tests/versions.spec.ts', rule: 'versions with known release dates are ordered by date, not by token' },
  // Session panel publisher lifecycle.
  { id: 'panel-dispose-race', file: 'src/panel.ts', find: '    // The plugin can be disposed while the appender loads; its context is gone by then.\n    if (this.disposed) return false\n', replace: '', spec: 'tests/panel.spec.ts', rule: 'a publisher disposed while the appender loads takes no snapshot' },
  { id: 'panel-snapshot-throw', file: 'src/panel.ts', find: '      snap = this.options.snapshot(root)\n    } catch (error) {', replace: '      snap = this.options.snapshot(root)\n    } catch (error) {\n      throw error', spec: 'tests/panel.spec.ts', rule: 'a throwing snapshot is contained with one warning' },
  // Settings page: profile cards and file list.
  { id: 'src-written-wins', file: 'src/profile-fields.ts', find: "  if (input.written) return 'user'", replace: "  if (false) return 'user'", spec: 'tests/profile-settings.spec.ts', rule: 'a key written in the config is shown as hand-written whatever its provenance' },
  { id: 'save-changed-only', file: 'client-src/profile-model.ts', find: '    if (state.written && same(parsed.value, state.value)) return []', replace: '    if (false) return []', spec: 'tests/profile-settings.spec.ts', rule: 'a written value typed again unchanged is not sent' },
  { id: 'adopt-writes', file: 'client-src/profile-model.ts', find: '    if (state.written && same(parsed.value, state.value)) return []', replace: '    if (same(parsed.value, state.value)) return []', spec: 'tests/profile-settings.spec.ts', rule: 'adopting an automatic value writes it although it equals the value in effect' },
  { id: 'path-expand', file: 'src/settings-data.ts', find: '  return resolve(Ledger.expand(configured))', replace: '  return resolve(configured)', spec: 'tests/profile-settings.spec.ts', rule: 'file rows show $DSH_HOME and ~ expanded' },
  { id: 'effective-never', file: 'src/settings-data.ts', find: '  if (folded === loaded || (folded.tier === loaded.tier && folded.cost === loaded.cost)) return undefined', replace: '  if (true) return undefined', spec: 'tests/profile-settings.spec.ts', rule: 'a card shows the tier and cost routing uses once the cache hit ratio changes them' },
  // Hand-written price: time-of-use switch.
  { id: 'tou-off-writes-periods', file: 'client-src/profile-model.ts', find: '    if (tou.on) {\n', replace: '    if (true) {\n', spec: 'tests/profile-settings.spec.ts', rule: 'with the time-of-use switch off, a new hand-written price carries no periods or label' },
  { id: 'tou-off-keeps-written', file: 'client-src/profile-model.ts', find: 'const periods = d.on ? buildPeriods(d) : []', replace: 'const periods = buildPeriods(d)', spec: 'tests/profile-settings.spec.ts', rule: 'switching off removes the periods and label already written in the config' },
  { id: 'tou-initial-source', file: 'client-src/profile-model.ts', find: 'return { on: periods.length > 0, label', replace: 'return { on: false, label', spec: 'tests/profile-settings.spec.ts', rule: 'the switch starts on when the price being made hand-written (or already written) has periods' },
  // A catalog price never replaces a hand-written one, time-of-use included.
  { id: 'online-overrides-written', file: 'src/pricing.ts', find: "const targets = profiles.filter(p => p.provenance.price !== 'user')", replace: 'const targets = profiles', spec: 'tests/profile-settings.spec.ts', rule: 'a catalog price does not overwrite a hand-written price or its periods' },
  // Terminal-Bench and ARC Prize score boards.
  { id: 'board-order-dedicated', file: 'src/leaderboard/calibrate.ts', find: "export const LEADERBOARD_ORDER: readonly string[] = ['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass']", replace: "export const LEADERBOARD_ORDER: readonly string[] = ['terminalbench', 'arcprize', 'lechmazur', 'opencompass', 'epoch']", spec: ['tests/terminal-bench.spec.ts', 'tests/arc-prize.spec.ts'], rule: 'Terminal-Bench and ARC Prize calibrate after Epoch and win agentic and reasoning' },
  { id: 'tb-best-score', file: 'src/leaderboard/terminal-bench.ts', find: 'if (prev === undefined || accuracy > prev.accuracy) best.set(model, { accuracy, file })', replace: 'best.set(model, { accuracy, file })', spec: 'tests/terminal-bench.spec.ts', rule: 'several submissions of one model keep the best accuracy' },
  { id: 'tb-board-field', file: 'src/leaderboard/terminal-bench.ts', find: 'if (parsed.leaderboard !== board) { otherBoards++; continue }', replace: '', spec: 'tests/terminal-bench.spec.ts', rule: 'a submission published on another board is not read as a 4.1 score' },
  { id: 'tb-harness-cheating', file: 'src/leaderboard/terminal-bench.ts', find: 'if (dropping.length > 0) {', replace: 'if (false) {', spec: 'tests/terminal-bench.spec.ts', rule: 'a submission with a harness_cheating trial is dropped' },
  { id: 'tb-empty-score', file: 'src/leaderboard/terminal-bench.ts', find: "if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) {", replace: 'if (false) {', spec: 'tests/terminal-bench.spec.ts', rule: 'a missing or malformed accuracy is dropped, not read as 0' },
  { id: 'arc-empty-score', file: 'src/leaderboard/arc-prize.ts', find: 'if (!m) return undefined', replace: 'if (!m) return 0', spec: 'tests/arc-prize.spec.ts', rule: 'a cell without a percentage is no score, never 0' },
  { id: 'arc-excluded-group', file: 'src/leaderboard/arc-prize.ts', find: 'if (isExcludedGroup(card.group)) {', replace: 'if (false) {', spec: 'tests/arc-prize.spec.ts', rule: 'competition entries and human baselines are kept out of the rows' },
  { id: 'arc-column', file: 'src/leaderboard/arc-prize.ts', find: "export const ARC_COLUMN = 'v3_Semi_Private'", replace: "export const ARC_COLUMN = 'adapter'", spec: 'tests/arc-prize.spec.ts', rule: 'the Standard column is read, not the Provider adapter one' },
  { id: 'board-off-no-fetch', file: 'src/swarm.ts', find: 'const load = cfg?.enabled ? loadSnapshot(', replace: 'const load = true ? loadSnapshot(', spec: ['tests/terminal-bench.spec.ts', 'tests/arc-prize.spec.ts', 'tests/lechmazur.spec.ts', 'tests/opencompass.spec.ts'], rule: 'a disabled score board makes no request' },
  // lechmazur writing board and OpenCompass chinese board.
  { id: 'lm-best-setting', file: 'src/leaderboard/lechmazur.ts', find: "if (prev === undefined || score > prev.score) best.set(key, { model: name, score })", replace: "best.set(key, { model: name, score })", spec: 'tests/lechmazur.spec.ts', rule: 'several reasoning settings of one model keep the highest score, not the last' },
  { id: 'lm-first-setting', file: 'src/leaderboard/lechmazur.ts', find: "if (prev === undefined || score > prev.score) best.set(key, { model: name, score })", replace: "if (prev === undefined) best.set(key, { model: name, score })", spec: 'tests/lechmazur.spec.ts', rule: 'the highest score wins even when a lower setting is listed first' },
  { id: 'lm-empty-score', file: 'src/leaderboard/lechmazur.ts', find: "if (!m) return undefined", replace: "if (!m) return 0", spec: 'tests/lechmazur.spec.ts', rule: 'a cell without a number is no score, never 0' },
  { id: 'lm-score-limit', file: 'src/leaderboard/lechmazur.ts', find: "Math.abs(value) <= LM_SCORE_LIMIT ? value : undefined", replace: "true ? value : undefined", spec: 'tests/lechmazur.spec.ts', rule: 'a value beyond the sanity bound is dropped, not mixed into the ranking' },
  { id: 'lm-setting-in-name', file: 'src/leaderboard/lechmazur.ts', find: "name = name.slice(0, paren.index) }", replace: "}", spec: 'tests/lechmazur.spec.ts', rule: 'the reasoning setting is not part of the model name' },
  { id: 'lm-mapping-key', file: 'src/leaderboard/lechmazur.ts', find: "[LM_CATEGORY]: { writing: 1 },", replace: "[LM_CATEGORY]: { chinese: 1 },", spec: 'tests/lechmazur.spec.ts', rule: 'the writing board feeds the writing strength' },
  { id: 'board-order-lechmazur', file: 'src/leaderboard/calibrate.ts', find: "export const LEADERBOARD_ORDER: readonly string[] = ['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass']", replace: "export const LEADERBOARD_ORDER: readonly string[] = ['lechmazur', 'epoch', 'terminalbench', 'arcprize', 'opencompass']", spec: 'tests/lechmazur.spec.ts', rule: 'lechmazur calibrates after Epoch and wins writing' },
  { id: 'oc-empty-score', file: 'src/leaderboard/opencompass.ts', find: "n <= 100 ? n : undefined", replace: "n <= 100 ? n : 0", spec: 'tests/opencompass.spec.ts', rule: 'a null, dash or non-numeric cell is no score, never 0' },
  { id: 'oc-score-range', file: 'src/leaderboard/opencompass.ts', find: "n >= 0 && n <= 100 ?", replace: "n >= 0 ?", spec: 'tests/opencompass.spec.ts', rule: 'a score above 100 is dropped' },
  { id: 'oc-merge-best', file: 'src/leaderboard/opencompass.ts', find: "Math.max(prev.scores[OC_OVERALL]!, value)", replace: "Math.min(prev.scores[OC_OVERALL]!, value)", spec: 'tests/opencompass.spec.ts', rule: 'two keys of one model keep the higher score' },
  { id: 'oc-setting-in-name', file: 'src/leaderboard/opencompass.ts', find: "stripEffort(entry.model).name : ''", replace: "entry.model : ''", spec: 'tests/opencompass.spec.ts', rule: 'the reasoning setting is not part of the model name' },
  { id: 'oc-mapping-key', file: 'src/leaderboard/opencompass.ts', find: "[OC_OVERALL]: { chinese: 1 },", replace: "[OC_OVERALL]: { writing: 1 },", spec: 'tests/opencompass.spec.ts', rule: 'the overall score feeds the chinese strength' },
  { id: 'oc-overall-field', file: 'src/leaderboard/opencompass.ts', find: "export const OC_FIELD = 'Average'", replace: "export const OC_FIELD = 'Knowledge'", spec: 'tests/opencompass.spec.ts', rule: 'the score read is OverallTable.Average' },
  { id: 'oc-gzip', file: 'src/leaderboard/opencompass.ts', find: "bytes[0] === 0x1f && bytes[1] === 0x8b", replace: "bytes[0] === 0x00 && bytes[1] === 0x8b", spec: 'tests/opencompass.spec.ts', rule: 'a gzip body that fetch did not decode is inflated' },
  { id: 'oc-unmapped', file: 'src/leaderboard/opencompass.ts', find: "if (!rows.some(r => wanted.some(c => r.scores[c] !== undefined))) throw new Error(", replace: "if (false) throw new Error(", spec: 'tests/opencompass.spec.ts', rule: 'a snapshot with none of the mapped categories is a failed refresh, not an empty calibration' },
  { id: 'board-order-opencompass', file: 'src/leaderboard/calibrate.ts', find: "export const LEADERBOARD_ORDER: readonly string[] = ['epoch', 'terminalbench', 'arcprize', 'lechmazur', 'opencompass']", replace: "export const LEADERBOARD_ORDER: readonly string[] = ['opencompass', 'epoch', 'terminalbench', 'arcprize', 'lechmazur']", spec: 'tests/opencompass.spec.ts', rule: 'OpenCompass calibrates after Epoch and wins chinese' },
  // Settings page entries of the per-dimension boards.
  { id: 'board-source-label', file: 'src/profile-fields.ts', find: "case 'leaderboard': return isBoardSource(input.origin) ? input.origin : 'leaderboard'", replace: "case 'leaderboard': return input.origin === 'epoch' ? 'epoch' : 'leaderboard'", spec: 'tests/profile-settings.spec.ts', rule: 'a strength from any score board names that board on the card' },
  { id: 'board-settings-rows', file: 'src/settings-fields.ts', find: '      ...BOARD_DOCS.flatMap(boardFields),', replace: '      ...BOARD_DOCS.slice(1).flatMap(boardFields),', spec: 'tests/settings.spec.ts', rule: 'every score board has its switch, refresh and match rows on the settings page' },
  // /swarm-scores refresh reaches every enabled source.
  { id: 'refresh-boards', file: 'src/swarm.ts', find: 'const want = options.refreshBoards?.[board.id] ?? options.refreshLeaderboard', replace: 'const want = options.refreshBoards?.[board.id]', spec: 'tests/refresh.spec.ts', rule: 'refresh fetches every enabled score board' },
  { id: 'refresh-prices', file: 'src/swarm.ts', find: 'const wantPrices = options.refreshPrices ?? options.refreshLeaderboard', replace: 'const wantPrices = options.refreshPrices', spec: 'tests/refresh.spec.ts', rule: 'refresh fetches the enabled price table' },
  { id: 'refresh-versions', file: 'src/swarm.ts', find: 'const wantVersions = options.refreshVersions ?? options.refreshLeaderboard', replace: 'const wantVersions = options.refreshVersions', spec: 'tests/refresh.spec.ts', rule: 'refresh queries the enabled version watch' },
  { id: 'refresh-all-flag', file: 'src/swarm.ts', find: 'return this.loadProfiles({ refreshLeaderboard: true })', replace: "return this.loadProfiles({ refreshLeaderboard: 'if-stale' })", spec: 'tests/refresh.spec.ts', rule: 'refresh ignores fresh caches' },
  // Settings page layout: legend, source facts, default fold state.
  { id: 'legend-missing-source', file: 'client-src/profiles.ts', find: '...g.ids.flatMap(id => [', replace: '...g.ids.slice(1).flatMap(id => [', spec: 'tests/profile-settings.spec.ts', rule: 'the legend explains every source tag, so none is left out of a cluster' },
  { id: 'source-fact-empty', file: 'src/board-settings.ts', find: "publisher: ['OpenCompass 司南（上海人工智能实验室）官方榜 V3.0，数据是它 CDN 上的 JSON 文件（约 87 KB）。', ", replace: "publisher: ['', ", spec: 'tests/settings.spec.ts', rule: 'every score source states who publishes it' },
  { id: 'folds-start-open', file: 'client-src/settings.ts', find: "h('details', { key: o.key, 'data-fold': o.level,", replace: "h('details', { key: o.key, open: true, 'data-fold': o.level,", spec: ['tests/settings.spec.ts', 'tests/profile-settings.spec.ts'], rule: 'every fold starts closed' },
  { id: 'naming-default-off', file: 'src/config.ts', find: 'suffix: z.boolean().default(true)', replace: 'suffix: z.boolean().default(false)', spec: 'tests/naming.spec.ts', rule: 'child names carry the model and effort suffix by default' },
  { id: 'naming-no-dedupe', file: 'src/naming.ts', find: '    if (!parts.taken?.has(name)) return name', replace: '    return name', spec: 'tests/naming.spec.ts', rule: 'a composed name already used under the parent is numbered' },
  { id: 'watch-rerenders-same', file: 'client-src/profile-model.ts', find: "          if (this.status === 'ready' && same(data, this.data)) return\n", replace: '', spec: 'tests/profile-settings.spec.ts', rule: 'a timed read with the same data does not redraw the page' },
  { id: 'watch-loud-failure', file: 'client-src/profile-model.ts', find: "            if (options.quiet && this.status === 'ready') return\n", replace: '', spec: 'tests/profile-settings.spec.ts', rule: 'a failed timed read keeps the data already shown' },
  { id: 'watch-when-hidden', file: 'client-src/profile-model.ts', find: 'if (this.disposed || this.reading || this.saving || !this.visible()) return Promise.resolve()', replace: 'if (this.disposed || this.reading || this.saving) return Promise.resolve()', spec: 'tests/profile-settings.spec.ts', rule: 'a hidden page reads nothing' },
  { id: 'watch-never-stops', file: 'client-src/profile-model.ts', find: 'if (--this.watchers === 0) { this.stopWatch?.(); this.stopWatch = undefined }', replace: '--this.watchers', spec: 'tests/profile-settings.spec.ts', rule: 'the timer stops with the last open page' },
  { id: 'fold1-uneven', file: 'client-src/settings.ts', find: "const fold1 = { borderTop: RULE.l1, margin: 0, padding: '.7em 0' }", replace: "const fold1 = { borderTop: RULE.l1, margin: '1.8em 0 0', padding: '.7em 0 .3em' }", spec: 'tests/settings.spec.ts', rule: 'a folded first-level title sits evenly between two rules' },
  { id: 'gutter-kept', file: 'client-src/settings.ts', find: 'return () => { host.style.scrollbarGutter = before }', replace: 'return () => {}', spec: 'tests/settings.spec.ts', rule: 'the scrolling ancestor gets its own scrollbar-gutter back' },
  { id: 'gutter-farthest', file: 'client-src/settings.ts', find: "    if (!/^(auto|scroll)$/.test(computed(p).overflowY)) continue\n", replace: "    if (!/^(auto|scroll)$/.test(computed(p).overflowY) || (p.parentElement && /^(auto|scroll)$/.test(computed(p.parentElement).overflowY))) continue\n", spec: 'tests/settings.spec.ts', rule: 'only the nearest scrolling ancestor is changed' },
  { id: 'settle-skips-inflight', file: 'src/panel.ts', find: '    await Promise.all([...this.inflight])\n', replace: '', spec: 'tests/panel-settle.spec.ts', rule: 'settle() waits for a publication a timer already started' },
  { id: 'ids-shared', file: 'client-src/settings.ts', find: 'const id = `${ns}dsh-swarm-setting-', replace: 'const id = `dsh-swarm-setting-', spec: 'tests/profile-settings.spec.ts', rule: 'two open copies of the page share no element id' },
  { id: 'jump-document-wide', file: 'client-src/settings.ts', find: "closest?.('[data-swarm-settings]')", replace: "closest?.('html')", spec: 'tests/profile-settings.spec.ts', rule: 'a jump link finds its target inside its own page' },
  { id: 'switches-pending-hidden', file: 'client-src/settings.ts', find: 'pending: shell.dirty ? t.unsaved : undefined,', replace: '', spec: 'tests/profile-settings.spec.ts', rule: 'unsaved switch edits mark the switches fold' },
  { id: 'profiles-pending-hidden', file: 'client-src/profiles.ts', find: 'pending: shell.dirty ? t.unsaved : undefined,', replace: '', spec: 'tests/profile-settings.spec.ts', rule: 'unsaved profile edits mark the profiles fold' },
  { id: 'profile-save-unstyled', file: 'client-src/profiles.ts', find: "type: 'button', className: SAVE_CLASS, disabled:", replace: "type: 'button', disabled:", spec: 'tests/profile-settings.spec.ts', rule: 'the profile save is drawn like the Host save' },
  // Startup: caches first, network after; the policy waits for the first load.
  { id: 'start-cache-first', file: 'src/swarm.ts', find: 'this.firstLoad = this.loadProfiles({ refreshLeaderboard: false, refreshPrices: false })', replace: "this.firstLoad = this.loadProfiles({ refreshLeaderboard: 'if-stale', refreshPrices: this.priceStartupRefresh() })", spec: 'tests/startup.spec.ts', rule: 'the first load reads caches only, so nothing waits on the network' },
  { id: 'policy-hold', file: 'src/swarm.ts', find: 'profiles: this.loaded ? this.profilesFor(this.rootId(agent)) : []', replace: 'profiles: this.profilesFor(this.rootId(agent))', spec: 'tests/startup.spec.ts', rule: 'the policy lists no profile before the first load' },
  // Plugin log: rollover, reading both files, the warnings-only filter, the 24 hour badge, one notice per failing disk.
  { id: 'log-no-rotate', file: 'src/plugin-log.ts', find: "if (size > 0 && size + Buffer.byteLength(line) > this.maxBytes) await rename(this.file, `${this.file}.1`)", replace: "if (false) await rename(this.file, `${this.file}.1`)", spec: 'tests/plugin-log.spec.ts', rule: 'a log file that would pass maxBytes is rolled over to <file>.1' },
  { id: 'log-read-old-file', file: 'src/plugin-log.ts', find: "const all = [...parseLog(readTail(`${file}.1`)), ...parseLog(readTail(file))]", replace: "const all = [...parseLog(readTail(file))]", spec: ['tests/plugin-log.spec.ts', 'tests/profile-settings.spec.ts'], rule: 'the last 200 entries are read from <file>.1 and <file> together' },
  { id: 'log-filter', file: 'client-src/profiles.ts', find: "const shown = filter === 'warn' ? log.entries.filter(e => e.level === 'warn') : log.entries", replace: "const shown = log.entries", spec: 'tests/profile-settings.spec.ts', rule: 'the warnings-only filter lists only warnings' },
  { id: 'log-badge-any-age', file: 'src/plugin-log.ts', find: "recentWarnings: new Set(all.filter(e => e.level === 'warn' && Date.parse(e.at) >= since).map(e => e.text)).size,", replace: "recentWarnings: new Set(all.filter(e => e.level === 'warn').map(e => e.text)).size,", spec: ['tests/plugin-log.spec.ts', 'tests/profile-settings.spec.ts'], rule: 'only warnings from the last 24 hours count for the badge' },
  { id: 'log-badge-occurrences', file: 'src/plugin-log.ts', find: "recentWarnings: new Set(all.filter(e => e.level === 'warn' && Date.parse(e.at) >= since).map(e => e.text)).size,", replace: "recentWarnings: all.filter(e => e.level === 'warn' && Date.parse(e.at) >= since).length,", spec: 'tests/plugin-log.spec.ts', rule: 'the badge counts distinct warnings, not repeats' },
  { id: 'log-warn-repeat', file: 'src/plugin-log.ts', find: "if (level === 'warn' && this.repeated(cut, at)) return", replace: '', spec: 'tests/plugin-log.spec.ts', rule: 'a warning already written in the last 24 hours is not written again' },
  { id: 'log-warn-forever', file: 'src/plugin-log.ts', find: 'if (last !== undefined && at - last < LOG_RECENT_MS) return true', replace: 'if (last !== undefined) return true', spec: 'tests/plugin-log.spec.ts', rule: 'a warning still present after 24 hours is written again' },
  { id: 'log-warn-no-seed', file: 'src/plugin-log.ts', find: 'for (const e of [...parseLog(readTail(`${this.file}.1`)), ...parseLog(readTail(this.file))]) {', replace: 'for (const e of [] as LogEntry[]) {', spec: 'tests/plugin-log.spec.ts', rule: 'after a restart the recent warnings are read from both files' },
  { id: 'log-fail-once', file: 'src/plugin-log.ts', find: "if (this.failed) return", replace: "if (false) return", spec: 'tests/plugin-log.spec.ts', rule: 'a failing disk is reported to the Host once' },
  // Missing-tier warning: judged after price sources, not before.
  { id: 'tier-warn-early', file: 'src/profiles.ts', find: "if (input.origin !== 'host-whitelist' && !opts.deferCoverage) warnings.push", replace: "if (input.origin !== 'host-whitelist') warnings.push", spec: ['tests/pricing.spec.ts', 'tests/select.spec.ts'], rule: 'a tier the price source fills is not reported missing' },
  { id: 'tier-warn-dropped', file: 'src/swarm.ts', find: "    warnings.push(...defaultTierWarnings(normalized.profiles, new Set(inputs.filter(i => i.origin === 'host-whitelist').map(i => i.id))))\n", replace: '', spec: 'tests/pricing.spec.ts', rule: 'a tier still missing after price sources is reported' },
  // /swarm-scores text.
  { id: 'scores-block-gap', file: 'src/scores-text.ts', find: "lines.push(...profileBlock(p, input.folded?.find(f => f.id === p.id), input.origins[p.id] ?? {}), '')", replace: 'lines.push(...profileBlock(p, input.folded?.find(f => f.id === p.id), input.origins[p.id] ?? {}))', spec: 'tests/scores-text.spec.ts', rule: 'profile blocks are separated by a blank line' },
  { id: 'scores-group-source', file: 'src/scores-text.ts', find: "const label = source.split('：')[0]!", replace: 'const label = k', spec: 'tests/scores-text.spec.ts', rule: 'strengths are grouped by source' },
  { id: 'scores-attention', file: 'src/scores-text.ts', find: 'const attention = notes.filter(w => ATTENTION.test(w))', replace: 'const attention = notes.filter(() => false)', spec: 'tests/scores-text.spec.ts', rule: 'notes that need a look are listed apart' },
  // A stale cache: fetch once, keep the old one on failure, warn in the Host log.
  { id: 'stale-threshold', file: 'src/leaderboard/calibrate.ts', find: 'if (age !== undefined && age > max) staleDays', replace: 'if (age !== undefined && age > max + 30) staleDays', spec: 'tests/stale-cache.spec.ts', rule: 'a cache older than maxAgeDays is fetched again' },
  { id: 'stale-empty-board', file: 'src/leaderboard/calibrate.ts', find: "if (snapshot.rows.length === 0) throw new Error('榜单为空')", replace: '', spec: 'tests/stale-cache.spec.ts', rule: 'an empty board does not replace the cache' },
  { id: 'stale-warn-board', file: 'src/swarm.ts', find: "if (res.staleDays !== undefined && res.refreshFailed) this.log.warn(`dsh-swarm: ${res.warnings.find(w => w.includes('自动重新拉取失败')) ?? `${board.label}", replace: "if (false) this.log.warn(`dsh-swarm: ${res.warnings.find(w => w.includes('自动重新拉取失败')) ?? `${board.label}", spec: 'tests/stale-cache.spec.ts', rule: 'a failed refetch of a stale board warns in the Host log' },
  { id: 'stale-warn-price', file: 'src/swarm.ts', find: "if (res.staleDays !== undefined && res.refreshFailed) this.log.warn(`dsh-swarm: ${res.warnings.find(w => w.includes('自动重新拉取失败')) ?? 'LiteLLM", replace: "if (false) this.log.warn(`dsh-swarm: ${res.warnings.find(w => w.includes('自动重新拉取失败')) ?? 'LiteLLM", spec: 'tests/stale-cache.spec.ts', rule: 'a failed refetch of a stale price table warns in the Host log' },
  // Report files: path at dispatch, notice at settlement, prompt text, the runtime-context self line.
  { id: 'report-switch', file: 'src/swarm.ts', find: 'if (this.config.result?.reportFile !== false) {', replace: 'if (true) {', spec: 'tests/report-file.spec.ts', rule: 'result.reportFile=false gives children no report path' },
  { id: 'report-suffix', file: 'src/swarm.ts', find: 'prompt += reportPromptSuffix(this.config.language, reportFile)', replace: '', spec: 'tests/report-file.spec.ts', rule: 'the child prompt ends with its report file path' },
  { id: 'report-gitignore', file: 'src/state.ts', find: 'if (!existsSync(ignore)) writeFileSync(ignore,', replace: 'if (false) writeFileSync(ignore,', spec: 'tests/report-file.spec.ts', rule: 'a .dsh-swarm directory ignores itself' },
  { id: 'report-notice', file: 'src/swarm.ts', find: 'if (report !== undefined) this.notify(', replace: 'if (false) this.notify(', spec: 'tests/report-file.spec.ts', rule: 'a written report file is announced to the parent' },
  { id: 'report-missing-silent', file: 'src/swarm.ts', find: 'if (report !== undefined) this.notify(', replace: 'if (true) this.notify(', spec: 'tests/report-file.spec.ts', rule: 'a report file the child never wrote is not announced' },
  { id: 'report-line-count', file: 'src/report-file.ts', find: 'bytes[bytes.length - 1] === 10 ? newlines : newlines + 1', replace: 'newlines + 1', spec: 'tests/report-file.spec.ts', rule: 'the announced line count is the real one' },
  { id: 'report-outline-fence', file: 'src/report-file.ts', find: '{ fenced = !fenced; return }', replace: '{ return }', spec: 'tests/report-file.spec.ts', rule: 'lines in fenced code are not headings' },
  { id: 'report-outline-sent', file: 'src/swarm.ts', find: 'started.worktree !== undefined, report.outline)', replace: 'started.worktree !== undefined)', spec: 'tests/report-file.spec.ts', rule: 'the settlement notice carries the heading line numbers' },
  { id: 'report-outline-cap', file: 'src/report-file.ts', find: 'outline.slice(0, OUTLINE_MAX)', replace: 'outline.slice(0)', spec: 'tests/report-file.spec.ts', rule: 'a long outline is capped and the rest counted' },
  { id: 'report-root-text', file: 'src/prompt.ts', find: "...input.reportFile ? ['子代理要交代的内容多时", replace: "...true ? ['子代理要交代的内容多时", spec: 'tests/report-file.spec.ts', rule: 'the lead hears about report files only when they are on' },
  { id: 'report-child-text', file: 'src/prompt.ts', find: 'and end with only the conclusion and a section index', replace: 'and end with only the conclusion', spec: 'tests/report-file.spec.ts', rule: 'children are told to end with a section index' },
  { id: 'self-line', file: 'src/swarm.ts', find: '...profile ? { self:', replace: '...false ? { self:', spec: 'tests/report-file.spec.ts', rule: 'an agent that can delegate sees its own profile and effective cost' },
]

function runSpec(spec) {
  const specs = Array.isArray(spec) ? spec : [spec]
  const r = spawnSync(process.execPath, [vitest, 'run', ...specs], { cwd: root, encoding: 'utf8', timeout: 240000 })
  return r.status
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--list')) { for (const m of MUTANTS) console.log(`${m.id}\t${[m.spec].flat().join(' ')}\t${m.rule}`); return 0 }
  const onlyArg = args[args.indexOf('--only') + 1]
  const only = args.includes('--only') && onlyArg ? new Set(onlyArg.split(',')) : undefined
  const picked = MUTANTS.filter(m => !only || only.has(m.id))
  if (only) for (const id of only) if (!MUTANTS.some(m => m.id === id)) { console.error(`unknown mutant: ${id}`); return 2 }
  let current
  const restore = () => { if (current) { writeFileSync(current.path, current.text); current = undefined } }
  process.on('SIGINT', () => { restore(); process.exit(130) })
  const results = []
  for (const m of picked) {
    const path = join(root, m.file)
    const text = readFileSync(path, 'utf8')
    const hits = text.split(m.find).length - 1
    if (hits !== 1) { results.push({ m, verdict: `not applicable (${hits} matches)` }); continue }
    current = { path, text }
    try {
      writeFileSync(path, text.replace(m.find, m.replace))
      const status = runSpec(m.spec)
      results.push({ m, verdict: status === 0 ? 'SURVIVED' : 'killed' })
    } finally { restore() }
  }
  for (const { m, verdict } of results) console.log(`${verdict.padEnd(10)} ${m.id.padEnd(18)} ${m.rule}`)
  const bad = results.filter(r => r.verdict !== 'killed')
  console.log(`${results.length - bad.length}/${results.length} mutants killed`)
  return bad.length ? 1 : 0
}

process.exitCode = main()
