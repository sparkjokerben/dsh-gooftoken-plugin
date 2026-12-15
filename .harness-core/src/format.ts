/** Human-readable text used by CLIs, status lines and simple panels. */
import { GOOFTOKEN_SEARCH_MODEL } from './constants.js'
import { groupModels, modelOptionLabel, type GatewayModel } from './models.js'
import type { SearchResponse } from './search.js'
import type { AccountRecord, LoginChallenge, ModelSelection, StatusSnapshot } from './types.js'
import type { GatewayUsage } from './usage.js'

export function cny(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—'
  return `¥${value.toFixed(2)}`
}

export function usedPercent(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((used / limit) * 100)))
}

export function countdown(seconds: number): string {
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`
  if (minutes > 0) return `${minutes} 分钟`
  return '不到 1 分钟'
}

export function resetIn(end: string, now = Date.now()): string {
  if (!end) return ''
  const endMs = Date.parse(end)
  if (!Number.isFinite(endMs)) return ''
  const seconds = Math.floor((endMs - now) / 1_000)
  return seconds > 0 ? `${countdown(seconds)}后重置` : ''
}

function expiryText(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime()) || date.getUTCFullYear() <= 1) return ''
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function formatAccount(account: AccountRecord | undefined): string[] {
  if (!account) return []
  const lines: string[] = []
  const name = account.name || account.email || (account.userId ? `用户 ${account.userId}` : '')
  if (name) lines.push(`账号：${name}`)
  if (account.email) lines.push(`邮箱：${account.email}`)
  if (account.tierName || account.tierCode) lines.push(`档位：${account.tierName || account.tierCode}`)
  if (account.keyName) lines.push(`Key：${account.keyName}（${account.keySource === 'manual' ? '手动' : '自动签发'}）`)
  return lines
}

export function formatUsage(usage: GatewayUsage, now = Date.now()): string[] {
  const lines: string[] = []
  const tier = usage.tier
  const title = tier?.tierName || tier?.tierCode || usage.planName || usage.mode
  lines.push(`GoofToken 额度${title ? ` · ${title}` : ''}`)
  if (!usage.valid) lines.push('状态：Key 当前不可用')
  if (tier) {
    if (tier.weeklyEnabled) {
      const percent = usedPercent(tier.weeklyUsedCny, tier.quotaWeeklyCny)
      lines.push(`每周窗口：已用 ${percent}%（${cny(tier.weeklyUsedCny)} / ${cny(tier.quotaWeeklyCny)}）${resetIn(tier.weeklyWindowEnd, now) ? ` · ${resetIn(tier.weeklyWindowEnd, now)}` : ''}`)
    }
    if (tier.monthlyEnabled) {
      const percent = usedPercent(tier.monthlyUsedCny, tier.quotaMonthlyCny)
      lines.push(`每月窗口：已用 ${percent}%（${cny(tier.monthlyUsedCny)} / ${cny(tier.quotaMonthlyCny)}）${resetIn(tier.quotaWindowEnd, now) ? ` · ${resetIn(tier.quotaWindowEnd, now)}` : ''}`)
    }
    if (tier.fiveHourEnabled) lines.push(`5 小时剩余：${cny(tier.quota5hCny)}（滑动窗口）`)
    if (tier.expiresAt) lines.push(`档位到期：${expiryText(tier.expiresAt)}`)
  }
  if (usage.availableBalance !== undefined || usage.balance !== undefined || usage.rewardBalance !== undefined) {
    lines.push(`按量余额：${cny(usage.availableBalance ?? (usage.balance ?? 0) + (usage.rewardBalance ?? 0))}（钱包 ${cny(usage.balance)} · 返利 ${cny(usage.rewardBalance)}）`)
  }
  if (usage.keyQuota) lines.push(`Key 额度：${cny(usage.keyQuota.used)} / ${cny(usage.keyQuota.limit)}`)
  if (usage.todayCostCny !== undefined || usage.totalCostCny !== undefined) {
    lines.push(`今日消费：${cny(usage.todayCostCny)} · 累计：${cny(usage.totalCostCny)}`)
  }
  return lines
}

export function formatLoginChallenge(challenge: LoginChallenge): string[] {
  return [
    '需要登录 GoofToken。',
    `打开授权页：${challenge.authorizationUrl}`,
    `确认代码：${challenge.userCode}`,
    '在浏览器中确认后，本次登录会自动完成。',
  ]
}

export function formatStatus(status: StatusSnapshot): string[] {
  const lines: string[] = []
  lines.push(status.loggedIn ? 'GoofToken：已登录' : 'GoofToken：未登录')
  lines.push(...formatAccount(status.account))
  if (status.credential) {
    lines.push(`网关：${status.credential.gatewayBaseUrl}`)
    if (!status.account?.keyName) {
      lines.push(`Key：${status.credential.keyName || '已保存'}（${status.credential.source === 'manual' ? '手动' : '自动签发'}）`)
    }
  }
  if (status.selection) {
    lines.push(`已选模型：${status.selection.ids.length} 个，默认 ${status.selection.defaultModel}`)
  }
  if (status.loginPending) {
    lines.push(`登录待确认，过期时间：${new Date(status.loginExpiresAt).toLocaleString()}`)
  }
  if (status.statePath) lines.push(`状态文件：${status.statePath}`)
  return lines
}

export function formatModelCatalog(models: readonly GatewayModel[], selection?: ModelSelection): string[] {
  const selected = new Set(selection?.ids ?? [])
  const lines: string[] = []
  for (const group of groupModels(models)) {
    lines.push(modelOptionLabel(group))
    for (const grade of group.grades) {
      const id = group.ids.get(grade)
      if (!id) continue
      const suffix = group.suffixes.get(grade) ?? ''
      const label = suffix ? `档位 ${grade}（${suffix}）` : grade === 0 ? '默认' : `档位 ${grade}`
      lines.push(`  ${selected.has(id) ? '✓' : ' '} ${label.padEnd(16)} ${id}`)
    }
  }
  return lines
}

export function formatModelCatalogIds(models: readonly GatewayModel[], selection?: ModelSelection): string[] {
  const selected = new Set(selection?.ids ?? [])
  return models.map(model => `${selected.has(model.id) ? '*' : ' '} ${model.id}`)
}

export function formatSearchResults(response: SearchResponse): string {
  if (response.results.length === 0) return `未找到「${response.query}」的网页结果。`
  const lines = [`GoofToken 搜索：${response.query}`]
  response.results.forEach((result, index) => {
    lines.push(`${index + 1}. ${result.title}`)
    lines.push(`   ${result.url}`)
    if (result.snippet) lines.push(`   ${result.snippet}`)
    if (result.pageAge) lines.push(`   ${result.pageAge}`)
  })
  lines.push(`（模型：${GOOFTOKEN_SEARCH_MODEL}）`)
  return lines.join('\n')
}

/** Compact one-line quota summary for status bars / status lines. */
export function compactStatusLine(usage: GatewayUsage | undefined, account?: AccountRecord): string {
  if (!usage) {
    return account?.tierName ? `GoofToken ${account.tierName}` : 'GoofToken'
  }
  const tier = usage.tier
  const parts = [`GoofToken ${tier?.tierName || tier?.tierCode || usage.planName || ''}`.trim()]
  if (tier?.weeklyEnabled && tier.quotaWeeklyCny > 0) {
    parts.push(`周 ${usedPercent(tier.weeklyUsedCny, tier.quotaWeeklyCny)}%`)
  }
  if (tier?.monthlyEnabled && tier.quotaMonthlyCny > 0) {
    parts.push(`月 ${usedPercent(tier.monthlyUsedCny, tier.quotaMonthlyCny)}%`)
  }
  if (tier?.fiveHourEnabled) parts.push(`5h ${cny(tier.quota5hCny)}`)
  if (usage.availableBalance !== undefined) parts.push(`余额 ${cny(usage.availableBalance)}`)
  return parts.join(' · ')
}
