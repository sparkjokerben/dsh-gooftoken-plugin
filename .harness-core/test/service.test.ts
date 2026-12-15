import { describe, expect, it } from 'vitest'

import { GoofTokenService } from '../src/service.js'
import { createMemoryStore } from '../src/state.js'
import { createFakeFetch } from './helpers.js'

function serviceWith(fake: ReturnType<typeof createFakeFetch>, now = () => Date.now()) {
  return new GoofTokenService({
    harness: 'test',
    store: createMemoryStore(),
    fetch: fake.fetch,
    now,
    sleep: async () => undefined,
    config: { issuerUrl: 'https://issuer.test', gatewayUrl: 'https://gateway.test', requestTimeoutMs: 1_000 },
  })
}

describe('GoofTokenService', () => {
  it('runs device login, provisions a key and reads usage/models', async () => {
    const fake = createFakeFetch({
      token: [{ oauthError: 'authorization_pending' }, { access_token: 'at-1', refresh_token: 'rt-1', token_type: 'Bearer', expires_in: 3600 }],
    })
    const service = serviceWith(fake)
    const challenge = await service.beginLogin()
    expect(challenge.userCode).toBe('ABCD-EFGH')
    expect((await service.pollLogin()).status).toBe('pending')
    const poll = await service.pollLogin()
    expect(poll.status).toBe('authorized')
    if (poll.status !== 'authorized') throw new Error('unreachable')
    expect(poll.grant.accessToken).toBe('at-1')

    const credentials = await service.ensureCredentials()
    expect(credentials.key).toBe('sk-test')
    expect(credentials.gatewayBaseUrl).toBe('https://gateway.test')

    const usage = await service.usage()
    expect(usage.tier?.tierName).toBe('Pro')

    const models = await service.models()
    expect(models).toHaveLength(3)
    const selection = await service.saveSelection(['deepseek-v4.1-pro-standard', 'claude-sonnet-5-standard'], 'claude-sonnet-5-standard')
    expect(selection.defaultModel).toBe('claude-sonnet-5-standard')
    expect((await service.status()).selection?.ids).toHaveLength(2)

    const search = await service.search('go 1.23')
    expect(search.results[0]?.title).toBe('Go 1.23')
  })

  it('uses the harness default client id for device requests', async () => {
    const fake = createFakeFetch({})
    const service = new GoofTokenService({
      harness: 'opencode',
      store: createMemoryStore(),
      fetch: fake.fetch,
      sleep: async () => undefined,
      config: { issuerUrl: 'https://issuer.test', gatewayUrl: 'https://gateway.test' },
    })
    expect(service.config.clientId).toBe('opencode-gooftoken-plugin')
    await service.beginLogin()
    expect(new URLSearchParams(fake.requests[0]!.body).get('client_id')).toBe('opencode-gooftoken-plugin')
  })

  it('refreshes an expiring grant and saves the rotated token', async () => {
    const now = () => 1_000_000
    const fake = createFakeFetch({
      token: [{ access_token: 'at-new', refresh_token: 'rt-new', token_type: 'Bearer', expires_in: 3600 }],
    })
    const store = createMemoryStore({
      version: 1,
      grant: {
        issuer: 'https://issuer.test', clientId: 'dsh-gooftoken-plugin', accessToken: 'at-old', refreshToken: 'rt-old', expiresAt: now() + 10_000,
      },
    })
    const service = new GoofTokenService({
      harness: 'test', store, fetch: fake.fetch, now, sleep: async () => undefined,
      config: { issuerUrl: 'https://issuer.test', gatewayUrl: 'https://gateway.test' },
    })
    const grant = await service.ensureGrant()
    expect(grant.accessToken).toBe('at-new')
    expect((await store.read()).grant?.refreshToken).toBe('rt-new')
  })

  it('supports manual keys and logs out', async () => {
    const fake = createFakeFetch({})
    const store = createMemoryStore()
    const service = new GoofTokenService({
      harness: 'test', store, fetch: fake.fetch, sleep: async () => undefined,
      config: { issuerUrl: 'https://issuer.test', gatewayUrl: 'https://gateway.test' },
    })
    await service.setManualCredential('sk-manual')
    expect((await service.status()).credential?.source).toBe('manual')
    expect((await service.getState()).credential?.value).toBe('sk-manual')
    await service.logout()
    expect(await store.read()).toEqual({ version: 1 })
  })

  it('keeps a pending login on a token endpoint 5xx', async () => {
    const fake = createFakeFetch({ token: [500] })
    const service = serviceWith(fake)
    await service.beginLogin()
    const poll = await service.pollLogin()
    expect(poll.status).toBe('error')
    if (poll.status !== 'error') throw new Error('unreachable')
    expect(poll.retryable).toBe(true)
    expect((await service.getState()).pendingLogin).toBeDefined()
  })

  it('does not clear a grant when refresh hits a transient 5xx', async () => {
    const now = () => 1_000_000
    const fake = createFakeFetch({ token: [500] })
    const store = createMemoryStore({
      version: 1,
      grant: {
        issuer: 'https://issuer.test', clientId: 'dsh-gooftoken-plugin', accessToken: 'at-old', refreshToken: 'rt-old', expiresAt: now() + 10_000,
      },
    })
    const service = new GoofTokenService({
      harness: 'test', store, fetch: fake.fetch, now, sleep: async () => undefined,
      config: { issuerUrl: 'https://issuer.test', gatewayUrl: 'https://gateway.test' },
    })
    await expect(service.ensureGrant()).rejects.toMatchObject({ code: 'OIDC_NETWORK' })
    expect((await store.read()).grant?.accessToken).toBe('at-old')
  })

  it('reports retryable transient failures without dropping the login', async () => {
    const fake = createFakeFetch({ token: [new Error('network down')] })
    const service = serviceWith(fake)
    await service.beginLogin()
    const poll = await service.pollLogin()
    expect(poll.status).toBe('error')
    if (poll.status !== 'error') throw new Error('unreachable')
    expect(poll.retryable).toBe(true)
    expect((await service.getState()).pendingLogin).toBeDefined()
  })
})
