/**
 * lechmazur adapter: the LLM Creative Story-Writing Benchmark, read from the Markdown leaderboard table in the
 * README of github.com/lechmazur/writing.
 *
 * Data source (verified 2026-12-15 by fetching it):
 *   https://raw.githubusercontent.com/lechmazur/writing/main/README.md   text/plain, about 23 KB.
 *   Section "### Leaderboard", one Markdown table, one row per rated writer model and reasoning setting:
 *     | Rank | Model | Comparison score | Estimated win chance | 95% bootstrap interval |
 *     Model                 "**GPT-6.3 Astra (high)**" (the first row is bold), "Claude Opus 5 (xhigh)", "Kimi K3".
 *                           A trailing parenthesis is the reasoning setting; a trailing footnote mark (†‡§¶※⁂^) points
 *                           at the "Coverage Note" list. Names carry no release date.
 *     Comparison score      Thurstone rating from pairwise story judgments, centered at 0 over all writer models of the
 *                           snapshot: negative values are normal (68 rows, from about -5.4 to +4.3).
 *   "## Recent Updates" lists "- December 11, 2026: Added ...": the newest date is taken as the release.
 * License: none. The repository has no license file (the GitHub API reports license null), and the board is
 * maintained by an individual researcher, Lech Mazur.
 *
 * Scores stay on the board's own scale here. Like every other source they become 0–5 strengths in calibrate.ts:
 * percentile rank among the rows of this snapshot, times 5, one decimal. Only the order matters, not the scale.
 */
import type { AdapterContext, BoardRow, BoardSnapshot, LeaderboardAdapter } from './types.ts'
import { mappingOption, requireMappedRows } from './epoch.ts'

export const LM_URL = 'https://raw.githubusercontent.com/lechmazur/writing/main/README.md'
export const LM_HOMEPAGE = 'https://github.com/lechmazur/writing'
export const LM_LICENSE = '未声明 (not declared): the repository lechmazur/writing has no license file; the board is maintained by an individual researcher, Lech Mazur'

/** Score category of the rows, and the key of the mapping. */
export const LM_CATEGORY = 'Creative Writing'

/** Board category → our strength keys. The mapping is ours, not the board's. */
export const LM_MAPPING: Record<string, Record<string, number>> = {
  [LM_CATEGORY]: { writing: 1 },
}

/**
 * Largest absolute score taken as a score. The board's own range is about ±5.5; a value beyond ±50 means the
 * column is no longer this rating (a percentage, an Elo), so it is dropped instead of mixed into the ranking.
 */
export const LM_SCORE_LIMIT = 50

/**
 * Words of a trailing parenthesis that state a reasoning setting, not part of the model name. Any other
 * parenthesis stays in the name, so a different variant is never merged into the model by accident.
 */
const EFFORT = /^(?:minimal|low|medium|high|xhigh|max|thinking|reasoning|adaptive|none)$/i
/** Footnote marks and whitespace at the end of a model cell. */
const TRAILING_MARKS = /[\s†‡§¶※⁂^*#]+$/u

/**
 * Model name of a board cell without markdown, footnote marks and the reasoning setting:
 * "**Claude Opus 4.7 (high)†**" → { name: "Claude Opus 4.7", effort: "high" }. OpenCompass names go through it too.
 */
export function stripEffort(cell: string): { name: string; effort?: string } {
  let name = cell.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__/g, '').trim()
  let effort: string | undefined
  for (;;) {
    const before = name
    name = name.replace(TRAILING_MARKS, '')
    const paren = /\s*\(([^()]*)\)$/.exec(name)
    if (effort === undefined && paren && EFFORT.test(paren[1]!.trim())) { effort = paren[1]!.trim().toLowerCase(); name = name.slice(0, paren.index) }
    if (name === before) break
  }
  return { name: name.trim(), ...effort ? { effort } : {} }
}

/**
 * "3.259" → 3.259, "-0.019" → -0.019, "**4.254**" → 4.254. Anything else ("—", empty, "n/a", text, a value beyond
 * LM_SCORE_LIMIT) is no score, never 0: 0 is a real rating here, the middle of the board.
 */
export function parseScore(cell: string): number | undefined {
  const m = /^([+-]?\d+(?:\.\d+)?)$/.exec(cell.replace(/\*\*|__/g, '').replace(/\u2212/g, '-').trim())
  if (!m) return undefined
  const value = Number(m[1])
  return Number.isFinite(value) && Math.abs(value) <= LM_SCORE_LIMIT ? value : undefined
}

/** Cells of a Markdown table line, or undefined when the line is not one. An escaped pipe stays in its cell. */
export function splitRow(line: string): string[] | undefined {
  const text = line.trim()
  if (!text.startsWith('|')) return undefined
  const inner = text.slice(1, text.endsWith('|') && !text.endsWith('\\|') ? -1 : undefined)
  return inner.split(/(?<!\\)\|/).map(c => c.replace(/\\\|/g, '|').trim())
}

const isSeparator = (cells: string[] | undefined): boolean => cells !== undefined && cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c))

