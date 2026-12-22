/**
 * Optional worktree isolation and serial merge. Git runs in the Host process
 * (execFile, no shell), so worker sandboxes never need write access to the
 * main repository's .git. All git calls on one repository are serialized.
 */
import { execFile } from 'node:child_process'
import { readFile, appendFile, mkdir } from 'node:fs/promises'
import { join, resolve, isAbsolute } from 'node:path'
import type { Lang } from './i18n.ts'
import { tr } from './i18n.ts'

export interface GitResult { code: number; stdout: string; stderr: string }

export type GitRunner = (cwd: string, args: string[]) => Promise<GitResult>

export const runGit: GitRunner = (cwd, args) => new Promise((done) => {
  execFile('git', args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 }, (error, stdout, stderr) => {
    const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0
    done({ code, stdout: String(stdout), stderr: String(stderr) || (error && code !== 0 ? String(error.message) : '') })
  })
})

const locks = new Map<string, Promise<unknown>>()
/** Serialize work per repository root. */
export function withRepoLock<T>(repo: string, work: () => Promise<T>): Promise<T> {
  const prev = locks.get(repo) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(work)
  locks.set(repo, next.catch(() => undefined))
  return next
}

export interface WorktreeEntry {
  name: string
  branch: string
  path: string
  repo: string
  base: string
  createdAt: number
  merged?: boolean
}

export async function repoRootOf(cwd: string, git: GitRunner = runGit, language: Lang = 'zh'): Promise<string> {
  const r = await git(cwd, ['rev-parse', '--show-toplevel'])
  if (r.code !== 0) throw new Error(tr(language)(`不是 git 仓库：${cwd}（${r.stderr.trim()}）`, `Not a git repository: ${cwd} (${r.stderr.trim()})`))
  return resolve(r.stdout.trim())
}

async function ensureExcluded(repo: string, rel: string, git: GitRunner): Promise<void> {
  const r = await git(repo, ['rev-parse', '--git-path', 'info/exclude'])
  if (r.code !== 0) return
  const p = r.stdout.trim()
  const file = isAbsolute(p) ? p : join(repo, p)
  const line = `/${rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}/`
  let current = ''
  try { current = await readFile(file, 'utf8') } catch { await mkdir(join(file, '..'), { recursive: true }) }
  if (!current.split(/\r?\n/).includes(line)) await appendFile(file, `${current.endsWith('\n') || current === '' ? '' : '\n'}${line}\n`, 'utf8')
}

export async function createWorktree(opts: {
  cwd: string; root: string; branchPrefix: string; base: string; run: string; name: string; git?: GitRunner; language?: Lang
}): Promise<WorktreeEntry> {
  const git = opts.git ?? runGit
  const repo = await repoRootOf(opts.cwd, git, opts.language)
  return withRepoLock(repo, async () => {
    await ensureExcluded(repo, opts.root, git)
    const branch = `${opts.branchPrefix}${opts.run}/${opts.name}`
    const path = resolve(repo, opts.root, opts.run, opts.name)
    const r = await git(repo, ['worktree', 'add', '-b', branch, path, opts.base])
    if (r.code !== 0) throw new Error(tr(opts.language ?? 'zh')(`git worktree add 失败：${r.stderr.trim()}`, `git worktree add failed: ${r.stderr.trim()}`))
    return { name: opts.name, branch, path, repo, base: opts.base, createdAt: Date.now() }
  })
}

/**
 * Remove the worktree and branch of a start that never produced a child (nothing was committed there).
 * Returns what failed, one text per git call; empty when both were removed.
 */
export async function removeWorktree(entry: WorktreeEntry, git: GitRunner = runGit): Promise<string[]> {
  return withRepoLock(entry.repo, async () => {
    const failures: string[] = []
    const w = await git(entry.repo, ['worktree', 'remove', '--force', entry.path])
    if (w.code !== 0) failures.push(w.stderr.trim() || `git worktree remove exited ${w.code}`)
    // -D: the branch was created for this start and holds no work, so it need not be merged.
    const b = await git(entry.repo, ['branch', '-D', entry.branch])
    if (b.code !== 0) failures.push(b.stderr.trim() || `git branch -D exited ${b.code}`)
    return failures
  })
}

export interface ConflictFile { path: string; hunks: number }
export interface MergeOutcome {
  /** `cleanup`: why removing the worktree or branch after the merge failed; the merge itself succeeded. */
  merged: Array<{ name: string; branch: string; commit: string; cleanup?: string }>
  conflicts: Array<{ name: string; branch: string; files: ConflictFile[]; message: string }>
  skipped: Array<{ name: string; branch: string; why: string }>
  error?: string
}

