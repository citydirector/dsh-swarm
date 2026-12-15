/**
 * Staged edits over leaf paths of the dsh-swarm row's config.
 *
 * The Host's SettingsFormModel stages top-level fields and formats the
 * effective value, so a nested group (prices, effort, …) would be written back
 * whole, defaults included, freezing them into the profile. This model stages
 * one leaf path per control and writes only what the user changed, through
 * the same revision-fenced `mutate` of the shared configuration form. A reset
 * unsets the leaf, so it re-inherits the default instead of copying it.
 */
import type { SettingField } from '../src/settings-fields.ts'

export type PathOp = { op: 'set'; path: readonly string[]; value: unknown } | { op: 'unset'; path: readonly string[] }

export interface ScopeSnapshot {
  status?: 'loading' | 'ready' | 'unavailable'
  value?: unknown
  base?: unknown
  user?: unknown
  writable?: boolean
  revision?: number
}

export interface Scope {
  getSnapshot(): ScopeSnapshot
  subscribe(listener: () => void): () => void
  mutate?(ops: readonly PathOp[], expectedRevision?: number): Promise<boolean>
}

/** What SettingsForm reads (the Host's SettingsFormShell). */
export interface Shell { available: boolean; writable: boolean; dirty: boolean; invalid: boolean; saving: boolean; failed: boolean }

export interface FieldView {
  /** Value the control shows: staged, else effective, else the table default. */
  value: unknown
  /** Draft text for number and json controls. */
  text: string
  /** Whether saving would leave a user-layer entry for this path. */
  overridden: boolean
  invalid: boolean
}

interface Staged { clear: boolean; text: string }

export function getPath(obj: unknown, path: readonly string[]): unknown {
  let cur = obj
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return cur
}

export function hasPath(obj: unknown, path: readonly string[]): boolean {
  let cur = obj
  for (const k of path) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur as object, k)) return false
    cur = (cur as Record<string, unknown>)[k]
  }
  return true
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Text form of a value for a control, and back. `undefined` from parse = not acceptable (blocks saving). */
export function formatValue(field: SettingField, value: unknown): string {
  if (field.kind === 'json') return value === undefined ? '' : JSON.stringify(value, null, 2)
  if (field.kind === 'number') return typeof value === 'number' ? String(value) : ''
  if (field.kind === 'boolean') return value === true ? 'true' : 'false'
  return typeof value === 'string' ? value : ''
}

export function parseText(field: SettingField, text: string): { value: unknown } | 'clear' | undefined {
  const t = text.trim()
  switch (field.kind) {
    case 'boolean': return t === 'true' ? { value: true } : t === 'false' ? { value: false } : undefined
    case 'enum': return field.options?.includes(t) ? { value: t } : undefined
    case 'number': {
      if (t === '') return 'clear'
      const n = Number(t)
      return Number.isInteger(n) && n >= 0 ? { value: n } : undefined
    }
    case 'json': {
      if (t === '') return 'clear'
      try {
        const v = JSON.parse(t) as unknown
        // A field whose default is a list takes a list of strings, limited to `options` when the field names them.
        if (Array.isArray(field.default)) {
          if (!Array.isArray(v) || v.some(s => typeof s !== 'string' || (field.options !== undefined && !field.options.includes(s)))) return undefined
          return { value: v }
        }
        if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined
        // aliases: { profileId: string[] }
        for (const x of Object.values(v as Record<string, unknown>)) if (!Array.isArray(x) || x.some(s => typeof s !== 'string')) return undefined
        return { value: v }
      } catch { return undefined }
    }
  }
}

const keyOf = (f: SettingField) => f.path.join('.')

export class LeafForm {
  private readonly staged = new Map<string, Staged>()
  private readonly byKey: Map<string, SettingField>
  private readonly listeners = new Set<() => void>()
  private readonly off: () => void
  private baselineRevision: number | undefined
  private saving = false
  private failed = false
  private version = 0

  constructor(private readonly scope: Scope, fields: readonly SettingField[]) {
    this.byKey = new Map(fields.map(f => [keyOf(f), f]))
    this.off = scope.subscribe(() => this.bump())
  }

  /** For React.useSyncExternalStore. */
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readonly getVersion = (): number => this.version

  private snap(): ScopeSnapshot { return this.scope.getSnapshot() }

