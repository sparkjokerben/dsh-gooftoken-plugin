/**
 * OIDC 原生客户端（RFC 8628 设备授权 + 轮询 token，契约 §6.1）：
 * 设备码申请、按 interval 轮询、slow_down 退避、refresh 单飞与吊销。
 * 登录不再需要本地回环回调或被打开的标签页。
 */
import type { Logger, ResolvedConfig } from './config.js'
import type { CredentialStore, Grant } from './credentials.js'

export type OidcErrorCode =
  | 'REMOTE_OIDC_AUTHORIZATION_FAILED'
  | 'REMOTE_OIDC_DEVICE_AUTHORIZATION_FAILED'
  | 'REMOTE_OIDC_TOKEN_FAILED'
  | 'REMOTE_OIDC_NETWORK'
  | 'REMOTE_OIDC_TIMEOUT'
  | 'REMOTE_OIDC_CANCELLED'

export class OidcError extends Error {
  readonly code: OidcErrorCode
  readonly status?: number
  readonly oauthError?: string

  constructor(
    code: OidcErrorCode,
    message: string,
    options: { cause?: unknown; status?: number; oauthError?: string } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'OidcError'
    this.code = code
    this.status = options.status
    this.oauthError = options.oauthError
  }
}

export interface TokenSet {
  accessToken: string
  refreshToken?: string
  expiresIn: number
  tokenType: string
}

/** 设备授权响应中客户端关心的字段。 */
export interface DeviceAuthorization {
  deviceCode: string
  userCode: string
  verificationUri: string
  verificationUriComplete: string
  expiresIn: number
  interval: number
}

export interface OidcLogin {
  /** 授权页（含 user_code 预填），由客户端或宿主打开。 */
  readonly authorizationUrl: string
  /** 用户在授权页确认的短码。 */
  readonly userCode: string
  /** 设备码过期时间（epoch ms）。 */
  readonly expiresAt: number
  wait(): Promise<Grant>
  cancel(reason?: string): void
}

export interface OidcClient {
  start(): Promise<OidcLogin>
  pending(): OidcLogin | null
  refresh(grant: Grant): Promise<Grant | null>
  revoke(grant: Grant): Promise<void>
  dispose(): void
}

export interface OidcDeps {
  config: ResolvedConfig
  store: CredentialStore
  log: Logger
  /** 凭据记录中的部署域名。 */
  domain: string
  /** 登录成功后写入 Grant 的设备节点 id。 */
  nodeId(): Promise<string>
  fetch?: typeof fetch
  now?: () => number
  /** 单次 HTTP 请求超时；默认 15 秒。 */
  requestTimeoutMs?: number
  /** 重试等待；测试可注入立即返回。 */
  sleep?: (ms: number) => Promise<void>
}

const DEFAULT_SCOPES = ['openid', 'profile', 'email', 'offline_access']
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_EXPIRES_IN_SECONDS = 600
const DEFAULT_INTERVAL_SECONDS = 5
const SLOW_DOWN_INCREMENT_SECONDS = 5
const DEVICE_AUTHORIZATION_BACKOFF_MS = [300, 1_000]
/** 轮询连续瞬态失败上限：超过才终结，避免一次丢包就判死。 */
const MAX_TRANSIENT_FAILURES = 8
const TRANSIENT_BACKOFF_STEP_MS = 1_000
const TRANSIENT_BACKOFF_CAP_MS = 15_000
const DEVICE_AUTHORIZATION_PATH = '/oidc/oauth2/device_authorization'
const TOKEN_PATH = '/oidc/oauth2/token'
const REVOKE_PATH = '/oidc/oauth2/revoke'
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

