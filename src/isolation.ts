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

export interface ConflictFile { path: string; hunks: number }
export interface MergeOutcome {
  merged: Array<{ name: string; branch: string; commit: string }>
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

/**
 * Merge worktree branches into the main checkout one by one (`--no-ff`).
 * A conflicting branch is aborted and reported with its files; later branches
 * still get their turn. The main checkout must be clean.
 */
export async function mergeSerial(entries: WorktreeEntry[], opts: { commitDirty: boolean; cleanup: boolean; git?: GitRunner; language?: Lang }): Promise<MergeOutcome> {
  const L = tr(opts.language ?? 'zh')
  const git = opts.git ?? runGit
  const out: MergeOutcome = { merged: [], conflicts: [], skipped: [] }
  if (entries.length === 0) return out
  const repo = entries[0]!.repo
  return withRepoLock(repo, async () => {
    const status = await git(repo, ['status', '--porcelain', '--untracked-files=no'])
    if (status.code !== 0) return { ...out, error: status.stderr.trim() }
    if (status.stdout.trim() !== '') return { ...out, error: L(`主工作区有未提交的改动，先提交或暂存：\n${status.stdout.trim()}`, `The main checkout has uncommitted changes; commit or stash them first:\n${status.stdout.trim()}`) }
    for (const e of entries) {
      if (e.merged) { out.skipped.push({ name: e.name, branch: e.branch, why: L('已合并', 'already merged') }); continue }
      if (opts.commitDirty) {
        const dirty = await git(e.path, ['status', '--porcelain'])
        if (dirty.code === 0 && dirty.stdout.trim() !== '') {
          await git(e.path, ['add', '-A'])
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
          await git(repo, ['worktree', 'remove', '--force', e.path])
          await git(repo, ['branch', '-d', e.branch])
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