async function countHunks(repo: string, path: string): Promise<number> {
  try {
    const text = await readFile(join(repo, path), 'utf8')
    return (text.match(/^<{7}( |$)/gm) ?? []).length
  } catch { return 0 }
}

type MergeOptions = { commitDirty: boolean; cleanup: boolean; git?: GitRunner; language?: Lang }

/**
 * Merge worktree branches into their main checkouts one by one (`--no-ff`), one repository after the other
 * (a session's worktrees can come from several repositories). A conflicting branch is aborted and reported
 * with its files; later branches still get their turn. Each main checkout must be clean.
 */
export async function mergeSerial(entries: WorktreeEntry[], opts: MergeOptions): Promise<MergeOutcome> {
  const byRepo = new Map<string, WorktreeEntry[]>()
  for (const e of entries) byRepo.set(e.repo, [...byRepo.get(e.repo) ?? [], e])
  const out: MergeOutcome = { merged: [], conflicts: [], skipped: [] }
  const errors: string[] = []
  for (const [repo, group] of byRepo) {
    const r = await mergeInRepo(repo, group, opts)
    out.merged.push(...r.merged); out.conflicts.push(...r.conflicts); out.skipped.push(...r.skipped)
    if (r.error) errors.push(byRepo.size > 1 ? `${repo}: ${r.error}` : r.error)
  }
  if (errors.length > 0) out.error = errors.join('\n')
  return out
}

async function mergeInRepo(repo: string, entries: WorktreeEntry[], opts: MergeOptions): Promise<MergeOutcome> {
  const L = tr(opts.language ?? 'zh')
  const git = opts.git ?? runGit
  const out: MergeOutcome = { merged: [], conflicts: [], skipped: [] }
  return withRepoLock(repo, async () => {
    const status = await git(repo, ['status', '--porcelain', '--untracked-files=no'])
    if (status.code !== 0) return { ...out, error: status.stderr.trim() }
    if (status.stdout.trim() !== '') return { ...out, error: L(`主工作区有未提交的改动，先提交或暂存：\n${status.stdout.trim()}`, `The main checkout has uncommitted changes; commit or stash them first:\n${status.stdout.trim()}`) }
    for (const e of entries) {
      if (e.merged) { out.skipped.push({ name: e.name, branch: e.branch, why: L('已合并', 'already merged') }); continue }
      if (opts.commitDirty) {
        const dirty = await git(e.path, ['status', '--porcelain'])
        if (dirty.code === 0 && dirty.stdout.trim() !== '') {
          const added = await git(e.path, ['add', '-A'])
          if (added.code !== 0) { out.skipped.push({ name: e.name, branch: e.branch, why: L(`代提交失败（git add）：${added.stderr.trim()}`, `auto-commit failed (git add): ${added.stderr.trim()}`) }); continue }
          const c = await git(e.path, ['-c', 'user.name=dsh-swarm', '-c', 'user.email=dsh-swarm@localhost', 'commit', '-m', `swarm: ${e.name} (uncommitted worker changes)`])
          if (c.code !== 0) { out.skipped.push({ name: e.name, branch: e.branch, why: L(`代提交失败：${c.stderr.trim()}`, `auto-commit failed: ${c.stderr.trim()}`) }); continue }
        }
      }
      const ahead = await git(repo, ['rev-list', '--count', `HEAD..${e.branch}`])
      if (ahead.code === 0 && ahead.stdout.trim() === '0') { out.skipped.push({ name: e.name, branch: e.branch, why: L('分支没有新提交', 'branch has no new commits') }); continue }
      const m = await git(repo, ['-c', 'user.name=dsh-swarm', '-c', 'user.email=dsh-swarm@localhost', 'merge', '--no-ff', '--no-edit', e.branch])
      if (m.code === 0) {
        const head = await git(repo, ['rev-parse', 'HEAD'])
        out.merged.push({ name: e.name, branch: e.branch, commit: head.stdout.trim() })
        e.merged = true
        if (opts.cleanup) {
          const w = await git(repo, ['worktree', 'remove', '--force', e.path])
          const b = await git(repo, ['branch', '-d', e.branch])
          const failed = [w, b].filter(x => x.code !== 0).map(x => x.stderr.trim()).filter(Boolean)
          if (w.code !== 0 || b.code !== 0) out.merged[out.merged.length - 1]!.cleanup = failed.join('; ') || L('清理失败', 'cleanup failed')
        }
        continue
      }
      const u = await git(repo, ['diff', '--name-only', '--diff-filter=U'])
      const paths = u.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      const files = await Promise.all(paths.map(async path => ({ path, hunks: await countHunks(repo, path) })))
      await git(repo, ['merge', '--abort'])
      out.conflicts.push({ name: e.name, branch: e.branch, files, message: (m.stdout + m.stderr).trim().split('\n').slice(-3).join('\n') })
    }
    return out
  })
}
