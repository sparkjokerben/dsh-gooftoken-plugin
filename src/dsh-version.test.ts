import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { resolveDshVersion } from './dsh-version.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('resolveDshVersion', () => {
  it('prefers DSH_VERSION from the environment', () => {
    expect(resolveDshVersion(undefined, { DSH_VERSION: '0.3.0' })).toBe('0.3.0')
  })

  it('reads the version from the profile install anchor', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-version-'))
    dirs.push(dir)
    const anchor = join(dir, 'package.json')
    writeFileSync(anchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.5' }))
    const ctx = { get: (name: string) => (name === 'profileContext' ? { installAnchor: anchor } : undefined) }
    expect(resolveDshVersion(ctx, {})).toBe('0.2.2-rc.5')
  })

  it('falls back to unknown when no version source is available', () => {
    expect(resolveDshVersion({ get: () => undefined }, {})).toBe('unknown')
    expect(resolveDshVersion({ get: () => ({ installAnchor: '/missing/package.json' }) }, {})).toBe('unknown')
  })
})
