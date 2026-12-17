/**
 * 弱网端到端实测：真实 HTTP 连接 + 真实 fetch / AbortSignal 超时，不 mock fetch。
 * 覆盖连接被重置、响应体中途中止、轮询瞬态失败、刷新网络失败与签发重试。
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG, resolveConfig, type Logger, type ResolvedConfig } from '../../src/config'
import type { CredentialStore, Grant, PersistedState } from '../../src/credentials'
import { loadGrantState } from '../../src/grant-state'
import { createOidcClient, type OidcClient } from '../../src/oidc'
import { provisionAccount } from '../../src/provision'

const LOG: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

const DEVICE_PATH = '/oidc/oauth2/device_authorization'
const TOKEN_PATH = '/oidc/oauth2/token'
const PROVISION_PATH = '/api/v1/dsh/account/provision'

type Behavior =
  | { kind: 'json'; status?: number; payload: unknown }
  | { kind: 'html'; status?: number; body: string }
  /** 收到请求立刻断开连接。 */
  | { kind: 'reset' }
  /** 先回响应头再写一半响应体，然后断开。 */
  | { kind: 'reset-body' }

interface Script {
  device: Behavior[]
  token: Behavior[]
  provision: Behavior[]
}

interface FakeServer {
  baseUrl: string
  hits: { device: number; token: number; provision: number }
  close(): Promise<void>
}

/** 本机 OIDC/签发服务：按端点队列注入故障，请求数超过队列时复用最后一项。 */
async function startServer(script: Script): Promise<FakeServer> {
  const hits = { device: 0, token: 0, provision: 0 }
  const server: Server = createServer((req, res) => {
    req.resume()
    const path = req.url ?? ''
    const route = path === DEVICE_PATH ? 'device' : path === TOKEN_PATH ? 'token' : path === PROVISION_PATH ? 'provision' : undefined
    if (route === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    const queue = script[route]
    const behavior = queue[Math.min(hits[route], queue.length - 1)]
    hits[route] += 1
    if (behavior.kind === 'reset') {
      res.socket?.destroy()
      return
    }
    if (behavior.kind === 'reset-body') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '200' })
      res.write('{"device_code":"dc_e2e",')
      setTimeout(() => res.socket?.destroy(), 20)
      return
    }
    res.writeHead(behavior.status ?? 200, { 'content-type': behavior.kind === 'html' ? 'text/html' : 'application/json' })
    res.end(behavior.kind === 'html' ? behavior.body : JSON.stringify(behavior.payload))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    hits,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())))
    },
  }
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
    async saveIdentity() {},
    async saveNodeName() {},
    async setPin() {},
    async clearPin() {},
    async saveAccount() {},
    async clearAccount() {},
    async savePrefs() {},
    async clear() {
      store.state = { pins: {} }
    },
  }
  return store
}

function loopbackConfig(baseUrl: string): ResolvedConfig {
  return resolveConfig(DEFAULT_CONFIG, {
    issuerUrl: baseUrl,
    relayUrl: 'ws://127.0.0.1:9/relay',
    clientId: 'dsh-gooftoken-plugin-e2e',
  })
}

function clientDeps(baseUrl: string, store: CredentialStore) {
  return {
    config: loopbackConfig(baseUrl),
    store,
    log: LOG,
    domain: '127.0.0.1',
    nodeId: async () => 'node-e2e',
    requestTimeoutMs: 1_000,
  }
}

function devicePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    device_code: 'dc_e2e',
    user_code: 'E2E-CODE',
    verification_uri: 'http://127.0.0.1:9/device',
    verification_uri_complete: 'http://127.0.0.1:9/device?user_code=E2E-CODE',
    expires_in: 30,
    interval: 1,
    ...overrides,
  }
}

const TOKEN_OK = { access_token: 'at_e2e', refresh_token: 'ort_e2e', token_type: 'Bearer', expires_in: 3_600 }

function grantFor(baseUrl: string, overrides: Partial<Grant> = {}): Grant {
  return {
    issuer: baseUrl,
    relay: 'ws://127.0.0.1:9/relay',
    clientId: 'dsh-gooftoken-plugin-e2e',
    nodeId: 'node-e2e',
    accessToken: 'at_old',
    refreshToken: 'ort_old',
    expiresAt: Date.now() + 3_600_000,
    domain: '127.0.0.1',
    ...overrides,
  }
}

