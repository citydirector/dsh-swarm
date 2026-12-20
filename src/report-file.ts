/**
 * Report files. A child with a lot to report writes the full report to a file under
 * `<its working directory>/.dsh-swarm/reports/` and ends its final answer with a section index; at settlement
 * the parent gets the path and the actual line count. Only the directory is created at dispatch, never the file.
 */
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'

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
 * Markdown ATX headings with their 1-based line numbers, skipping fenced code. The line numbers come from the
 * file itself, so the parent can jump to a section even when the child's own index has none.
 */
export function outlineOf(text: string): Heading[] {
  const out: Heading[] = []
  let fenced = false
  text.split(/\r?\n/).forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; return }
    const m = fenced ? null : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(raw)
    if (m) out.push({ line: i + 1, title: m[1]!.length > 40 ? `${m[1]!.slice(0, 40)}…` : m[1]! })
  })
  return out
}

/** Line count (newlines, plus one for an unterminated last line) and headings; undefined when the file is missing, empty or unreadable. */
export async function readReport(path: string): Promise<{ lines: number; outline: Heading[] } | undefined> {
  try {
    const bytes = await readFile(path)
    if (bytes.length === 0) return undefined
    const newlines = bytes.reduce((n, b) => n + (b === 10 ? 1 : 0), 0)
    return { lines: bytes[bytes.length - 1] === 10 ? newlines : newlines + 1, outline: outlineOf(bytes.toString('utf8')) }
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
