/** High-level GoofToken operations shared by every harness adapter. */
import { fetchUserInfo } from './account.js'
import { defaultStatePath, resolveConfig, type ConfigOverrides } from './config.js'
import { GoofTokenError, messageOf } from './errors.js'
import {
  defaultModelSelection,
  fetchGatewayModels,
  selectionFromIds,
  type GatewayModel,
} from './models.js'
import { createOidcClient, isTransientOidcFailure, type OidcClient, type OidcGrant } from './oidc.js'
import { provisionAccount, type ProvisionResult } from './provision.js'
import { searchWeb, type SearchResponse } from './search.js'
import { createFileStore } from './state.js'
import { MODELS_TTL_MS, USAGE_SNAPSHOT_TTL_MS } from './constants.js'
import { fetchGatewayUsage, type GatewayUsage } from './usage.js'
import type {
  AccountRecord,
  Credentials,
  GoofTokenConfig,
  Grant,
  Logger,
  LoginChallenge,
  LoginPoll,
  ModelSelection,
  StatusSnapshot,
  StoredState,
  StateStore,
} from './types.js'
import { silentLogger } from './types.js'

const LOGIN_REFRESH_MARGIN_MS = 60_000
const MAX_TRANSIENT_LOGIN_FAILURES = 8

export interface GoofTokenServiceOptions {
  harness: string
  store?: StateStore
  statePath?: string
  config?: ConfigOverrides
  logger?: Logger
  fetch?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface WaitForLoginOptions {
  timeoutMs?: number
  onChallenge?: (challenge: LoginChallenge) => void | Promise<void>
}

export interface UsageOptions {
  force?: boolean
}

export interface ModelsOptions {
  force?: boolean
}

export interface SetupSnapshot {
  credentials: Credentials
  catalog: GatewayModel[]
  selection: ModelSelection
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

function challengeOf(state: StoredState): LoginChallenge | undefined {
  if (!state.pendingLogin) return undefined
  return {
    authorizationUrl: state.pendingLogin.authorizationUrl,
    userCode: state.pendingLogin.userCode,
    expiresAt: state.pendingLogin.expiresAt,
    intervalMs: state.pendingLogin.intervalMs,
  }
}

function loginChallenge(state: StoredState): LoginChallenge {
  const challenge = challengeOf(state)
  if (!challenge) throw new GoofTokenError('LOGIN_PENDING', '当前没有等待确认的登录。')
  return challenge
}

function oauthCodeOf(error: unknown): string | undefined {
  return (error as { oauthError?: unknown } | undefined)?.oauthError as string | undefined
}

function isTransient(error: unknown): boolean {
  return isTransientOidcFailure(error)
}

/** Coalesce a login attempt's account details without dropping existing claims. */
function mergeAccount(current: AccountRecord | undefined, incoming: AccountRecord): AccountRecord {
  const next: AccountRecord = { ...current }
  for (const [key, value] of Object.entries(incoming) as Array<[keyof AccountRecord, unknown]>) {
    if (value !== undefined && value !== '') {
      ;(next as Record<string, unknown>)[key] = value
    }
  }
  return next
}

export class GoofTokenService {
  readonly harness: string
  readonly config: GoofTokenConfig
  readonly store: StateStore
  private readonly log: Logger
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly oidc: OidcClient
  private modelsCache: { models: GatewayModel[]; at: number } | null = null
  private usageCache: { usage: GatewayUsage; at: number } | null = null

  constructor(options: GoofTokenServiceOptions) {
    this.harness = options.harness
    this.config = resolveConfig({ ...options.config, harness: options.harness })
    this.store = options.store ?? createFileStore(options.statePath ?? defaultStatePath(options.harness))
    this.log = options.logger ?? silentLogger
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? sleepDefault
    this.oidc = createOidcClient({ config: this.config, fetch: this.fetchImpl, now: this.now })
  }

  get statePath(): string | undefined {
    return this.store.path
  }

  async getState(): Promise<StoredState> {
    return this.store.read()
  }

  async status(): Promise<StatusSnapshot> {
    const state = await this.store.read()
    return {
      harness: this.harness,
      loggedIn: Boolean(state.grant),
      loginPending: Boolean(state.pendingLogin && state.pendingLogin.expiresAt > this.now()),
      loginExpiresAt: state.pendingLogin?.expiresAt ?? 0,
      account: state.account,
      credential: state.credential
        ? {
            source: state.credential.source,
            keyId: state.credential.keyId,
            keyName: state.credential.keyName,
            gatewayBaseUrl: state.credential.gatewayBaseUrl,
          }
        : undefined,
      selection: state.selection,
      statePath: this.store.path,
    }
  }

