/** Durable per-harness state: grant, pending login, account and API key. */
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { GoofTokenError } from './errors.js'
import type { StoredState, StateStore } from './types.js'

type Dict = Record<string, unknown>

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new GoofTokenError('STATE_CORRUPT', `状态字段 ${field} 必须是字符串`)
  return value
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  return readString(value, field)
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new GoofTokenError('STATE_CORRUPT', `状态字段 ${field} 必须是有限数字`)
  }
  return value
}

function parseGrant(value: unknown): StoredState['grant'] {
  if (value === undefined || value === null) return undefined
  if (!isDict(value)) throw new GoofTokenError('STATE_CORRUPT', 'grant 必须是对象')
  return {
    issuer: readString(value.issuer, 'grant.issuer'),
    clientId: readString(value.clientId, 'grant.clientId'),
    accessToken: readString(value.accessToken, 'grant.accessToken'),
    refreshToken: readString(value.refreshToken, 'grant.refreshToken'),
    expiresAt: optionalNumber(value.expiresAt, 'grant.expiresAt') ?? 0,
  }
}

function parsePending(value: unknown): StoredState['pendingLogin'] {
  if (value === undefined || value === null) return undefined
  if (!isDict(value)) throw new GoofTokenError('STATE_CORRUPT', 'pendingLogin 必须是对象')
  return {
    deviceCode: readString(value.deviceCode, 'pendingLogin.deviceCode'),
    userCode: readString(value.userCode, 'pendingLogin.userCode'),
    authorizationUrl: readString(value.authorizationUrl, 'pendingLogin.authorizationUrl'),
    expiresAt: optionalNumber(value.expiresAt, 'pendingLogin.expiresAt') ?? 0,
    intervalMs: optionalNumber(value.intervalMs, 'pendingLogin.intervalMs') ?? 5_000,
    startedAt: optionalNumber(value.startedAt, 'pendingLogin.startedAt') ?? Date.now(),
  }
}

function parseAccount(value: unknown): StoredState['account'] {
  if (value === undefined || value === null) return undefined
  if (!isDict(value)) throw new GoofTokenError('STATE_CORRUPT', 'account 必须是对象')
  const source = optionalString(value.keySource, 'account.keySource')
  if (source !== undefined && source !== 'auto' && source !== 'manual') {
    throw new GoofTokenError('STATE_CORRUPT', 'account.keySource 必须是 auto 或 manual')
  }
  return {
    userId: optionalNumber(value.userId, 'account.userId'),
    sub: optionalString(value.sub, 'account.sub'),
    picture: optionalString(value.picture, 'account.picture'),
    email: optionalString(value.email, 'account.email'),
    name: optionalString(value.name, 'account.name'),
    tierCode: optionalString(value.tierCode, 'account.tierCode'),
    tierName: optionalString(value.tierName, 'account.tierName'),
    keyId: optionalNumber(value.keyId, 'account.keyId'),
    keyName: optionalString(value.keyName, 'account.keyName'),
    keySource: source,
    gatewayBaseUrl: optionalString(value.gatewayBaseUrl, 'account.gatewayBaseUrl'),
    configuredAt: optionalNumber(value.configuredAt, 'account.configuredAt'),
  }
}

function parseCredential(value: unknown): StoredState['credential'] {
  if (value === undefined || value === null) return undefined
  if (!isDict(value)) throw new GoofTokenError('STATE_CORRUPT', 'credential 必须是对象')
  const source = optionalString(value.source, 'credential.source')
  if (source !== 'auto' && source !== 'manual') {
    throw new GoofTokenError('STATE_CORRUPT', 'credential.source 必须是 auto 或 manual')
  }
  return {
    source,
    value: readString(value.value, 'credential.value'),
    keyId: optionalNumber(value.keyId, 'credential.keyId'),
    keyName: optionalString(value.keyName, 'credential.keyName'),
    gatewayBaseUrl: readString(value.gatewayBaseUrl, 'credential.gatewayBaseUrl'),
    configuredAt: optionalNumber(value.configuredAt, 'credential.configuredAt') ?? Date.now(),
  }
}

function parseSelection(value: unknown): StoredState['selection'] {
  if (value === undefined || value === null) return undefined
  if (!isDict(value)) throw new GoofTokenError('STATE_CORRUPT', 'selection 必须是对象')
  const ids = Array.isArray(value.ids)
    ? value.ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).map(id => id.trim())
    : []
  if (ids.length === 0) return undefined
  return {
    ids: [...new Set(ids)],
    defaultModel: optionalString(value.defaultModel, 'selection.defaultModel') ?? ids[0]!,
    fallback: value.fallback === true,
  }
}

function parseState(value: unknown): StoredState {
  if (value === undefined || value === null) return { version: 1 }
  if (!isDict(value)) throw new GoofTokenError('STATE_CORRUPT', '状态文件必须是 JSON 对象')
  return {
    version: 1,
    grant: parseGrant(value.grant),
    pendingLogin: parsePending(value.pendingLogin),
    account: parseAccount(value.account),
    credential: parseCredential(value.credential),
    selection: parseSelection(value.selection),
  }
}

/** Remove undefined values so hand-edited files stay stable. */
function jsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonValue)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(value)) {
      if (nested !== undefined) out[key] = jsonValue(nested)
    }
    return out
  }
  return value
}

export function createMemoryStore(initial?: StoredState): StateStore {
  let state: StoredState = initial ? structuredClone(initial) : { version: 1 }
  return {
    async read() {
      return structuredClone(state)
    },
    async write(next) {
      state = structuredClone(next)
    },
    async clear() {
      state = { version: 1 }
    },
  }
}

/** JSON file store with 0600 permissions and atomic replacement. */
export function createFileStore(path: string): StateStore {
  let writeChain: Promise<void> = Promise.resolve()
  const readState = async (): Promise<StoredState> => {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1 }
      throw new GoofTokenError('STATE_IO', `读取状态文件失败：${path}`, { cause: error })
    }
    try {
      return parseState(text.trim() ? JSON.parse(text) : undefined)
    } catch (error) {
      if (error instanceof GoofTokenError) throw error
      throw new GoofTokenError('STATE_CORRUPT', `状态文件不是合法 JSON：${path}`, { cause: error })
    }
  }

  const writeState = async (state: StoredState): Promise<void> => {
    const dir = dirname(path)
    const temp = `${path}.${process.pid}.${Date.now()}.tmp`
    try {
      const existed = await stat(dir).then(() => true).catch(() => false)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      if (!existed) await chmod(dir, 0o700).catch(() => undefined)
      await writeFile(temp, `${JSON.stringify(jsonValue(state), null, 2)}\n`, { mode: 0o600 })
      await rename(temp, path)
      await chmod(path, 0o600).catch(() => undefined)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw new GoofTokenError('STATE_IO', `写入状态文件失败：${path}`, { cause: error })
    }
  }

  return {
    path,
    read: readState,
    write(state) {
      const task = writeChain.then(() => writeState(state))
      writeChain = task.catch(() => undefined)
      return task
    },
    async clear() {
      await rm(path, { force: true })
    },
  }
}

export function stateIsEmpty(state: StoredState): boolean {
  return !state.grant && !state.pendingLogin && !state.credential && !state.account && !state.selection
}
