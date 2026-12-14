/**
 * Web 客户端入口。
 *
 * 1. 注册左侧「若智词元」面板（sidebar.panellist + main）：账号、额度、模型、
 *    搜索服务与宿主级远控开关都在面板里完成，不再有 `/gt` 命令配置。
 * 2. 会话行尾/悬停卡片继续标记已共享会话；宿主通过 SSE 推送共享集合。
 * 3. 宿主级 E2EE 首次连接仍在页面内弹配对确认；中继代理页（手机远控页）只看不弹。
 * 4. 宿主插件图变化时整页重载，让启停的 UI 插件立即生效。
 */
import * as React from 'react'

import type { Context } from '@deepseek-ai/cordis'

import {
  emitControlChanged,
  errorText,
  postAction,
  requestStatus,
  servedThroughRelay,
  shortId,
} from './control.js'
import { pluginReloadTransport, watchPluginGraphReload, type PluginEventSourceLike } from './plugin-reload.js'
import { createSharedSessionStore, normalizeSharedSessionIds } from './shared-sessions.js'
import { registerGoofTokenPanel } from './panel/index.js'

export const name = 'dsh-gooftoken-plugin-client'
export const inject: string[] = []

const sharedSessionStore = createSharedSessionStore()

interface SessionHeaderProps {
  sessionId?: string
}

interface InjectableContextLike {
  inject?(deps: string[], callback: (scope: { slots?: SlotsLike; commandUi?: unknown }) => void): unknown
}

interface SlotsLike {
  inject(key: string, callback: () => unknown): unknown
  register(options: Record<string, unknown>, component: unknown): unknown
}

/* -------------------------------------------------------------------------- */
/* 共享会话标记                                                                  */
/* -------------------------------------------------------------------------- */

const SHARED_EVENTS_ENDPOINT = 'api/dsh-gooftoken-plugin/events'

function documentHidden(): boolean {
  const doc = (globalThis as { document?: { visibilityState?: string } }).document
  return doc?.visibilityState === 'hidden'
}

/** 订阅宿主推送的共享集合；EventSource 自带重连，重连首帧即完整快照。 */
function startSharedEvents(): () => void {
  const scope = globalThis as unknown as {
    EventSource?: new (url: string) => PluginEventSourceLike
  }
  const Ctor = scope.EventSource
  if (typeof Ctor !== 'function') return () => undefined
  let source: PluginEventSourceLike
  try {
    source = new Ctor(SHARED_EVENTS_ENDPOINT)
  } catch {
    return () => undefined
  }
  const onMessage = (event: { data?: unknown }): void => {
    try {
      const raw = typeof event.data === 'string' ? event.data : ''
      if (!raw) return
      const frame = JSON.parse(raw) as { type?: unknown; sessions?: unknown }
      if (frame?.type !== 'sessions') return
      const ids = normalizeSharedSessionIds(frame.sessions)
      if (ids) sharedSessionStore.set(ids)
    } catch {
      // 非 JSON 或未知帧忽略。
    }
  }
  try {
    source.addEventListener('message', onMessage)
  } catch {
    try {
      source.close()
    } catch {
      // 关闭失败无需处理。
    }
    return () => undefined
  }
  return () => {
    try {
      source.removeEventListener('message', onMessage)
    } catch {
      // 已关闭的事件源无需移除监听。
    }
    try {
      source.close()
    } catch {
      // 重复关闭忽略。
    }
  }
}

const SHARED_BADGE_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: '0 0 auto',
  pointerEvents: 'none',
  lineHeight: 0,
}

const SHARED_ROW_ICON_SIZE = 16

const SHARED_HOVER_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 12,
  lineHeight: '20px',
  color: 'var(--dsw-alias-hovercard-label-tertiary)',
}

const SHARED_HOVER_ICON_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  lineHeight: 0,
  transform: 'translateY(0.5px)',
}

