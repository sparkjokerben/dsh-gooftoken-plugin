import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Logger } from './config'
import type { CredentialStore, DeviceIdentity, Grant, PersistedState } from './credentials'
import { createOidcClient, type OidcClient } from './oidc'
import { TEST_CONFIG } from './test-config.js'

const CONFIG = TEST_CONFIG
const NOW = 1_700_000_000_000
const DEVICE_URL = 'https://www.example.com/oidc/oauth2/device_authorization'
const TOKEN_URL = 'https://www.example.com/oidc/oauth2/token'

const LOG: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

function memoryStore(initial: PersistedState = { pins: {} }): CredentialStore & { state: PersistedState } {
  let lock: Promise<unknown> = Promise.resolve()
  const store = {
    state: structuredClone(initial),
    async load() {
      return structuredClone(store.state)
    },
    async saveGrant(grant: Grant) {
      store.state.grant = structuredClone(grant)
    },
    async updateGrant(mutate: (current: Grant | undefined) => Promise<Grant | null | undefined>) {
      const task = lock.then(async () => {
        const current = store.state.grant === undefined ? undefined : structuredClone(store.state.grant)
        const next = await mutate(current)
        if (next === undefined) return current
        if (next === null) {
          delete store.state.grant
          return undefined
        }
        store.state.grant = structuredClone(next)
        return structuredClone(store.state.grant)
      })
      lock = task.then(() => undefined, () => undefined)
      return task
    },
    async saveIdentity(identity: DeviceIdentity) {
      store.state.identity = structuredClone(identity)
    },
    async saveNodeName(nodeName: string | undefined) {
      if (nodeName === undefined) delete store.state.nodeName
      else store.state.nodeName = nodeName
    },
    async setPin(peerId: string, hash: string) {
      store.state.pins[peerId] = hash
    },
    async clearPin(peerId: string) {
      delete store.state.pins[peerId]
    },
    async saveAccount() {},
    async clearAccount() {},
    async savePrefs() {},
    async clear() {
      store.state = { pins: {} }
    },
  }
  return store
}

function jsonResponse(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const DEVICE = {
  device_code: 'dc_1',
  user_code: 'BCDF-GHJK',
  verification_uri: 'https://www.example.com/oidc/device',
  verification_uri_complete: 'https://www.example.com/oidc/device?user_code=BCDF-GHJK',
  expires_in: 600,
  interval: 5,
}

/** 按端点路由的 fetch mock：device endpoint 固定返回设备码，token endpoint 按队列返回。 */
function deviceFetch(
  tokenResponses: Array<{ status?: number; payload: Record<string, unknown> }>,
  deviceResponse: Record<string, unknown> = DEVICE,
): typeof fetch {
  let index = 0
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if (url === DEVICE_URL) return jsonResponse(deviceResponse)
    if (url === TOKEN_URL) {
      const next = tokenResponses[Math.min(index, tokenResponses.length - 1)]
      index += 1
      return jsonResponse(next?.payload ?? {}, next?.status ?? 200)
    }
    throw new Error(`unexpected fetch: ${url}`)
  }) as unknown as typeof fetch
}

function callsOf(fetchMock: typeof fetch): Array<[string, RequestInit]> {
  return (fetchMock as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock.calls
}

const SUCCESS = {
  payload: { access_token: 'at_123', refresh_token: 'ort_123', token_type: 'Bearer', expires_in: 3600 },
}

const clients: OidcClient[] = []

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose()
  vi.useRealTimers()
})

function makeClient(
  store: CredentialStore,
  fetchImpl: typeof fetch,
  extra: { sleep?: (ms: number) => Promise<void> } = {},
): OidcClient {
  const client = createOidcClient({
    config: CONFIG,
    store,
    log: LOG,
    domain: 'example.com',
    nodeId: async () => 'node-test',
    fetch: fetchImpl,
    now: () => NOW,
    ...(extra.sleep ? { sleep: extra.sleep } : {}),
  })
  clients.push(client)
  return client
}

function tokenRequests(fetchMock: typeof fetch): URLSearchParams[] {
  return callsOf(fetchMock)
    .filter(([url]) => url === TOKEN_URL)
    .map(([, init]) => new URLSearchParams(String(init.body)))
}

