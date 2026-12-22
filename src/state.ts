/**
 * Live bookkeeping: per-tree tier load (live children + reservations taken
 * before an async start), provider health with cooldown, and the dispatch
 * ledger. In-memory; the ledger optionally appends JSONL.
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import type { Tier } from './types.ts'
import { tr } from './i18n.ts'
import type { Lang } from './i18n.ts'

export interface LoadEntry {
  /** Tier slot occupied (accounting tier); undefined for a native child outside the profiles. */
  tier?: Tier
  profileId: string
  effort?: string
  /** Counts toward the high-effort cap. */
  high?: boolean
}

/** Counts per subagent-tree root. A reservation is released or turned live exactly once. */
export class LoadTracker {
  private readonly trees = new Map<string, Map<symbol | string, LoadEntry>>()

  private tree(root: string): Map<symbol | string, LoadEntry> {
    let t = this.trees.get(root)
    if (!t) { t = new Map(); this.trees.set(root, t) }
    return t
  }

  reserve(root: string, entry: LoadEntry): { bind(childId: string): void; release(): void } {
    const key = Symbol('reservation')
    const tree = this.tree(root)
    tree.set(key, entry)
    let done = false
    return {
      bind: (childId: string) => { if (done) return; done = true; tree.delete(key); tree.set(childId, entry) },
      release: () => { if (done) return; done = true; tree.delete(key) },
    }
  }

  /** Record a live child observed without a reservation (native subagent). */
  add(root: string, childId: string, entry: LoadEntry): void { this.tree(root).set(childId, entry) }

  end(root: string | undefined, childId: string): LoadEntry | undefined {
    const trees = root !== undefined ? [this.trees.get(root)].filter(Boolean) as Map<symbol | string, LoadEntry>[] : [...this.trees.values()]
    for (const t of trees) {
      const e = t.get(childId)
      if (e) { t.delete(childId); return e }
    }
    return undefined
  }

  /** Drop a tree whose root agent is gone. */
  forgetRoot(root: string): void { this.trees.delete(root) }

  has(childId: string): boolean { return [...this.trees.values()].some(t => t.has(childId)) }
  tierLoad(root: string, tier: Tier): number { return [...this.tree(root).values()].filter(e => e.tier === tier).length }
  profileLoad(root: string, profileId: string): number { return [...this.tree(root).values()].filter(e => e.profileId === profileId).length }
  highLoad(root: string): number { return [...this.tree(root).values()].filter(e => e.high === true).length }
  reservedCount(root: string): number { return [...this.tree(root).keys()].filter(k => typeof k === 'symbol').length }
  snapshot(root: string): Record<Tier, number> {
    return { cheap: this.tierLoad(root, 'cheap'), standard: this.tierLoad(root, 'standard'), strong: this.tierLoad(root, 'strong') }
  }
}

/** Failures that mean "this provider/route cannot serve now", as opposed to the task failing. */
const PROVIDER_FAILURE = /\b(429|401|402|403|500|502|503|504|529)\b|rate.?limit|quota|insufficient|balance|credit|billing|overload|unavailable|exhausted|too many requests|unauthori[sz]ed|forbidden|api key|ECONN|ETIMEDOUT|ENOTFOUND|socket hang up|fetch failed|LLM_PROVIDER_NOT_FOUND|MODEL_ROUTE|余额|额度|限流|欠费/i

export function isProviderFailure(text: string | undefined): boolean {
  return text !== undefined && PROVIDER_FAILURE.test(text)
}

export class HealthBook {
  private readonly until = new Map<string, { at: number; why: string }>()
  constructor(private cooldownMs: number, private readonly now: () => number = Date.now) {}
  setCooldown(ms: number): void { this.cooldownMs = ms }
  markDown(key: string, why: string): void { this.until.set(key, { at: this.now() + this.cooldownMs, why }) }
  healthy(key: string): boolean {
    const e = this.until.get(key)
    if (!e) return true
    if (e.at <= this.now()) { this.until.delete(key); return true }
    return false
  }
  reason(key: string): string | undefined { return this.healthy(key) ? undefined : this.until.get(key)?.why }
  down(): Array<{ key: string; why: string; until: number }> {
    return [...this.until.entries()].filter(([k]) => !this.healthy(k)).map(([key, v]) => ({ key, why: v.why, until: v.at }))
  }
}

