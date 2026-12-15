/** Server-issued GoofToken AI API key provisioning. */
import { GOOFTOKEN_API_KEY_NAME, PROVISION_PATH } from './constants.js'
import { GoofTokenError, messageOf } from './errors.js'
import type { Grant } from './types.js'

export interface ProvisionedAccount {
  userId: number
  email: string
  name: string
  tierCode: string
  tierName: string
}

export interface ProvisionedKey {
  id: number
  name: string
  value: string
  reused: boolean
}

export interface ProvisionResult {
  account: ProvisionedAccount
  gatewayBaseUrl: string
  searchBaseUrl: string
  apiKey: ProvisionedKey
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

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function messageOfPayload(payload: unknown, fallback: string): string {
  if (!isDict(payload)) return fallback
  return readString(payload.message) ?? readString(payload.error) ?? fallback
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

export interface ProvisionDeps {
  fetch?: typeof fetch
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

/** Exchange a valid OIDC grant for the account's dedicated AI API key. */
export async function provisionAccount(grant: Grant, deps: ProvisionDeps = {}): Promise<ProvisionResult> {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const timeoutMs = deps.timeoutMs ?? 15_000
  const wait = deps.sleep ?? sleep
  const endpoint = `${grant.issuer.replace(/\/+$/, '')}${PROVISION_PATH}`
  let response: Response | undefined
  let text = ''
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${grant.accessToken}`,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: '{}',
        signal: AbortSignal.timeout(timeoutMs),
      })
      text = await response.text()
      break
    } catch (error) {
      lastError = error
      if (attempt >= 2) break
      await wait(attempt === 0 ? 300 : 1_000)
    }
  }
  if (!response) {
    throw new GoofTokenError('PROVISION_FAILED', `无法连接 GoofToken 账号服务：${messageOf(lastError)}`, { cause: lastError })
  }

  let payload: unknown
  try {
    payload = text ? JSON.parse(text) : undefined
  } catch {
    payload = undefined
  }

  if (response.status === 404) {
    throw new GoofTokenError('PROVISION_UNAVAILABLE', '当前 GoofToken 服务端未启用一键配置接口，请改用「手动 Key」。', { status: 404 })
  }
  if (response.status === 401) {
    throw new GoofTokenError('PROVISION_UNAUTHORIZED', '登录已失效，请重新登录 GoofToken。', { status: 401 })
  }
  if (response.status === 429) {
    throw new GoofTokenError('PROVISION_FAILED', '一键配置请求过于频繁，请稍后再试。', { status: 429 })
  }
  if (!response.ok) {
    throw new GoofTokenError('PROVISION_FAILED', messageOfPayload(payload, `GoofToken 账号服务返回 HTTP ${response.status}`), {
      status: response.status,
    })
  }
  if (!isDict(payload) || readNumber(payload.code) !== 0 || !isDict(payload.data)) {
    throw new GoofTokenError('PROVISION_MALFORMED', messageOfPayload(payload, 'GoofToken 账号服务返回了无法识别的结果。'))
  }

  const data = payload.data
  const account = isDict(data.account) ? data.account : {}
  const gateway = isDict(data.gateway) ? data.gateway : {}
  const search = isDict(data.search) ? data.search : {}
  const apiKey = isDict(data.api_key) ? data.api_key : {}
  const value = readString(apiKey.value)
  const gatewayBaseUrl = readString(gateway.base_url)
  if (!value || !gatewayBaseUrl) {
    throw new GoofTokenError('PROVISION_MALFORMED', 'GoofToken 账号服务没有返回 AI API Key 或网关地址。')
  }

  return {
    account: {
      userId: readNumber(account.user_id) ?? 0,
      email: readString(account.email) ?? '',
      name: readString(account.name) ?? '',
      tierCode: readString(account.tier_code) ?? '',
      tierName: readString(account.tier_name) ?? '',
    },
    gatewayBaseUrl: gatewayBaseUrl.replace(/\/+$/, ''),
    searchBaseUrl: (readString(search.base_url) ?? `${gatewayBaseUrl.replace(/\/+$/, '')}/v1`).replace(/\/+$/, ''),
    apiKey: {
      id: readNumber(apiKey.id) ?? 0,
      name: readString(apiKey.name) ?? (grant.clientId || GOOFTOKEN_API_KEY_NAME),
      value,
      reused: readBoolean(apiKey.reused) ?? false,
    },
  }
}
