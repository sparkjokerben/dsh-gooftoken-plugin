/** OIDC native client for RFC 8628 device authorization. */
import {
  DEFAULT_EXPIRES_IN_SECONDS,
  DEFAULT_INTERVAL_SECONDS,
  DEVICE_AUTHORIZATION_PATH,
  REVOKE_PATH,
  TOKEN_PATH,
} from './constants.js'
import { GoofTokenError, messageOf } from './errors.js'
import type { GoofTokenConfig } from './types.js'

export interface TokenSet {
  accessToken: string
  refreshToken?: string
  expiresIn: number
  tokenType: string
}

export interface DeviceAuthorization {
  deviceCode: string
  userCode: string
  verificationUri: string
  verificationUriComplete: string
  expiresIn: number
  interval: number
}

export interface OidcGrant {
  issuer: string
  clientId: string
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export interface OidcClient {
  start(): Promise<DeviceAuthorization>
  poll(device: DeviceAuthorization, intervalMs: number): Promise<TokenSet>
  refresh(grant: OidcGrant): Promise<OidcGrant | null>
  revoke(grant: OidcGrant): Promise<void>
}

export interface OidcDeps {
  config: GoofTokenConfig
  fetch?: typeof fetch
  now?: () => number
}

interface ParsedResponse {
  response: Response
  payload: unknown
}

function formPost(endpoint: string, form: Record<string, string>, fetchImpl: typeof fetch, timeoutMs: number): Promise<ParsedResponse> {
  return (async () => {
    let response: Response
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      const code = (error as Error)?.name === 'TimeoutError' || (error as Error)?.name === 'AbortError'
        ? 'OIDC_TIMEOUT'
        : 'OIDC_NETWORK'
      throw new GoofTokenError(code, `OIDC 请求失败：${messageOf(error)}`, { cause: error })
    }
    let text: string
    try {
      text = await response.text()
    } catch (error) {
      const code = (error as Error)?.name === 'TimeoutError' || (error as Error)?.name === 'AbortError'
        ? 'OIDC_TIMEOUT'
        : 'OIDC_NETWORK'
      throw new GoofTokenError(code, `OIDC 响应读取失败：${messageOf(error)}`, { cause: error })
    }
    let payload: unknown
    try {
      payload = text ? JSON.parse(text) : undefined
    } catch {
      payload = undefined
    }
    return { response, payload }
  })()
}

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

function oauthError(payload: unknown): { error?: string; description?: string } {
  if (!isDict(payload)) return {}
  return { error: readString(payload.error), description: readString(payload.error_description) }
}

export function isTransientOidcFailure(error: unknown): boolean {
  if (!(error instanceof GoofTokenError)) return false
  if (error.code === 'OIDC_NETWORK' || error.code === 'OIDC_TIMEOUT') return true
  if (error.code !== 'OIDC_FAILED') return false
  if (error.oauthError === 'temporarily_unavailable') return true
  // HTML gateway errors, 5xx and 429 are retryable; other 4xx are terminal.
  return error.status === undefined || error.status >= 500 || error.status === 429
}

interface RequestTokenOptions {
  endpoint: string
  form: Record<string, string>
  fetchImpl: typeof fetch
  timeoutMs: number
}

export async function requestToken(options: RequestTokenOptions): Promise<TokenSet> {
  const { response, payload } = await formPost(options.endpoint, options.form, options.fetchImpl, options.timeoutMs)
  if (!response.ok) {
    const { error, description } = oauthError(payload)
    const detail = [error, description].filter(Boolean).join(': ')
    throw new GoofTokenError('OIDC_FAILED', `OIDC token 端点拒绝请求（HTTP ${response.status}${detail ? `，${detail}` : ''}）`, {
      status: response.status,
      oauthError: error,
    })
  }
  if (!isDict(payload)) throw new GoofTokenError('OIDC_FAILED', 'OIDC token 端点返回了非对象')
  const accessToken = readString(payload.access_token)
  if (!accessToken) throw new GoofTokenError('OIDC_FAILED', 'OIDC token 响应缺少 access_token')
  const tokenType = readString(payload.token_type) ?? 'Bearer'
  if (tokenType.toLowerCase() !== 'bearer') {
    throw new GoofTokenError('OIDC_FAILED', `不支持的 OIDC token_type：${tokenType}`)
  }
  return {
    accessToken,
    refreshToken: readString(payload.refresh_token),
    expiresIn: readPositiveInt(payload.expires_in, 3600),
    tokenType,
  }
}