describe('device authorization request', () => {
  it('starts the RFC 8628 device flow and exposes the user code', async () => {
    const fetchMock = deviceFetch([SUCCESS])
    const client = makeClient(memoryStore(), fetchMock)
    const login = await client.start()

    const [endpoint, init] = callsOf(fetchMock)[0]
    expect(endpoint).toBe(DEVICE_URL)
    const form = new URLSearchParams(String(init.body))
    expect(form.get('client_id')).toBe('dsh-gooftoken-plugin')
    expect(form.get('scope')).toContain('offline_access')

    expect(login.userCode).toBe('BCDF-GHJK')
    expect(login.authorizationUrl).toBe(DEVICE.verification_uri_complete)
    expect(login.expiresAt).toBe(NOW + 600_000)
    expect(client.pending()).toBe(login)

    login.cancel('cleanup')
    await expect(login.wait()).rejects.toMatchObject({ code: 'REMOTE_OIDC_CANCELLED' })
    expect(client.pending()).toBeNull()
  })

  it('surfaces device authorization rejections', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'invalid_client' }, 401)) as unknown as typeof fetch
    const client = makeClient(memoryStore(), fetchMock)
    await expect(client.start()).rejects.toMatchObject({
      code: 'REMOTE_OIDC_DEVICE_AUTHORIZATION_FAILED',
      oauthError: 'invalid_client',
      status: 401,
    })
    // 协议拒绝不重试。
    expect(callsOf(fetchMock)).toHaveLength(1)
  })

  it('retries transient device authorization failures', async () => {
    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new Error('ECONNRESET')
      return jsonResponse(DEVICE)
    }) as unknown as typeof fetch
    const client = makeClient(memoryStore(), fetchMock, { sleep: async () => undefined })
    const login = await client.start()
    expect(calls).toBe(2)
    expect(login.userCode).toBe(DEVICE.user_code)
    login.cancel('cleanup')
  })

  it('maps an interrupted response body to a retryable timeout', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => {
        throw new DOMException('body timed out', 'TimeoutError')
      },
    })) as unknown as typeof fetch
    const client = makeClient(memoryStore(), fetchMock, { sleep: async () => undefined })
    await expect(client.start()).rejects.toMatchObject({ code: 'REMOTE_OIDC_TIMEOUT' })
    expect(callsOf(fetchMock)).toHaveLength(3)
  })
})

