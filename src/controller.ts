/** Controller contract shared by Host commands and the control route. */
import type { SetupTargets } from './setup.js'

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

export interface RemoteCommandController {
  session(sessionId: string, enabled: boolean): Promise<RemoteCommandResult>
  status(): Promise<RemoteCommandResult>
  /** Structured account/setup state for the browser menu. */
  account(): Promise<Record<string, unknown>>
  /** Log in, then ask whether to run setup. */
  login(sessionId?: string): Promise<RemoteCommandResult>
  /** Provision an AI key, open the WebUI picker, and write the DSH config. */
  setup(sessionId?: string, keepDefault?: boolean): Promise<RemoteCommandResult>
  /** 读取模型目录供弹层展示；不写配置。 */
  setupPreview(apiKey?: string): Promise<SetupPreviewResult>
  /** 应用弹层选中的调用 ID。 */
  setupApply(ids: readonly string[], apiKey?: string, keepDefault?: boolean, targets?: SetupTargets): Promise<RemoteCommandResult>
  /** Apply a user-supplied AI API key through the same model selection flow. */
  manualSetup(apiKey: string, sessionId?: string, keepDefault?: boolean): Promise<RemoteCommandResult>
  logout(): Promise<RemoteCommandResult>
  approve(safetyNumber: string): Promise<RemoteCommandResult>
  reset(value: string): Promise<RemoteCommandResult>
  /** View or customize the host name shown in the mini-program list. */
  name(value?: string): Promise<RemoteCommandResult>
  /** Current host display name (custom first, then the configured default). */
  hostName(): Promise<string>
}
