import type { PanelKey } from './locales.js'

export type Translate = (key: PanelKey, values?: Record<string, string | number>) => string

export function countdown(seconds: number, t: Translate): string {
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  if (days > 0) return t('countdownDaysHours', { days, hours })
  if (hours > 0) return t('countdownHoursMinutes', { hours, minutes })
  if (minutes > 0) return t('countdownMinutes', { minutes })
  return t('countdownLessThanMinute')
}

export function resetIn(end: string, t: Translate, now: number): string {
  if (!end) return ''
  const endMs = Date.parse(end)
  if (!Number.isFinite(endMs)) return ''
  const seconds = Math.floor((endMs - now) / 1_000)
  if (seconds <= 0) return ''
  return t('resetsIn', { value: countdown(seconds, t) })
}

export function usedPercent(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((used / limit) * 100)))
}

export function expiryText(value: string, t: Translate): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime()) || date.getUTCFullYear() <= 1) return ''
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return t('monthDayTime', { month: date.getMonth() + 1, day: date.getDate(), time })
}
