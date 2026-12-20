// Copied from deepseek-harness 0.3.0-rc.1 (bb6cdc3826) packages/subagent/*/tests. Test fixture only.
// Copyright (c) 2026 DeepSeek. MIT License; see licenses/LICENSE-deepseek-harness.
import { Context, Service } from '@deepseek-ai/cordis'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'

/** Directory selection for orchestration fixtures whose paths are symbolic and whose logs exclude context providers. */
export class FixtureWorkingDirectory extends Service {
  private readonly directories = new WeakMap<Session, string>()

  constructor(ctx: Context) {
    super(ctx, 'workingDirectory')
  }

  get(session: Session): string {
    // Local change: fall back to a scratch directory (vitest points the OS temp dir into the run's scratch
    // directory), not process.cwd(), so run data written at dispatch never lands in the repository.
    return this.directories.get(session) ?? session?.header.cwd ?? join(tmpdir(), 'fixture-cwd')
  }

  async ensure(agent: Agent, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    return this.get(agent.session)
  }

  async set(agent: Agent, path: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    const cwd = resolve(this.get(agent.session), path)
    this.directories.set(agent.session, cwd)
    return cwd
  }
}

/** Mount the directory collaborator without filesystem or model-context behavior unrelated to an orchestration test. */
export async function mountWorkingDirectoryFixture(ctx: Context): Promise<void> {
  if (ctx.get('workingDirectory') === undefined) await ctx.plugin(FixtureWorkingDirectory)
}