export function createOidcClient(deps: OidcDeps): OidcClient {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const now = deps.now ?? Date.now
  const base = deps.config.issuerUrl.replace(/\/+$/, '')
  const deviceEndpoint = `${base}${DEVICE_AUTHORIZATION_PATH}`
  const tokenEndpoint = `${base}${TOKEN_PATH}`
  const revokeEndpoint = `${base}${REVOKE_PATH}`
  const timeoutMs = deps.config.requestTimeoutMs

  const makeGrant = (tokens: TokenSet, previous?: OidcGrant): OidcGrant => ({
    issuer: deps.config.issuerUrl,
    clientId: deps.config.clientId,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken ?? previous?.refreshToken ?? '',
    expiresAt: now() + tokens.expiresIn * 1000,
  })

  return {
    async start() {
      const { response, payload } = await formPost(deviceEndpoint, {
        client_id: deps.config.clientId,
        scope: deps.config.scopes.join(' '),
      }, fetchImpl, timeoutMs)
      if (!response.ok) {
        const { error, description } = oauthError(payload)
        const detail = [error, description].filter(Boolean).join(': ')
        throw new GoofTokenError('OIDC_FAILED', `OIDC 设备授权失败（HTTP ${response.status}${detail ? `，${detail}` : ''}）`, {
          status: response.status,
          oauthError: error,
        })
      }
      if (!isDict(payload)) throw new GoofTokenError('OIDC_FAILED', 'OIDC 设备授权返回了非对象', { status: response.status })
      const deviceCode = readString(payload.device_code)
      const userCode = readString(payload.user_code)
      const verificationUri = readString(payload.verification_uri)
      if (!deviceCode || !userCode || !verificationUri) {
        throw new GoofTokenError('OIDC_FAILED', 'OIDC 设备授权缺少 device_code、user_code 或 verification_uri', { status: response.status })
      }
      return {
        deviceCode,
        userCode,
        verificationUri,
        verificationUriComplete: readString(payload.verification_uri_complete) ?? verificationUri,
        expiresIn: readPositiveInt(payload.expires_in, DEFAULT_EXPIRES_IN_SECONDS),
        interval: readPositiveInt(payload.interval, DEFAULT_INTERVAL_SECONDS),
      }
    },

    async poll(device, intervalMs) {
      void intervalMs
      return requestToken({
        endpoint: tokenEndpoint,
        fetchImpl,
        timeoutMs,
        form: {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: device.deviceCode,
          client_id: deps.config.clientId,
        },
      })
    },

    async refresh(grant) {
      if (!grant.refreshToken) return null
      let tokens: TokenSet
      try {
        tokens = await requestToken({
          endpoint: tokenEndpoint,
          fetchImpl,
          timeoutMs,
          form: {
            grant_type: 'refresh_token',
            refresh_token: grant.refreshToken,
            client_id: deps.config.clientId,
          },
        })
      } catch (error) {
        if (error instanceof GoofTokenError && error.code === 'OIDC_FAILED') {
          if (isTransientOidcFailure(error)) throw error
          // Only an explicitly rejected refresh token invalidates the local grant.
          if (error.oauthError === 'invalid_grant' || error.oauthError === 'invalid_client' || error.status === 400) return null
          throw error
        }
        throw error
      }
      return makeGrant(tokens, grant)
    },

    async revoke(grant) {
      const token = grant.refreshToken || grant.accessToken
      if (!token) return
      try {
        await fetchImpl(revokeEndpoint, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            token,
            token_type_hint: grant.refreshToken ? 'refresh_token' : 'access_token',
          }).toString(),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        // 吊销是 best-effort；本地凭据仍会被清理。
      }
    },
  }
}