  async beginLogin(): Promise<LoginChallenge> {
    const state = await this.store.read()
    if (state.pendingLogin && state.pendingLogin.expiresAt > this.now()) {
      return challengeOf(state)!
    }
    const device = await this.startDeviceWithRetry()
    const pending = {
      deviceCode: device.deviceCode,
      userCode: device.userCode,
      authorizationUrl: device.verificationUriComplete,
      expiresAt: this.now() + device.expiresIn * 1000,
      intervalMs: Math.max(device.interval, 1) * 1000,
      startedAt: this.now(),
    }
    await this.store.write({ ...state, pendingLogin: pending })
    this.log.info(`GoofToken 设备授权页：${pending.authorizationUrl}（验证码 ${pending.userCode}）`)
    return challengeOf({ version: 1, pendingLogin: pending })!
  }

  /** One polling attempt; safe to call repeatedly from an agent or status loop. */
  async pollLogin(): Promise<LoginPoll> {
    const state = await this.store.read()
    const pending = state.pendingLogin
    if (!pending) return { status: 'error', code: 'LOGIN_PENDING', message: '当前没有等待确认的登录。' }
    if (pending.expiresAt <= this.now()) {
      const next = { ...state }
      delete next.pendingLogin
      await this.store.write(next)
      return { status: 'expired', code: 'LOGIN_EXPIRED', message: '设备授权已过期，请重新登录。' }
    }

    let tokens
    try {
      tokens = await this.oidc.poll(
        {
          deviceCode: pending.deviceCode,
          userCode: pending.userCode,
          verificationUri: pending.authorizationUrl,
          verificationUriComplete: pending.authorizationUrl,
          expiresIn: Math.max(Math.ceil((pending.expiresAt - this.now()) / 1000), 1),
          interval: Math.max(Math.ceil(pending.intervalMs / 1000), 1),
        },
        pending.intervalMs,
      )
    } catch (error) {
      const oauth = oauthCodeOf(error)
      if (oauth === 'authorization_pending') {
        return { status: 'pending', challenge: loginChallenge(state) }
      }
      if (oauth === 'slow_down') {
        const intervalMs = pending.intervalMs + 5_000
        await this.store.write({ ...state, pendingLogin: { ...pending, intervalMs } })
        return { status: 'pending', challenge: loginChallenge({ ...state, pendingLogin: { ...pending, intervalMs } }) }
      }
      if (oauth === 'access_denied') {
        const next = { ...state }
        delete next.pendingLogin
        await this.store.write(next)
        return { status: 'denied', code: 'LOGIN_DENIED', message: 'GoofToken 登录被拒绝。' }
      }
      if (oauth === 'expired_token') {
        const next = { ...state }
        delete next.pendingLogin
        await this.store.write(next)
        return { status: 'expired', code: 'LOGIN_EXPIRED', message: '设备授权已过期，请重新登录。' }
      }
      if (isTransient(error) && error instanceof GoofTokenError) {
        return { status: 'error', code: error.code, message: messageOf(error), retryable: true }
      }
      const next = { ...state }
      delete next.pendingLogin
      await this.store.write(next)
      return {
        status: 'error',
        code: error instanceof GoofTokenError ? error.code : 'OIDC_FAILED',
        message: messageOf(error),
        retryable: false,
      }
    }

    const grant: Grant = {
      issuer: this.config.issuerUrl,
      clientId: this.config.clientId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? '',
      expiresAt: this.now() + tokens.expiresIn * 1000,
    }
    const next: StoredState = { ...state, grant }
    delete next.pendingLogin
    // A new login may belong to another account; never reuse the previous key or selection.
    delete next.credential
    delete next.selection
    let account = state.account
    try {
      const info = await fetchUserInfo(grant, { fetch: this.fetchImpl, timeoutMs: this.config.requestTimeoutMs })
      account = mergeAccount(account, {
        sub: info.sub,
        email: info.email,
        name: info.name ?? info.preferredUsername,
        picture: info.picture,
      })
      next.account = account
    } catch (error) {
      this.log.debug(`读取 GoofToken 账号信息失败：${messageOf(error)}`)
    }
    await this.store.write(next)
    this.log.info('GoofToken OIDC 登录成功')
    return { status: 'authorized', grant, account }
  }