describe('device code polling', () => {
  it('polls after the interval and stores the grant once approved', async () => {
    const store = memoryStore()
    const fetchMock = deviceFetch([{ payload: { error: 'authorization_pending' }, status: 400 }, SUCCESS])
    const client = makeClient(store, fetchMock)
    const login = await client.start()
    const waiting = login.wait()

    expect(tokenRequests(fetchMock)).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tokenRequests(fetchMock)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5_000)

    const grant = await waiting
    expect(grant).toMatchObject({
      issuer: CONFIG.issuerUrl,
      relay: CONFIG.relayUrl,
      clientId: 'dsh-gooftoken-plugin',
      nodeId: 'node-test',
      accessToken: 'at_123',
      refreshToken: 'ort_123',
      domain: 'example.com',
      expiresAt: NOW + 3_600_000,
    })
    expect(store.state.grant).toEqual(grant)
    expect(client.pending()).toBeNull()

    const forms = tokenRequests(fetchMock)
    expect(forms[0].get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code')
    expect(forms[0].get('device_code')).toBe('dc_1')
    expect(forms[0].get('client_id')).toBe('dsh-gooftoken-plugin')
  })

  it('backs off on slow_down', async () => {
    const fetchMock = deviceFetch([
      { payload: { error: 'authorization_pending' }, status: 400 },
      { payload: { error: 'slow_down' }, status: 400 },
      SUCCESS,
    ])
    const client = makeClient(memoryStore(), fetchMock)
    const login = await client.start()
    const waiting = login.wait()

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tokenRequests(fetchMock)).toHaveLength(2)
    // slow_down 后间隔从 5s 增加到 10s。
    await vi.advanceTimersByTimeAsync(9_000)
    expect(tokenRequests(fetchMock)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_000)
    await waiting
    expect(tokenRequests(fetchMock)).toHaveLength(3)
  })

  it('keeps polling through a transient network error', async () => {
    let tokenCalls = 0
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === DEVICE_URL) return jsonResponse(DEVICE)
      tokenCalls += 1
      if (tokenCalls === 1) throw new Error('ECONNRESET')
      if (tokenCalls === 2) return jsonResponse({ error: 'authorization_pending' }, 400)
      return jsonResponse(SUCCESS.payload)
    }) as unknown as typeof fetch
    const client = makeClient(memoryStore(), fetchMock)
    const login = await client.start()
    const waiting = login.wait()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(tokenCalls).toBe(1)
    // 瞬态失败后间隔 5s + 1s 退避。
    await vi.advanceTimersByTimeAsync(6_000)
    expect(tokenCalls).toBe(2)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(waiting).resolves.toMatchObject({ accessToken: 'at_123' })
  })

  it('treats a non-JSON token response as transient', async () => {
    let tokenCalls = 0
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === DEVICE_URL) return jsonResponse(DEVICE)
      tokenCalls += 1
      if (tokenCalls === 1) return new Response('<html>captive portal</html>', { status: 200 })
      return jsonResponse(SUCCESS.payload)
    }) as unknown as typeof fetch
    const client = makeClient(memoryStore(), fetchMock)
    const login = await client.start()
    const waiting = login.wait()

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(6_000)
    await expect(waiting).resolves.toMatchObject({ accessToken: 'at_123' })
  })

  it('gives up only after repeated transient polling failures', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === DEVICE_URL) return jsonResponse(DEVICE)
      throw new Error('ECONNRESET')
    }) as unknown as typeof fetch
    const client = makeClient(memoryStore(), fetchMock)
    const login = await client.start()
    const waiting = login.wait()
    const rejection = expect(waiting).rejects.toMatchObject({ code: 'REMOTE_OIDC_NETWORK' })
    for (let index = 0; index < 8; index += 1) await vi.advanceTimersByTimeAsync(16_000)
    await rejection
    expect(client.pending()).toBeNull()
  })

  it('fails when the user denies the device', async () => {
    const fetchMock = deviceFetch([{ payload: { error: 'access_denied' }, status: 400 }])
    const client = makeClient(memoryStore(), fetchMock)
    const login = await client.start()
    const waiting = login.wait()
    const rejection = expect(waiting).rejects.toMatchObject({ code: 'REMOTE_OIDC_AUTHORIZATION_FAILED' })
    await vi.advanceTimersByTimeAsync(5_000)
    await rejection
    expect(client.pending()).toBeNull()
  })

  it('fails when the device code expires', async () => {
    const fetchMock = deviceFetch([{ payload: { error: 'expired_token' }, status: 400 }])
    const client = makeClient(memoryStore(), fetchMock)
    const login = await client.start()
    const waiting = login.wait()
    const rejection = expect(waiting).rejects.toMatchObject({ code: 'REMOTE_OIDC_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(5_000)
    await rejection
  })

  it('stops polling after cancel', async () => {
    const fetchMock = deviceFetch([{ payload: { error: 'authorization_pending' }, status: 400 }])
    const client = makeClient(memoryStore(), fetchMock)
    const login = await client.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tokenRequests(fetchMock)).toHaveLength(1)
    login.cancel('user cancelled')
    await expect(login.wait()).rejects.toMatchObject({ code: 'REMOTE_OIDC_CANCELLED' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tokenRequests(fetchMock)).toHaveLength(1)
  })
})

const GRANT: Grant = {
  issuer: CONFIG.issuerUrl,
  relay: CONFIG.relayUrl,
  clientId: 'dsh-gooftoken-plugin',
  nodeId: 'node-test',
  accessToken: 'at_old',
  refreshToken: 'ort_old',
  expiresAt: 1_000,
  domain: 'example.com',
}