function provisionBody(baseUrl: string): Record<string, unknown> {
  return {
    code: 0,
    message: 'success',
    data: {
      account: { user_id: 7, email: 'e2e@example.com', name: 'E2E', tier_code: 'pro', tier_name: 'Pro' },
      gateway: { base_url: baseUrl },
      search: { provider: 'deepseek-official', base_url: `${baseUrl}/v1` },
      api_key: { id: 12, name: 'dsh-gooftoken-plugin', value: 'sk-e2e', reused: true },
    },
  }
}

describe('弱网端到端（真实连接）', () => {
  it('连接中途断开 + 响应体中途中止后仍能完成设备登录', async () => {
    const server = await startServer({
      device: [{ kind: 'reset-body' }, { kind: 'json', payload: devicePayload() }],
      token: [
        { kind: 'reset' },
        { kind: 'json', status: 400, payload: { error: 'authorization_pending' } },
        { kind: 'json', payload: TOKEN_OK },
      ],
      provision: [],
    })
    const store = memoryStore()
    let client: OidcClient | undefined
    try {
      client = createOidcClient(clientDeps(server.baseUrl, store))
      const login = await client.start()
      expect(login.userCode).toBe('E2E-CODE')

      const grant = await login.wait()
      expect(grant.accessToken).toBe('at_e2e')
      expect(store.state.grant).toEqual(grant)
      // 设备码申请重试 1 次；轮询经历 1 次重置后继续跑完。
      expect(server.hits.device).toBe(2)
      expect(server.hits.token).toBe(3)
    } finally {
      client?.dispose()
      await server.close()
    }
  }, 20_000)

  it('设备码过期时以明确的超时错误结束', async () => {
    const server = await startServer({
      device: [{ kind: 'json', payload: devicePayload({ expires_in: 2 }) }],
      token: [{ kind: 'json', status: 400, payload: { error: 'authorization_pending' } }],
      provision: [],
    })
    const store = memoryStore()
    let client: OidcClient | undefined
    try {
      client = createOidcClient(clientDeps(server.baseUrl, store))
      const login = await client.start()
      await expect(login.wait()).rejects.toMatchObject({ code: 'REMOTE_OIDC_TIMEOUT' })
      expect(client.pending()).toBeNull()
      expect(store.state.grant).toBeUndefined()
    } finally {
      client?.dispose()
      await server.close()
    }
  }, 10_000)

  it('刷新遇到网络错误时返回 unreachable，而不是判定掉登录', async () => {
    const server = await startServer({ device: [], token: [{ kind: 'reset' }], provision: [] })
    const store = memoryStore({ pins: {}, grant: grantFor(server.baseUrl, { expiresAt: 1_000 }) })
    const client = createOidcClient(clientDeps(server.baseUrl, store))
    try {
      const state = await loadGrantState({ store, refresh: grant => client.refresh(grant) })
      expect(state.kind).toBe('unreachable')
      if (state.kind === 'unreachable') expect((state.error as { code?: string }).code).toBe('REMOTE_OIDC_NETWORK')
    } finally {
      client.dispose()
      await server.close()
    }
  }, 10_000)

  it('刷新被服务端拒绝时才判定为未登录', async () => {
    const server = await startServer({
      device: [],
      token: [{ kind: 'json', status: 400, payload: { error: 'invalid_grant' } }],
      provision: [],
    })
    const store = memoryStore({ pins: {}, grant: grantFor(server.baseUrl, { expiresAt: 1_000 }) })
    const client = createOidcClient(clientDeps(server.baseUrl, store))
    try {
      const state = await loadGrantState({ store, refresh: grant => client.refresh(grant) })
      expect(state.kind).toBe('invalid')
      expect(store.state.grant).toBeUndefined()
    } finally {
      client.dispose()
      await server.close()
    }
  }, 10_000)

  it('签发请求遇到连接重置会自动重试', async () => {
    const script: Script = { device: [], token: [], provision: [] }
    const server = await startServer(script)
    const grant = grantFor(server.baseUrl)
    script.provision.push({ kind: 'reset' }, { kind: 'json', payload: provisionBody(server.baseUrl) })
    try {
      const result = await provisionAccount(grant, { timeoutMs: 1_000 })
      expect(result.apiKey.value).toBe('sk-e2e')
      expect(server.hits.provision).toBe(2)
    } finally {
      await server.close()
    }
  }, 10_000)
})
