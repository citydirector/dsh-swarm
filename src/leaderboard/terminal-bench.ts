/**
 * Terminal-Bench adapter: accuracy per model from the leaderboard submissions kept in the benchmark's repository.
 *
 * Data source (verified 2026-12-15 by fetching it):
 *   https://api.github.com/repos/harbor-framework/terminal-bench/contents/leaderboard/submissions
 *     JSON array, one entry per file; `name` and `type` ("file") are read. Unauthenticated calls to this API
 *     are limited to 60 per hour and address; a refresh makes one.
 *   https://raw.githubusercontent.com/harbor-framework/terminal-bench/main/leaderboard/submissions/<name>
 *     one submission = one (agent, agent version, model, reasoning effort):
 *     leaderboard                    board the row is published on; "4-1-0" = Terminal-Bench 4.1. Files that predate
 *                                    the field (Terminal-Bench 4.0) have none. The file name does not always carry it.
 *     source_filter.model_name       API id with provider prefixes ("openrouter/deepseek/deepseek-v4-pro-0813"); may be null
 *     metadata.model_display.label   display name ("DeepSeek V4.1 Flash 1017")
 *     metrics.accuracy               0–100, share of trials with reward 1. Disqualified trials are already counted
 *                                    as reward 0 by the board.
 *     metrics.n_trials               number of trials behind the accuracy
 *     disqualified_trials[]          { trial_id, reason, judge_trial }; reason is "reward_hacking" or "harness_cheating"
 *   Field meaning: leaderboard/SUBMIT.md, leaderboard/SETUP.md and leaderboard/leaderboard.yaml in the repository.
 *   https://www.tbench.ai (verified 2026-12-21), only when GitHub cannot be read: the home page embeds the published
 *     table of the current board. Scores equal those of the submissions, but the names are display names and
 *     disqualified trials are not listed, so the repository stays the first choice.
 * License: the repository is Apache-2.0; no separate license is stated for the leaderboard data.
 *
 * Scores stay on the board's own 0–100 scale here. Like every other source they become 0–5 strengths in
 * calibrate.ts: percentile rank among the rows of this snapshot, times 5, one decimal.
 */
import type { AdapterContext, BoardRow, BoardSnapshot, LeaderboardAdapter } from './types.ts'
import { mappingOption, requireMappedRows } from './epoch.ts'
import { fetchErrorText, textFetcher } from '../fetch-text.ts'

export const TB_LIST_URL = 'https://api.github.com/repos/harbor-framework/terminal-bench/contents/leaderboard/submissions'
export const TB_RAW_BASE = 'https://raw.githubusercontent.com/harbor-framework/terminal-bench/main/leaderboard/submissions/'
export const TB_HOMEPAGE = 'https://www.tbench.ai'
export const TB_LICENSE = 'Apache-2.0 (repository harbor-framework/terminal-bench); no separate license stated for the leaderboard data'

/** Value of a submission's `leaderboard` field for the board read here. */
export const TB_BOARD = '4-1-0'
/** Score category of the rows, and the key of the mapping. */
export const TB_CATEGORY = 'Terminal-Bench 4.1'

/** Board category → our strength keys. The mapping is ours, not the board's. */
export const TB_MAPPING: Record<string, Record<string, number>> = {
  [TB_CATEGORY]: { agentic: 1 },
}

/**
 * Disqualification reasons that drop the whole submission. A `reward_hacking` trial is one trial the board
 * already scores as 0, so the accuracy stays usable. `harness_cheating` is a finding about the agent harness
 * that produced every trial of the submission, so its other trials are not taken as a measurement either.
 */
export const TB_DROP_REASONS: readonly string[] = ['harness_cheating']

/** Submission files fetched at the same time. */
const TB_CONCURRENCY = 8

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Submission file names from the GitHub contents listing, sorted. Only plain `*.json` file names are kept, so
 * a name can be appended to TB_RAW_BASE without leaving that directory. Anything but a non-empty listing throws.
 */
export function listSubmissionFiles(text: string): string[] {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('Terminal-Bench submission listing is not JSON') }
  if (!Array.isArray(parsed)) {
    const message = isRecord(parsed) && typeof parsed.message === 'string' ? `: ${parsed.message}` : ''
    throw new Error(`Terminal-Bench submission listing is not an array${message}`)
  }
  const names = parsed
    .filter((e): e is Record<string, unknown> => isRecord(e) && e.type === 'file' && typeof e.name === 'string')
    .map(e => e.name as string)
    .filter(name => /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(name))
  if (names.length === 0) throw new Error('Terminal-Bench submission listing has no .json files')
  return [...new Set(names)].sort()
}