function baseUrl(value: string): string {
  return value.replace(/\/+$/, '')
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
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

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function sleepWith(deps: OidcDeps, ms: number): Promise<void> {
  return (deps.sleep ?? defaultSleep)(ms)
}

/**
 * 瞬态失败：网络/超时，或 token 端点没给出协议错误（网关 5xx、代理返回非 JSON）。
 * 这类失败应当继续轮询；只有 OAuth 明确的错误码才终结登录。
 */
function isTransientFailure(error: unknown): boolean {
  if (!(error instanceof OidcError)) return false
  if (error.code === 'REMOTE_OIDC_NETWORK' || error.code === 'REMOTE_OIDC_TIMEOUT') return true
  if (error.code === 'REMOTE_OIDC_DEVICE_AUTHORIZATION_FAILED') {
    return error.status !== undefined && error.status >= 500
  }
  if (error.code !== 'REMOTE_OIDC_TOKEN_FAILED') return false
  if (error.oauthError === 'temporarily_unavailable') return true
  return error.oauthError === undefined
}

export interface RequestOptions {
  endpoint: string
  form: Record<string, string>
  fetchImpl: typeof fetch
  timeoutMs?: number
}

interface ParsedResponse {
  response: Response
  payload: unknown
}

/** 表单 POST 并解析 JSON；网络/超时统一映射为 OIDC 错误。 */
async function postForm(options: RequestOptions): Promise<ParsedResponse> {
  let response: Response
  try {
    response = await options.fetchImpl(options.endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(options.form).toString(),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
    })
  } catch (err) {
    const error = asError(err)
    const code = error.name === 'TimeoutError' || error.name === 'AbortError' ? 'REMOTE_OIDC_TIMEOUT' : 'REMOTE_OIDC_NETWORK'
    throw new OidcError(code, `OIDC request failed: ${error.message}`, { cause: error })
  }

  const text = await readBody(response)

  let payload: unknown
  try {
    payload = text ? JSON.parse(text) : undefined
  } catch {
    payload = undefined
  }
  return { response, payload }
}

/** 读响应体也可能被弱网中断：统一映射成可重试的 OIDC 错误。 */
async function readBody(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch (err) {
    const error = asError(err)
    const code = error.name === 'TimeoutError' || error.name === 'AbortError' ? 'REMOTE_OIDC_TIMEOUT' : 'REMOTE_OIDC_NETWORK'
    throw new OidcError(code, `OIDC response was interrupted: ${error.message}`, { cause: error })
  }
}

function oauthFailure(payload: unknown): { error?: string; description?: string } {
  if (!isDict(payload)) return {}
  return { error: readString(payload.error), description: readString(payload.error_description) }
}

/** 申请设备码，返回授权页与轮询参数。 */
export async function requestDeviceAuthorization(options: RequestOptions): Promise<DeviceAuthorization> {
  const { response, payload } = await postForm(options)
  if (!response.ok) {
    const { error, description } = oauthFailure(payload)
    const detail = [error, description].filter(Boolean).join(': ')
    throw new OidcError(
      'REMOTE_OIDC_DEVICE_AUTHORIZATION_FAILED',
      `OIDC device authorization was rejected (HTTP ${response.status}${detail ? `, ${detail}` : ''})`,
      { status: response.status, oauthError: error },
    )
  }
  if (!isDict(payload)) {
    throw new OidcError('REMOTE_OIDC_DEVICE_AUTHORIZATION_FAILED', 'OIDC device authorization returned a non-object body')
  }
  const deviceCode = readString(payload.device_code)
  const userCode = readString(payload.user_code)
  const verificationUri = readString(payload.verification_uri)
  if (!deviceCode || !userCode || !verificationUri) {
    throw new OidcError(
      'REMOTE_OIDC_DEVICE_AUTHORIZATION_FAILED',
      'OIDC device authorization is missing device_code, user_code or verification_uri',
    )
  }
  return {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete: readString(payload.verification_uri_complete) ?? verificationUri,
    expiresIn: readPositiveInt(payload.expires_in, DEFAULT_EXPIRES_IN_SECONDS),
    interval: readPositiveInt(payload.interval, DEFAULT_INTERVAL_SECONDS),
  }
}