function RemoteSharedIcon({ size = 12 }: { size?: number }): React.ReactElement {
  return React.createElement(
    'svg',
    { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
    React.createElement('rect', {
      x: 2,
      y: 3,
      width: 8.5,
      height: 6.5,
      rx: 1.5,
      stroke: 'currentColor',
      strokeWidth: 1.2,
    }),
    React.createElement('path', {
      d: 'M4.2 12.3h4.2',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinecap: 'round',
    }),
    React.createElement('circle', {
      cx: 11.4,
      cy: 11.6,
      r: 1.8,
      fill: 'var(--dsw-alias-state-success-primary)',
    }),
  )
}

function useRemoteShared(sessionId?: string): boolean {
  const shared = React.useSyncExternalStore(
    sharedSessionStore.subscribe,
    sharedSessionStore.getSnapshot,
    sharedSessionStore.getSnapshot,
  )
  const id = typeof sessionId === 'string' ? sessionId : ''
  return id !== '' && shared.has(id)
}

function RemoteSharedBadge({ sessionId }: SessionHeaderProps): React.ReactElement | null {
  if (!useRemoteShared(sessionId)) return null
  return React.createElement(
    'span',
    {
      'data-gt-remote-shared': '1',
      role: 'img',
      title: '已开启远控',
      'aria-label': '已开启远控',
      style: SHARED_BADGE_STYLE,
    },
    React.createElement(RemoteSharedIcon, { size: SHARED_ROW_ICON_SIZE }),
  )
}

function RemoteSharedHoverBadge({ sessionId }: SessionHeaderProps): React.ReactElement | null {
  if (!useRemoteShared(sessionId)) return null
  return React.createElement(
    'div',
    { 'data-gt-remote-shared-hover': '1', style: SHARED_HOVER_STYLE },
    React.createElement(
      'span',
      { style: SHARED_HOVER_ICON_STYLE },
      React.createElement(RemoteSharedIcon, { size: SHARED_ROW_ICON_SIZE }),
    ),
    React.createElement('span', null, '已开启远控'),
  )
}

function registerSharedBadge(ctx: Context): void {
  // 中继页的会话列表本来就只含共享会话，标记没有区分度。
  if (servedThroughRelay()) return
  const host = ctx as unknown as InjectableContextLike & {
    effect?(run: () => unknown, label?: string): unknown
  }
  if (typeof host.inject !== 'function') return
  try {
    if (typeof host.effect === 'function') {
      host.effect(startSharedEvents, 'dsh-gooftoken-plugin: shared session events')
    } else {
      startSharedEvents()
    }
  } catch {
    // SSE 不可用时标记不更新，不影响其余功能。
  }
  try {
    host.inject(['slots'], (scope) => {
      const slots = scope.slots
      if (!slots?.inject || !slots.register) return
      slots.inject('sidebar.session.row.trailing', () =>
        slots.register(
          { name: 'sidebar.session.row.trailing', id: 'dsh-gooftoken-plugin-shared', order: 40 },
          RemoteSharedBadge as unknown,
        ),
      )
      slots.inject('sidebar.session.row.hover', () =>
        slots.register(
          { name: 'sidebar.session.row.hover', id: 'dsh-gooftoken-plugin-shared-hover', order: 40 },
          RemoteSharedHoverBadge as unknown,
        ),
      )
    })
  } catch {
    // 侧栏插槽不可用时只影响标记本身。
  }
}

/* -------------------------------------------------------------------------- */
/* 宿主级 E2EE 配对确认                                                          */
/* -------------------------------------------------------------------------- */

interface PairingRequestState {
  clientId: string
  safetyNumber: string
}

const pairingListeners = new Set<() => void>()
let pairingRequest: PairingRequestState | null = null
let pairingDeciding = false

const OVERLAY_Z = 2147483000
const OVERLAY_BACKDROP: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: OVERLAY_Z,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
  background: 'rgba(15, 23, 42, 0.42)',
}
const OVERLAY_CARD: React.CSSProperties = {
  width: 'min(440px, 100%)',
  padding: 20,
  borderRadius: 12,
  background: 'var(--dsw-alias-bg-layer-1, #fff)',
  color: 'var(--dsw-alias-label-primary, #1f2329)',
  border: '1px solid var(--dsw-alias-border-l2, #e5e8ee)',
  boxShadow: '0 16px 48px rgba(0, 0, 0, 0.24)',
}
const OVERLAY_TITLE: React.CSSProperties = { fontSize: 16, fontWeight: 600, lineHeight: '24px' }
const OVERLAY_BODY: React.CSSProperties = {
  marginTop: 8,
  fontSize: 13,
  lineHeight: '20px',
  color: 'var(--dsw-alias-label-secondary, #5b6573)',
  whiteSpace: 'pre-wrap',
}
const OVERLAY_ERROR: React.CSSProperties = {
  ...OVERLAY_BODY,
  color: 'var(--dsw-alias-state-error-primary, #c0392b)',
}
const OVERLAY_ACTIONS: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
  marginTop: 16,
}
const OVERLAY_BUTTON: React.CSSProperties = {
  height: 32,
  padding: '0 14px',
  borderRadius: 8,
  border: '1px solid var(--dsw-alias-border-l2, #e5e8ee)',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 13,
  cursor: 'pointer',
}
const OVERLAY_PRIMARY: React.CSSProperties = {
  ...OVERLAY_BUTTON,
  borderColor: 'transparent',
  background: 'var(--dsw-alias-button-primary-fill, #4176e6)',
  color: 'var(--dsw-alias-label-primary-foreground, #fff)',
  fontWeight: 600,
}

