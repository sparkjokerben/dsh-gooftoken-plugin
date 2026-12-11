/** Panel-facing client for the Host control route (`api/dsh-gooftoken-plugin/control`). */
import type { GatewayModel } from '../models.js'
import type { GatewayUsage } from '../usage.js'

export type { GatewayUsage } from '../usage.js'

export const CONTROL_ENDPOINT = 'api/dsh-gooftoken-plugin/control'
export const CONTROL_CHANGED_EVENT = 'dsh-gooftoken-plugin-control-changed'

export interface LoginChallenge {
  authorizationUrl: string
  userCode: string
  expiresAt: number
}

export interface AccountState {
  loggedIn: boolean
  loginPending: boolean
  loginExpiresAt: number
  loginError: string
  loginErrorCode: string
  login: LoginChallenge | null
  userId: number
  sub: string
  picture: string
  email: string
  name: string
  tierCode: string
  tierName: string
  expiresAt: number
  keySource: string
  keyName: string
  gatewayBaseUrl: string
  providerId: string
  model: string
  searchConfigured: boolean
  configured: boolean
  configuredAt: number
}

export interface HostPrefs {
  remoteEnabled: boolean
  autoShare: boolean
  notifyOnTurnEnd: boolean
  notifyOnApproval: boolean
}

export interface PanelSession {
  id: string
  title: string
  shared: boolean
  running: boolean
}

export interface PanelHostState {
  prefs: HostPrefs
  tunnelStatus: string
  hostName: string
  sessions: PanelSession[]
  version: { plugin: string; dsh: string }
}

export interface E2eeClient {
  clientId?: string
  safetyNumber?: string
  pending?: boolean
}

export interface ControlStatusData {
  panel?: PanelHostState
  account?: AccountState
  sessions?: string[]
  session?: { shared?: boolean }
  safetyNumbers?: E2eeClient[]
  pendingApprovals?: E2eeClient[]
  clients?: E2eeClient[]
  loggedIn?: boolean
  text?: string
  models?: GatewayModel[]
  defaultIds?: string[]
  usage?: GatewayUsage
  approved?: number
  rejected?: number
  reset?: number
}

export interface ControlResponse {
  ok?: boolean
  data?: ControlStatusData
  error?: { code?: string; message?: string }
}

const CHANGED_EVENT = CONTROL_CHANGED_EVENT

async function readResponse(response: Response): Promise<ControlResponse> {
  try {
    return (await response.json()) as ControlResponse
  } catch {
    return { ok: false, error: { message: `控制接口返回了无法识别的响应（HTTP ${response.status}）` } }
  }
}

export async function requestControl(body: Record<string, unknown>): Promise<ControlResponse> {
  const response = await fetch(CONTROL_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readResponse(response)
}

export async function requestStatus(sessionId?: string, signal?: AbortSignal): Promise<ControlResponse> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  const response = await fetch(`${CONTROL_ENDPOINT}${query}`, { method: 'GET', signal })
  return readResponse(response)
}

export async function postAction(body: Record<string, unknown>): Promise<ControlResponse> {
  const response = await requestControl(body)
  if (response.ok === false) throw new Error(response.error?.message ?? '操作失败')
  return response
}

/** Notify same-page surfaces (pairing overlay and panel) to re-read the control route. */
export function emitControlChanged(): void {
  const target = globalThis as unknown as {
    CustomEvent?: new (type: string) => unknown
    dispatchEvent?: (event: unknown) => boolean
  }
  const EventCtor = target.CustomEvent
  const dispatch = target.dispatchEvent
  if (typeof EventCtor !== 'function' || typeof dispatch !== 'function') return
  try {
    dispatch.call(globalThis, new EventCtor(CHANGED_EVENT))
  } catch {
    // Non-browser environment.
  }
}

export function onControlChanged(listener: () => void): () => void {
  const target = globalThis as unknown as {
    addEventListener?: (type: string, handler: () => void) => void
    removeEventListener?: (type: string, handler: () => void) => void
  }
  target.addEventListener?.(CHANGED_EVENT, listener)
  return () => target.removeEventListener?.(CHANGED_EVENT, listener)
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function resultText(response: ControlResponse, fallback: string): string {
  return typeof response.data?.text === 'string' && response.data.text.trim() ? response.data.text : fallback
}

export function openExternal(url: string): void {
  const target = globalThis as unknown as {
    open?: (url: string, name?: string, features?: string) => unknown
  }
  try {
    target.open?.(url, '_blank', 'noopener,noreferrer')
  } catch {
    // Mini-program WebViews may refuse window.open; callers still show the URL.
  }
}

/** True when the page is served through the relay (`/dsh/<nodeId>/`), i.e. the phone WebUI. */
export function servedThroughRelay(): boolean {
  const location = (globalThis as { location?: { pathname?: string } }).location
  return typeof location?.pathname === 'string' && location.pathname.startsWith('/dsh/')
}

export function shortId(value: string): string {
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}

export function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  try {
    return new Date(ms).toLocaleString()
  } catch {
    return new Date(ms).toISOString()
  }
}
