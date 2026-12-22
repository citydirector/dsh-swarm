/**
 * Report files. A child with a lot to report writes the full report to a file under
 * `<its working directory>/.dsh-swarm/reports/` and ends its final answer with a section index; at settlement
 * the parent gets the path and the actual line count. Only the directory is created at dispatch, never the file.
 */
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'

/** `<UTC YYYYMMDD-HHmmss>-<slug>-<4 hex>.md`; the slug is the last segment of the child name, else the task type. */
export function reportFileName(childName: string | undefined, taskType: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-')
  const slug = (childName?.split('/').pop() || taskType).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32) || 'report'
  return `${stamp}-${slug}-${randomBytes(2).toString('hex')}.md`
}

/** Appended to the child's prompt. */
export function reportPromptSuffix(language: 'zh' | 'en', path: string): string {
  return language === 'en'
    ? `\n\n[dsh-swarm] Report file (write it only when there is a lot to report; otherwise do not create it): ${path}`
    : `\n\n[dsh-swarm] 报告文件（内容多时才写，不需要就别建）：${path}`
}

export interface Heading { line: number; title: string }

/** Most headings listed in a notice; the rest are only counted. */
export const OUTLINE_MAX = 12

/**
 * Per line: true when it belongs to a fenced code block (the fence lines included). A fence opens with three or
 * more backticks or tildes and closes only with the same character, at least as long, and nothing after it, so
 * a shorter or different fence inside a block is content, not a close.
 */
export function fencedMask(lines: readonly string[]): boolean[] {
  let open: { ch: string; len: number } | undefined
  return lines.map((raw) => {
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(raw)
    if (!open) {
      // A backtick fence's info string cannot contain a backtick (that is inline code, not a fence).
      if (!m || (m[1]![0] === '`' && m[2]!.includes('`'))) return false
      open = { ch: m[1]![0]!, len: m[1]!.length }
      return true
    }
    if (m && m[1]![0] === open.ch && m[1]!.length >= open.len && m[2]!.trim() === '') open = undefined
    return true
  })
}

/**
 * Markdown ATX headings with their 1-based line numbers, skipping fenced code. The line numbers come from the
 * file itself, so the parent can jump to a section even when the child's own index has none.
 */
export function outlineOf(text: string): Heading[] {
  const out: Heading[] = []
  const lines = text.split(/\r?\n/)
  const fenced = fencedMask(lines)
  lines.forEach((raw, i) => {
    const m = fenced[i] ? null : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(raw)
    if (m) out.push({ line: i + 1, title: m[1]!.length > 40 ? `${m[1]!.slice(0, 40)}…` : m[1]! })
  })
  return out
}

/** Largest report whose headings are listed; a bigger file is only counted, never held in memory. */
export const OUTLINE_MAX_BYTES = 4 * 1024 * 1024

/** Line count (newlines, plus one for an unterminated last line) and headings (none past OUTLINE_MAX_BYTES); undefined when the file is missing, empty or unreadable. */
export async function readReport(path: string): Promise<{ lines: number; outline: Heading[] } | undefined> {
  try {
    let size = 0
    let newlines = 0
    let last = 0
    let chunks: Buffer[] = []
    for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
      size += chunk.length
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, at + 1)) newlines++
      last = chunk[chunk.length - 1]!
      if (size <= OUTLINE_MAX_BYTES) chunks.push(chunk)
      else chunks = []
    }
    if (size === 0) return undefined
    return { lines: last === 10 ? newlines : newlines + 1, outline: size <= OUTLINE_MAX_BYTES ? outlineOf(Buffer.concat(chunks).toString('utf8')) : [] }
  } catch { return undefined }
}

/** Settlement notice to the parent. `inWorktree`: the file dies with the worktree on `swarm_merge` cleanup. */
export function reportNotice(language: 'zh' | 'en', name: string, path: string, lines: number, inWorktree: boolean, outline: readonly Heading[] = []): string {
  const shown = outline.slice(0, OUTLINE_MAX).map(h => `L${h.line} ${h.title}`)
  const more = outline.length - shown.length
  if (language === 'en') {
    const heads = shown.length ? ` Headings: ${shown.join('; ')}${more > 0 ? ` (+${more} more)` : ''}.` : ''
    return `[dsh-swarm] Subagent ${name} wrote a report file: ${path} (${lines} lines).${heads} Read the lines you need using these line numbers and the section index in its final answer.${inWorktree ? ' It is inside the worktree, which swarm_merge cleanup deletes; read it before merging.' : ''}`
  }
  const heads = shown.length ? `标题位置：${shown.join('；')}${more > 0 ? `（另有 ${more} 个）` : ''}。` : ''
  return `[dsh-swarm] 子代理 ${name} 写了报告文件：${path}（${lines} 行）。${heads}按这些行号和它最终回答里的分段索引读需要的部分。${inWorktree ? '它在 worktree 里，swarm_merge 清理 worktree 时会一起删掉，合并前先读。' : ''}`
}