function setPairingRequest(state: PairingRequestState | null): void {
  pairingRequest = state
  for (const listener of [...pairingListeners]) {
    try {
      listener()
    } catch {
      // 单个订阅者异常不阻塞其余订阅者。
    }
  }
}

function subscribePairing(listener: () => void): () => void {
  pairingListeners.add(listener)
  return () => {
    pairingListeners.delete(listener)
  }
}

function pairingSnapshot(): PairingRequestState | null {
  return pairingRequest
}

function PairingPrompt(): React.ReactElement | null {
  const request = React.useSyncExternalStore(subscribePairing, pairingSnapshot)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')

  React.useEffect(() => {
    if (servedThroughRelay()) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      if (!alive || documentHidden() || pairingDeciding) return
      try {
        const response = await requestStatus()
        if (!alive || pairingDeciding) return
        const pending = response.data?.pendingApprovals ?? []
        const first = pending.find((entry) => entry.clientId && entry.safetyNumber)
        if (first?.safetyNumber) {
          if (pairingRequest === null) {
            setPairingRequest({ clientId: first.clientId ?? '', safetyNumber: first.safetyNumber })
          }
          return
        }
        if (pairingRequest !== null) setPairingRequest(null)
      } catch {
        // 网络抖动忽略，下一轮重试。
      }
    }
    const loop = (): void => {
      void tick().finally(() => {
        if (alive) timer = setTimeout(loop, 3000)
      })
    }
    loop()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [])

  if (request === null) return null

  const decide = (allow: boolean): void => {
    if (busy || pairingDeciding) return
    setBusy(true)
    setError('')
    pairingDeciding = true
    void postAction({ action: allow ? 'e2ee.approve' : 'e2ee.reject', safetyNumber: request.safetyNumber })
      .then(() => {
        if (pairingRequest?.safetyNumber === request.safetyNumber) setPairingRequest(null)
      })
      .catch((err: unknown) => {
        setError(errorText(err))
      })
      .finally(() => {
        pairingDeciding = false
        setBusy(false)
        emitControlChanged()
      })
  }

  return React.createElement(
    'div',
    { style: { ...OVERLAY_BACKDROP, zIndex: OVERLAY_Z + 10 } },
    React.createElement(
      'div',
      { role: 'dialog', 'aria-modal': true, 'aria-label': '设备请求连接远控', style: OVERLAY_CARD },
      React.createElement('div', { style: OVERLAY_TITLE }, '设备请求连接远控'),
      React.createElement(
        'div',
        { style: OVERLAY_BODY },
        `设备：${shortId(request.clientId)}\n安全码：${request.safetyNumber}\n\n请与手机端显示的安全码核对，确认是你本人发起的连接后再允许。`,
      ),
      error ? React.createElement('div', { role: 'alert', style: OVERLAY_ERROR }, error) : null,
      React.createElement(
        'div',
        { style: OVERLAY_ACTIONS },
        React.createElement(
          'button',
          {
            type: 'button',
            disabled: busy,
            style: { ...OVERLAY_BUTTON, color: 'var(--dsw-alias-state-error-primary, #c0392b)' },
            onClick: () => decide(false),
          },
          '拒绝',
        ),
        React.createElement(
          'button',
          { type: 'button', disabled: busy, style: OVERLAY_PRIMARY, onClick: () => decide(true) },
          busy ? '处理中…' : '允许',
        ),
      ),
    ),
  )
}

function registerPairingPrompt(ctx: Context): void {
  const host = ctx as unknown as InjectableContextLike
  if (typeof host.inject !== 'function') return
  try {
    host.inject(['slots'], (scope) => {
      const slots = scope.slots
      if (!slots?.inject || !slots.register) return
      slots.inject('shell.overlay', () =>
        slots.register(
          { name: 'shell.overlay', id: 'dsh-gooftoken-plugin-pairing', order: 90 },
          PairingPrompt as unknown,
        ),
      )
    })
  } catch {
    // 没有 shell.overlay 时不影响面板与远控本身。
  }
}

