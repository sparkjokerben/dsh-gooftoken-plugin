
export interface SharedSessionStore {
  getSnapshot(): ReadonlySet<string>
  subscribe(listener: () => void): () => void
  set(ids: readonly string[]): void
}

export function normalizeSharedSessionIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

export function createSharedSessionStore(): SharedSessionStore {
  let snapshot: ReadonlySet<string> = new Set()
  const listeners = new Set<() => void>()

  function same(ids: readonly string[]): boolean {
    if (ids.length !== snapshot.size) return false
    for (const id of ids) {
      if (!snapshot.has(id)) return false
    }
    return true
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(ids) {
      if (same(ids)) return
      snapshot = new Set(ids)
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch {
          // 单个订阅者异常不阻塞其余订阅者。
        }
      }
    },
  }
}