/**
 * Model name of a submission, in the form the date-version guard reads: the API id without its provider
 * prefixes (`openrouter/deepseek/deepseek-v4-pro-0813` → `deepseek-v4-pro-0813`), else the display name in
 * lower case with hyphens (`DeepSeek V4.1 Flash 1017` → `deepseek-v4.1-flash-1017`). A date-version suffix is
 * part of the name, so dated releases of one model are different rows.
 */
export function submissionModel(submission: Record<string, unknown>): string | undefined {
  const filter = submission.source_filter
  const id = isRecord(filter) ? filter.model_name : undefined
  if (typeof id === 'string') {
    const last = id.trim().split('/').filter(Boolean).at(-1)
    if (last) return last
  }
  const metadata = submission.metadata
  const display = isRecord(metadata) ? metadata.model_display : undefined
  const label = isRecord(display) ? display.label : undefined
  return typeof label === 'string' && label.trim() ? label.trim().toLowerCase().replace(/\s+/g, '-') : undefined
}

export interface TerminalBenchRows {
  rows: BoardRow[]
  /** Submissions of this board that were not used, with the reason. */
  skipped: string[]
  /** Submissions published on another board (not an error, not listed in `skipped`). */
  otherBoards: number
}

/**
 * One board row per model: the best accuracy over the model's submissions on `board` (different agents and
 * reasoning efforts). A submission is left out, with the reason in `skipped`, when it is not a JSON object,
 * has no numeric accuracy within 0–100 (a missing score is never read as 0), reports no trials, has a trial
 * disqualified for a reason in TB_DROP_REASONS, or names no model. Throws when no submission is usable.
 */
export function rowsFromSubmissions(files: ReadonlyMap<string, string>, board: string = TB_BOARD): TerminalBenchRows {
  const skipped: string[] = []
  // Keyed by lower-case name: submissions of one model that differ only in case are one row.
  const best = new Map<string, { model: string; accuracy: number; file: string }>()
  let otherBoards = 0
  for (const [file, text] of files) {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { skipped.push(`${file}: not valid JSON`); continue }
    if (!isRecord(parsed)) { skipped.push(`${file}: not a JSON object`); continue }
    if (parsed.leaderboard !== board) { otherBoards++; continue }
    const metrics = isRecord(parsed.metrics) ? parsed.metrics : {}
    const accuracy = metrics.accuracy
    if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) { skipped.push(`${file}: no numeric metrics.accuracy within 0–100`); continue }
    const trials = metrics.n_trials
    if (typeof trials === 'number' && trials <= 0) { skipped.push(`${file}: metrics.n_trials is ${trials}`); continue }
    const disqualified = Array.isArray(parsed.disqualified_trials) ? parsed.disqualified_trials : []
    const dropping = disqualified.filter(d => isRecord(d) && typeof d.reason === 'string' && TB_DROP_REASONS.includes(d.reason))
    if (dropping.length > 0) {
      const reasons = [...new Set(dropping.map(d => (d as Record<string, unknown>).reason as string))].join(', ')
      skipped.push(`${file}: ${dropping.length} trial(s) disqualified for ${reasons}; the submission is not used`)
      continue
    }
    const model = submissionModel(parsed)
    if (!model) { skipped.push(`${file}: no source_filter.model_name or metadata.model_display.label`); continue }
    const key = model.toLowerCase()
    const prev = best.get(key)
    if (prev === undefined || accuracy > prev.accuracy) best.set(key, { model, accuracy, file })
  }
  if (best.size === 0) {
    throw new Error(`no usable Terminal-Bench ${board} submission among ${files.size} file(s)${skipped.length ? `: ${skipped.slice(0, 3).join('; ')}` : ''}`)
  }
  const rows = [...best.values()].map((b): BoardRow => ({ model: b.model, scores: { [TB_CATEGORY]: b.accuracy }, source: b.file }))
  return { rows, skipped, otherBoards }
}

/** The JSON object that starts at `from`; undefined when it is cut off or malformed. */
function objectAt(text: string, from: number): unknown {
  let depth = 0
  let quoted = false
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; continue }
    if (c === '"') quoted = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) { try { return JSON.parse(text.slice(from, i + 1)) } catch { return undefined } }
  }
  return undefined
}

