/**
 * Batch 4 of the zh/en work: plugin title and description per language, and the log lines that used
 * to be written in one language only. Also checks that the bundle ships no presets.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { StatusPublisher } from '../src/panel.ts'
import { UsageStore } from '../src/usage.ts'

const root = join(import.meta.dirname, '..')
const CJK = /[\u3400-\u9fff\uff00-\uffef]/
const readJson = (file: string): any => JSON.parse(readFileSync(join(root, file), 'utf8'))

describe('plugin metadata', () => {
  it('ships locale/en.json and locale/zh.json with a title and a description', () => {
    for (const lang of ['en', 'zh']) {
      const meta = readJson(`locale/${lang}.json`).meta
      expect(typeof meta.title).toBe('string')
      expect(meta.title.length).toBeGreaterThan(0)
      expect(typeof meta.description).toBe('string')
      expect(meta.description.length).toBeGreaterThan(0)
    }
    const en = readJson('locale/en.json').meta
    const zh = readJson('locale/zh.json').meta
    expect(en.title).toBe('dsh-swarm')
    expect(en.description).toBe(readJson('package.json').description)
    expect(CJK.test(en.description)).toBe(false)
    expect(CJK.test(zh.title)).toBe(true)
    expect(CJK.test(zh.description)).toBe(true)
  })

  it('exports and packs the locale files', () => {
    const pkg = readJson('package.json')
    expect(pkg.exports['./locale/*.json']).toBe('./locale/*.json')
    expect(pkg.files).toContain('locale')
  })
})

describe('bundle', () => {
  it('patches only the Host row and ships no presets', () => {
    const pkg = readJson('package.json')
    expect(pkg.dsh.bundle.patch).toEqual(['./cordis.patch.yml'])
    expect(Object.keys(pkg.exports).some((k: string) => k.startsWith('./presets'))).toBe(false)
    expect(pkg.files).not.toContain('presets')
    expect(readFileSync(join(root, 'cordis.patch.yml'), 'utf8')).not.toMatch(/dsh-agent-preset/)
  })
})

describe('log lines follow config.language', () => {
  it('the panel publisher warns in the configured language', async () => {
    const run = async (language: 'zh' | 'en') => {
      const warnings: string[] = []
      const pub = new StatusPublisher({ debounceMs: 1, appender: () => {}, language, warn: w => warnings.push(w), snapshot: () => { throw new Error('inactive context') } })
      await pub.publish('root-1')
      const off = new StatusPublisher({ debounceMs: 1, appender: Promise.resolve(undefined), language, warn: w => warnings.push(w), snapshot: () => undefined })
      await off.publish('root-1')
      return warnings
    }
    const en = await run('en')
    expect(en).toHaveLength(2)
    expect(en[0]).toContain('panel snapshot for root-1 failed')
    expect(en[1]).toContain('session panel disabled')
    expect(en.some(w => CJK.test(w))).toBe(false)
    const zh = await run('zh')
    expect(zh).toHaveLength(2)
    expect(zh[0]).toContain('面板快照')
    expect(zh[1]).toContain('会话面板已停用')
  })

  it('the usage store warns about a corrupt file in the configured language', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarm-i18n4-'))
    const file = join(dir, 'usage.json')
    writeFileSync(file, '{ not json', 'utf8')
    const lines: Record<string, string[]> = { en: [], zh: [] }
    for (const language of ['en', 'zh'] as const) await new UsageStore(file, m => lines[language]!.push(m), language).ready()
    expect(lines.en![0]).toContain('is corrupt')
    expect(lines.en![0]).toContain('starting empty')
    expect(CJK.test(lines.en![0]!.replace(file, ''))).toBe(false)
    expect(lines.zh![0]).toContain('已损坏')
  })
})