export interface WritingEntry {
  /** Text of the model cell, as published. */
  cell: string
  /** Text of the score cell. */
  score: string
  /** 1-based line of the README. */
  line: number
}

/**
 * Rows of the first table whose header has a "Model" column and a score ("score" or "rating") column, found by
 * header text so a reordered column does not shift the reading. Throws when there is no such table. A row with
 * fewer cells than the header needs comes back with an empty score, so it is reported instead of lost.
 */
export function parseWritingTable(markdown: string): WritingEntry[] {
  const lines = markdown.split(/\r?\n/)
  for (let i = 0; i + 1 < lines.length; i++) {
    const header = splitRow(lines[i]!)
    if (!header || !isSeparator(splitRow(lines[i + 1]!))) continue
    const names = header.map(h => h.replace(/\*\*|__/g, '').trim().toLowerCase())
    const modelAt = names.findIndex(h => /^model/.test(h))
    const scoreAt = names.findIndex(h => /score|rating/.test(h))
    if (modelAt < 0 || scoreAt < 0) continue
    const entries: WritingEntry[] = []
    for (let j = i + 2; j < lines.length; j++) {
      const cells = splitRow(lines[j]!)
      if (!cells) break
      entries.push({ cell: cells[modelAt] ?? '', score: cells[scoreAt] ?? '', line: j + 1 })
    }
    return entries
  }
  throw new Error('lechmazur README has no table with a Model and a score column (page layout changed?)')
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** An English month name or its usual abbreviation; a word that merely starts with one ("Maybe", "Marketing") is not a month. */
const MONTH_WORD = /(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)/.source
const UPDATE_LINE = new RegExp(`^\\s*[-*]\\s+${MONTH_WORD}\\.?\\s+(\\d{1,2}),\\s*(20\\d{2})\\b`, 'gim')

/** Newest "Month D, YYYY" at the start of a bullet in the README (the "Recent Updates" list), as YYYY-MM-DD. A day the month does not have is no date. */
export function newestUpdate(markdown: string): string | undefined {
  const dates: string[] = []
  for (const m of markdown.matchAll(UPDATE_LINE)) {
    const month = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) + 1
    const day = Number(m[2])
    const year = Number(m[3])
    if (month > 0 && day >= 1 && new Date(Date.UTC(year, month, 0)).getUTCDate() >= day) dates.push(`${m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
  }
  return dates.sort().at(-1)
}

export interface WritingRows {
  rows: BoardRow[]
  /** Table rows that were not used, with the reason. */
  skipped: string[]
  /** Newest date of the update list, when the README has one. */
  release?: string
}

/**
 * One board row per model: the best score over the model's reasoning settings. A table row is left out, with the
 * reason in `skipped`, when it names no model or has no numeric score within LM_SCORE_LIMIT (a missing score is
 * never read as 0). Throws when the table is missing or no row is usable.
 */
export function rowsFromLechmazur(markdown: string): WritingRows {
  const entries = parseWritingTable(markdown)
  const skipped: string[] = []
  const best = new Map<string, { model: string; score: number }>()
  for (const e of entries) {
    const { name } = stripEffort(e.cell)
    if (!name) { skipped.push(`line ${e.line}: no model name`); continue }
    const score = parseScore(e.score)
    if (score === undefined) { skipped.push(`${name} (line ${e.line}): no numeric score within ±${LM_SCORE_LIMIT} in "${e.score}"`); continue }
    const key = name.toLowerCase()
    const prev = best.get(key)
    if (prev === undefined || score > prev.score) best.set(key, { model: name, score })
  }
  if (best.size === 0) throw new Error(`lechmazur table has no usable row among ${entries.length}${skipped.length ? `: ${skipped.slice(0, 3).join('; ')}` : ''}`)
  const rows = [...best.values()].map((b): BoardRow => ({ model: b.model, scores: { [LM_CATEGORY]: b.score } }))
  const release = newestUpdate(markdown)
  return { rows, skipped, ...release ? { release } : {} }
}

async function getText(ctx: AdapterContext, url: string): Promise<string> {
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.timeoutMs)]) : AbortSignal.timeout(ctx.timeoutMs)
  const res = await ctx.fetch(url, { signal })
  if (!res.ok) throw new Error(`GET ${url} → ${res.status}`)
  return res.text()
}

export const lechmazurAdapter: LeaderboardAdapter = {
  id: 'lechmazur',
  title: 'lechmazur Writing',
  homepage: LM_HOMEPAGE,
  license: LM_LICENSE,
  implemented: true,
  async fetchSnapshot(ctx, options): Promise<BoardSnapshot> {
    const mapping = mappingOption(options.mapping) ?? LM_MAPPING
    const fetchedAt = new Date().toISOString()
    const { rows, skipped, release } = rowsFromLechmazur(await getText(ctx, LM_URL))
    requireMappedRows('lechmazur', mapping, rows)
    return {
      source: 'lechmazur', release: release ?? fetchedAt.slice(0, 10), fetchedAt, urls: [LM_URL], license: LM_LICENSE,
      rows, mapping, ...skipped.length ? { skipped } : {},
    }
  },
}
