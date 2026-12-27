/**
 * 插件入口与 Host 核心组装（契约 §6.1）：配置解析、凭据、OIDC、隧道、
 * 会话共享桥 / 宿主级 E2EE 桥 / WebUI 桥 / 控制路由的接线，以及供
 * 「若智词元」侧栏面板读取的宿主状态与开关。
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

import type { Context } from '@deepseek-ai/cordis'

import { fetchUserInfo } from './account.js'
import { GOOFTOKEN_SEARCH_MODEL, GOOFTOKEN_SEARCH_PROVIDER } from './constants.js'
import { autoShareTarget, type AutoShareSession } from './auto-share.js'
import { createAutoShareCoordinator, type AutoShareCoordinator } from './auto-share-coordinator.js'
import type {
  GoofTokenController,
  PanelHostState,
  PanelSession,
  RemoteCommandResult,
  SetupPreviewResult,
  UsageResult,
} from './controller.js'
import { DEFAULT_CONFIG, resolveConfig, resolveDomain, type Config, type Logger, type ResolvedConfig } from './config.js'
import { registerControlRoute } from './control-route.js'
import {
  createCredentialStore,
  type AccountRecord,
  type CredentialStore,
  type DeviceIdentity,
  type Grant,
  type HostPrefs,
} from './credentials.js'
import { generateDeviceKeys, systemRng, type Rng } from './crypto/index.js'
import { createE2eeBridge, type E2eeBridge } from './e2ee-bridge.js'
import { loadGrantState, type GrantState } from './grant-state.js'
import { createOidcClient, type OidcClient, type OidcError, type OidcLogin } from './oidc.js'
import { shouldOpenHostBrowser } from './login-ui.js'
import { fetchGatewayModels } from './models.js'
import { provisionAccount, ProvisionError } from './provision.js'
import { applySetup, currentModelIds, defaultModelSelection, selectionFromIds, SetupError, type ModelSelection, type SetupReport, type SetupTargets } from './setup.js'
import { registerSessionHeaders } from './session-headers.js'
import { registerPromptGate } from './prompt-gate.js'
import { createNotifyBridge, type NotifyBridge } from './notify-bridge.js'
import { createQuotaClient, createQuotaGatedSessionBridge } from './quota.js'
import { createSessionBridge, type SessionBridge } from './session-bridge.js'
import { registerSharedEvents, type SharedEventsHub } from './shared-events.js'
import { createTunnel, type Tunnel, type TunnelStatus } from './tunnel.js'
import { fetchGatewayUsage, GatewayUsageError, type GatewayUsage } from './usage.js'
import type { HelloAckFrame, SessionSummary, StateSyncFrame } from './tunnel-protocol.js'
import { createWebUiBridge, type WebUiBridge } from './webui-bridge.js'
import { createWebUiKeyRegistry } from './webui-keys.js'
import { resolveDshVersion } from './dsh-version.js'

export { Config, DEFAULT_CONFIG } from './config.js'
export type { Logger } from './config.js'

export const name = 'dsh-gooftoken-plugin'
export const inject = ['agents', 'sessions', 'credentials']

const requireFromHere = createRequire(import.meta.url)

function readPluginVersion(): string {
  try {
    const pkg = requireFromHere('../package.json') as { version?: unknown }
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const PLUGIN_VERSION = readPluginVersion()

type ResumeAction = { kind: 'session'; sessionId: string }

/** 兼容不同 cordis 版本的 ctx.on 签名（与 notify-bridge 一致）。 */
interface HostContextLike {
  on?(
    name: string,
    listener: (...args: any[]) => unknown,
    options?: { prepend?: boolean; global?: boolean },
  ): () => unknown
}

function success(text: string): RemoteCommandResult {
  return { kind: 'success', text }
}

function failure(text: string): RemoteCommandResult {
  return { kind: 'error', text }
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

/** 有 TTY 且非 SSH/CI 时直接用系统默认浏览器打开设备授权页。 */
function openExternalUrl(url: string): void {
  const platform = process.platform
  // Never route a URL through `cmd /c start`: a query string containing `&` is a shell separator.
  const command = platform === 'darwin' ? 'open' : platform === 'win32' ? 'rundll32' : 'xdg-open'
  const args = platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.on('error', () => undefined)
    child.unref()
  } catch {
    // 无桌面环境时忽略，授权 URL 仍会显示在命令结果里。
  }
}

function loginInstruction(login: OidcLogin, hasWebUi: boolean): string {
  const lines = [
    '需要登录 GoofToken。',
    `打开授权页：${login.authorizationUrl}`,
    `确认代码：${login.userCode}`,
    hasWebUi
      ? '在浏览器中确认后，这里会自动继续。'
      : '在任意设备的浏览器打开链接并确认代码，完成后会自动继续。',
  ]
  return lines.join('\n')
}

/** 把 OIDC 错误码翻成用户能看懂的原因；未知错误保留原文。 */
function loginFailureMessage(code: string, raw: string): string {
  switch (code) {
    case 'REMOTE_OIDC_TIMEOUT':
      return '登录超时：短码已过期或网络中断，请重新登录。'
    case 'REMOTE_OIDC_NETWORK':
      return '网络异常，登录未能完成，请检查网络后重试。'
    case 'REMOTE_OIDC_AUTHORIZATION_FAILED':
      return '登录被拒绝，请重新登录并确认授权。'
    default:
      return `登录失败：${raw}`
  }
}

