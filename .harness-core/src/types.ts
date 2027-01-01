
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
  statePath?: string
}

export interface HarnessSetupResult {
  message: string
  notes?: string[]
}

export interface HarnessAdapter {
  readonly id: string
  readonly name: string
  statePath?: string
  setup(input: HarnessSetupInput): Promise<HarnessSetupResult>
  teardown?(): Promise<HarnessSetupResult>
  nextSteps?(input: HarnessSetupInput): string[]
}
