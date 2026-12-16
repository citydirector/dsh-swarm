/**
 * OpenCompass 司南 adapter: the official large-model leaderboard (V3.0), read from the JSON file behind
 * rank.opencompass.org.cn/leaderboard/lm.
 *
 * Data source (verified 2026-12-15 by fetching it):
 *   https://cdn.opencompass.org.cn/assets/lm/data-lm-ability_official.json   about 87 KB. The server may send it
 *   gzip-compressed; fetch decodes a Content-Encoding header by itself, and a body that is gzip bytes without
 *   one is decoded here (see decodeBody).
 *     modelBase        key → { model: "Claude Opus 5.5 (max)", org, model_link, date, is_cn, ... } (27 models). The
 *                      parenthesis is the reasoning setting. Names may carry a date version
 *                      ("DeepSeek-V4.1-Flash-1017 (max)", "Doubao-Seed-2.1-Pro-0915 (high)").
 *     OverallTable     [{ key, Average, ... }], joined to modelBase by `key`. Scores are 0–100 numbers.
 *     globalData.commonTableMeta.tableDesc   "2026-11-20 更新 · 司南官方评测榜单V3.0": the update date is the release.
 *   No dimension is stated to be Chinese. The board is built on a mostly Chinese-language evaluation suite, so its
 *   overall score (OverallTable.Average, 26 distinct values over 27 models) is the built-in source of `chinese`. The
 *   language sub-scores were not used: each rests on a handful of items, and 27 models share 5 distinct values.
 *   The sibling file data-lm-ability_benchmark.json (Knowledge Work, Programming, Science, General; 33 models) is
 *   not read.
 * License: not stated for the leaderboard data (not confirmed either way). The evaluation framework
 * open-compass/opencompass is reported to be Apache-2.0; the user agreement of the OpenCompass arena concerns the arena only.
 *
 * Scores stay on the board's own 0–100 scale here. Like every other source they become 0–5 strengths in
 * calibrate.ts: percentile rank among the rows of this snapshot, times 5, one decimal.
 */
import { gunzipSync } from 'node:zlib'
import type { AdapterContext, BoardRow, BoardSnapshot, LeaderboardAdapter } from './types.ts'
import { mappingOption } from './epoch.ts'
import { stripEffort } from './lechmazur.ts'

export const OC_URL = 'https://cdn.opencompass.org.cn/assets/lm/data-lm-ability_official.json'
export const OC_HOMEPAGE = 'https://rank.opencompass.org.cn/leaderboard/lm'
export const OC_LICENSE = 'not stated for the leaderboard data (opencompass.org.cn), unconfirmed; the evaluation framework open-compass/opencompass is reported to be Apache-2.0'

/** Upper bound of a decompressed body, so a damaged or hostile file cannot fill memory. */
export const OC_MAX_BYTES = 8 * 1024 * 1024

/** The score read from the file, and the category name rows and mapping use for it. */
export const OC_TABLE = 'OverallTable'
export const OC_FIELD = 'Average'
export const OC_OVERALL = 'Overall'

