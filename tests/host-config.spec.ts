/**
 * The schema handed to the Host marks every settings-page field volatile (the Settings service serves
 * only those), resolves to the same values as the plain schema, and apply() reloads on a volatile save.
 */
import { describe, expect, it } from 'vitest'
import { Config, HostConfig, plainConfig } from '../src/config.ts'
import * as plugin from '../src/index.ts'
import { SETTING_FIELDS } from '../src/settings-fields.ts'

type Node = { meta?: { volatile?: boolean }; dict?: Record<string, Node> }
const at = (s: Node, path: readonly string[]): Node | undefined => path.reduce<Node | undefined>((n, k) => n?.dict?.[k], s)
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

describe('host schema', () => {
  it('is what the plugin exports, with exactly the settings fields volatile', () => {
    expect(plugin.Config).toBe(HostConfig)
    for (const f of SETTING_FIELDS) expect([f.path.join('.'), at(HostConfig as unknown as Node, f.path)?.meta?.volatile]).toEqual([f.path.join('.'), true])
    // The plain schema is untouched, and a field outside the page stays ordinary.
    for (const f of SETTING_FIELDS) expect(at(Config as unknown as Node, f.path)?.meta?.volatile).toBeFalsy()
    expect(at(HostConfig as unknown as Node, ['profiles'])?.meta?.volatile).toBeFalsy()
    expect(at(HostConfig as unknown as Node, ['leaderboards', 'livebench', 'cacheFile'])?.meta?.volatile).toBeFalsy()
  })

  it('resolves to references that unwrap to the plain schema\'s values', () => {
    const input = { prices: { litellm: { enabled: true, aliases: { a: ['x'] } } }, profiles: [{ id: 'm', route: { provider: 'p', model: 'm' } }] }
    const host = HostConfig(input as never) as unknown as { prices: { litellm: { enabled: unknown } } }
    expect(VOLATILE_WRITE in (host.prices.litellm.enabled as object)).toBe(true)
    expect(plainConfig(host)).toEqual(plainConfig(Config(input as never)))
  })

  it('apply() reloads the fiber on a volatile save, also while disabled', async () => {
    const listeners: Record<string, Array<() => void>> = {}
    let restarts = 0
    const ctx = {
      on: (name: string, fn: () => void) => { (listeners[name] ??= []).push(fn); return () => {} },
      effect: (fn: () => unknown) => { fn() },
      fiber: { restart: async () => { restarts++ } },
      logger: { warn: () => {}, info: () => {} },
    }
    expect(plugin.apply(ctx as never, HostConfig({ enabled: false } as never))).toBeUndefined()
    for (const fn of listeners['loader/volatile-update'] ?? []) fn()
    await new Promise(r => setTimeout(r, 5))
    expect(restarts).toBe(1)
  })
  it('every settings field can be saved alone through the Host writer (missing parents from schema defaults)', () => {
    // Mirrors @deepseek-ai/dsh-settings: applyPathOp fills a missing parent from node.meta.default, then
    // validatePaths rejects any non-volatile leaf in the result.
    type S = { meta: { default?: unknown; volatile?: boolean }; dict?: Record<string, S> }
    const set = (input: unknown, path: string[], node: S | undefined, value: unknown): unknown => {
      const [head, ...rest] = path
      if (head === undefined) return value
      const base = input === undefined ? node?.meta.default : input
      const out: Record<string, unknown> = base && typeof base === 'object' ? { ...(base as object) } : {}
      out[head] = set(out[head], rest, node?.dict?.[head], value)
      return out
    }
    const volatileAt = (path: string[]) => { let n: S | undefined = HostConfig as unknown as S; for (const k of path) { if (n?.meta.volatile) return true; n = n?.dict?.[k] } return !!n?.meta.volatile }
    const bad = (v: unknown, path: string[] = []): string[] => {
      if (path.length && volatileAt(path)) return []
      if (v && typeof v === 'object' && !Array.isArray(v)) return Object.entries(v).flatMap(([k, c]) => bad(c, [...path, k]))
      return [path.join('.')]
    }
    for (const f of SETTING_FIELDS) expect([f.path.join('.'), bad(set({}, f.path, HostConfig as unknown as S, f.default))]).toEqual([f.path.join('.'), []])
  })

  it('tier defaults still resolve to 6 / 4 / 2 with notes', () => {
    const c = plainConfig(Config({} as never)) as unknown as { tiers: Record<'cheap' | 'standard' | 'strong', { maxConcurrent: number; note: string }> }
    expect([c.tiers.cheap.maxConcurrent, c.tiers.standard.maxConcurrent, c.tiers.strong.maxConcurrent]).toEqual([6, 4, 2])
    expect(c.tiers.strong.note).toContain('Pro')
    const partial = plainConfig(Config({ tiers: { cheap: { maxConcurrent: 5 } } } as never)) as unknown as { tiers: Record<'cheap' | 'standard' | 'strong', { maxConcurrent: number; note: string }> }
    expect([partial.tiers.cheap.maxConcurrent, partial.tiers.standard.maxConcurrent, partial.tiers.cheap.note.length > 0]).toEqual([5, 4, true])
  })
})