  private effective(f: SettingField): unknown {
    const v = getPath(this.snap().value, f.path)
    return v === undefined ? f.default : v
  }

  private inherited(f: SettingField): unknown {
    const v = getPath(this.snap().base, f.path)
    return v === undefined ? f.default : v
  }

  private stored(f: SettingField): boolean { return hasPath(this.snap().user, f.path) }

  view(key: string): FieldView {
    const f = this.field(key)
    const s = this.staged.get(key)
    if (!s) {
      const value = this.effective(f)
      return { value, text: formatValue(f, value), overridden: this.stored(f), invalid: false }
    }
    if (s.clear) {
      const value = this.inherited(f)
      return { value, text: formatValue(f, value), overridden: false, invalid: false }
    }
    const parsed = parseText(f, s.text)
    const value = parsed === undefined ? this.effective(f) : parsed === 'clear' ? this.inherited(f) : parsed.value
    return { value, text: s.text, overridden: parsed !== undefined && parsed !== 'clear', invalid: parsed === undefined }
  }

  /** Stage a value (booleans, enums) or draft text (numbers, json). */
  edit(key: string, input: unknown): void {
    const f = this.field(key)
    const text = typeof input === 'string' && (f.kind === 'number' || f.kind === 'json') ? input : formatValue(f, input)
    this.stage(key, { clear: false, text })
  }

  /** Stage an unset: the leaf re-inherits the default on save. */
  reset(key: string): void { this.stage(key, { clear: true, text: '' }) }

  /** The edits a save would send, in staging order; `undefined` entries block the save. */
  plan(): Array<PathOp | undefined> {
    const out: Array<PathOp | undefined> = []
    for (const [key, s] of this.staged) {
      const f = this.field(key)
      if (s.clear) { if (this.stored(f)) out.push({ op: 'unset', path: f.path }); continue }
      const parsed = parseText(f, s.text)
      if (parsed === undefined) { out.push(undefined); continue }
      if (parsed === 'clear') { if (this.stored(f)) out.push({ op: 'unset', path: f.path }); continue }
      // Unchanged from what is in effect and not written yet: nothing to store.
      if (same(parsed.value, this.effective(f)) && !this.stored(f)) continue
      if (same(parsed.value, getPath(this.snap().user, f.path))) continue
      out.push({ op: 'set', path: f.path, value: parsed.value })
    }
    return out
  }

  shell(): Shell {
    const snap = this.snap()
    const plan = this.plan()
    return {
      available: snap.status === undefined ? snap.value !== undefined : snap.status === 'ready',
      writable: snap.writable === true && typeof this.scope.mutate === 'function',
      dirty: plan.length > 0,
      invalid: plan.some(p => p === undefined),
      saving: this.saving,
      failed: this.failed,
    }
  }

  async save(): Promise<void> {
    const plan = this.plan()
    if (!plan.length || this.saving || plan.some(p => p === undefined) || !this.scope.mutate || this.snap().writable !== true) return
    this.saving = true
    this.failed = false
    this.bump()
    try {
      const ok = await this.scope.mutate(plan as PathOp[], this.baselineRevision)
      if (ok) { this.staged.clear(); this.baselineRevision = undefined }
      // A refusal is often a revision conflict: the Host re-reads, and the next save is checked against what
      // the user now sees (the plan is recomputed from the fresh snapshot), not the stale baseline.
      else this.baselineRevision = this.snap().revision
      this.failed = !ok
    } catch {
      this.failed = true
      this.baselineRevision = this.snap().revision
    } finally {
      this.saving = false
      this.bump()
    }
  }

  discard(): void {
    if (!this.staged.size && !this.failed) return
    this.staged.clear()
    this.baselineRevision = undefined
    this.failed = false
    this.bump()
  }

  dispose(): void { this.off(); this.listeners.clear() }

  private field(key: string): SettingField {
    const f = this.byKey.get(key)
    if (!f) throw new Error(`dsh-swarm settings: no field ${key}`)
    return f
  }

  private stage(key: string, s: Staged): void {
    this.baselineRevision ??= this.snap().revision
    this.staged.set(key, s)
    this.failed = false
    this.bump()
  }

  private bump(): void {
    this.version++
    for (const l of this.listeners) l()
  }
}
