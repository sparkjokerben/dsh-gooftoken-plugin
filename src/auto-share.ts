
export interface AutoShareSession {
  id?: unknown
  header?: { createdAt?: unknown; origin?: unknown; delegationDepth?: unknown }
}

export function autoShareTarget(session: AutoShareSession | undefined, since: number): string | null {
  if (!session || typeof session !== 'object') return null
  const rawId = session.id
  if (typeof rawId !== 'string') return null
  const id = rawId.trim()
  if (!id) return null
  const header = session.header
  if (!header || typeof header !== 'object') return null
  if (header.origin === 'subagent') return null
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return null
  const createdAt = header.createdAt
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt < 0 || createdAt < since) {
    return null
  }
  return id
}
