import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const MAX_ICON_BYTES = 256 * 1024

function readJson(relative: string): any {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), 'utf8'))
}

describe('package metadata', () => {
  it('declares a bounded vector icon', () => {
    const manifest = readJson('package.json')
    expect(manifest.icon).toBe('./assets/icon.svg')
    const bytes = readFileSync(fileURLToPath(new URL(`../${manifest.icon}`, import.meta.url)))
    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_ICON_BYTES)
    const svg = bytes.toString('utf8')
    expect(svg).toContain('<svg')
    expect(svg).not.toContain('data:image/png')
  })

  it('ships a derived PNG icon', () => {
    const png = readFileSync(fileURLToPath(new URL('../assets/icon.png', import.meta.url)))
    expect(png.byteLength).toBeLessThanOrEqual(MAX_ICON_BYTES)
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG')
  })

  it('ships English and Chinese plugin metadata', () => {
    for (const locale of ['en', 'zh']) {
      const meta = readJson(`locale/${locale}.json`).meta
      expect(meta.title.trim().length).toBeGreaterThan(0)
      expect(meta.description.trim().length).toBeGreaterThan(20)
    }
  })

  it('declares a detail document that exists per locale', () => {
    for (const locale of ['en', 'zh']) {
      const meta = readJson(`locale/${locale}.json`).meta
      expect(meta.detail).toBe(locale === 'zh' ? 'docs/DETAIL.zh.md' : 'docs/DETAIL.md')
      const text = readFileSync(fileURLToPath(new URL(`../${meta.detail}`, import.meta.url)), 'utf8')
      expect(text.trim().length).toBeGreaterThan(0)
    }
  })

  it('exports runtime, client, crypto, locale and icon resources', () => {
    const manifest = readJson('package.json')
    expect(manifest.exports['.']).toBeDefined()
    expect(manifest.exports['./client']).toBeDefined()
    expect(manifest.exports['./crypto']).toBeDefined()
    expect(manifest.exports['./locale/*.json']).toBe('./locale/*.json')
    expect(manifest.exports['./icon']).toBe('./assets/icon.svg')
    expect(manifest.dsh.bundle.patch).toBe('./cordis.patch.yml')
    expect(manifest.dsh.client.platform).toBe('web')
    expect(manifest.dsh.client.inject).toContain('@deepseek-ai/dsh-client-ui-layout')
    expect(manifest.dsh.client.inject).toContain('@deepseek-ai/dsh-client-ui-sidebar')
    for (const file of ['lib', 'locale', 'docs', 'assets', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
      expect(manifest.files).toContain(file)
    }
  })

  it('keeps the bundle patch minimal', () => {
    const patch = readFileSync(fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)), 'utf8')
    expect(patch).toContain("name: '@gooftoken/dsh-gooftoken-plugin'")
    expect(patch).not.toMatch(/disabled:/)
    expect(patch).not.toMatch(/config:/)
  })
})
