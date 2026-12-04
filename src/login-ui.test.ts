import { describe, expect, it } from 'vitest'
import { shouldOpenHostBrowser } from './login-ui'

describe('shouldOpenHostBrowser', () => {
  it('never opens a host browser for the WebUI', () => {
    expect(shouldOpenHostBrowser(true, true, {})).toBe(false)
    expect(shouldOpenHostBrowser(true, false, {})).toBe(false)
  })

  it('opens only for an interactive local terminal', () => {
    expect(shouldOpenHostBrowser(false, true, {})).toBe(true)
    expect(shouldOpenHostBrowser(false, false, {})).toBe(false)
    expect(shouldOpenHostBrowser(false, true, { CI: '1' })).toBe(false)
    expect(shouldOpenHostBrowser(false, true, { SSH_CONNECTION: 'x' })).toBe(false)
  })
})
