import type { SwarmStatus } from '../../src/status.ts'

/** A tree with a running strong child, a downgraded one, a queued ticket and a finished native child. */
export const SAMPLE: SwarmStatus = {
  v: 1, root: 'root-1', at: 1_000_000,
  tiers: [{ tier: 'cheap', running: 1, max: 6, queued: 0 }, { tier: 'standard', running: 1, max: 4, queued: 0 }, { tier: 'strong', running: 2, max: 2, queued: 1 }],
  high: { running: 1, max: 3, threshold: 'high' },
  tree: { running: 4, limit: 8, maxDepth: 2 },
  runs: [
    { id: 'c1', name: 'agent-1', description: '修 bug', source: 'swarm', state: 'running', profile: 'pro', model: 'vendor-d/big-1', effort: 'high', tier: 'strong', requestedTier: 'strong', startedAt: 990_000 },
    { id: 'c2', name: 'agent-2', description: '设计', source: 'swarm', state: 'running', downgraded: true, profile: 'flash', model: 'vendor-a/mid-1', effort: 'medium', tier: 'standard', requestedTier: 'strong', queuedAt: 900_000, startedAt: 960_000 },
    { id: 'q3', description: '排查', source: 'swarm', state: 'queued', requestedTier: 'strong', queuedAt: 995_000 },
    { id: 'c4', name: 'agent-4', source: 'native', state: 'ended', profile: 'lite', model: 'vendor-a/lite-1', tier: 'cheap', startedAt: 800_000, endedAt: 860_000, stopReason: 'completed' },
  ],
  warnings: [{ at: '2026-12-14T06:00:00.000Z', outcome: 'native-warned', text: '不指定模型时，子代理会继承你当前的模型 pro' }],
  ledger: [
    { at: '2026-12-14T06:00:00.000Z', outcome: 'started', taskType: 'debug-hard', difficulty: 'hard', requestedTier: 'strong', tier: 'strong', profile: 'pro', effort: 'high', child: 'agent-1', depth: 1 },
    { at: '2026-12-14T06:00:01.000Z', outcome: 'queued', taskType: 'debug-hard', difficulty: 'medium', requestedTier: 'strong', depth: 1 },
  ],
}
