/**
 * Durable plugin state (OIDC grant, E2EE identity, TOFU pins, account/config
 * status) stored in the host credential record `dsh-gooftoken-plugin/state`.
 */
import type { Context } from '@deepseek-ai/cordis'

import type { Logger } from './config.js'
import type { DeviceKeyBundle, DevicePrivateKeys } from './crypto/index.js'

export type { DeviceKeyBundle, DevicePrivateKeys }

export interface Grant {
  issuer: string
  relay: string
  clientId: string
  nodeId: string
  accessToken: string
  refreshToken: string
  expiresAt: number
  domain: string
}

export interface DeviceIdentity {
  bundle: DeviceKeyBundle
  privateKeys: DevicePrivateKeys
}

/** Durable account and one-click setup status. */
export interface AccountRecord {
  userId?: number
  /** OIDC subject, shown in the account panel. */
  sub?: string
  /** Avatar URL from the OIDC userinfo claims. */
  picture?: string
  email?: string
  name?: string
  tierCode?: string
  tierName?: string
  keyId?: number
  keyName?: string
  keySource?: 'auto' | 'manual'
  gatewayBaseUrl?: string
  providerId?: string
  model?: string
  searchConfigured?: boolean
  configuredAt?: number
}

/** Host-level switches owned by the sidebar panel rather than the bundle config. */
export interface HostPrefs {
  /** Master switch: off disconnects the relay tunnel and refuses new shares. */
  remoteEnabled: boolean
  /** Share sessions created while the plugin is loaded. */
  autoShare: boolean
  notifyOnTurnEnd: boolean
  notifyOnApproval: boolean
}

export interface PersistedState {
  grant?: Grant
  identity?: DeviceIdentity
  /** User-defined host display name; empty uses the configured default. */
  nodeName?: string
  pins: Record<string, string>
  account?: AccountRecord
  prefs?: HostPrefs
}

export interface CredentialStore {
  load(): Promise<PersistedState>
  saveGrant(grant: Grant): Promise<void>
  /**
   * 在凭据记录锁内读-改-写 grant：返回新 grant 表示替换，null 表示清除 grant（保留其他字段），
   * undefined 表示不改动记录。返回操作完成后记录中的 grant。
   */
  updateGrant(mutate: (current: Grant | undefined) => Promise<Grant | null | undefined>): Promise<Grant | undefined>
  saveIdentity(identity: DeviceIdentity): Promise<void>
  saveNodeName(nodeName: string | undefined): Promise<void>
  setPin(peerId: string, hash: string): Promise<void>
  clearPin(peerId: string): Promise<void>
  saveAccount(account: AccountRecord): Promise<void>
  clearAccount(): Promise<void>
  savePrefs(prefs: HostPrefs): Promise<void>
  clear(): Promise<void>
}

export type CredentialStoreErrorCode = 'REMOTE_CREDENTIALS_CORRUPT' | 'REMOTE_CREDENTIALS_IO' | 'REMOTE_CREDENTIALS_UNAVAILABLE'

export class CredentialStoreError extends Error {
  readonly code: CredentialStoreErrorCode

  constructor(code: CredentialStoreErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'CredentialStoreError'
    this.code = code
  }
}

const CREDENTIAL_KEY = 'dsh-gooftoken-plugin/state'

type Dict = Record<string, unknown>

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

/**
 * The host credentials service rejects `undefined` anywhere in a payload.
 * PersistedState carries optional fields, so strip them before writing.
 */
function toJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => toJsonValue(entry))
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(value)) {
      if (nested !== undefined) out[key] = toJsonValue(nested)
    }
    return out
  }
  return value
}

function emptyState(): PersistedState {
  return { pins: {} }
}

function corrupt(message: string): CredentialStoreError {
  return new CredentialStoreError('REMOTE_CREDENTIALS_CORRUPT', message)
}

function readString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw corrupt(`credential field ${field} must be a string`)
  return value
}