export interface LedgerRecord {
  at: string
  root: string
  parent: string
  depth: number
  child?: string
  taskType: string
  difficulty: string
  requestedTier: string
  tier?: string
  profile?: string
  route?: string
  reason: string
  /** Effort passed to DSH (undefined = model default / inherited). */
  effort?: string
  requestedEffort?: string
  effortSource?: 'explicit' | 'default' | 'inherited'
  effortFactor?: number
  effectiveCost?: number
  /** Tier slot occupied after effort cost accounting. */
  accountingTier?: string
  highEffort?: boolean
  /** Cache hit ratio folded into the profile's cost, and its source (user-profile / user-global / session / global / default). */
  cacheHit?: number
  cacheHitSource?: string
  outcome: 'started' | 'queued' | 'rejected' | 'retried' | 'queue-started' | 'queue-dropped' | 'native-allowed' | 'native-warned' | 'native-denied'
  notes: string[]
}

/**
 * Create `dir` (with parents). Run data out of the user's repository: a `.dsh-swarm` directory on the path
 * ignores itself through a `.gitignore` written at its top.
 */
export async function ensureRunDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  // The innermost directory named exactly `.dsh-swarm`; a sibling like `.dsh-swarm-old` is not one.
  let top: string | undefined
  let prefix = ''
  for (const part of dir.split(/([\\/])/)) {
    prefix += part
    if (part === '.dsh-swarm') top = prefix
  }
  if (top !== undefined) {
    const ignore = join(top, '.gitignore')
    if (!existsSync(ignore)) writeFileSync(ignore, '# dsh-swarm run data (ledger, worktrees, reports); not for version control\n*\n', 'utf8')
  }
}

export class Ledger {
  readonly records: LedgerRecord[] = []
  private writing: Promise<void> = Promise.resolve()
  constructor(private readonly file: string, private readonly keep: number, private readonly warn: (msg: string) => void = () => {}, private readonly onAdd: (record: LedgerRecord) => void = () => {}, private readonly language: Lang = 'en') {}

  /**
   * `~/…` → user home; `$DSH_HOME/…` → the DSH data directory (`DSH_HOME`, which the Host sets for its
   * process; `~/.dsh` when unset, the same fallback other DSH plugins use).
   */
  static expand(path: string): string {
    const m = /^\$\{?DSH_HOME\}?(?=$|[\\/])/.exec(path)
    if (m) return (process.env.DSH_HOME || join(homedir(), '.dsh')) + path.slice(m[0].length)
    return path.startsWith('~/') || path === '~' ? homedir() + path.slice(1) : path
  }

  /** `~/…` → home; absolute stays; relative → against `cwd` (the tree root agent's working directory), else process.cwd(). */
  static resolvePath(path: string, cwd?: string): string {
    const expanded = Ledger.expand(path)
    return isAbsolute(expanded) ? expanded : resolve(cwd ?? process.cwd(), expanded)
  }

  add(record: LedgerRecord, cwd?: string): void {
    this.records.push(record)
    if (this.records.length > this.keep) this.records.splice(0, this.records.length - this.keep)
    try { this.onAdd(record) } catch { /* observers never break dispatch */ }
    if (!this.file) return
    const file = Ledger.resolvePath(this.file, cwd)
    this.writing = this.writing.then(async () => {
      await ensureRunDir(dirname(file))
      await appendFile(file, `${JSON.stringify(record)}\n`, 'utf8')
    }).catch((error: unknown) => this.warn(tr(this.language)(`dsh-swarm: 台账写入失败：${String(error)}`, `dsh-swarm ledger write failed: ${String(error)}`)))
  }

  flush(): Promise<void> { return this.writing }
}