/* -------------------------------------------------------------------------- */
/* 插件图变化后整页重载                                                          */
/* -------------------------------------------------------------------------- */

interface PluginEventsServiceLike {
  follow(signal: AbortSignal): AsyncIterable<unknown>
}

function pluginEventsService(scope: Context): PluginEventsServiceLike | undefined {
  try {
    const read = (scope as unknown as { get?: (name: string) => unknown }).get
    const service = typeof read === 'function' ? read.call(scope, 'remote.pluginEvents') : undefined
    if (service === null || typeof service !== 'object') return undefined
    const follow = (service as { follow?: unknown }).follow
    if (typeof follow !== 'function') return undefined
    return { follow: (signal) => follow.call(service, signal) as AsyncIterable<unknown> }
  } catch {
    return undefined
  }
}

function bootReleaseVersion(): unknown {
  try {
    const boot = globalThis as unknown as { __DSH_BOOT__?: { release?: { version?: unknown } } }
    return boot.__DSH_BOOT__?.release?.version
  } catch {
    return undefined
  }
}

function reloadPage(): void {
  try {
    const page = globalThis as unknown as { location?: { reload?: () => void } }
    page.location?.reload?.()
  } catch {
    // 某些 WebView 禁止 reload 时保持当前页面。
  }
}

function registerSsePluginReload(ctx: Context): void {
  const host = ctx as unknown as { effect?(run: () => unknown, label?: string): unknown }
  const start = (): (() => void) => {
    const scope = globalThis as unknown as {
      EventSource?: new (url: string) => PluginEventSourceLike
    }
    const Ctor = scope.EventSource
    if (typeof Ctor !== 'function') return () => undefined
    return watchPluginGraphReload({
      createEventSource: () => new Ctor('plugins/events'),
      reload: reloadPage,
    })
  }
  try {
    if (typeof host.effect === 'function') host.effect(start, 'dsh-gooftoken-plugin: reload on plugin changes')
    else start()
  } catch {
    // 没有 effect 能力时仍打开订阅，卸载清理交给页面生命周期。
  }
}

function registerRemotePluginReload(ctx: Context): void {
  const host = ctx as unknown as {
    inject?(deps: string[], callback: (scope: Context) => void): unknown
  }
  const start = (scope: Context): void => {
    const events = pluginEventsService(scope)
    if (events === undefined) return
    const startWatch = (): (() => void) => watchPluginGraphReload({
      follow: (signal) => events.follow(signal),
      reload: reloadPage,
    })
    const access = (() => {
      try {
        const read = (scope as unknown as { get?: (name: string) => unknown }).get
        return typeof read === 'function' ? read.call(scope, 'remoteAccess') : undefined
      } catch {
        return undefined
      }
    })() as { whenAccess?: (action: string, callback: () => () => void) => () => void } | undefined
    if (typeof access?.whenAccess === 'function') {
      try {
        access.whenAccess('pluginEvents/follow', startWatch)
        return
      } catch {
        // 访问控制不可用时退回直接跟随。
      }
    }
    const stop = startWatch()
    const scopeHost = scope as unknown as { effect?(run: () => unknown, label?: string): unknown }
    try {
      if (typeof scopeHost.effect === 'function') {
        scopeHost.effect(() => stop, 'dsh-gooftoken-plugin: reload on plugin changes')
      }
    } catch {
      stop()
    }
  }
  try {
    if (typeof host.inject === 'function') host.inject(['remote', 'remote.pluginEvents', 'remoteAccess'], start)
    else start(ctx)
  } catch {
    // 远程服务不可用时不影响面板与远控本身。
  }
}

function registerPluginReload(ctx: Context): void {
  const transport = pluginReloadTransport(bootReleaseVersion()) ?? (pluginEventsService(ctx) ? 'remote' : 'sse')
  if (transport === 'sse') registerSsePluginReload(ctx)
  else registerRemotePluginReload(ctx)
}

export function apply(ctx: Context): void {
  registerSharedBadge(ctx)
  registerPairingPrompt(ctx)
  registerPluginReload(ctx)
  if (!servedThroughRelay()) registerGoofTokenPanel(ctx)
}

export default { name, inject, apply }
