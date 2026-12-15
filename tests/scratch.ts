/**
 * One scratch directory per test run under the OS temp directory. vitest.config points DSH_HOME and
 * TEMP/TMP/TMPDIR into it; this module is also the global setup that creates it and removes it after
 * the run, so specs that mkdtemp without cleaning up leave nothing behind.
 */
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export const SCRATCH = join(tmpdir(), `dsh-swarm-vitest-${process.pid}`)

export default function setup(): () => void {
  mkdirSync(join(SCRATCH, 'tmp'), { recursive: true })
  mkdirSync(join(SCRATCH, 'home'), { recursive: true })
  return () => {
    // Only ever the directory this module named: a direct child of the OS temp dir with our prefix.
    if (dirname(SCRATCH) === tmpdir() && basename(SCRATCH).startsWith('dsh-swarm-vitest-')) rmSync(SCRATCH, { recursive: true, force: true })
  }
}
