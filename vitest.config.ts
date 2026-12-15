import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

// DSH_HOME points at a fixed scratch directory, so defaults under $DSH_HOME (usage.file, price caches)
// never read or write the machine's real DSH data during tests.
export default defineConfig({ test: { include: ['tests/**/*.spec.ts'], testTimeout: 20000, env: { DSH_HOME: join(tmpdir(), 'dsh-swarm-vitest-home') } } })
