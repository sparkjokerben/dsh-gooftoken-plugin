import type { HostPrefs } from './credentials.js'
import type { GatewayModel } from './models.js'
import type { SetupTargets } from './setup.js'
import type { TunnelStatus } from './tunnel.js'
import type { GatewayUsage } from './usage.js'

export interface RemoteCommandResult {
  kind: 'success' | 'error'
  text: string
  warnings?: string[]
}

export interface SetupPreviewModel {
  id: string
  modelType?: GatewayModel['modelType']
  baseModel: string
  grade: number
  gradeSuffix: string
  displayName: string
  vendor: string
}

export interface SetupPreview {
  models: SetupPreviewModel[]
  defaultIds: string[]
}

export type SetupPreviewResult =
  | { kind: 'success'; preview: SetupPreview }
  | { kind: 'error'; text: string }

export interface PanelSession {
  id: string
  title: string
  shared: boolean
  running: boolean
}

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
  session(sessionId: string, enabled: boolean): Promise<RemoteCommandResult>
  account(): Promise<Record<string, unknown>>
  login(): Promise<RemoteCommandResult>
  cancelLogin(): Promise<RemoteCommandResult>
  setupPreview(apiKey?: string): Promise<SetupPreviewResult>
  setupApply(ids: readonly string[], apiKey?: string, keepDefault?: boolean, targets?: SetupTargets): Promise<RemoteCommandResult>
  logout(): Promise<RemoteCommandResult>
  name(value?: string): Promise<RemoteCommandResult>
  host(): Promise<PanelHostState>
  savePrefs(patch: Partial<HostPrefs>): Promise<RemoteCommandResult>
  usage(): Promise<UsageResult>
}
