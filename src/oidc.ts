/**
 * OIDC 原生客户端（RFC 8628 设备授权 + 轮询 token，契约 §6.1）：
 * 协议请求由共享核心完成；这里保留 DSH 登录时序、取消与单飞刷新语义。
 */
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_SCOPES,
} from '../../gooftoken-harness-core/src/constants.js'
import { GoofTokenError } from '../../gooftoken-harness-core/src/errors.js'
import {
  createOidcClient as createCoreOidcClient,
  isTransientOidcFailure,
  type DeviceAuthorization,
  type TokenSet,
} from '../../gooftoken-harness-core/src/oidc.js'
import type { GoofTokenConfig } from '../../gooftoken-harness-core/src/types.js'
import type { Logger, ResolvedConfig } from './config.js'
import type { CredentialStore, Grant } from './credentials.js'

export type { DeviceAuthorization, TokenSet } from '../../gooftoken-harness-core/src/oidc.js'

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

const SLOW_DOWN_INCREMENT_SECONDS = 5
const DEVICE_AUTHORIZATION_BACKOFF_MS = [300, 1_000]
/** 轮询连续瞬态失败上限：超过才终结，避免一次丢包就判死。 */
const MAX_TRANSIENT_FAILURES = 8
const TRANSIENT_BACKOFF_STEP_MS = 1_000
const TRANSIENT_BACKOFF_CAP_MS = 15_000

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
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

function mapCoreError(error: unknown, stage: 'device' | 'token'): OidcError {
  if (error instanceof OidcError) return error
  if (error instanceof GoofTokenError) {
    if (error.code === 'OIDC_NETWORK') {
      return new OidcError('REMOTE_OIDC_NETWORK', error.message, { cause: error })
    }
    if (error.code === 'OIDC_TIMEOUT') {
      return new OidcError('REMOTE_OIDC_TIMEOUT', error.message, { cause: error })
    }
    return new OidcError(
      stage === 'device' ? 'REMOTE_OIDC_DEVICE_AUTHORIZATION_FAILED' : 'REMOTE_OIDC_TOKEN_FAILED',
      error.message,
      { cause: error, status: error.status, oauthError: error.oauthError },
    )
  }
  return new OidcError(
    stage === 'device' ? 'REMOTE_OIDC_DEVICE_AUTHORIZATION_FAILED' : 'REMOTE_OIDC_TOKEN_FAILED',
    messageOf(error),
    { cause: error },
  )
}

export function createOidcClient(deps: OidcDeps): OidcClient {
  const now = deps.now ?? Date.now
  const coreConfig: GoofTokenConfig = {
    issuerUrl: deps.config.issuerUrl,
    gatewayUrl: deps.config.gatewayFallback,
    clientId: deps.config.clientId,
    scopes: [...DEFAULT_SCOPES],
    requestTimeoutMs: deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
  }
  const core = createCoreOidcClient({
    config: coreConfig,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  })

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
        return await core.start()
      } catch (err) {
        const mapped = mapCoreError(err, 'device')
        if (!isTransientOidcFailure(err) || attempt >= DEVICE_AUTHORIZATION_BACKOFF_MS.length) throw mapped
        deps.log.debug(`OIDC 设备码申请失败（第 ${attempt + 1} 次），稍后重试：${messageOf(err)}`)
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
        const tokens = await core.poll(device, intervalMs)
        const grant = await makeGrant(tokens)
        await deps.store.saveGrant(grant)
        settleGrant(grant)
      } catch (err) {
        const mapped = mapCoreError(err, 'token')
        if (isTransientOidcFailure(err)) {
          transientFailures += 1
          deps.log.debug(`OIDC 设备轮询暂时失败（连续第 ${transientFailures} 次）：${messageOf(err)}`)
          if (transientFailures >= MAX_TRANSIENT_FAILURES) {
            settleError(mapped)
            return
          }
        } else if (mapped.code === 'REMOTE_OIDC_TOKEN_FAILED') {
          switch (mapped.oauthError) {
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
              deps.log.warn(`OIDC 设备轮询失败: ${mapped.message}`)
              settleError(mapped)
              return
          }
        } else {
          settleError(mapped)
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
    // deps.nodeId() 可能写凭据记录，必须在进入记录锁前求值，避免嵌套 modifyRecord 死锁。
    const fallbackNodeId = grant.nodeId || (await deps.nodeId())
    let rotated = false
    const result = await deps.store.updateGrant(async (current) => {
      if (!current) return undefined
      if (current.accessToken !== grant.accessToken || current.refreshToken !== grant.refreshToken) {
        deps.log.debug('OIDC refresh 采用其他实例已更新的 grant')
        return undefined
      }
      if (!current.refreshToken) return null
      let refreshed
      try {
        refreshed = await core.refresh(current)
      } catch (err) {
        const mapped = mapCoreError(err, 'token')
        if (mapped.code === 'REMOTE_OIDC_TOKEN_FAILED') {
          deps.log.warn(`OIDC refresh token 失败: ${mapped.message}`)
        }
        throw mapped
      }
      if (!refreshed) {
        deps.log.warn('OIDC refresh token 被拒绝')
        return null
      }
      rotated = true
      return {
        issuer: deps.config.issuerUrl,
        relay: deps.config.relayUrl,
        clientId: deps.config.clientId,
        nodeId: current.nodeId || fallbackNodeId,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        expiresAt: refreshed.expiresAt,
        domain: deps.domain,
      }
    })
    if (!result) return null
    if (rotated) deps.log.debug('OIDC access token 已刷新')
    return result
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
      try {
        await core.revoke(grant)
      } catch (err) {
        deps.log.debug(`OIDC revoke 失败: ${messageOf(err)}`)
      }
    },
    dispose() {
      disposed = true
      current?.cancel('OIDC client disposed')
      current = null
    },
  }
}
