import type { GatewayModel } from '../src/models.js'

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export interface FakeEndpoints {
  device?: unknown
  token?: unknown[]
  userinfo?: unknown
  provision?: unknown
  usage?: unknown
  models?: unknown
  search?: unknown
}

export interface RecordedRequest {
  url: string
  method: string
  headers: Headers
  body: string
}

/** Route fake fetch by path; token responses are consumed in order. */
export function createFakeFetch(endpoints: FakeEndpoints): { fetch: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = []
  let tokenIndex = 0
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? init.body : ''
    requests.push({ url, method, headers, body })
    if (url.includes('/oidc/oauth2/device_authorization')) {
      return jsonResponse(endpoints.device ?? {
        device_code: 'device-1',
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://www.gooftoken.cloud/oidc/device',
        verification_uri_complete: 'https://www.gooftoken.cloud/oidc/device?user_code=ABCD-EFGH',
        expires_in: 600,
        interval: 1,
      })
    }
    if (url.includes('/oidc/oauth2/token')) {
      const next = endpoints.token?.[tokenIndex] ?? endpoints.token?.[endpoints.token?.length - 1]
      tokenIndex += 1
      if (next instanceof Error) throw next
      if (typeof next === 'number') return jsonResponse({ error: 'server_error' }, next)
      if (next && typeof next === 'object' && (next as { oauthError?: string }).oauthError) {
        return jsonResponse({ error: (next as { oauthError?: string }).oauthError }, 400)
      }
      return jsonResponse(next ?? {
        access_token: 'at-1',
        refresh_token: 'rt-1',
        token_type: 'Bearer',
        expires_in: 3600,
      })
    }
    if (url.includes('/oidc/oauth2/userinfo')) {
      return jsonResponse(endpoints.userinfo ?? { sub: 'sub-1', email: 'user@example.com', name: 'Goof User' })
    }
    if (url.includes('/api/v1/dsh/account/provision')) {
      return jsonResponse(endpoints.provision ?? {
        code: 0,
        data: {
          account: { user_id: 7, email: 'user@example.com', name: 'Goof User', tier_code: 'pro', tier_name: 'Pro' },
          gateway: { base_url: 'https://gateway.test', models_path: '/v1/models' },
          search: { provider: 'deepseek-official', base_url: 'https://gateway.test/v1' },
          api_key: { id: 9, name: 'dsh-gooftoken-plugin', value: 'sk-test', reused: true },
        },
      })
    }
    if (url.endsWith('/v1/usage')) {
      return jsonResponse(endpoints.usage ?? {
        mode: 'subscription',
        isValid: true,
        planName: 'Pro',
        tier: {
          tier_code: 'pro', tier_name: 'Pro', tier_rank: 3,
          five_hour_enabled: true, weekly_enabled: true, monthly_enabled: true,
          quota_5h_cny: 12.5, quota_weekly_cny: 100, weekly_used_cny: 42,
          quota_monthly_cny: 300, monthly_used_cny: 90,
          quota_remaining_cny: 12.5,
          weekly_window_end: '2026-12-20T00:00:00Z',
          quota_window_end: '2027-01-01T00:00:00Z',
          expires_at: '2027-01-01T00:00:00Z',
        },
        balance: 10, reward_balance: 2, available_balance: 12,
        usage: { today: { actual_cost_cny: 1.5 }, total: { actual_cost_cny: 20 } },
      })
    }
    if (url.endsWith('/v1/models')) {
      return jsonResponse(endpoints.models ?? {
        object: 'list',
        data: [
          { id: 'deepseek-v4.1-pro-standard', base_model: 'deepseek-v4.1-pro', grade: 2, grade_suffix: '-standard', display_name: 'DeepSeek V4.1 Pro', owned_by: 'deepseek' },
          { id: 'deepseek-v4.1-pro-lite', base_model: 'deepseek-v4.1-pro', grade: 1, grade_suffix: '-lite', display_name: 'DeepSeek V4.1 Pro', owned_by: 'deepseek' },
          { id: 'claude-sonnet-5-standard', base_model: 'claude-sonnet-5', grade: 2, grade_suffix: '-standard', display_name: 'Claude Sonnet 5', owned_by: 'anthropic', modalities: { input: ['text', 'image'] } },
        ],
      })
    }
    if (url.endsWith('/v1/messages')) {
      return jsonResponse(endpoints.search ?? {
        model: 'gt-search',
        content: [
          { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'go 1.23' } },
          {
            type: 'web_search_tool_result',
            tool_use_id: 'srvtoolu_1',
            content: [{ type: 'web_search_result', url: 'https://go.dev/blog/go1.23', title: 'Go 1.23', snippet: 'release notes', page_age: '2026-01-02' }],
          },
        ],
      })
    }
    return jsonResponse({ error: 'not found' }, 404)
  }) as typeof fetch
  return { fetch: fetchImpl, requests }
}

export const catalog: GatewayModel[] = [
  { id: 'deepseek-v4.1-pro-standard', baseModel: 'deepseek-v4.1-pro', grade: 2, gradeSuffix: '-standard', displayName: 'DeepSeek V4.1 Pro', vendor: 'deepseek' },
  { id: 'deepseek-v4.1-pro-lite', baseModel: 'deepseek-v4.1-pro', grade: 1, gradeSuffix: '-lite', displayName: 'DeepSeek V4.1 Pro', vendor: 'deepseek' },
  { id: 'claude-sonnet-5-standard', baseModel: 'claude-sonnet-5', grade: 2, gradeSuffix: '-standard', displayName: 'Claude Sonnet 5', vendor: 'anthropic' },
]