describe('refresh', () => {
  it('single-flights concurrent refreshes and rotates the stored grant', async () => {
    const store = memoryStore({ grant: GRANT, pins: {} })
    const fetchMock = deviceFetch([
      { payload: { access_token: 'at_new', refresh_token: 'ort_new', token_type: 'Bearer', expires_in: 7200 } },
    ])
    const client = makeClient(store, fetchMock)
    const [first, second] = await Promise.all([client.refresh(GRANT), client.refresh(GRANT)])
    expect(tokenRequests(fetchMock)).toHaveLength(1)
    expect(first).toBe(second)
    expect(first).toMatchObject({
      accessToken: 'at_new',
      refreshToken: 'ort_new',
      nodeId: 'node-test',
      expiresAt: NOW + 7_200_000,
    })
    expect(store.state.grant?.accessToken).toBe('at_new')
  })

  it('serializes concurrent refreshes across clients through the store lock', async () => {
    const store = memoryStore({ grant: GRANT, pins: {} })
    const fetchMock = deviceFetch([
      { payload: { access_token: 'at_new', refresh_token: 'ort_new', token_type: 'Bearer', expires_in: 7200 } },
    ])
    const firstClient = makeClient(store, fetchMock)
    const secondClient = makeClient(store, fetchMock)
    const [first, second] = await Promise.all([firstClient.refresh(GRANT), secondClient.refresh(GRANT)])
    expect(tokenRequests(fetchMock)).toHaveLength(1)
    expect(first).toMatchObject({ accessToken: 'at_new', refreshToken: 'ort_new', expiresAt: NOW + 7_200_000 })
    expect(second).toMatchObject({ accessToken: 'at_new', refreshToken: 'ort_new', expiresAt: NOW + 7_200_000 })
    expect(store.state.grant?.accessToken).toBe('at_new')
  })

  it('adopts a grant rotated by another instance without another token request', async () => {
    const rotated: Grant = { ...GRANT, accessToken: 'at_other', refreshToken: 'ort_other' }
    const store = memoryStore({ grant: rotated, pins: {} })
    const fetchMock = deviceFetch([SUCCESS])
    const client = makeClient(store, fetchMock)
    await expect(client.refresh(GRANT)).resolves.toEqual(rotated)
    expect(callsOf(fetchMock)).toHaveLength(0)
    expect(store.state.grant).toEqual(rotated)
  })

  it('keeps the old refresh token when the response omits a new one', async () => {
    const store = memoryStore({ grant: GRANT, pins: {} })
    const fetchMock = deviceFetch([{ payload: { access_token: 'at_new', token_type: 'Bearer', expires_in: 60 } }])
    const client = makeClient(store, fetchMock)
    const refreshed = await client.refresh(GRANT)
    expect(refreshed?.refreshToken).toBe('ort_old')
  })

  it('returns null and clears the stored grant when the refresh token is rejected', async () => {
    const store = memoryStore({ grant: GRANT, pins: {} })
    const fetchMock = deviceFetch([{ payload: { error: 'invalid_grant' }, status: 400 }])
    const client = makeClient(store, fetchMock)
    await expect(client.refresh(GRANT)).resolves.toBeNull()
    expect(store.state.grant).toBeUndefined()
  })

  it('surfaces transient refresh failures without clearing the stored grant', async () => {
    for (const [fetchImpl, code] of [
      [deviceFetch([{ payload: { error: 'server_error' }, status: 500 }]), 'REMOTE_OIDC_TOKEN_FAILED'],
      [vi.fn(async () => {
        throw new Error('ECONNRESET')
      }) as unknown as typeof fetch, 'REMOTE_OIDC_NETWORK'],
    ] as const) {
      const store = memoryStore({ grant: GRANT, pins: {} })
      const client = makeClient(store, fetchImpl)
      await expect(client.refresh(GRANT)).rejects.toMatchObject({ code })
      expect(store.state.grant).toEqual(GRANT)
    }
  })

  it('returns null without a refresh token or network call', async () => {
    const store = memoryStore({ grant: { ...GRANT, refreshToken: '' }, pins: {} })
    const fetchMock = deviceFetch([SUCCESS])
    const client = makeClient(store, fetchMock)
    await expect(client.refresh({ ...GRANT, refreshToken: '' })).resolves.toBeNull()
    expect(callsOf(fetchMock)).toHaveLength(0)
    expect(store.state.grant).toBeUndefined()
  })
})