/** Board category → our strength keys. The mapping is ours, not the board's. */
export const OC_MAPPING: Record<string, Record<string, number>> = {
  [OC_OVERALL]: { chinese: 1 },
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Response body as text: gzip bytes are inflated (at most OC_MAX_BYTES), anything else is read as UTF-8. */
export function decodeBody(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return gunzipSync(bytes, { maxOutputLength: OC_MAX_BYTES }).toString('utf8')
  return new TextDecoder('utf-8').decode(bytes)
}

/** A score cell: a finite number within 0–100, or a numeric string of one. Null, "—", "n/a", empty, text and out-of-range values are no score, never 0. */
export function parseOcScore(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : undefined
  return n !== undefined && Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined
}

export interface OpenCompassRows {
  rows: BoardRow[]
  /** Models or table rows that were not used, with the reason. */
  skipped: string[]
  /** Update date of the board (YYYY-MM-DD), when the file states one. */
  release?: string
}

/**
 * One board row per model name (reasoning setting dropped from the display name), with its overall score
 * under OC_OVERALL. Two keys with the same name keep the higher score.
 * A model with no score at all, a table row whose key is not in modelBase and a model without a name are left out,
 * with the reason in `skipped`. Throws when the file is not the expected JSON or no model has a score.
 */
export function rowsFromOpenCompass(text: string): OpenCompassRows {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('OpenCompass leaderboard file is not JSON') }
  const base = isRecord(parsed) ? parsed.modelBase : undefined
  if (!isRecord(parsed) || !isRecord(base)) throw new Error('OpenCompass leaderboard file has no modelBase object (layout changed?)')
  const table = parsed[OC_TABLE]
  if (!Array.isArray(table)) throw new Error(`OpenCompass leaderboard file has no ${OC_TABLE} array (layout changed?)`)
  const scores = new Map<string, number>()
  for (const row of table) {
    if (!isRecord(row) || typeof row.key !== 'string') continue
    const value = parseOcScore(row[OC_FIELD])
    if (value !== undefined) scores.set(row.key, value)
  }
  const skipped: string[] = []
  const merged = new Map<string, BoardRow>()
  for (const [key, value] of scores) {
    const entry = base[key]
    const name = isRecord(entry) && typeof entry.model === 'string' ? stripEffort(entry.model).name : ''
    if (!name) { skipped.push(`${key}: no modelBase entry with a model name`); continue }
    const link = isRecord(entry) && typeof entry.model_link === 'string' && /^https?:\/\//.test(entry.model_link) ? entry.model_link : undefined
    const prev = merged.get(name.toLowerCase())
    if (prev) prev.scores[OC_OVERALL] = Math.max(prev.scores[OC_OVERALL]!, value)
    else merged.set(name.toLowerCase(), { model: name, scores: { [OC_OVERALL]: value }, ...link ? { source: link } : {} })
  }
  for (const [key, entry] of Object.entries(base)) {
    if (!scores.has(key) && isRecord(entry) && typeof entry.model === 'string') skipped.push(`${stripEffort(entry.model).name || key}: no score in ${OC_TABLE}.${OC_FIELD}`)
  }
  if (merged.size === 0) throw new Error(`OpenCompass leaderboard file has no model with a score among ${Object.keys(base).length} in modelBase${skipped.length ? `: ${skipped.slice(0, 3).join('; ')}` : ''}`)
  const desc = (parsed.globalData as { commonTableMeta?: { tableDesc?: Record<string, unknown> } } | undefined)?.commonTableMeta?.tableDesc
  const release = [desc?.['zh-CN'], desc?.['en-US']].map(d => typeof d === 'string' ? /\d{4}-\d{2}-\d{2}/.exec(d)?.[0] : undefined).find(Boolean)
  return { rows: [...merged.values()], skipped, ...release ? { release } : {} }
}

async function getBody(ctx: AdapterContext, url: string): Promise<string> {
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.timeoutMs)]) : AbortSignal.timeout(ctx.timeoutMs)
  const res = await ctx.fetch(url, { signal })
  if (!res.ok) throw new Error(`GET ${url} → ${res.status}`)
  return res.arrayBuffer ? decodeBody(new Uint8Array(await res.arrayBuffer())) : res.text()
}

export const openCompassAdapter: LeaderboardAdapter = {
  id: 'opencompass',
  title: 'OpenCompass',
  homepage: OC_HOMEPAGE,
  license: OC_LICENSE,
  implemented: true,
  async fetchSnapshot(ctx, options): Promise<BoardSnapshot> {
    const mapping = mappingOption(options.mapping) ?? OC_MAPPING
    const fetchedAt = new Date().toISOString()
    const { rows, skipped, release } = rowsFromOpenCompass(await getBody(ctx, OC_URL))
    // The mapping decides what the snapshot is for: rows without any mapped category would calibrate nothing, silently.
    const wanted = Object.keys(mapping)
    if (!rows.some(r => wanted.some(c => r.scores[c] !== undefined))) throw new Error(`OpenCompass rows have none of the mapped categories (${wanted.join(', ')}); the file's dimensions changed?`)
    return {
      source: 'opencompass', release: release ?? fetchedAt.slice(0, 10), fetchedAt, urls: [OC_URL], license: OC_LICENSE,
      rows, mapping, ...skipped.length ? { skipped } : {},
    }
  },
}