  /** Wait for device authorization; useful for CLI and interactive commands. */
  async waitForLogin(options: WaitForLoginOptions = {}): Promise<Grant> {
    const state = await this.store.read()
    if (state.pendingLogin && state.pendingLogin.expiresAt > this.now()) {
      await options.onChallenge?.(challengeOf(state)!)
    } else if (!state.grant) {
      const challenge = await this.beginLogin()
      await options.onChallenge?.(challenge)
    } else {
      // Already logged in; still keep the method idempotent.
      return state.grant
    }

    const deadline = Math.min(
      (await this.store.read()).pendingLogin?.expiresAt ?? Infinity,
      this.now() + (options.timeoutMs ?? 10 * 60_000),
    )
    let failures = 0
    while (this.now() < deadline) {
      const poll = await this.pollLogin()
      if (poll.status === 'authorized') return poll.grant
      if (poll.status === 'pending') {
        failures = 0
        const interval = Math.max(poll.challenge.intervalMs, 1_000)
        await this.sleep(Math.min(interval, Math.max(deadline - this.now(), 0)))
        continue
      }
      if (poll.status === 'error' && poll.retryable) {
        failures += 1
        if (failures >= MAX_TRANSIENT_LOGIN_FAILURES) {
          throw new GoofTokenError('OIDC_NETWORK', poll.message)
        }
        await this.sleep(Math.min(1_000 * failures, 10_000))
        continue
      }
      throw new GoofTokenError(
        poll.status === 'expired' ? 'LOGIN_EXPIRED' : poll.status === 'denied' ? 'LOGIN_DENIED' : 'LOGIN_CANCELLED',
        poll.message,
      )
    }
    throw new GoofTokenError('LOGIN_EXPIRED', '登录超时：短码已过期或网络中断，请重新登录。')
  }

  /** Device-code request can be retried safely: no code has been issued yet. */
  private async startDeviceWithRetry() {
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.oidc.start()
      } catch (error) {
        lastError = error
        if (!isTransient(error) || attempt >= 2) break
        await this.sleep(attempt === 0 ? 300 : 1_000)
      }
    }
    if (lastError instanceof GoofTokenError) throw lastError
    throw new GoofTokenError('OIDC_FAILED', `申请设备授权失败：${messageOf(lastError)}`, { cause: lastError })
  }

  async cancelLogin(): Promise<void> {
    const state = await this.store.read()
    if (!state.pendingLogin) return
    const next = { ...state }
    delete next.pendingLogin
    await this.store.write(next)
  }

  /** Resolve a usable grant, refreshing it shortly before expiry. */
  async ensureGrant(): Promise<Grant> {
    const state = await this.store.read()
    const grant = state.grant
    if (!grant) throw new GoofTokenError('LOGIN_REQUIRED', '需要先登录 GoofToken。')
    if (grant.expiresAt - this.now() > LOGIN_REFRESH_MARGIN_MS) return grant
    if (!grant.refreshToken) {
      throw new GoofTokenError('LOGIN_REQUIRED', 'GoofToken 登录已过期，请重新登录。')
    }
    let refreshed: OidcGrant | null
    try {
      refreshed = await this.oidc.refresh(grant)
    } catch (error) {
      throw new GoofTokenError(isTransient(error) ? 'OIDC_NETWORK' : 'OIDC_FAILED', `刷新 GoofToken 登录失败：${messageOf(error)}`, {
        cause: error,
      })
    }
    if (!refreshed) {
      const next = { ...state }
      delete next.grant
      await this.store.write(next)
      throw new GoofTokenError('LOGIN_REQUIRED', 'GoofToken 登录已失效，请重新登录。')
    }
    const next: Grant = {
      issuer: refreshed.issuer,
      clientId: refreshed.clientId,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      expiresAt: refreshed.expiresAt,
    }
    await this.store.write({ ...state, grant: next })
    this.log.debug('GoofToken access token 已刷新')
    return next
  }

  /** Force a refresh even when the access token has not reached the expiry margin. */
  private async refreshGrantNow(): Promise<Grant> {
    const state = await this.store.read()
    const grant = state.grant
    if (!grant?.refreshToken) throw new GoofTokenError('LOGIN_REQUIRED', 'GoofToken 登录已失效，请重新登录。')
    const refreshed = await this.oidc.refresh(grant)
    if (!refreshed) {
      const next = { ...state }
      delete next.grant
      await this.store.write(next)
      throw new GoofTokenError('LOGIN_REQUIRED', 'GoofToken 登录已失效，请重新登录。')
    }
    const next: Grant = {
      issuer: refreshed.issuer,
      clientId: refreshed.clientId,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      expiresAt: refreshed.expiresAt,
    }
    await this.store.write({ ...state, grant: next })
    return next
  }

