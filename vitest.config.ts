import { join } from 'node:path'
import { defineConfig } from 'vitest/config'
import { SCRATCH } from './tests/scratch.ts'

// Tests run with DSH_HOME and the OS temp directory inside one scratch directory: defaults under
// $DSH_HOME (usage.file, price caches) never touch the machine's real DSH data, and every mkdtemp
// of a spec lands there, so global teardown removes all of it in one place.
export default defineConfig({
  test: {
    include: ['tests/**/*.spec.ts'],
    testTimeout: 20000,
    globalSetup: ['./tests/scratch.ts'],
    env: { DSH_HOME: join(SCRATCH, 'home'), TEMP: join(SCRATCH, 'tmp'), TMP: join(SCRATCH, 'tmp'), TMPDIR: join(SCRATCH, 'tmp') },
  },
})
