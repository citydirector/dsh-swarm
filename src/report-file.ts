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

/** Line count of a non-empty file (newlines, plus one for an unterminated last line); undefined when it is missing, empty or unreadable. */
export async function countLines(path: string): Promise<number | undefined> {
  try {
    const bytes = await readFile(path)
    if (bytes.length === 0) return undefined
    const newlines = bytes.reduce((n, b) => n + (b === 10 ? 1 : 0), 0)
    return bytes[bytes.length - 1] === 10 ? newlines : newlines + 1
  } catch { return undefined }
}

/** Settlement notice to the parent. `inWorktree`: the file dies with the worktree on `swarm_merge` cleanup. */
export function reportNotice(language: 'zh' | 'en', name: string, path: string, lines: number, inWorktree: boolean): string {
  if (language === 'en') {
    return `[dsh-swarm] Subagent ${name} wrote a report file: ${path} (${lines} lines). Read the lines you need using the section index in its final answer.${inWorktree ? ' It is inside the worktree, which swarm_merge cleanup deletes; read it before merging.' : ''}`
  }
  return `[dsh-swarm] 子代理 ${name} 写了报告文件：${path}（${lines} 行）。按它最终回答里的分段索引读需要的行。${inWorktree ? '它在 worktree 里，swarm_merge 清理 worktree 时会一起删掉，合并前先读。' : ''}`
}