/** 表单 POST 到 token 端点并解析标准 token 响应。 */
export async function requestToken(options: RequestOptions): Promise<TokenSet> {
  const { response, payload } = await postForm(options)
  if (!response.ok) {
    const { error, description } = oauthFailure(payload)
    const detail = [error, description].filter(Boolean).join(': ')
    throw new OidcError(
      'REMOTE_OIDC_TOKEN_FAILED',
      `OIDC token endpoint rejected the request (HTTP ${response.status}${detail ? `, ${detail}` : ''})`,
      { status: response.status, oauthError: error },
    )
  }
  if (!isDict(payload)) {
    throw new OidcError('REMOTE_OIDC_TOKEN_FAILED', 'OIDC token endpoint returned a non-object body', {
      status: response.status,
    })
  }

  const accessToken = readString(payload.access_token)
  if (!accessToken) {
    throw new OidcError('REMOTE_OIDC_TOKEN_FAILED', 'OIDC token response is missing access_token', {
      status: response.status,
    })
  }
  const tokenType = readString(payload.token_type) ?? 'Bearer'
  if (tokenType.toLowerCase() !== 'bearer') {
    throw new OidcError('REMOTE_OIDC_TOKEN_FAILED', `unsupported OIDC token_type: ${tokenType}`, {
      status: response.status,
    })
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
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const deviceEndpoint = `${baseUrl(deps.config.issuerUrl)}${DEVICE_AUTHORIZATION_PATH}`
  const tokenEndpoint = `${baseUrl(deps.config.issuerUrl)}${TOKEN_PATH}`
  const revokeEndpoint = `${baseUrl(deps.config.issuerUrl)}${REVOKE_PATH}`

  let current: OidcLogin | null = null
  let refreshInFlight: Promise<Grant | null> | null = null
  let disposed = false

  async function makeGrant(tokens: TokenSet, previous?: Grant): Promise<Grant> {
    const nodeId = previous?.nodeId ?? (await deps.nodeId())
    return {
      issuer: deps.config.issuerUrl,
      relay: deps.config.relayUrl,
      clientId: deps.config.clientId,
      nodeId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? previous?.refreshToken ?? '',
      expiresAt: now() + tokens.expiresIn * 1000,
      domain: deps.domain,
    }
  }

  /** 设备码申请可安全重试：失败时还没有拿到任何码，不会留下悬空授权。 */
  async function requestDeviceWithRetry(): Promise<DeviceAuthorization> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await requestDeviceAuthorization({
          endpoint: deviceEndpoint,
          fetchImpl,
          timeoutMs: requestTimeoutMs,
          form: {
            client_id: deps.config.clientId,
            scope: DEFAULT_SCOPES.join(' '),
          },
        })
      } catch (err) {
        if (!isTransientFailure(err) || attempt >= DEVICE_AUTHORIZATION_BACKOFF_MS.length) throw err
        deps.log.debug(`OIDC 设备码申请失败（第 ${attempt + 1} 次），稍后重试：${asError(err).message}`)
        await sleepWith(deps, DEVICE_AUTHORIZATION_BACKOFF_MS[attempt])
        if (disposed) throw new OidcError('REMOTE_OIDC_CANCELLED', 'OIDC client has been disposed')
      }
    }
  }

  async function start(): Promise<OidcLogin> {
    if (disposed) throw new OidcError('REMOTE_OIDC_CANCELLED', 'OIDC client has been disposed')
    if (current) return current

    const device = await requestDeviceWithRetry()

    const deadline = now() + device.expiresIn * 1000
    let settled = false
    let polling = false
    let timer: NodeJS.Timeout | undefined
    let intervalMs = Math.max(device.interval, 1) * 1000
    let transientFailures = 0
    let resolveWait!: (grant: Grant) => void
    let rejectWait!: (error: Error) => void
    const waiting = new Promise<Grant>((resolve, reject) => {
      resolveWait = resolve
      rejectWait = reject
    })
    // 无头场景下可能没人 await；保留拒绝语义但不产生未处理拒绝。
    void waiting.catch(() => undefined)

    function clearTimer(): void {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
    }

    function settleGrant(grant: Grant): void {
      if (settled) return
      settled = true
      clearTimer()
      if (current === login) current = null
      resolveWait(grant)
    }

    function settleError(error: Error): void {
      if (settled) return
      settled = true
      clearTimer()
      if (current === login) current = null
      rejectWait(error)
    }

    function schedule(delayMs: number): void {
      if (settled) return
      timer = setTimeout(() => {
        void poll()
      }, delayMs)
      timer.unref?.()
    }

    async function poll(): Promise<void> {
      if (settled || polling) return
      if (now() >= deadline) {
        settleError(new OidcError('REMOTE_OIDC_TIMEOUT', 'OIDC device code expired before authorization completed'))
        return
      }
      polling = true
      try {
        const tokens = await requestToken({
          endpoint: tokenEndpoint,
          fetchImpl,
          timeoutMs: requestTimeoutMs,
          form: {
            grant_type: DEVICE_CODE_GRANT,
            device_code: device.deviceCode,
            client_id: deps.config.clientId,
          },
        })
        const grant = await makeGrant(tokens)
        await deps.store.saveGrant(grant)
        settleGrant(grant)
      } catch (err) {
        const failure = asError(err)
        if (isTransientFailure(failure)) {
          transientFailures += 1
          deps.log.debug(`OIDC 设备轮询暂时失败（连续第 ${transientFailures} 次）：${failure.message}`)
          if (transientFailures >= MAX_TRANSIENT_FAILURES) {
            settleError(failure)
            return
          }
        } else if (failure instanceof OidcError && failure.code === 'REMOTE_OIDC_TOKEN_FAILED') {
          switch (failure.oauthError) {
            case 'authorization_pending':
              transientFailures = 0
              break
            case 'slow_down':
              transientFailures = 0
              intervalMs += SLOW_DOWN_INCREMENT_SECONDS * 1000
              break
            case 'access_denied':
              settleError(new OidcError('REMOTE_OIDC_AUTHORIZATION_FAILED', 'OIDC device authorization was denied'))
              return
            case 'expired_token':
              settleError(new OidcError('REMOTE_OIDC_TIMEOUT', 'OIDC device code expired'))
              return
            default:
              deps.log.warn(`OIDC 设备轮询失败: ${failure.message}`)
              settleError(failure)
              return
          }
        } else {
          settleError(
            failure instanceof OidcError
              ? failure
              : new OidcError('REMOTE_OIDC_TOKEN_FAILED', failure.message, { cause: failure }),
          )
          return
        }
      } finally {
        polling = false
      }
      if (!settled) schedule(nextDelay())
    }

    /** 瞬态失败按次数小幅退避，正常轮询仍用协议间隔。 */
    function nextDelay(): number {
      if (transientFailures === 0) return intervalMs
      return Math.min(intervalMs + transientFailures * TRANSIENT_BACKOFF_STEP_MS, TRANSIENT_BACKOFF_CAP_MS)
    }

    const login: OidcLogin = {
      authorizationUrl: device.verificationUriComplete,
      userCode: device.userCode,
      expiresAt: deadline,
      wait: () => waiting,
      cancel(reason?: string) {
        settleError(new OidcError('REMOTE_OIDC_CANCELLED', reason ?? 'OIDC login cancelled'))
      },
    }
    current = login
    schedule(intervalMs)
    deps.log.info(`OIDC 设备授权页: ${login.authorizationUrl}（验证码 ${login.userCode}）`)
    return login
  }

  async function doRefresh(grant: Grant): Promise<Grant | null> {
    const state = await deps.store.load()
    const currentGrant = state.grant ?? grant
    if (!currentGrant.refreshToken) return null
    let tokens: TokenSet
    try {
      tokens = await requestToken({
        endpoint: tokenEndpoint,
        fetchImpl,
        timeoutMs: requestTimeoutMs,
        form: {
          grant_type: 'refresh_token',
          refresh_token: currentGrant.refreshToken,
          client_id: deps.config.clientId,
        },
      })
    } catch (err) {
      if (err instanceof OidcError && err.code === 'REMOTE_OIDC_TOKEN_FAILED') {
        deps.log.warn(`OIDC refresh token 被拒绝: ${err.message}`)
        return null
      }
      throw err
    }
    const next = await makeGrant(tokens, currentGrant)
    await deps.store.saveGrant(next)
    deps.log.debug('OIDC access token 已刷新')
    return next
  }

  return {
    start,
    pending: () => current,
    refresh(grant) {
      if (refreshInFlight) return refreshInFlight
      const flight = doRefresh(grant).finally(() => {
        refreshInFlight = null
      })
      refreshInFlight = flight
      return flight
    },
    async revoke(grant) {
      const token = grant.refreshToken || grant.accessToken
      if (!token) return
      try {
        const response = await fetchImpl(revokeEndpoint, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            token,
            token_type_hint: grant.refreshToken ? 'refresh_token' : 'access_token',
          }).toString(),
          signal: AbortSignal.timeout(requestTimeoutMs),
        })
        if (!response.ok) deps.log.debug(`OIDC revoke 返回 HTTP ${response.status}`)
      } catch (err) {
        deps.log.debug(`OIDC revoke 失败: ${asError(err).message}`)
      }
    },
    dispose() {
      disposed = true
      current?.cancel('OIDC client disposed')
      current = null
    },
  }
}