function parseGrant(value: unknown): Grant | undefined {
  if (value === undefined || value === null) return undefined
  if (!isDict(value)) throw corrupt('credential field grant must be an object')
  if (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) {
    throw corrupt('credential field grant.expiresAt must be a finite number')
  }
  return {
    issuer: readString(value.issuer, 'grant.issuer'),
    relay: readString(value.relay, 'grant.relay'),
    clientId: readString(value.clientId, 'grant.clientId'),
    nodeId: readString(value.nodeId, 'grant.nodeId'),
    accessToken: readString(value.accessToken, 'grant.accessToken'),
    refreshToken: readString(value.refreshToken, 'grant.refreshToken'),
    expiresAt: value.expiresAt,
    domain: readString(value.domain, 'grant.domain'),
  }
}

function parseIdentity(value: unknown): DeviceIdentity | undefined {
  if (value === undefined || value === null) return undefined
  if (!isDict(value) || !isDict(value.bundle) || !isDict(value.privateKeys)) {
    throw corrupt('credential field identity must contain bundle and privateKeys objects')
  }
  const bundle = value.bundle
  const privateKeys = value.privateKeys
  return {
    bundle: {
      keyId: readString(bundle.keyId, 'identity.bundle.keyId'),
      ikSignPub: readString(bundle.ikSignPub, 'identity.bundle.ikSignPub'),
      ikDhPub: readString(bundle.ikDhPub, 'identity.bundle.ikDhPub'),
      spkPub: readString(bundle.spkPub, 'identity.bundle.spkPub'),
      spkSig: readString(bundle.spkSig, 'identity.bundle.spkSig'),
    },
    privateKeys: {
      ikSignPriv: readString(privateKeys.ikSignPriv, 'identity.privateKeys.ikSignPriv'),
      ikDhPriv: readString(privateKeys.ikDhPriv, 'identity.privateKeys.ikDhPriv'),
      spkPriv: readString(privateKeys.spkPriv, 'identity.privateKeys.spkPriv'),
    },
  }
}

function parseNodeName(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim()) {
    throw corrupt('credential field nodeName must be a non-empty string')
  }
  return value.trim()
}

function readOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw corrupt(`credential field ${field} must be a string`)
  return value
}

function readOptionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw corrupt(`credential field ${field} must be a finite number`)
  }
  return value
}

function readOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw corrupt(`credential field ${field} must be a boolean`)
  return value
}

function parseAccount(value: unknown): AccountRecord | undefined {
  if (value === undefined || value === null) return undefined
  if (!isDict(value)) throw corrupt('credential field account must be an object')
  const source = readOptionalString(value.keySource, 'account.keySource')
  if (source !== undefined && source !== 'auto' && source !== 'manual') {
    throw corrupt('credential field account.keySource must be "auto" or "manual"')
  }
  // 旧记录用 searchModel 表示已配置过搜索。
  const legacySearch = typeof value.searchModel === 'string' && value.searchModel.trim() ? true : undefined
  return {
    userId: readOptionalNumber(value.userId, 'account.userId'),
    sub: readOptionalString(value.sub, 'account.sub'),
    picture: readOptionalString(value.picture, 'account.picture'),
    email: readOptionalString(value.email, 'account.email'),
    name: readOptionalString(value.name, 'account.name'),
    tierCode: readOptionalString(value.tierCode, 'account.tierCode'),
    tierName: readOptionalString(value.tierName, 'account.tierName'),
    keyId: readOptionalNumber(value.keyId, 'account.keyId'),
    keyName: readOptionalString(value.keyName, 'account.keyName'),
    keySource: source,
    gatewayBaseUrl: readOptionalString(value.gatewayBaseUrl, 'account.gatewayBaseUrl'),
    providerId: readOptionalString(value.providerId, 'account.providerId'),
    model: readOptionalString(value.model, 'account.model'),
    searchConfigured: readOptionalBoolean(value.searchConfigured, 'account.searchConfigured') ?? legacySearch,
    configuredAt: readOptionalNumber(value.configuredAt, 'account.configuredAt'),
  }
}

function parsePrefs(value: unknown): HostPrefs | undefined {
  if (value === undefined || value === null) return undefined
  if (!isDict(value)) throw corrupt('credential field prefs must be an object')
  return {
    remoteEnabled: readOptionalBoolean(value.remoteEnabled, 'prefs.remoteEnabled') ?? true,
    autoShare: readOptionalBoolean(value.autoShare, 'prefs.autoShare') ?? true,
    notifyOnTurnEnd: readOptionalBoolean(value.notifyOnTurnEnd, 'prefs.notifyOnTurnEnd') ?? true,
    notifyOnApproval: readOptionalBoolean(value.notifyOnApproval, 'prefs.notifyOnApproval') ?? true,
  }
}