  /** Manual key path used when the server does not expose provisioning. */
  async setManualCredential(apiKey: string, gatewayBaseUrl?: string): Promise<Credentials> {
    const key = apiKey.trim()
    if (!key) throw new GoofTokenError('SETUP_INVALID', 'API Key 不能为空。')
    if (!/^[\x21-\x7E]+$/.test(key)) throw new GoofTokenError('SETUP_INVALID', 'API Key 只能包含可打印 ASCII 字符。')
    const gateway = (gatewayBaseUrl?.trim() || this.config.gatewayUrl).replace(/\/+$/, '')
    const catalog = await fetchGatewayModels(gateway, key, { fetch: this.fetchImpl, timeoutMs: this.config.requestTimeoutMs })
    if (catalog.length === 0) throw new GoofTokenError('MODELS_FAILED', 'GoofToken 模型目录为空，无法验证 Key。')
    const state = await this.store.read()
    const configuredAt = this.now()
    const credential = { source: 'manual' as const, value: key, gatewayBaseUrl: gateway, configuredAt }
    await this.store.write({
      ...state,
      credential,
      account: mergeAccount(state.account, {
        keySource: 'manual',
        gatewayBaseUrl: gateway,
        configuredAt,
      }),
    })
    this.invalidateCaches()
    return { key, gatewayBaseUrl: gateway, source: 'manual', account: (await this.store.read()).account }
  }

  /**
   * Ensure a provisioned (or manual) key exists and return it.
   * Auto provisioning is idempotent on the server and reuses the user's key.
   */
  async ensureCredentials(): Promise<Credentials> {
    const state = await this.store.read()
    if (state.credential?.value) {
      return {
        key: state.credential.value,
        gatewayBaseUrl: state.credential.gatewayBaseUrl,
        source: state.credential.source,
        account: state.account,
      }
    }

    const grant = await this.ensureGrant()
    let provisioned: ProvisionResult
    try {
      provisioned = await provisionAccount(grant, { fetch: this.fetchImpl, timeoutMs: this.config.requestTimeoutMs, sleep: this.sleep })
    } catch (error) {
      if (error instanceof GoofTokenError && error.code === 'PROVISION_UNAUTHORIZED' && grant.refreshToken) {
        const refreshed = await this.refreshGrantNow()
        provisioned = await provisionAccount(refreshed, {
          fetch: this.fetchImpl,
          timeoutMs: this.config.requestTimeoutMs,
          sleep: this.sleep,
        })
      } else {
        throw error
      }
    }

    const configuredAt = this.now()
    const credential = {
      source: 'auto' as const,
      value: provisioned.apiKey.value,
      keyId: provisioned.apiKey.id,
      keyName: provisioned.apiKey.name,
      gatewayBaseUrl: provisioned.gatewayBaseUrl,
      configuredAt,
    }
    const account = mergeAccount(state.account, {
      userId: provisioned.account.userId || undefined,
      email: provisioned.account.email || undefined,
      name: provisioned.account.name || undefined,
      tierCode: provisioned.account.tierCode || undefined,
      tierName: provisioned.account.tierName || undefined,
      keyId: provisioned.apiKey.id || undefined,
      keyName: provisioned.apiKey.name,
      keySource: 'auto',
      gatewayBaseUrl: provisioned.gatewayBaseUrl,
      configuredAt,
    })
    const current = await this.store.read()
    await this.store.write({ ...current, credential, account })
    this.invalidateCaches()
    this.log.info(
      `已获取 GoofToken AI API Key：${provisioned.apiKey.name}（${provisioned.apiKey.reused ? '复用' : '新建'}）`,
    )
    return { key: credential.value, gatewayBaseUrl: credential.gatewayBaseUrl, source: 'auto', account }
  }

  async refreshAccount(): Promise<AccountRecord | undefined> {
    const grant = await this.ensureGrant()
    const info = await fetchUserInfo(grant, { fetch: this.fetchImpl, timeoutMs: this.config.requestTimeoutMs })
    const state = await this.store.read()
    const account = mergeAccount(state.account, {
      sub: info.sub,
      email: info.email,
      name: info.name ?? info.preferredUsername,
      picture: info.picture,
    })
    await this.store.write({ ...state, account })
    return account
  }