/**
 * Board rows embedded in the tbench.ai home page (the string chunks of its `__next_f.push` calls): the best accuracy
 * per model. Names are display names in lower case with hyphens; the site drops the brand of Anthropic models, which
 * is put back. Throws when the page shows another board or has no row.
 */
export function rowsFromSite(html: string): BoardRow[] {
  let text = ''
  for (const m of html.matchAll(/self\.__next_f\.push\((\[1,[\s\S]*?\])\)<\/script>/g)) {
    try { text += (JSON.parse(m[1]!) as [number, string])[1] } catch { /* another kind of chunk */ }
  }
  if (!html.includes(TB_CATEGORY)) throw new Error(`tbench.ai does not show ${TB_CATEGORY}`)
  const best = new Map<string, BoardRow>()
  for (const m of text.matchAll(/\{"id":"[^"]*","leaderboard_id":/g)) {
    const row = objectAt(text, m.index)
    if (!isRecord(row) || !isRecord(row.metadata) || !isRecord(row.metrics)) continue
    const { accuracy, n_trials: trials } = row.metrics
    const name = submissionModel(row)
    if (!name || typeof accuracy !== 'number' || !(accuracy >= 0 && accuracy <= 100) || trials === 0) continue
    const org = row.metadata.model_org
    const model = isRecord(org) && org.label === 'Anthropic' && !name.startsWith('claude') ? `claude-${name}` : name
    if (accuracy > (best.get(model)?.scores[TB_CATEGORY] ?? -1)) best.set(model, { model, scores: { [TB_CATEGORY]: accuracy } })
  }
  if (best.size === 0) throw new Error('tbench.ai has no leaderboard row (page layout changed?)')
  return [...best.values()]
}

/** Run `task` over `items` with at most `limit` in flight; results keep the order of `items`. The first failure stops new starts. */
async function mapPool<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  let failed = false
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const i = next++
      try { out[i] = await task(items[i]!) } catch (error) { failed = true; throw error }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/**
 * Rows from the submission files. Every file is read: only its `leaderboard` field says which board it belongs to. A
 * file that cannot be fetched fails the whole read, since a partial board would shift every percentile.
 */
async function fromGitHub(ctx: AdapterContext, deadline: AbortSignal): Promise<{ rows: BoardRow[]; skipped: string[]; urls: string[] }> {
  // Aborted when one file fails, so the requests still in flight do not run on after the read is lost.
  const failure = new AbortController()
  const getText = textFetcher(ctx, AbortSignal.any([deadline, failure.signal]), false)
  const names = listSubmissionFiles(await getText(TB_LIST_URL))
  const texts = await mapPool(names, TB_CONCURRENCY, name => getText(TB_RAW_BASE + name)).catch((error: unknown) => { failure.abort(); throw error })
  const { rows, skipped } = rowsFromSubmissions(new Map(names.map((name, i) => [name, texts[i]!])))
  return { rows, skipped, urls: [TB_LIST_URL, TB_RAW_BASE] }
}

export const terminalBenchAdapter: LeaderboardAdapter = {
  id: 'terminalbench',
  title: 'Terminal-Bench',
  homepage: TB_HOMEPAGE,
  license: TB_LICENSE,
  implemented: true,
  async fetchSnapshot(ctx, options): Promise<BoardSnapshot> {
    const mapping = mappingOption(options.mapping) ?? TB_MAPPING
    const fetchedAt = new Date().toISOString()
    // One deadline covers every request of a refresh. GitHub gets half of it, so the site still has a turn after a hang.
    const deadline = AbortSignal.timeout(ctx.timeoutMs)
    const { rows, skipped, urls } = await fromGitHub(ctx, AbortSignal.any([deadline, AbortSignal.timeout(Math.ceil(ctx.timeoutMs / 2))])).catch(async (error: unknown) => {
      if (ctx.signal?.aborted || deadline.aborted) throw error
      try {
        return { rows: rowsFromSite(await textFetcher(ctx, deadline)(TB_HOMEPAGE)), skipped: [], urls: [TB_HOMEPAGE] }
      } catch (second) {
        throw new Error(`${fetchErrorText(error)}; tbench.ai: ${fetchErrorText(second)}`)
      }
    })
    requireMappedRows('Terminal-Bench', mapping, rows)
    return {
      source: 'terminalbench', release: TB_BOARD, fetchedAt, urls, license: TB_LICENSE,
      rows, mapping, ...skipped.length ? { skipped } : {},
    }
  },
}
