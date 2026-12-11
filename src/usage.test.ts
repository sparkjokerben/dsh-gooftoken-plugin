import { describe, expect, it, vi } from 'vitest'

import { fetchGatewayUsage, GatewayUsageError } from './usage'

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('gateway usage', () => {
  it('reads subscription allowance and the pay-as-you-go wallet together', async () => {
    const fetch = vi.fn(async () => response({
      mode: 'subscription',
      isValid: true,
      planName: 'Subscription',
      unit: 'CNY',
      remaining: 1888,
      balance: 12.5,
      reward_balance: 3.5,
      available_balance: 16,
      tier: {
        tier_code: 'max_20x',
        tier_name: 'Max 20x',
        tier_rank: 5,
        five_hour_enabled: false,
        weekly_enabled: true,
        monthly_enabled: true,
        quota_5h_cny: 0,
        quota_weekly_cny: 1888,
        weekly_used_cny: 12,
        quota_monthly_cny: 3888,
        monthly_used_cny: 0.02,
        quota_remaining_cny: 3887.98,
        quota_window_start: '2026-12-04T08:00:00+08:00',
        quota_window_end: '2027-01-04T08:00:00+08:00',
        weekly_window_start: '2026-12-11T08:00:00+08:00',
        weekly_window_end: '2026-12-18T08:00:00+08:00',
        expires_at: '2027-01-04T08:00:00+08:00',
      },
      usage: { today: { actual_cost_cny: 1.25 }, total: { actual_cost_cny: 20 } },
    }))

    const usage = await fetchGatewayUsage('https://code.example.com/', 'sk-test', { fetch })
    expect(fetch).toHaveBeenCalledWith(
      'https://code.example.com/v1/usage',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer sk-test' }) }),
    )
    expect(usage.mode).toBe('subscription')
    expect(usage.tier?.tierCode).toBe('max_20x')
    expect(usage.tier?.quotaMonthlyCny).toBe(3888)
    expect(usage.tier?.monthlyUsedCny).toBeCloseTo(0.02)
    expect(usage.tier?.weeklyWindowEnd).toBe('2026-12-18T08:00:00+08:00')
    expect(usage.balance).toBe(12.5)
    expect(usage.rewardBalance).toBe(3.5)
    expect(usage.availableBalance).toBe(16)
    expect(usage.todayCostCny).toBe(1.25)
    expect(usage.totalCostCny).toBe(20)
  })

  it('reads wallet mode and derives the available balance when the gateway omits it', async () => {
    const fetch = vi.fn(async () => response({
      mode: 'unrestricted',
      isValid: true,
      planName: 'Wallet',
      unit: 'CNY',
      remaining: 4,
      balance: -1,
      reward_balance: 5,
    }))
    const usage = await fetchGatewayUsage('https://code.example.com', 'sk-test', { fetch })
    expect(usage.mode).toBe('unrestricted')
    expect(usage.availableBalance).toBe(4)
    expect(usage.tier).toBeUndefined()
  })

  it('rejects keys the gateway refuses', async () => {
    const fetch = vi.fn(async () => response({ error: 'unauthorized' }, 401))
    await expect(fetchGatewayUsage('https://code.example.com', 'sk-bad', { fetch })).rejects.toMatchObject({
      name: 'GatewayUsageError',
      status: 401,
    })
  })

  it('rejects malformed bodies', async () => {
    const fetch = vi.fn(async () => new Response('not json', { status: 200 }))
    await expect(fetchGatewayUsage('https://code.example.com', 'sk-test', { fetch })).rejects.toBeInstanceOf(GatewayUsageError)
  })

  it('maps transport failures to a readable error', async () => {
    const fetch = vi.fn(async () => {
      throw new Error('connection reset')
    })
    await expect(fetchGatewayUsage('https://code.example.com', 'sk-test', { fetch })).rejects.toThrow('connection reset')
  })
})
