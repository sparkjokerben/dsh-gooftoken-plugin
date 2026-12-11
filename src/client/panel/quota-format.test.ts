import { describe, expect, it } from 'vitest'

import { format, zh } from './locales.js'
import { countdown, expiryText, resetIn, usedPercent, type Translate } from './quota-format.js'

const t: Translate = (key, values) => format(zh[key], values ?? {})

describe('quota formatting', () => {
  it('formats countdowns with at most two units', () => {
    expect(countdown(6 * 86_400 + 21 * 3_600, t)).toBe('6 天 21 小时')
    expect(countdown(3 * 3_600 + 25 * 60, t)).toBe('3 小时 25 分钟')
    expect(countdown(59 * 60, t)).toBe('59 分钟')
    expect(countdown(30, t)).toBe('不到 1 分钟')
  })

  it('prefixes the reset suffix and hides expired or missing windows', () => {
    const now = Date.parse('2026-12-11T11:00:00+08:00')
    expect(resetIn('2026-12-18T08:00:00+08:00', t, now)).toBe('6 天 21 小时后重置')
    expect(resetIn('2026-12-11T10:00:00+08:00', t, now)).toBe('')
    expect(resetIn('', t, now)).toBe('')
    expect(resetIn('not-a-date', t, now)).toBe('')
  })

  it('rounds used percentages and clamps them to 0-100', () => {
    expect(usedPercent(0.023, 3_888)).toBe(0)
    expect(usedPercent(1_944, 3_888)).toBe(50)
    expect(usedPercent(-1, 3_888)).toBe(0)
    expect(usedPercent(5_000, 3_888)).toBe(100)
    expect(usedPercent(1, 0)).toBe(0)
  })

  it('renders expiry in local time', () => {
    const local = new Date(2027, 0, 4, 8, 0).toISOString()
    expect(expiryText(local, t)).toBe('1月4日 08:00')
    expect(expiryText('', t)).toBe('')
    expect(expiryText('0001-01-01T00:00:00Z', t)).toBe('')
  })
})
