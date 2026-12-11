/** GoofToken gateway billing introspection (`GET /v1/usage`). */

export interface GatewayUsageTier {
  tierCode: string
  tierName: string
  tierRank: number
  fiveHourEnabled: boolean
  weeklyEnabled: boolean
  monthlyEnabled: boolean
  /** Remaining 5-hour allowance (the gateway reports this window as remaining CNY). */
  quota5hCny: number
  quotaWeeklyCny: number
  weeklyUsedCny: number
  quotaMonthlyCny: number
  monthlyUsedCny: number
  quotaRemainingCny: number
  quotaWindowStart: string
  quotaWindowEnd: string
  weeklyWindowStart: string
  weeklyWindowEnd: string
  expiresAt: string
}

export interface GatewayUsage {
  mode: 'subscription' | 'unrestricted' | 'quota_limited' | string
  valid: boolean
  planName: string
  unit: string
  remaining?: number
  /** Pay-as-you-go wallet pools; present in balance mode and (with a current Host) in subscription mode too. */
  balance?: number
  rewardBalance?: number
  availableBalance?: number
  tier?: GatewayUsageTier
  keyQuota?: { limit: number; used: number; remaining: number; unit: string }
  todayCostCny?: number
  totalCostCny?: number
  observedAt: number
}

interface Dict {
  [key: string]: unknown
}

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readBoolean(value: unknown): boolean {
  return value === true
}

function readCny(value: unknown): number {
  return readNumber(value) ?? 0
}

function parseTier(value: unknown): GatewayUsageTier | undefined {
  if (!isDict(value)) return undefined
  return {
    tierCode: readString(value.tier_code) ?? '',
    tierName: readString(value.tier_name) ?? '',
    tierRank: readNumber(value.tier_rank) ?? 0,
    fiveHourEnabled: readBoolean(value.five_hour_enabled),
    weeklyEnabled: readBoolean(value.weekly_enabled),
    monthlyEnabled: readBoolean(value.monthly_enabled),
    quota5hCny: readCny(value.quota_5h_cny),
    quotaWeeklyCny: readCny(value.quota_weekly_cny),
    weeklyUsedCny: readCny(value.weekly_used_cny),
    quotaMonthlyCny: readCny(value.quota_monthly_cny),
    monthlyUsedCny: readCny(value.monthly_used_cny),
    quotaRemainingCny: readCny(value.quota_remaining_cny),
    quotaWindowStart: readString(value.quota_window_start) ?? '',
    quotaWindowEnd: readString(value.quota_window_end) ?? '',
    weeklyWindowStart: readString(value.weekly_window_start) ?? '',
    weeklyWindowEnd: readString(value.weekly_window_end) ?? '',
    expiresAt: readString(value.expires_at) ?? '',
  }
}

function parseKeyQuota(value: unknown): GatewayUsage['keyQuota'] {
  if (!isDict(value)) return undefined
  return {
    limit: readCny(value.limit),
    used: readCny(value.used),
    remaining: readCny(value.remaining),
    unit: readString(value.unit) ?? 'CNY',
  }
}

/** Read one cost value from the gateway usage summary. */
function costOf(value: unknown): number | undefined {
  if (!isDict(value)) return undefined
  return readNumber(value.actual_cost_cny) ?? readNumber(value.cost)
}

export class GatewayUsageError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'GatewayUsageError'
    this.status = status
  }
}

/**
 * Fetch the account's billing state with an AI API key.
 * @param gatewayBaseUrl Gateway root without `/v1`.
 * @param apiKey The account's DSH API key.
 * @param options Fetch/timeout overrides for tests.
 * @returns Normalized subscription quota, pay-as-you-go balance, and today's spend.
 */
export async function fetchGatewayUsage(
  gatewayBaseUrl: string,
  apiKey: string,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<GatewayUsage> {
  const fetchImpl = options.fetch ?? globalThis.fetch
  const url = `${gatewayBaseUrl.replace(/\/+$/, '')}/v1/usage`
  let response: Response
  try {
    response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new GatewayUsageError(`读取 GoofToken 额度失败：${message}`)
  }
  if (response.status === 401 || response.status === 403) {
    throw new GatewayUsageError('AI API Key 无法读取额度，请重新登录或重新签发 Key。', response.status)
  }
  if (!response.ok) {
    throw new GatewayUsageError(`读取 GoofToken 额度失败（HTTP ${response.status}）。`, response.status)
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new GatewayUsageError('GoofToken 额度接口返回了无法识别的结果。', response.status)
  }
  if (!isDict(payload)) throw new GatewayUsageError('GoofToken 额度接口返回了无法识别的结果。', response.status)

  const usage = isDict(payload.usage) ? payload.usage : undefined
  const today = usage ? costOf(usage.today) : undefined
  const total = usage ? costOf(usage.total) : undefined
  const mode = readString(payload.mode) ?? 'unknown'
  const tier = parseTier(payload.tier)
  const balance = readNumber(payload.balance)
  const available = readNumber(payload.available_balance)
    ?? (balance !== undefined || readNumber(payload.reward_balance) !== undefined
      ? (balance ?? 0) + (readNumber(payload.reward_balance) ?? 0)
      : undefined)

  return {
    mode,
    valid: payload.isValid !== false,
    planName: readString(payload.planName) ?? '',
    unit: readString(payload.unit) ?? 'CNY',
    remaining: readNumber(payload.remaining),
    balance,
    rewardBalance: readNumber(payload.reward_balance),
    availableBalance: available,
    tier,
    keyQuota: parseKeyQuota(payload.quota),
    todayCostCny: today,
    totalCostCny: total,
    observedAt: Date.now(),
  }
}