function parseState(value: unknown): PersistedState {
  if (!isDict(value)) throw corrupt('credential document must be a JSON object')
  const pins: Record<string, string> = {}
  if (value.pins !== undefined) {
    if (!isDict(value.pins)) throw corrupt('credential field pins must be an object')
    for (const [peerId, hash] of Object.entries(value.pins)) {
      if (typeof hash !== 'string') throw corrupt(`credential pin for ${peerId} must be a string`)
      pins[peerId] = hash
    }
  }
  const state: PersistedState = {
    grant: parseGrant(value.grant),
    identity: parseIdentity(value.identity),
    pins,
    account: parseAccount(value.account),
    prefs: parsePrefs(value.prefs),
  }
  const nodeName = parseNodeName(value.nodeName)
  if (nodeName !== undefined) state.nodeName = nodeName
  return state
}

function parseRecord(record: unknown): PersistedState {
  if (record === undefined || record === null) return emptyState()
  if (!isDict(record) || record.kind !== 'grant') throw corrupt('credentials record must be a grant record')
  return parseState(record.payload)
}

interface CredentialProviderLike {
  readRecord(key: string): Promise<unknown>
  modifyRecord(key: string, mutate: (current: unknown) => Promise<unknown>): Promise<unknown>
  deleteRecord(key: string): Promise<void>
}

function asProvider(value: unknown): CredentialProviderLike | undefined {
  if (!isDict(value)) return undefined
  if (
    typeof value.readRecord === 'function' &&
    typeof value.modifyRecord === 'function' &&
    typeof value.deleteRecord === 'function'
  ) {
    return value as unknown as CredentialProviderLike
  }
  return undefined
}

/** Read/write the plugin's durable record through the host credentials service. */
export function createCredentialStore(ctx: Context, log: Logger): CredentialStore {
  let provider: CredentialProviderLike | undefined
  try {
    provider = asProvider(ctx.get('credentials'))
  } catch {
    provider = undefined
  }
  if (!provider) {
    throw new CredentialStoreError('REMOTE_CREDENTIALS_UNAVAILABLE', 'the host credentials service is unavailable')
  }

  async function load(): Promise<PersistedState> {
    return clone(parseRecord(await provider!.readRecord(CREDENTIAL_KEY)))
  }

  async function mutate(change: (state: PersistedState) => void): Promise<void> {
    await provider!.modifyRecord(CREDENTIAL_KEY, async (current) => {
      const state = parseRecord(current)
      change(state)
      return { kind: 'grant', payload: toJsonValue(state) }
    })
  }

  log.debug('credentials: using the dsh-gooftoken-plugin host credential record')
  return {
    load,
    async saveGrant(grant) {
      await mutate((state) => {
        state.grant = clone(grant)
      })
    },
    async updateGrant(change) {
      const record = await provider!.modifyRecord(CREDENTIAL_KEY, async (currentRecord) => {
        const state = parseRecord(currentRecord)
        const next = await change(state.grant === undefined ? undefined : clone(state.grant))
        if (next === undefined) return undefined
        if (next === null) {
          delete state.grant
        } else {
          state.grant = clone(next)
        }
        return { kind: 'grant', payload: toJsonValue(state) }
      })
      return parseRecord(record).grant
    },
    async saveIdentity(identity) {
      await mutate((state) => {
        state.identity = clone(identity)
      })
    },
    async saveNodeName(nodeName) {
      const text = nodeName?.trim()
      await mutate((state) => {
        if (text) state.nodeName = text
        else delete state.nodeName
      })
    },
    async setPin(peerId, hash) {
      await mutate((state) => {
        state.pins[peerId] = hash
      })
    },
    async clearPin(peerId) {
      await mutate((state) => {
        delete state.pins[peerId]
      })
    },
    async saveAccount(account) {
      await mutate((state) => {
        state.account = clone(account)
      })
    },
    async clearAccount() {
      await mutate((state) => {
        delete state.account
      })
    },
    async savePrefs(prefs) {
      await mutate((state) => {
        state.prefs = clone(prefs)
      })
    },
    async clear() {
      await provider!.deleteRecord(CREDENTIAL_KEY)
    },
  }
}
