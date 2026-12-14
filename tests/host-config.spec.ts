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
    for (const f of SETTING_FIELDS) expect([f.path.join('.'), at(HostConfig as never, f.path)?.meta?.volatile]).toEqual([f.path.join('.'), true])
    // The plain schema is untouched, and a field outside the page stays ordinary.
    for (const f of SETTING_FIELDS) expect(at(Config as never, f.path)?.meta?.volatile).toBeFalsy()
    expect(at(HostConfig as never, ['profiles'])?.meta?.volatile).toBeFalsy()
    expect(at(HostConfig as never, ['leaderboards', 'livebench', 'cacheFile'])?.meta?.volatile).toBeFalsy()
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
})
