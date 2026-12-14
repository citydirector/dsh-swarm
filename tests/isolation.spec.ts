/** Worktree isolation and serial merge against a real temporary git repository. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWorktree, mergeSerial } from '../src/isolation.ts'

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-git-'))
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir })
  g('init', '-q', '-b', 'main')
  g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  writeFileSync(join(dir, 'b.txt'), 'b\n')
  g('add', '.'); g('commit', '-qm', 'init')
  return dir
}

import { Config } from '../src/config.ts'
import { Ledger } from '../src/state.ts'

const opts = { root: (Config as unknown as (v: unknown) => { isolation: { root: string } })({}).isolation.root, branchPrefix: 'swarm/', base: 'HEAD', run: 'r1' }

describe('isolation', () => {
  it('creates worktrees concurrently without lock clashes and keeps the main checkout clean', async () => {
    const dir = repo()
    const [w1, w2, w3] = await Promise.all(['x', 'y', 'z'].map(name => createWorktree({ cwd: dir, ...opts, name })))
    expect(existsSync(w1!.path) && existsSync(w2!.path) && existsSync(w3!.path)).toBe(true)
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir }).toString()).toBe('')
    expect(w1!.path).toBe(join(dir, '.dsh-swarm', 'worktrees', 'r1', 'x'))
  })

  it('ledger default: relative to the root agent cwd, in .dsh-swarm/ which ignores itself', async () => {
    const dir = repo()
    const file = (Config as unknown as (v: unknown) => { ledger: { file: string } })({}).ledger.file
    expect(Ledger.resolvePath(file, dir)).toBe(join(dir, '.dsh-swarm', 'dispatch.jsonl'))
    expect(Ledger.resolvePath('~/x.jsonl', dir)).not.toContain(dir)
    expect(Ledger.resolvePath('/abs/x.jsonl', dir)).toBe('/abs/x.jsonl')
    const ledger = new Ledger(file, 10)
    ledger.add({ at: 'now', root: 'r', parent: 'p', depth: 1, taskType: 'search', difficulty: 'low', requestedTier: 'cheap', reason: '', outcome: 'started', notes: [] }, dir)
    await ledger.flush()
    expect(readFileSync(join(dir, '.dsh-swarm', 'dispatch.jsonl'), 'utf8')).toContain('"outcome":"started"')
    expect(readFileSync(join(dir, '.dsh-swarm', '.gitignore'), 'utf8')).toContain('*')
    expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir }).toString()).toBe('')
  })

  it('merges serially, commits leftover worker changes, and reports conflicts structurally', async () => {
    const dir = repo()
    const w1 = await createWorktree({ cwd: dir, ...opts, name: 'edit-b' })
    const w2 = await createWorktree({ cwd: dir, ...opts, name: 'edit-a1' })
    const w3 = await createWorktree({ cwd: dir, ...opts, name: 'edit-a2' })
    writeFileSync(join(w1.path, 'b.txt'), 'b changed\n') // left uncommitted: the Host commits it
    writeFileSync(join(w2.path, 'a.txt'), 'one\nTWO-from-a1\nthree\n')
    execFileSync('git', ['commit', '-qam', 'a1'], { cwd: w2.path })
    writeFileSync(join(w3.path, 'a.txt'), 'one\nTWO-from-a2\nthree\n')
    execFileSync('git', ['commit', '-qam', 'a2'], { cwd: w3.path })
    const out = await mergeSerial([w1, w2, w3], { commitDirty: true, cleanup: true })
    expect(out.error).toBeUndefined()
    expect(out.merged.map(m => m.name)).toEqual(['edit-b', 'edit-a1'])
    expect(out.conflicts).toHaveLength(1)
    expect(out.conflicts[0]).toMatchObject({ name: 'edit-a2', files: [{ path: 'a.txt', hunks: 1 }] })
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('b changed\n')
    expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: dir }).toString()).toBe('')
    expect(existsSync(w1.path)).toBe(false)
  })

  it('refuses to merge into a dirty main checkout', async () => {
    const dir = repo()
    const w = await createWorktree({ cwd: dir, ...opts, name: 'q' })
    writeFileSync(join(dir, 'a.txt'), 'dirty\n')
    const out = await mergeSerial([w], { commitDirty: true, cleanup: false })
    expect(out.error).toContain('未提交')
  })
})
