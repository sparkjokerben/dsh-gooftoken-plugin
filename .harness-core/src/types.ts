/** Shared state and public service types. */

export interface Logger {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

export interface Grant {
  issuer: string
  clientId: string
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export interface PendingLogin {
  deviceCode: string
  userCode: string
  authorizationUrl: string
  expiresAt: number
  /** Polling interval after `slow_down` adjustments. */
  intervalMs: number
  startedAt: number
}

export interface AccountRecord {
  userId?: number
  sub?: string
  picture?: string
  email?: string
  name?: string
  tierCode?: string
  tierName?: string
  keyId?: number
  keyName?: string
  keySource?: 'auto' | 'manual'
  gatewayBaseUrl?: string
  configuredAt?: number
}

export interface CredentialRecord {
  source: 'auto' | 'manual'
  value: string
  keyId?: number
  keyName?: string
  gatewayBaseUrl: string
  configuredAt: number
}

export interface ModelSelection {
  ids: string[]
  defaultModel: string
  fallback?: boolean
}

export interface StoredState {
  version: 1
  grant?: Grant
  pendingLogin?: PendingLogin
  account?: AccountRecord
  credential?: CredentialRecord
  selection?: ModelSelection
}

export interface StateStore {
  readonly path?: string
  read(): Promise<StoredState>
  write(state: StoredState): Promise<void>
  clear(): Promise<void>
}

export interface GoofTokenConfig {
  issuerUrl: string
  gatewayUrl: string
  clientId: string
  scopes: string[]
  requestTimeoutMs: number
}

export interface LoginChallenge {
  authorizationUrl: string
  userCode: string
  expiresAt: number
  intervalMs: number
}

export type LoginPoll =
  | { status: 'pending'; challenge: LoginChallenge }
  | { status: 'authorized'; grant: Grant; account?: AccountRecord }
  | { status: 'expired' | 'denied' | 'cancelled'; message: string; code: string; retryable?: boolean }
  | { status: 'error'; message: string; code: string; retryable?: boolean }

export interface StatusSnapshot {
  harness: string
  loggedIn: boolean
  loginPending: boolean
  loginExpiresAt: number
  account?: AccountRecord
  credential?: { source: 'auto' | 'manual'; keyId?: number; keyName?: string; gatewayBaseUrl: string }
  selection?: ModelSelection
  statePath?: string
}

export interface Credentials {
  key: string
  gatewayBaseUrl: string
  source: 'auto' | 'manual'
  account?: AccountRecord
}

export interface SetupSelection {
  models: ModelSelection
  catalog: import('./models.js').GatewayModel[]
  credentials: Credentials
}

export interface HarnessSetupInput {
  credentials: Credentials
  models: import('./models.js').GatewayModel[]
  selectedIds: string[]
  defaultModel: string
  search: boolean
  /** Stable state path; helpers such as get-key/statusline should read the same file. */
  statePath?: string
}

export interface HarnessSetupResult {
  message: string
  notes?: string[]
}

/** A harness adapter only owns config-file writes; all remote work lives in the core. */
export interface HarnessAdapter {
  /** Stable id such as `claude-code`; used for the default state directory. */
  readonly id: string
  /** Human readable harness name. */
  readonly name: string
  /** Default state file path; adapters may override with an env/config value. */
  statePath?: string
  /** Write provider/model/search settings. Called after login/provision. */
  setup(input: HarnessSetupInput): Promise<HarnessSetupResult>
  /** Optional extra cleanup when the user uninstalls the integration. */
  teardown?(): Promise<HarnessSetupResult>
  /** Optional harness-specific hint printed after setup. */
  nextSteps?(input: HarnessSetupInput): string[]
}
