/** Server-issued GoofToken AI API key provisioning. */
import type { Grant } from './credentials.js'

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

export type ProvisionErrorCode =
  | 'PROVISION_UNSUPPORTED'
  | 'PROVISION_UNAUTHORIZED'
  | 'PROVISION_RATE_LIMITED'
  | 'PROVISION_FAILED'
  | 'PROVISION_MALFORMED'

export class ProvisionError extends Error {
  readonly code: ProvisionErrorCode
  readonly status?: number

  constructor(code: ProvisionErrorCode, message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ProvisionError'
    this.code = code
    this.status = options.status
  }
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

function endpoint(issuerUrl: string): string {
  return `${issuerUrl.replace(/\/+$/, '')}/api/v1/dsh/account/provision`
}

const PROVISION_ATTEMPTS = 3
const PROVISION_BACKOFF_MS = [300, 1_000]

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

interface ProvisionResponse {
  response: Response
  text: string
}

/** 一次签发请求；传输层失败向上抛，由调用方决定是否重试。 */
async function postProvision(
  grant: Grant,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ProvisionResponse> {
  const response = await fetchImpl(endpoint(grant.issuer), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${grant.accessToken}`,
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: '{}',
    signal: AbortSignal.timeout(timeoutMs),
  })
  return { response, text: await response.text() }
}

function messageOf(payload: unknown, fallback: string): string {
  if (!isDict(payload)) return fallback
  return readString(payload.message) ?? readString(payload.error) ?? fallback
}

/** Exchange a valid OIDC grant for the account's dedicated AI API key. */
export async function provisionAccount(
  grant: Grant,
  options: { fetch?: typeof fetch; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<ProvisionResult> {
  const fetchImpl = options.fetch ?? globalThis.fetch
  const sleep = options.sleep ?? defaultSleep
  const timeoutMs = options.timeoutMs ?? 15_000
  let attempt: ProvisionResponse | undefined
  let lastError: unknown
  for (let index = 0; index < PROVISION_ATTEMPTS; index += 1) {
    try {
      attempt = await postProvision(grant, fetchImpl, timeoutMs)
      break
    } catch (error) {
      lastError = error
      if (index >= PROVISION_ATTEMPTS - 1) break
      await sleep(PROVISION_BACKOFF_MS[index] ?? PROVISION_BACKOFF_MS[PROVISION_BACKOFF_MS.length - 1])
    }
  }
  if (!attempt) {
    const message = lastError instanceof Error ? lastError.message : String(lastError)
    throw new ProvisionError('PROVISION_FAILED', `无法连接 GoofToken 账号服务：${message}`, { cause: lastError })
  }
  const { response } = attempt
  const text = attempt.text
  let payload: unknown
  try {
    payload = text ? JSON.parse(text) : undefined
  } catch {
    payload = undefined
  }

  if (response.status === 404) {
    throw new ProvisionError('PROVISION_UNSUPPORTED', '当前 GoofToken 服务端未启用一键配置接口，请手动填写 AI API Key。', { status: 404 })
  }
  if (response.status === 401) {
    throw new ProvisionError('PROVISION_UNAUTHORIZED', '登录已失效，请在「若智词元」面板重新登录后再试。', { status: 401 })
  }
  if (response.status === 429) {
    throw new ProvisionError('PROVISION_RATE_LIMITED', '一键配置请求过于频繁，请稍后再试。', { status: 429 })
  }
  if (!response.ok) {
    throw new ProvisionError(
      'PROVISION_FAILED',
      messageOf(payload, `GoofToken 账号服务返回 HTTP ${response.status}`),
      { status: response.status },
    )
  }

  if (!isDict(payload) || readNumber(payload.code) !== 0 || !isDict(payload.data)) {
    throw new ProvisionError('PROVISION_MALFORMED', messageOf(payload, 'GoofToken 账号服务返回了无法识别的结果。'))
  }

  const data = payload.data
  const account = isDict(data.account) ? data.account : {}
  const gateway = isDict(data.gateway) ? data.gateway : {}
  const search = isDict(data.search) ? data.search : {}
  const apiKey = isDict(data.api_key) ? data.api_key : {}

  const value = readString(apiKey.value)
  const gatewayBaseUrl = readString(gateway.base_url)
  if (!value || !gatewayBaseUrl) {
    throw new ProvisionError('PROVISION_MALFORMED', 'GoofToken 账号服务没有返回 AI API Key 或网关地址。')
  }

  return {
    account: {
      userId: readNumber(account.user_id) ?? 0,
      email: readString(account.email) ?? '',
      name: readString(account.name) ?? '',
      tierCode: readString(account.tier_code) ?? '',
      tierName: readString(account.tier_name) ?? '',
    },
    gatewayBaseUrl,
    searchBaseUrl: readString(search.base_url) ?? `${gatewayBaseUrl.replace(/\/+$/, '')}/v1`,
    apiKey: {
      id: readNumber(apiKey.id) ?? 0,
      name: readString(apiKey.name) ?? 'dsh-gooftoken-plugin',
      value,
      reused: readBoolean(apiKey.reused) ?? false,
    },
  }
}
