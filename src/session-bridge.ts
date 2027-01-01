import type { Logger } from './config.js'

export interface SessionBridgeDeps {
  log: Logger
  onStateChanged(): void
  onSharedChanged?(sessionId: string, shared: boolean): void
}

export type SessionToggleErrorCode = 'REMOTE_QUOTA_EXCEEDED'

export interface SessionToggleResult {
  ok: boolean
  error?: string
  code?: SessionToggleErrorCode
}

export interface SessionBridge {
  readonly shared: string[]
  isShared(sessionId: string): boolean
  status(sessionId?: string): { shared: boolean }
  toggle(sessionId: string, enabled: boolean): Promise<SessionToggleResult>
  stopAll(): Promise<void>
  dispose(): void
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

export function createSessionBridge(deps: SessionBridgeDeps): SessionBridge {
  const sharedIds: string[] = []
  let disposed = false

  function isShared(sessionId: string): boolean {
    return sharedIds.includes(sessionId)
  }

  function notifySharedChanged(sessionId: string, shared: boolean): void {
    try {
      deps.onSharedChanged?.(sessionId, shared)
    } catch (err) {
      deps.log.warn(`session-bridge: onSharedChanged 失败: ${messageOf(err)}`)
    }
  }

  function requestStateSync(): void {
    if (disposed) return
    try {
      deps.onStateChanged()
    } catch (err) {
      deps.log.warn(`session-bridge: onStateChanged 失败: ${messageOf(err)}`)
    }
  }

  return {
    get shared() {
      return [...sharedIds]
    },
    isShared,
    status(sessionId) {
      const id = typeof sessionId === 'string' ? sessionId.trim() : ''
      if (!id) return { shared: sharedIds.length > 0 }
      return { shared: isShared(id) }
    },
    async toggle(sessionId, enabled) {
      if (disposed) return { ok: false, error: 'session bridge is disposed' }
      const id = typeof sessionId === 'string' ? sessionId.trim() : ''
      if (!id) return { ok: false, error: 'REMOTE_SESSION_BAD_MESSAGE: sessionId is required' }
      if (enabled) {
        if (!sharedIds.includes(id)) {
          sharedIds.push(id)
          notifySharedChanged(id, true)
          requestStateSync()
        }
        return { ok: true }
      }
      const index = sharedIds.indexOf(id)
      if (index >= 0) {
        sharedIds.splice(index, 1)
        notifySharedChanged(id, false)
        requestStateSync()
      }
      return { ok: true }
    },
    async stopAll() {
      if (disposed) return
      if (sharedIds.length === 0) return
      const removed = sharedIds.splice(0, sharedIds.length)
      for (const id of removed) notifySharedChanged(id, false)
      requestStateSync()
    },
    dispose() {
      disposed = true
      sharedIds.length = 0
    },
  }
}
