/** Controller contract shared by the Host panel API and the control route. */
import type { HostPrefs } from './credentials.js'
import type { SetupTargets } from './setup.js'
import type { TunnelStatus } from './tunnel.js'
import type { GatewayUsage } from './usage.js'

export interface RemoteCommandResult {
  kind: 'success' | 'error'
  text: string
}

export interface SetupPreviewModel {
  id: string
  baseModel: string
  grade: number
  gradeSuffix: string
  displayName: string
  vendor: string
}

export interface SetupPreview {
  models: SetupPreviewModel[]
  /** 弹层默认勾选的调用 ID（每个 base model 一个推荐档位）。 */
  defaultIds: string[]
}

export type SetupPreviewResult =
  | { kind: 'success'; preview: SetupPreview }
  | { kind: 'error'; text: string }

/** One host session shown in the panel's remote-control section. */
export interface PanelSession {
  id: string
  title: string
  shared: boolean
  running: boolean
}

/** Host-level state the sidebar panel reads on every refresh. */
export interface PanelHostState {
  prefs: HostPrefs
  tunnelStatus: TunnelStatus
  hostName: string
  sessions: PanelSession[]
  version: { plugin: string; dsh: string }
}

export type UsageResult =
  | { kind: 'success'; usage: GatewayUsage }
  | { kind: 'error'; text: string }

export interface GoofTokenController {
  /** 开启/关闭当前会话远控；开启前检查登录、宿主开关与配额。 */
  session(sessionId: string, enabled: boolean): Promise<RemoteCommandResult>
  /** Structured account/setup state for the browser panel. */
  account(): Promise<Record<string, unknown>>
  /** Log in through the device flow; the panel reads the challenge from account(). */
  login(): Promise<RemoteCommandResult>
  /** Cancel the pending device authorization. */
  cancelLogin(): Promise<RemoteCommandResult>
  /** 读取模型目录供面板展示；不写配置。 */
  setupPreview(apiKey?: string): Promise<SetupPreviewResult>
  /** 应用面板选中的调用 ID。 */
  setupApply(ids: readonly string[], apiKey?: string, keepDefault?: boolean, targets?: SetupTargets): Promise<RemoteCommandResult>
  logout(): Promise<RemoteCommandResult>
  /** View or customize the host name shown in the mini-program list. */
  name(value?: string): Promise<RemoteCommandResult>
  /** Host switches, tunnel status, session list, and versions. */
  host(): Promise<PanelHostState>
  /** Merge and persist host switches; applies tunnel side effects immediately. */
  savePrefs(patch: Partial<HostPrefs>): Promise<RemoteCommandResult>
  /** Read the gateway's subscription quota and pay-as-you-go balance. */
  usage(): Promise<UsageResult>
}
