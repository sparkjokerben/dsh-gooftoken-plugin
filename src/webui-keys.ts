import { randomBytes } from 'node:crypto'

export interface WebUiKeyEntry {
  webuiId: string
  clientId: string
  key: string
  createdAt: number
  expiresAt: number
}

export interface WebUiKeyRegistryOptions {
  now?(): number
  ttlMs?: number
  maxKeys?: number
  maxPerClient?: number
}

export interface WebUiKeyRegistry {
  issue(clientId: string): WebUiKeyEntry | null
  lookup(webuiId: string): WebUiKeyEntry | undefined
  revoke(webuiId: string): boolean
  revokeClient(clientId: string): number
  revokeAll(): void
  dispose(): void
}

export const WEBUI_KEY_TTL_MS = 2 * 60 * 60_000
export const WEBUI_KEY_MAX_KEYS = 16
export const WEBUI_KEY_MAX_PER_CLIENT = 4
export const WEBUI_ID_BYTES = 16
export const WEBUI_KEY_BYTES = 32

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}

export function createWebUiKeyRegistry(options: WebUiKeyRegistryOptions = {}): WebUiKeyRegistry {
  const now = options.now ?? Date.now
  const ttlMs = options.ttlMs ?? WEBUI_KEY_TTL_MS
  const maxKeys = options.maxKeys ?? WEBUI_KEY_MAX_KEYS
  const maxPerClient = options.maxPerClient ?? WEBUI_KEY_MAX_PER_CLIENT
  const entries = new Map<string, WebUiKeyEntry>()
  let disposed = false

  function prune(at: number): void {
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= at) entries.delete(id)
    }
  }

  function countClient(clientId: string): number {
    let count = 0
    for (const entry of entries.values()) if (entry.clientId === clientId) count += 1
    return count
  }

  return {
    issue(clientId) {
      if (disposed) return null
      if (typeof clientId !== 'string' || !clientId) return null
      const at = now()
      prune(at)
      for (const entry of entries.values()) {
        if (entry.clientId === clientId) return entry
      }
      if (entries.size >= maxKeys) return null
      if (countClient(clientId) >= maxPerClient) return null
      let webuiId = randomToken(WEBUI_ID_BYTES)
      while (entries.has(webuiId)) webuiId = randomToken(WEBUI_ID_BYTES)
      const entry: WebUiKeyEntry = {
        webuiId,
        clientId,
        key: randomToken(WEBUI_KEY_BYTES),
        createdAt: at,
        expiresAt: at + ttlMs,
      }
      entries.set(webuiId, entry)
      return entry
    },
    lookup(webuiId) {
      if (disposed || typeof webuiId !== 'string' || !webuiId) return undefined
      prune(now())
      return entries.get(webuiId)
    },
    revoke(webuiId) {
      if (disposed || typeof webuiId !== 'string' || !webuiId) return false
      prune(now())
      return entries.delete(webuiId)
    },
    revokeClient(clientId) {
      if (disposed || typeof clientId !== 'string' || !clientId) return 0
      prune(now())
      let removed = 0
      for (const [id, entry] of entries) {
        if (entry.clientId !== clientId) continue
        entries.delete(id)
        removed += 1
      }
      return removed
    },
    revokeAll() {
      entries.clear()
    },
    dispose() {
      disposed = true
      entries.clear()
    },
  }
}