  async models(options: ModelsOptions = {}): Promise<GatewayModel[]> {
    if (!options.force && this.modelsCache && this.now() - this.modelsCache.at < MODELS_TTL_MS) {
      return this.modelsCache.models
    }
    const credentials = await this.ensureCredentials()
    let models: GatewayModel[]
    try {
      models = await fetchGatewayModels(credentials.gatewayBaseUrl, credentials.key, {
        fetch: this.fetchImpl,
        timeoutMs: this.config.requestTimeoutMs,
      })
    } catch (error) {
      throw new GoofTokenError('MODELS_FAILED', messageOf(error), { cause: error })
    }
    if (models.length === 0) throw new GoofTokenError('MODELS_FAILED', 'GoofToken 模型目录为空。')
    this.modelsCache = { models, at: this.now() }
    return models
  }

  async usage(options: UsageOptions = {}): Promise<GatewayUsage> {
    if (!options.force && this.usageCache && this.now() - this.usageCache.at < USAGE_SNAPSHOT_TTL_MS) {
      return this.usageCache.usage
    }
    const credentials = await this.ensureCredentials()
    let usage: GatewayUsage
    try {
      usage = await fetchGatewayUsage(credentials.gatewayBaseUrl, credentials.key, {
        fetch: this.fetchImpl,
        timeoutMs: this.config.requestTimeoutMs,
      })
    } catch (error) {
      throw new GoofTokenError('USAGE_FAILED', messageOf(error), { cause: error })
    }
    this.usageCache = { usage, at: this.now() }
    return usage
  }

  /** Catalog + a valid model selection, provisioning credentials when needed. */
  async setupSnapshot(ids?: readonly string[], preferred = ''): Promise<SetupSnapshot> {
    const credentials = await this.ensureCredentials()
    const catalog = await this.models()
    let selection: ModelSelection
    if (ids && ids.length > 0) {
      const found = selectionFromIds(catalog, ids, preferred)
      if (!found) throw new GoofTokenError('SETUP_INVALID', '模型目录已变化，请重新选择。')
      selection = found
    } else {
      const state = await this.store.read()
      if (state.selection && selectionFromIds(catalog, state.selection.ids, preferred)) {
        selection = {
          ids: state.selection.ids,
          defaultModel: state.selection.defaultModel,
          fallback: state.selection.fallback,
        }
      } else {
        const recommended = defaultModelSelection(catalog, preferred)
        selection = { ...recommended, fallback: true }
      }
    }
    await this.saveSelection(selection.ids, selection.defaultModel, selection.fallback)
    return { credentials, catalog, selection }
  }

  async saveSelection(ids: readonly string[], defaultModel?: string, fallback = false): Promise<ModelSelection> {
    const catalog = await this.models()
    const available = new Set(catalog.map(model => model.id))
    const cleaned = [...new Set(ids.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))]
    if (cleaned.length === 0) throw new GoofTokenError('SETUP_INVALID', '至少选择一个模型。')
    const unknown = cleaned.filter(id => !available.has(id))
    if (unknown.length > 0) throw new GoofTokenError('SETUP_INVALID', `模型目录中没有这些调用 ID：${unknown.join('、')}`)
    const selected = catalog.filter(model => cleaned.includes(model.id))
    const chosenDefault = defaultModel?.trim()
    const next: ModelSelection = {
      ids: selected.map(model => model.id),
      defaultModel: chosenDefault && cleaned.includes(chosenDefault) ? chosenDefault : selected[0]!.id,
      fallback,
    }
    const state = await this.store.read()
    await this.store.write({ ...state, selection: next })
    return next
  }

  async search(query: string, limit?: number): Promise<SearchResponse> {
    const credentials = await this.ensureCredentials()
    return searchWeb(credentials.gatewayBaseUrl, credentials.key, query, {
      limit,
      fetch: this.fetchImpl,
      timeoutMs: Math.max(this.config.requestTimeoutMs, 30_000),
    })
  }

  async logout(): Promise<void> {
    const state = await this.store.read()
    if (state.grant) {
      try {
        await this.oidc.revoke(state.grant)
      } catch (error) {
        this.log.debug(`吊销 GoofToken 登录失败：${messageOf(error)}`)
      }
    }
    await this.store.clear()
    this.invalidateCaches()
  }

  /** Drop process-local caches after login, logout or credential changes. */
  invalidateCaches(): void {
    this.modelsCache = null
    this.usageCache = null
  }
}
