import { describe, expect, it, vi } from 'vitest'

import type { Grant } from './credentials'
import { provisionAccount, ProvisionError } from './provision'

const GRANT: Grant = {
  issuer: 'https://www.gooftoken.cloud',
  relay: 'wss://mp.goof.com.cn',
  clientId: 'dsh-gooftoken-plugin',
  nodeId: 'node-1',
  accessToken: 'at_1',
  refreshToken: 'ort_1',
  expiresAt: Date.now() + 3_600_000,
  domain: 'www.gooftoken.cloud',
}

function response(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })) as unknown as typeof fetch
}

const OK_BODY = {
  code: 0,
  message: 'success',
  data: {
    account: { user_id: 7, email: 'u@example.com', name: 'User', tier_code: 'pro', tier_name: 'Pro' },
    gateway: { base_url: 'https://code.gooftoken.cloud', models_path: '/v1/models' },
    search: { provider: 'deepseek-official', base_url: 'https://code.gooftoken.cloud/v1' },
    api_key: { id: 12, name: 'dsh-gooftoken-plugin', value: 'sk-test', reused: true },
  },
}

describe('provisionAccount', () => {
  it('calls the provisioning endpoint with the OIDC bearer and parses the result', async () => {
    const fetchImpl = response(OK_BODY)
    const result = await provisionAccount(GRANT, { fetch: fetchImpl })
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://www.gooftoken.cloud/api/v1/dsh/account/provision',
      expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer at_1' }) }),
    )
    expect(result.account.userId).toBe(7)
    expect(result.account.tierCode).toBe('pro')
    expect(result.gatewayBaseUrl).toBe('https://code.gooftoken.cloud')
    expect(result.searchBaseUrl).toBe('https://code.gooftoken.cloud/v1')
    expect(result.apiKey).toEqual({ id: 12, name: 'dsh-gooftoken-plugin', value: 'sk-test', reused: true })
  })

  it('maps unsupported, unauthorized and malformed responses', async () => {
    await expect(provisionAccount(GRANT, { fetch: response({}, 404) })).rejects.toMatchObject({
      code: 'PROVISION_UNSUPPORTED',
    })
    await expect(provisionAccount(GRANT, { fetch: response({}, 401) })).rejects.toMatchObject({
      code: 'PROVISION_UNAUTHORIZED',
    })
    await expect(provisionAccount(GRANT, { fetch: response({}, 429) })).rejects.toMatchObject({
      code: 'PROVISION_RATE_LIMITED',
    })
    await expect(provisionAccount(GRANT, { fetch: response({ code: 0, data: {} }, 200) })).rejects.toMatchObject({
      code: 'PROVISION_MALFORMED',
    })
    await expect(provisionAccount(GRANT, { fetch: response({ code: 500, message: 'nope' }, 200) })).rejects.toEqual(
      expect.objectContaining({ code: 'PROVISION_MALFORMED', message: 'nope' }),
    )
  })

  it('never puts the key in the error message', async () => {
    const error = await provisionAccount(GRANT, { fetch: response({ code: 0, message: 'bad', data: {} }, 200) })
      .then(() => undefined, (err: unknown) => err as ProvisionError)
    expect(error?.message ?? '').not.toContain('sk-test')
  })

  it('retries transient network failures', async () => {
    let calls = 0
    const fetchImpl = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new Error('ECONNRESET')
      return new Response(JSON.stringify(OK_BODY), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const result = await provisionAccount(GRANT, { fetch: fetchImpl, sleep: async () => undefined })
    expect(calls).toBe(2)
    expect(result.apiKey.value).toBe('sk-test')
  })

  it('gives up after exhausting retries', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNRESET')
    }) as unknown as typeof fetch
    const error = await provisionAccount(GRANT, { fetch: fetchImpl, sleep: async () => undefined })
      .then(() => undefined, (err: unknown) => err as ProvisionError)
    expect(error?.code).toBe('PROVISION_FAILED')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('does not retry HTTP rejections', async () => {
    const fetchImpl = response({}, 401)
    await expect(
      provisionAccount(GRANT, { fetch: fetchImpl, sleep: async () => undefined }),
    ).rejects.toMatchObject({ code: 'PROVISION_UNAUTHORIZED' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