export function apply(ctx: Context, config: Config = DEFAULT_CONFIG): void {
  const dshVersion = resolveDshVersion(ctx)
  const cordisLogger = ctx.logger('dsh-gooftoken-plugin')
  const emit = (method: 'debug' | 'info' | 'warn' | 'error') => (...args: unknown[]) =>
    (cordisLogger[method] as (...values: unknown[]) => void)(...args)
  const log: Logger = {
    debug: emit('debug'),
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
  }

  if (!config.enabled) {
    log.info('dsh-gooftoken-plugin 已禁用')
    return
  }

  let resolved: ResolvedConfig
  try {
    resolved = resolveConfig(config)
  } catch (err) {
    log.error(`dsh-gooftoken-plugin 配置无效: ${messageOf(err)}`)
    return
  }
  const domain = resolveDomain(resolved.issuerUrl)

  let store: CredentialStore
  try {
    store = createCredentialStore(ctx, log)
  } catch (err) {
    log.error(`dsh-gooftoken-plugin 无法使用宿主凭据服务: ${messageOf(err)}`)
    return
  }
  const rng: Rng = systemRng
  // 会话桥发放、WebUI 桥消费的 WebUI 数据面密钥；仅驻留内存。
  const webuiKeys = createWebUiKeyRegistry()

  // 宿主级开关由侧栏面板维护，持久化在凭据记录里；未写入时沿用 bundle 配置。
  const configuredPrefs: HostPrefs = {
    remoteEnabled: true,
    autoShare: true,
    notifyOnTurnEnd: resolved.notifyOnTurnEnd,
    notifyOnApproval: resolved.notifyOnApproval,
  }
  let hostPrefs: HostPrefs = { ...configuredPrefs }
  let prefsLoaded: Promise<void> | null = null
  function ensurePrefs(): Promise<void> {
    prefsLoaded ??= store
      .load()
      .then((state) => {
        if (state.prefs) hostPrefs = { ...configuredPrefs, ...state.prefs }
      })
      .catch((err: unknown) => {
        log.warn(`读取宿主远控设置失败: ${messageOf(err)}`)
      })
    return prefsLoaded
  }
  void ensurePrefs()

  // 查询网关额度需要的 DSH Key 与网关地址；只在宿主内存中缓存，不写日志。
  const USAGE_KEY_TTL_MS = 5 * 60_000
  const USAGE_SNAPSHOT_TTL_MS = 30_000
  let usageKeyCache: { key: string; gatewayBaseUrl: string; at: number } | null = null
  let usageSnapshot: { usage: GatewayUsage; at: number } | null = null

  let disposed = false
  /** 退出登录清理期间暂停隧道重连，避免凭据清理前又重新连上。 */
  let loggingOut = false
  const pendingAutoShare = new Set<string>()
  /** 新建后尚未发送首条消息的共享会话；空白会话不占配额。 */
  const blankSessions = new Set<string>()
  /** 已经历 turn/start 的会话；用于首发后立即按非空白上报。 */
  const startedSessions = new Set<string>()
  const autoShareSince = Date.now()
  let sessionBridge: SessionBridge | null = null
  let autoShareCoordinator: AutoShareCoordinator | null = null
  let e2eeBridge: E2eeBridge | null = null
  let webuiBridge: WebUiBridge | null = null
  let sharedEvents: SharedEventsHub | null = null
  let notifyBridge: NotifyBridge | null = null
  let pendingLogin: OidcLogin | null = null
  /** 最近一次登录失败原因；供 WebUI 弹层展示，重新发起或登录成功时清空。 */
  let loginError: { code: string; message: string } | null = null
  let pendingAction: ResumeAction | null = null
  let loginStart: Promise<OidcLogin> | null = null
  let announcePromise: Promise<void> | null = null

  // ---- 身份与凭据 -------------------------------------------------------

  async function ensureIdentity(): Promise<DeviceIdentity> {
    const state = await store.load()
    if (state.identity) return state.identity
    const generated = generateDeviceKeys(rng)
    await store.saveIdentity(generated)
    log.info(`已生成本机 E2EE 设备密钥：${generated.bundle.keyId}`)
    return generated
  }

  async function currentNodeId(): Promise<string> {
    const identity = await ensureIdentity()
    const state = await store.load()
    if (state.grant && state.grant.nodeId !== identity.bundle.keyId) {
      await store.saveGrant({ ...state.grant, nodeId: identity.bundle.keyId })
      log.info(`节点 id 已更新为 ${identity.bundle.keyId}`)
    }
    return identity.bundle.keyId
  }

  async function validGrant(): Promise<GrantState> {
    return loadGrantState({
      store,
      refresh: async (grant) => {
        const refreshed = await oidc.refresh(grant)
        if (refreshed) log.info('OIDC access token 已刷新')
        return refreshed
      },
    })
  }

  async function refreshGrantForTunnel(): Promise<Grant | null> {
    const state = await store.load()
    if (!state.grant) return null
    try {
      return await oidc.refresh(state.grant)
    } catch (err) {
      log.warn(`隧道 token 刷新失败: ${messageOf(err)}`)
      return null
    }
  }

  /** 宿主在小程序列表里的标题：用户自定义优先，否则用配置里的 nodeName。 */
  async function displayName(): Promise<string> {
    const custom = ((await store.load()).nodeName ?? '').trim()
    return custom || resolved.nodeName
  }

  // ---- 可选服务探测（webServer / connection / approval / questions / presets）

  const optionalServices = ['webServer', 'connection', 'approval', 'permissionPresets'].filter(
    (serviceName) => {
      try {
        return Boolean(ctx.get(serviceName))
      } catch {
        return false
      }
    },
  )
  log.debug(`可选服务：${optionalServices.length > 0 ? optionalServices.join(', ') : '无'}`)
  const hasWebUi = optionalServices.includes('webServer') || optionalServices.includes('connection')

  // ---- OIDC / 隧道 ------------------------------------------------------

  const oidc: OidcClient = createOidcClient({
    config: resolved,
    store,
    log,
    domain,
    nodeId: currentNodeId,
  })

  const tunnel: Tunnel = createTunnel({
    config: resolved,
    store,
    log,
    refreshToken: refreshGrantForTunnel,
  })

  const quotaClient = createQuotaClient({
    config: resolved,
    store,
    refreshToken: refreshGrantForTunnel,
    log,
  })

  // ---- 状态帧 -----------------------------------------------------------

  function listSessions(): unknown[] {
    try {
      const service = ctx.get('sessions') as { list?: () => unknown[] } | undefined
      const sessions = service?.list?.()
      return Array.isArray(sessions) ? sessions : []
    } catch {
      return []
    }
  }

  /** 工作区归档集合；服务不可用时返回空集合，按未归档处理。 */
  function archivedSessionIds(): Set<string> {
    try {
      const registry = ctx.get('workspaceRegistry') as { archivedSessionIds?: readonly unknown[] } | undefined
      const ids = registry?.archivedSessionIds
      if (!Array.isArray(ids)) return new Set()
      return new Set(ids.filter((id): id is string => typeof id === 'string'))
    } catch {
      return new Set()
    }
  }

  function listSessionIds(): string[] {
    const out: string[] = []
    for (const session of listSessions()) {
      const id = (session as { id?: unknown } | undefined)?.id
      if (typeof id === 'string' && id.length > 0) out.push(id)
    }
    return out
  }

  function findSessionIn(sessions: unknown[], sessionId: string): unknown {
    return sessions.find((candidate) => {
      const record = candidate as { id?: unknown } | undefined
      return record?.id !== undefined && String(record.id) === sessionId
    })
  }

  function findSession(sessionId: string): unknown {
    return findSessionIn(listSessions(), sessionId)
  }

  /** 会话标题；标题服务不可用或没有标题时返回空串。 */
  function titleOfSession(session: unknown): string {
    try {
      const titles = ctx.get('sessionTitle') as
        | { get?: (session: unknown) => { title?: unknown } | undefined }
        | undefined
      const snapshot = titles?.get?.(session)
      if (typeof snapshot?.title === 'string') return snapshot.title.trim()
    } catch {
      // 标题服务不可用时由调用方决定回退值。
    }
    return ''
  }

  /**
   * 宿主当前会话摘要：与 WebUI `session.list` 返回的条目同形，供共享时补发
   * 最新的 `api-session/added`（创建时刻的旧摘要没有标题/运行状态）。
   */
  async function currentSessionSummary(sessionId: string): Promise<unknown | null> {
    try {
      const controller = ctx.get('sessionController') as
        | { list?: (request: unknown, signal?: AbortSignal) => Promise<{ items?: unknown[] }> }
        | undefined
      const result = await controller?.list?.({})
      const items = Array.isArray(result?.items) ? result.items : []
      return (
        items.find((item) => {
          const record = item as { sessionId?: unknown } | undefined
          return record?.sessionId === sessionId
        }) ?? null
      )
    } catch (err) {
      log.debug(`读取会话摘要失败: ${messageOf(err)}`)
      return null
    }
  }

  async function sessionSummaries(): Promise<SessionSummary[]> {
    if (!sessionBridge) return []
    const sessions = listSessions()
    let agents: { turnBoundaryOf?: (session: unknown) => { openTurnStartSeq?: unknown } | undefined } | undefined
    try {
      agents = ctx.get('agents') as typeof agents
    } catch {
      agents = undefined
    }
    const blankByController = new Map<string, boolean>()
    try {
      const controller = ctx.get('sessionController') as
        | { list?: (request: unknown, signal?: AbortSignal) => Promise<{ items?: unknown[] }> }
        | undefined
      const result = await controller?.list?.({})
      for (const item of Array.isArray(result?.items) ? result.items : []) {
        const record = item as { sessionId?: unknown; blank?: unknown } | undefined
        if (typeof record?.sessionId !== 'string') continue
        if (typeof record.blank === 'boolean') blankByController.set(record.sessionId, record.blank)
      }
    } catch (err) {
      log.debug(`读取会话空白状态失败: ${messageOf(err)}`)
    }

    const archived = archivedSessionIds()
    return sessionBridge.shared.filter((sessionId) => !archived.has(sessionId)).map((sessionId) => {
      const session = findSessionIn(sessions, sessionId) as { header?: { cwd?: unknown } } | undefined
      const title = titleOfSession(session) || sessionId
      let status: 'running' | 'idle' = 'idle'
      try {
        const boundary = agents?.turnBoundaryOf?.(session)
        if (boundary?.openTurnStartSeq !== null && boundary?.openTurnStartSeq !== undefined) status = 'running'
      } catch {
        // 会话不在 agent 注册表中时按 idle 处理。
      }
      const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : process.cwd()
      const controllerBlank = blankByController.get(sessionId)
      if (controllerBlank === true && !startedSessions.has(sessionId)) blankSessions.add(sessionId)
      if (controllerBlank === false) {
        blankSessions.delete(sessionId)
        startedSessions.add(sessionId)
      }
      const blank = startedSessions.has(sessionId)
        ? false
        : blankSessions.has(sessionId) || controllerBlank === true
      return { sessionId, title, cwd, status, blank }
    })
  }

  /** 共享会话是否尚未开始使用；首发前据此决定是否校验配额。 */
  async function isBlankSession(sessionId: string): Promise<boolean> {
    const id = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!id) return false
    if (startedSessions.has(id)) return false
    if (blankSessions.has(id)) return true
    const summary = (await currentSessionSummary(id)) as { blank?: unknown } | null
    if (summary?.blank === true) {
      blankSessions.add(id)
      return true
    }
    if (summary) startedSessions.add(id)
    return false
  }

  async function sendHello(): Promise<void> {
    if (!sessionBridge) return
    const identity = await ensureIdentity()
    const state = await store.load()
    if (state.grant && state.grant.nodeId !== identity.bundle.keyId) {
      await store.saveGrant({ ...state.grant, nodeId: identity.bundle.keyId })
    }
    tunnel.sendText({
      t: 'hello',
      proto: 2,
      nodeId: identity.bundle.keyId,
      hostname: await displayName(),
      platform: process.platform,
      dshVersion,
      pluginVersion: PLUGIN_VERSION,
      sessions: await sessionSummaries(),
      publicKey: identity.bundle,
      e2ee: resolved.webuiE2ee,
    })
  }

  async function sendStateSyncNow(): Promise<void> {
    if (!sessionBridge || tunnel.status !== 'online') return
    const identity = await ensureIdentity()
    const frame: StateSyncFrame = {
      t: 'state.sync',
      hostname: await displayName(),
      sessions: await sessionSummaries(),
      publicKey: identity.bundle,
      e2ee: resolved.webuiE2ee,
    }
    tunnel.sendText(frame)
  }

  function handleTunnelStatus(next: TunnelStatus): void {
    if (next === 'online') {
      const announce = (async () => {
        await sendHello()
        await sendStateSyncNow()
        // 重连或登录恢复后补共享。
        autoShareCoordinator?.reconcile()
      })()
      announcePromise = announce
      void announce
        .catch((err: unknown) => log.warn(`发送隧道 hello 失败: ${messageOf(err)}`))
        .finally(() => {
          if (announcePromise === announce) announcePromise = null
        })
      return
    }
    announcePromise = null
    if (next === 'error' || next === 'offline') {
      log.debug(`tunnel 状态：${next}`)
    }
  }

  // ---- 隧道生命周期 -----------------------------------------------------

  async function syncTunnel(): Promise<void> {
    // 登录后隧道即保持在线，0 个共享会话也可被小程序发现并打开 WebUI。
    // 登录只由 enableSession / 登录恢复触发，这里不自动发起 OIDC 登录。
    if (disposed || loggingOut) {
      tunnel.disconnect()
      return
    }
    await ensurePrefs()
    if (!hostPrefs.remoteEnabled) {
      tunnel.disconnect()
      return
    }
    const lookup = await validGrant()
    if (lookup.kind === 'invalid') {
      tunnel.disconnect()
      return
    }
    // 网络错误时保持现有连接；离线时交给隧道自身的重连退避，避免每次同步都
    // 清掉退避立刻重试。
    if (lookup.kind === 'unreachable') {
      log.debug(`刷新登录状态失败，保持当前隧道：${messageOf(lookup.error)}`)
      if (tunnel.status !== 'online') return
    }
    if (tunnel.status === 'online') {
      if (announcePromise) {
        await announcePromise.catch(() => undefined)
        return
      }
      await sendStateSyncNow()
      return
    }
    try {
      await tunnel.connect()
    } catch (err) {
      log.warn(`连接远控隧道失败: ${messageOf(err)}`)
    }
  }

  function requestSync(): void {
    if (disposed) return
    void syncTunnel().catch((err: unknown) => log.warn(`同步远控状态失败: ${messageOf(err)}`))
  }

  // ---- 新会话自动共享 ---------------------------------------------------

  function onSessionCreated(session: unknown): void {
    try {
      const id = autoShareTarget(session as AutoShareSession | undefined, autoShareSince)
      if (!id) return
      blankSessions.add(id)
      autoShareCoordinator?.offer(id)
    } catch (err) {
      log.warn(`处理新会话自动共享失败: ${messageOf(err)}`)
    }
  }

  /** 首次 turn/start 后从空白变为已使用；同步给 BFF 以便计入配额。 */
  function onSessionStarted(session: unknown, event: unknown): void {
    try {
      const type = (event as { type?: unknown } | undefined)?.type
      if (type !== 'turn/start') return
      const id = (session as { id?: unknown } | undefined)?.id
      if (typeof id !== 'string' || !id.trim()) return
      const sessionId = id.trim()
      const wasBlank = blankSessions.has(sessionId)
      blankSessions.delete(sessionId)
      startedSessions.add(sessionId)
      if (wasBlank && sessionBridge?.isShared(sessionId)) void sendStateSyncNow()
    } catch (err) {
      log.warn(`处理会话开始使用失败: ${messageOf(err)}`)
    }
  }

  function onSessionArchived(request: unknown): void {
    try {
      const rawId = (request as { sessionId?: unknown } | undefined)?.sessionId
      if (typeof rawId !== 'string') return
      const sessionId = rawId.trim()
      if (!sessionId) return
      // 阻断自动补回，并回滚在途自动加入。
      autoShareCoordinator?.excludeFromAutoShare(sessionId)
      if (!sessionBridge?.isShared(sessionId)) {
        log.debug(`会话已归档，无需取消共享：${sessionId}`)
        return
      }
      void sessionBridge.toggle(sessionId, false).then(
        (result) => {
          if (result.ok) log.info(`会话已归档，已自动取消共享：${sessionId}`)
          else log.warn(`会话已归档，但取消共享失败：${result.error ?? 'unknown error'}`)
        },
        (err: unknown) => {
          log.warn(`会话已归档，但取消共享失败：${messageOf(err)}`)
        },
      )
    } catch (err) {
      log.warn(`处理会话归档失败：${messageOf(err)}`)
    }
  }

  // ---- 账号 / 登录 / 一键配置 ------------------------------------------

  function setupReportText(report: SetupReport): string {
    const lines: string[] = []
    if (!report.targets.models) lines.push('模型：本次未配置。')
    else if (report.modelsConfigured) {
      const providers = report.providerIds.join('、')
      lines.push(`已配置 GoofToken 模型：${report.modelCount} 个模型，写入 provider ${providers}。`)
    } else lines.push('模型：配置失败（见下方注意）。')
    if (!report.targets.search) lines.push('网页搜索：本次未配置。')
    else if (report.searchConfigured) lines.push(`网页搜索：已配置（${GOOFTOKEN_SEARCH_MODEL}，provider ${GOOFTOKEN_SEARCH_PROVIDER}）。`)
    else lines.push('网页搜索：配置失败（见下方注意）。')
    if (report.modelsConfigured) {
      lines.push(report.defaultModel ? `默认模型：${report.defaultModel}` : '默认模型：保持原选择。')
    }
    if (report.modelsConfigured && report.fallback) lines.push('提示：没有可用的 Web UI，已按标准档位导入；可在「若智词元」面板重新选择。')
    for (const note of report.notes) lines.push(`注意：${note}`)
    return lines.join('\n')
  }

  async function provisionWithRetry(grant: Grant): Promise<Awaited<ReturnType<typeof provisionAccount>>> {
    try {
      return await provisionAccount(grant)
    } catch (error) {
      if (error instanceof ProvisionError && error.code === 'PROVISION_UNAUTHORIZED' && grant.refreshToken) {
        const refreshed = await oidc.refresh(grant)
        if (refreshed) return await provisionAccount(refreshed)
      }
      throw error
    }
  }

  interface SetupCatalog {
    gatewayBaseUrl: string
    key: string
    account: AccountRecord
    models: Awaited<ReturnType<typeof fetchGatewayModels>>
  }

  function setupFailureText(error: unknown, manual: boolean): string {
    if (error instanceof ProvisionError) {
      const hint = error.code === 'PROVISION_UNSUPPORTED'
        ? '\n可改用面板里的「手动填写 AI API Key」。'
        : ''
      return `${error.message}${hint}`
    }
    if (error instanceof SetupError) return error.message
    return `${manual ? '手动配置' : '一键配置'}失败：${messageOf(error)}`
  }

  async function loadAutoCatalog(): Promise<SetupCatalog> {
    const lookup = await validGrant()
    if (lookup.kind === 'unreachable') {
      throw new SetupError('SETUP_OFFLINE', '网络异常，暂时无法刷新登录状态，请稍后重试。')
    }
    if (lookup.kind === 'invalid') {
      throw new SetupError('SETUP_UNAVAILABLE', '需要先登录 GoofToken，请在「若智词元」面板登录。')
    }
    const grant = lookup.grant
    const provisioned = await provisionWithRetry(grant)
    log.info(`已获取 GoofToken AI API Key：${provisioned.apiKey.name}（${provisioned.apiKey.reused ? '复用' : '新建'}）`)
    let info: Awaited<ReturnType<typeof fetchUserInfo>> | undefined
    try {
      info = await fetchUserInfo(grant)
    } catch (error) {
      log.debug(`读取 GoofToken 账号信息失败：${messageOf(error)}`)
    }
    const models = await fetchGatewayModels(provisioned.gatewayBaseUrl, provisioned.apiKey.value)
    if (models.length === 0) throw new SetupError('SETUP_NO_MODELS', 'GoofToken 模型目录为空，未写入配置。')
    return {
      gatewayBaseUrl: provisioned.gatewayBaseUrl,
      key: provisioned.apiKey.value,
      account: {
        userId: provisioned.account.userId,
        sub: info?.sub,
        picture: info?.picture,
        email: provisioned.account.email || info?.email,
        name: provisioned.account.name || info?.name,
        tierCode: provisioned.account.tierCode,
        tierName: provisioned.account.tierName,
        keyId: provisioned.apiKey.id,
        keyName: provisioned.apiKey.name,
        keySource: 'auto',
      },
      models,
    }
  }

  async function loadManualCatalog(apiKey: string): Promise<SetupCatalog> {
    const key = apiKey.trim()
    if (!key) throw new SetupError('SETUP_UNAVAILABLE', 'API Key 不能为空。')
    if (!/^[\x21-\x7E]+$/.test(key)) throw new SetupError('SETUP_UNAVAILABLE', 'API Key 只能包含可打印 ASCII 字符。')
    const models = await fetchGatewayModels(resolved.gatewayFallback, key)
    if (models.length === 0) throw new SetupError('SETUP_NO_MODELS', 'GoofToken 模型目录为空，未写入配置。')
    return { gatewayBaseUrl: resolved.gatewayFallback, key, account: { keySource: 'manual' }, models }
  }

  async function applyCatalog(
    catalog: SetupCatalog,
    targets: SetupTargets,
    keepDefault: boolean,
    selection?: ModelSelection,
  ): Promise<RemoteCommandResult> {
    const report = await applySetup(ctx, {
      gatewayBaseUrl: catalog.gatewayBaseUrl,
      key: catalog.key,
      models: catalog.models,
      targets,
      selection,
      account: catalog.account,
      store,
      keepDefault,
    }, log)
    return success(setupReportText(report))
  }

  /**
   * 供 WebUI 弹层读取模型目录；只读，不写入 DSH 配置。
   * 传 apiKey 时走手动 Key，否则用当前登录账号签发/复用专用 Key。
   */
  async function setupPreview(apiKey?: string): Promise<SetupPreviewResult> {
    try {
      const catalog = apiKey === undefined ? await loadAutoCatalog() : await loadManualCatalog(apiKey)
      // 优先回显 DSH 里当前 provider 已写入的调用 ID；目录变化时再退回推荐档位。
      const available = new Set(catalog.models.map(model => model.id))
      const configured = currentModelIds(ctx).filter(id => available.has(id))
      const current = configured.length > 0 ? selectionFromIds(catalog.models, configured, resolved) : null
      const fallback = defaultModelSelection(catalog.models, resolved)
      return {
        kind: 'success',
        preview: {
          models: catalog.models.map(model => ({
            id: model.id,
            baseModel: model.baseModel,
            grade: model.grade,
            gradeSuffix: model.gradeSuffix,
            displayName: model.displayName,
            vendor: model.vendor,
          })),
          defaultIds: current?.ids ?? fallback.ids,
        },
      }
    } catch (error) {
      return { kind: 'error', text: setupFailureText(error, apiKey !== undefined) }
    }
  }

  /** 应用面板选中的调用 ID；重新拉取目录，防止用过期快照写配置。 */
  async function setupApply(
    ids: readonly string[],
    apiKey?: string,
    keepDefault = false,
    targets: SetupTargets = { models: true, search: true },
  ): Promise<RemoteCommandResult> {
    try {
      const catalog = apiKey === undefined ? await loadAutoCatalog() : await loadManualCatalog(apiKey)
      let selection: ModelSelection | undefined
      if (targets.models) {
        selection = selectionFromIds(catalog.models, ids, resolved) ?? undefined
        if (!selection) return failure('模型目录已变化，请重新打开配置面板选择。')
      }
      const result = await applyCatalog(catalog, targets, keepDefault, selection)
      if (result.kind === 'success') usageSnapshot = null
      return result
    } catch (error) {
      return failure(setupFailureText(error, apiKey !== undefined))
    }
  }

  async function resumeAction(action: ResumeAction | null): Promise<void> {
    if (action?.kind === 'session') {
      if (sessionBridge) {
        const result = await enableSession(action.sessionId, true)
        if (result.kind !== 'success') log.warn(`登录后开启会话远控失败: ${result.text}`)
      }
      await syncTunnel()
      autoShareCoordinator?.reconcile()
      return
    }
    await syncTunnel()
    autoShareCoordinator?.reconcile()
    if (action === null) log.info('已登录 GoofToken；可在「若智词元」面板配置模型与搜索。')
  }

  /** 登录失败统一记录，供面板登录卡片展示。 */
  function recordLoginFailure(err: unknown): void {
    const code = (err as Partial<OidcError> | undefined)?.code ?? 'REMOTE_OIDC_FAILED'
    if (code === 'REMOTE_OIDC_CANCELLED') {
      loginError = null
      return
    }
    loginError = { code, message: loginFailureMessage(code, messageOf(err)) }
    log.warn(loginError.message)
  }

  async function startLogin(action: ResumeAction | null): Promise<OidcLogin> {
    if (disposed) throw new Error('dsh-gooftoken-plugin 已卸载')
    loginError = null
    if (action) pendingAction = action
    if (pendingLogin) return pendingLogin
    if (loginStart) return loginStart

    const starting = oidc.start()
      .catch((err: unknown) => {
        recordLoginFailure(err)
        throw err
      })
      .then((login) => {
        pendingLogin = login
        // WebUI 由客户端的「打开授权页」用 window.open 打开；宿主只在本机 TTY
        // 场景直接打开，避免无头环境弹不出浏览器。
        if (shouldOpenHostBrowser(hasWebUi, Boolean(process.stdin.isTTY), process.env)) {
          openExternalUrl(login.authorizationUrl)
        }
        const completion = login.wait().then(
          async (grant) => {
            pendingLogin = null
            const resume = pendingAction
            pendingAction = null
            loginError = null
            usageSnapshot = null
            log.info('OIDC 登录成功')
            try {
              const info = await fetchUserInfo(grant)
              const current = await store.load()
              await store.saveAccount({
                ...current.account,
                sub: info.sub ?? current.account?.sub,
                picture: info.picture ?? current.account?.picture,
                email: info.email ?? current.account?.email,
                name: info.name ?? info.preferredUsername ?? current.account?.name,
              })
            } catch (err) {
              log.debug(`读取 GoofToken 账号信息失败：${messageOf(err)}`)
            }
            try {
              await resumeAction(resume)
            } catch (err) {
              log.warn(`登录后恢复远控失败：${messageOf(err)}`)
            }
            return grant
          },
          (err: unknown) => {
            pendingLogin = null
            pendingAction = null
            recordLoginFailure(err)
            throw err
          },
        )
        void completion.catch(() => undefined)
        return login
      })
    loginStart = starting.finally(() => {
      loginStart = null
    })
    return loginStart
  }

  // ---- 命令控制器 -------------------------------------------------------

  async function enableSession(sessionId: string, enabled: boolean): Promise<RemoteCommandResult> {
    if (!sessionBridge) return failure('会话桥尚未初始化，请稍后重试。')
    await ensurePrefs()
    if (!enabled) {
      const result = await sessionBridge.toggle(sessionId, false)
      if (result.ok) autoShareCoordinator?.noteManualToggle(sessionId, false)
      await syncTunnel()
      return result.ok ? success('已关闭当前会话的远控。') : failure(`关闭会话远控失败：${result.error ?? 'unknown error'}`)
    }
    if (!hostPrefs.remoteEnabled) {
      return failure('宿主远控已关闭，请先在「若智词元」面板打开远控总开关。')
    }
    const lookup = await validGrant()
    if (archivedSessionIds().has(sessionId)) {
      autoShareCoordinator?.excludeFromAutoShare(sessionId)
      return failure('会话已归档，无法开启共享。')
    }
    if (lookup.kind === 'unreachable') {
      return failure('网络异常，暂时无法确认登录状态，请稍后重试。')
    }
    if (lookup.kind === 'invalid') {
      const login = await startLogin({ kind: 'session', sessionId })
      return success(loginInstruction(login, hasWebUi))
    }
    const result = await sessionBridge.toggle(sessionId, true)
    if (archivedSessionIds().has(sessionId)) {
      autoShareCoordinator?.excludeFromAutoShare(sessionId)
      const rollback = await sessionBridge
        .toggle(sessionId, false)
        .catch((err: unknown) => ({ ok: false, error: messageOf(err) }))
      if (!rollback.ok) log.warn(`归档回滚共享失败（${sessionId}）：${rollback.error ?? 'unknown error'}`)
      try {
        await syncTunnel()
      } catch (err) {
        log.warn(`归档回滚后同步远控状态失败：${messageOf(err)}`)
      }
      return failure('会话已归档，无法开启共享。')
    }
    if (!result.ok) {
      if (result.code === 'REMOTE_QUOTA_EXCEEDED' && result.error) return failure(result.error)
      return failure(`开启会话远控失败：${result.error ?? 'unknown error'}`)
    }
    autoShareCoordinator?.noteManualToggle(sessionId, true)
    await syncTunnel()
    // E2EE 与安全码是宿主级概念：客户端首次连接时才进入待批准队列。
    return success('已开启会话远控。手机端首次连接会在宿主 WebUI 弹出配对确认，核对安全码后允许即可。')
  }

  /** 面板读取的账号状态；顺带确认会话仍可用，刷新被拒时本地 grant 已被清理。 */
  async function accountState(): Promise<Record<string, unknown>> {
    let lookup: GrantState
    try {
      lookup = await validGrant()
    } catch (err) {
      log.debug(`刷新登录状态失败：${messageOf(err)}`)
      lookup = { kind: 'unreachable', error: err }
    }
    const state = await store.load()
    const account = state.account
    const loggedIn = lookup.kind === 'ok' || (lookup.kind === 'unreachable' && Boolean(state.grant))
    const expiresAt = lookup.kind === 'ok' ? lookup.grant.expiresAt : state.grant?.expiresAt ?? 0
    return {
      loggedIn,
      loginPending: pendingLogin !== null,
      loginExpiresAt: pendingLogin?.expiresAt ?? 0,
      loginError: loginError?.message ?? '',
      loginErrorCode: loginError?.code ?? '',
      login: pendingLogin
        ? {
            authorizationUrl: pendingLogin.authorizationUrl,
            userCode: pendingLogin.userCode,
            expiresAt: pendingLogin.expiresAt,
          }
        : null,
      userId: account?.userId ?? 0,
      sub: account?.sub ?? '',
      picture: account?.picture ?? '',
      email: account?.email ?? '',
      name: account?.name ?? '',
      tierCode: account?.tierCode ?? '',
      tierName: account?.tierName ?? '',
      expiresAt,
      keySource: account?.keySource ?? '',
      keyName: account?.keyName ?? '',
      gatewayBaseUrl: account?.gatewayBaseUrl ?? '',
      providerId: account?.providerId ?? '',
      model: account?.model ?? '',
      searchConfigured: account?.searchConfigured === true,
      configured: Boolean(account?.configuredAt),
      configuredAt: account?.configuredAt ?? 0,
    }
  }

  /** 取（并缓存）查询网关额度所需的 DSH Key 与网关地址；Key 只驻留宿主内存。 */
  async function usageCredentials(grant: Grant): Promise<{ key: string; gatewayBaseUrl: string }> {
    if (usageKeyCache && Date.now() - usageKeyCache.at < USAGE_KEY_TTL_MS) {
      return { key: usageKeyCache.key, gatewayBaseUrl: usageKeyCache.gatewayBaseUrl }
    }
    const provisioned = await provisionWithRetry(grant)
    usageKeyCache = {
      key: provisioned.apiKey.value,
      gatewayBaseUrl: provisioned.gatewayBaseUrl,
      at: Date.now(),
    }
    return { key: usageKeyCache.key, gatewayBaseUrl: usageKeyCache.gatewayBaseUrl }
  }

  /** 网关额度：订阅套餐与按量余额；30 秒内复用快照，避免面板轮询打爆接口。 */
  async function usageState(): Promise<UsageResult> {
    if (usageSnapshot && Date.now() - usageSnapshot.at < USAGE_SNAPSHOT_TTL_MS) {
      return { kind: 'success', usage: usageSnapshot.usage }
    }
    try {
      const lookup = await validGrant()
      if (lookup.kind === 'unreachable') {
        return { kind: 'error', text: '网络异常，暂时无法刷新登录状态，请稍后重试。' }
      }
      if (lookup.kind === 'invalid') {
        return { kind: 'error', text: '需要先登录 GoofToken，请在「若智词元」面板登录。' }
      }
      const source = await usageCredentials(lookup.grant)
      const usage = await fetchGatewayUsage(source.gatewayBaseUrl, source.key)
      usageSnapshot = { usage, at: Date.now() }
      return { kind: 'success', usage }
    } catch (error) {
      log.debug(`查询 GoofToken 网关额度失败: ${messageOf(error)}`)
      if (error instanceof GatewayUsageError || error instanceof ProvisionError) {
        return { kind: 'error', text: error.message }
      }
      return { kind: 'error', text: `查询 GoofToken 额度失败：${messageOf(error)}` }
    }
  }

  /** 面板远控区块的会话列表：标题、共享状态与运行状态。包含未载入的持久会话。 */
  async function panelSessions(): Promise<PanelSession[]> {
    let agents: { turnBoundaryOf?: (session: unknown) => { openTurnStartSeq?: unknown } | undefined } | undefined
    try {
      agents = ctx.get('agents') as typeof agents
    } catch {
      agents = undefined
    }
    const archived = archivedSessionIds()

    // 从 sessionController 获取全量会话（含未载入的持久会话）。
    type ControllerItem = {
      sessionId: string
      origin?: string
      running?: boolean
      blank?: boolean
    }
    let controllerItems: ControllerItem[] = []
    try {
      const controller = ctx.get('sessionController') as
        | { list?: (request: unknown, signal?: AbortSignal) => Promise<{ items?: unknown[] }> }
        | undefined
      const result = await controller?.list?.({})
      for (const item of Array.isArray(result?.items) ? result.items : []) {
        const record = item as { sessionId?: unknown; origin?: unknown; running?: unknown } | undefined
        if (typeof record?.sessionId !== 'string') continue
        controllerItems.push({
          sessionId: record.sessionId,
          origin: typeof record.origin === 'string' ? record.origin : undefined,
          running: record.running === true,
        })
      }
    } catch (err) {
      log.debug(`panelSessions: sessionController.list 失败: ${messageOf(err)}`)
      // 回退到仅使用已载入的会话。
      controllerItems = listSessions().slice(0, 100).map((session) => {
        const record = session as { id?: unknown; header?: { origin?: unknown } } | undefined
        const id = typeof record?.id === 'string' ? record.id.trim() : ''
        return { sessionId: id, origin: typeof record?.header?.origin === 'string' ? record.header.origin : undefined }
      }).filter(item => item.sessionId)
    }

    // 预建已载入会话索引，用于获取 running 状态与 delegationDepth。
    const loadedSessions = new Map<string, unknown>()
    for (const session of listSessions()) {
      const record = session as { id?: unknown } | undefined
      const id = typeof record?.id === 'string' ? record.id.trim() : ''
      if (id) loadedSessions.set(id, session)
    }

    const out: PanelSession[] = []
    for (const item of controllerItems.slice(0, 100)) {
      const id = item.sessionId.trim()
      if (!id) continue
      // 子代理会话不进入共享列表。
      if (item.origin === 'subagent') continue
      if (archived.has(id)) continue

      const loaded = loadedSessions.get(id)
      const loadedRecord = loaded as {
        header?: { origin?: unknown; delegationDepth?: unknown }
      } | undefined
      if (typeof loadedRecord?.header?.delegationDepth === 'number' && loadedRecord.header.delegationDepth > 0) continue

      let running = item.running ?? false
      if (loaded) {
        try {
          const boundary = agents?.turnBoundaryOf?.(loaded)
          running = boundary?.openTurnStartSeq !== null && boundary?.openTurnStartSeq !== undefined
        } catch {
          // 会话不在 agent 注册表中时按 item.running 处理。
        }
      }
      out.push({ id, title: titleOfSession(loaded) || id, shared: sessionBridge?.isShared(id) ?? false, running })
    }
    return out
  }

  async function panelHostState(): Promise<PanelHostState> {
    await ensurePrefs()
    return {
      prefs: { ...hostPrefs },
      tunnelStatus: tunnel.status,
      hostName: await displayName(),
      sessions: await panelSessions(),
      version: { plugin: PLUGIN_VERSION, dsh: dshVersion },
    }
  }

  /** 合并并持久化宿主开关；远控总开关变化时立即断开或重建隧道。 */
  async function saveHostPrefs(patch: Partial<HostPrefs>): Promise<RemoteCommandResult> {
    await ensurePrefs()
    const next: HostPrefs = { ...hostPrefs }
    for (const key of Object.keys(patch) as Array<keyof HostPrefs>) {
      const value = patch[key]
      if (typeof value === 'boolean') next[key] = value
    }
    const remoteChanged = next.remoteEnabled !== hostPrefs.remoteEnabled
    const autoShareChanged = next.autoShare !== hostPrefs.autoShare
    try {
      await store.savePrefs(next)
    } catch (err) {
      return failure(`保存宿主设置失败：${messageOf(err)}`)
    }
    hostPrefs = next
    if (remoteChanged) {
      if (next.remoteEnabled) requestSync()
      else {
        webuiBridge?.stopAll()
        tunnel.disconnect()
      }
    }
    if (!next.remoteEnabled || !next.autoShare) autoShareCoordinator?.pause()
    else if (remoteChanged || autoShareChanged) autoShareCoordinator?.reconcile()
    if (!remoteChanged) return success('已更新宿主远控设置。')
    return success(next.remoteEnabled ? '已开启宿主远控，隧道正在重连。' : '已关闭宿主远控，隧道已断开。')
  }

  async function loginCommand(): Promise<RemoteCommandResult> {
    if (pendingLogin) return success(loginInstruction(pendingLogin, hasWebUi))
    const login = await startLogin(null)
    // WebUI 面板有独立的设备授权 UI，不需要再把指令文本作为 toast 展示。
    return success(hasWebUi ? '' : loginInstruction(login, hasWebUi))
  }

  async function cancelLoginCommand(): Promise<RemoteCommandResult> {
    if (!pendingLogin) return success('当前没有等待确认的登录。')
    pendingLogin.cancel('panel')
    pendingLogin = null
    pendingAction = null
    loginError = null
    return success('已取消登录。')
  }

  async function logoutCommand(): Promise<RemoteCommandResult> {
    usageKeyCache = null
    usageSnapshot = null
    // 退出过程中暂停隧道重连，避免清理凭据期间又被 state.sync 拉起。
    loggingOut = true
    const state = await store.load()
    pendingLogin?.cancel('logout')
    pendingLogin = null
    loginError = null
    pendingAction = null
    if (state.grant) await oidc.revoke(state.grant)
    autoShareCoordinator?.pause()
    if (sessionBridge) await sessionBridge.stopAll()
    e2eeBridge?.dropAll()
    webuiBridge?.stopAll()
    tunnel.disconnect()
    await store.clear()
    // 宿主开关属于本机设置，退出登录不应把它们重置为默认值。
    try {
      await store.savePrefs(hostPrefs)
    } catch (err) {
      log.warn(`退出登录后保存宿主设置失败: ${messageOf(err)}`)
    }
    loggingOut = false
    return success('已退出登录并清理本机远控凭据。')
  }

  /** 查看或自定义宿主在小程序列表里的标题。 */
  async function renameHost(value?: string): Promise<RemoteCommandResult> {
    if (value === undefined) return success(`当前宿主标题：「${await displayName()}」`)
    const text = value.trim().replace(/\s+/g, ' ')
    if (!text) return failure('标题不能为空。')
    if ([...text].length > 32) return failure('标题最多 32 个字符。')
    if (text.toLowerCase() === 'reset') {
      await store.saveNodeName(undefined)
      requestSync()
      return success(`已恢复默认宿主标题「${resolved.nodeName}」。`)
    }
    await store.saveNodeName(text)
    requestSync()
    return success(`已更新宿主标题为「${text}」，手机端列表会立即同步。`)
  }

  const controller: GoofTokenController = {
    session: enableSession,
    account: accountState,
    login: loginCommand,
    cancelLogin: cancelLoginCommand,
    setupPreview,
    setupApply,
    logout: logoutCommand,
    name: renameHost,
    host: panelHostState,
    savePrefs: saveHostPrefs,
    usage: usageState,
  }

  // ---- 桥接与消息路由 ---------------------------------------------------

  sessionBridge = createQuotaGatedSessionBridge(
    createSessionBridge({
      log,
      onStateChanged: requestSync,
      // 已打开的远端 WebUI 只收到共享会话的增量事件：宿主切换共享后补一条。
      onSharedChanged: (sessionId, shared) => {
        try {
          webuiBridge?.notifySessionShared(sessionId, shared)
        } catch (err) {
          log.warn(`同步远端 WebUI 会话事件失败: ${messageOf(err)}`)
        }
        sharedEvents?.publish(sessionBridge?.shared ?? [])
      },
    }),
    { loadQuota: () => quotaClient.load(), log, isBlankSession },
  )
  autoShareCoordinator = createAutoShareCoordinator({
    log,
    canShare: async () => {
      await ensurePrefs()
      return !disposed && !loggingOut && hostPrefs.remoteEnabled && hostPrefs.autoShare
    },
    isShared: (sessionId) => sessionBridge?.isShared(sessionId) ?? false,
    checkGrant: async () => (await validGrant()).kind,
    toggle: async (sessionId, enabled) => {
      if (!sessionBridge) return { ok: false, error: 'session bridge is not ready' }
      return await sessionBridge.toggle(sessionId, enabled)
    },
    onPendingChange: (sessionId, pending) => {
      if (pending) pendingAutoShare.add(sessionId)
      else pendingAutoShare.delete(sessionId)
    },
  })
  e2eeBridge = createE2eeBridge({
    store,
    tunnel,
    rng,
    log,
    identity: ensureIdentity,
    webuiE2ee: resolved.webuiE2ee,
    sharedSessions: () => sessionBridge?.shared ?? [],
    keys: webuiKeys,
  })
  notifyBridge = createNotifyBridge(ctx, {
    // 通知开关由面板维护；getter 让桥在每次事件时读取最新值。
    config: {
      get notifyOnTurnEnd() {
        return hostPrefs.notifyOnTurnEnd
      },
      get notifyOnApproval() {
        return hostPrefs.notifyOnApproval
      },
    },
    log,
    tunnel,
    isShared: (sessionId) => sessionBridge?.isShared(sessionId) ?? false,
    sessionTitle: (sessionId) => titleOfSession(findSession(sessionId)),
  })
  webuiBridge = createWebUiBridge(ctx, {
    tunnel,
    log,
    keys: webuiKeys,
    // 自动共享在配额往返期间把会话视为共享，避免远端打开新会话时被 403。
    isSessionShared: (sessionId) =>
      sessionBridge!.isShared(sessionId) || pendingAutoShare.has(sessionId),
    allSessionIds: listSessionIds,
    sessionSummary: currentSessionSummary,
    sessionBlank: isBlankSession,
    // 远端空白会话首发前取一次账号配额：满额时拒绝首发，避免隧道被 BFF 关闭。
    sessionQuota: async () => {
      try {
        return await quotaClient.load()
      } catch (err) {
        log.warn(`首发前查询远控会话配额失败，按放行处理: ${messageOf(err)}`)
        return null
      }
    },
  })

  ctx.effect(() => {
    let off: (() => unknown) | undefined
    try {
      const on = (ctx as unknown as HostContextLike).on
      off = on?.call(ctx, 'session/created', onSessionCreated)
    } catch (err) {
      log.warn(`订阅 session/created 失败: ${messageOf(err)}`)
    }
    return () => {
      try {
        off?.()
      } catch {
        // 监听已随插件作用域移除时忽略。
      }
    }
  })

  ctx.effect(() => {
    let off: (() => unknown) | undefined
    try {
      const on = (ctx as unknown as HostContextLike).on
      off = on?.call(ctx, 'session/event', onSessionStarted)
    } catch (err) {
      log.warn(`订阅 session/event 失败: ${messageOf(err)}`)
    }
    return () => {
      try {
        off?.()
      } catch {
        // 监听已随插件作用域移除时忽略。
      }
    }
  })

  ctx.effect(() => {
    let off: (() => unknown) | undefined
    try {
      const on = (ctx as unknown as HostContextLike).on
      off = on?.call(ctx, 'workspace/session-archived', onSessionArchived)
    } catch (err) {
      log.warn(`订阅 workspace/session-archived 失败: ${messageOf(err)}`)
    }
    return () => {
      try {
        off?.()
      } catch {
        // 监听已随插件作用域移除时忽略。
      }
    }
  })

  tunnel.onText((frame) => {
    try {
      if (frame.t === 'ping') {
        tunnel.sendText({ t: 'pong', ts: typeof frame.ts === 'number' ? frame.ts : Date.now() })
        return
      }
      if (frame.t === 'pong') return
      if (frame.t === 'hello.ack') {
        const ack = frame as HelloAckFrame
        log.info(
          `隧道已就绪：档位 ${String(ack.tierCode ?? '?')}，共享会话 ${String(ack.usedSessions ?? '?')}/${String(ack.maxSessions ?? '?')}`,
        )
        return
      }
      e2eeBridge?.handleText(frame)
      webuiBridge?.handleText(frame)
    } catch (err) {
      log.error(`处理隧道文本帧失败: ${messageOf(err)}`)
    }
  })

  tunnel.onBinary((kind, streamId, payload, more) => {
    try {
      webuiBridge?.handleBinary(kind, streamId, payload, more)
    } catch (err) {
      log.error(`处理隧道二进制帧失败: ${messageOf(err)}`)
    }
  })

  tunnel.onStatus(handleTunnelStatus)

  ctx.effect(() => () => {
    if (disposed) return
    disposed = true
    pendingLogin?.cancel('dsh-gooftoken-plugin 卸载')
    pendingLogin = null
    pendingAction = null
    try {
      autoShareCoordinator?.dispose()
    } catch (err) {
      log.warn(`停止自动共享调度失败: ${messageOf(err)}`)
    }
    try {
      oidc.dispose()
    } catch (err) {
      log.warn(`关闭 OIDC 客户端失败: ${messageOf(err)}`)
    }
    try {
      sessionBridge?.dispose()
    } catch (err) {
      log.warn(`关闭会话桥失败: ${messageOf(err)}`)
    }
    try {
      e2eeBridge?.dispose()
    } catch (err) {
      log.warn(`关闭 E2EE 桥失败: ${messageOf(err)}`)
    }
    try {
      notifyBridge?.dispose()
    } catch (err) {
      log.warn(`关闭通知桥失败: ${messageOf(err)}`)
    }
    try {
      webuiBridge?.stopAll()
    } catch (err) {
      log.warn(`关闭 WebUI 桥失败: ${messageOf(err)}`)
    }
    try {
      webuiKeys.dispose()
    } catch (err) {
      log.warn(`清理 WebUI E2EE 密钥失败: ${messageOf(err)}`)
    }
    try {
      tunnel.dispose()
    } catch (err) {
      log.warn(`关闭隧道失败: ${messageOf(err)}`)
    }
  })

  ctx.effect(() => {
    sharedEvents = registerSharedEvents(ctx, {
      shared: () => sessionBridge?.shared ?? [],
      log,
    })
    return () => {
      sharedEvents?.dispose()
      sharedEvents = null
    }
  })

  ctx.effect(() => {
    const off = registerPromptGate(ctx, {
      isSessionShared: (sessionId) => sessionBridge?.isShared(sessionId) ?? false,
      isSessionBlank: isBlankSession,
      loadQuota: async () => {
        try {
          return await quotaClient.load()
        } catch (err) {
          log.warn(`首发拦截查询远控配额失败，按放行处理: ${messageOf(err)}`)
          return null
        }
      },
      log,
    })
    return () => {
      try {
        off()
      } catch {
        // 已卸载的监听无需重复移除。
      }
    }
  })

  ctx.effect(() => {
    try {
      return registerControlRoute(ctx, {
        runtime: { session: sessionBridge!, e2ee: e2eeBridge! },
        controller,
        loggedIn: async () => {
          try {
            return (await accountState()).loggedIn === true
          } catch (err) {
            log.debug(`确认登录状态失败：${messageOf(err)}`)
            return false
          }
        },
        log,
        onChanged: () => {
          void syncTunnel().catch((err: unknown) => log.warn(`控制路由同步隧道失败: ${messageOf(err)}`))
        },
      })
    } catch (err) {
      log.warn(`控制路由未注册: ${messageOf(err)}`)
      return () => undefined
    }
  })

  ctx.effect(() => registerSessionHeaders(ctx, log))

  log.info(`dsh-gooftoken-plugin 已加载：issuer=${resolved.issuerUrl} relay=${resolved.relayUrl}`)
  // 已有 grant 的宿主在插件加载后立即上线；0 个共享会话也保持隧道在线。
  void syncTunnel().catch((err: unknown) => log.warn(`启动后同步远控状态失败: ${messageOf(err)}`))
}
