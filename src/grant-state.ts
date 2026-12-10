/**
 * 登录凭据三态：可用 / 需要重新登录 / 暂时无法确认（网络错误）。
 * 弱网下刷新失败不能被当成掉登录，否则一次超时就会把用户踢回登录流程。
 */
import type { CredentialStore, Grant } from './credentials.js'

export type GrantState =
  | { kind: 'ok'; grant: Grant }
  | { kind: 'invalid' }
  | { kind: 'unreachable'; error: unknown }

const DEFAULT_SKEW_MS = 60_000

export interface GrantStateOptions {
  store: Pick<CredentialStore, 'load'>
  refresh: (grant: Grant) => Promise<Grant | null>
  now?: () => number
  /** 提前多少毫秒视为过期并尝试刷新。 */
  skewMs?: number
}

export async function loadGrantState(options: GrantStateOptions): Promise<GrantState> {
  const state = await options.store.load()
  const grant = state.grant
  if (!grant) return { kind: 'invalid' }
  const now = (options.now ?? Date.now)()
  if (grant.expiresAt - now > (options.skewMs ?? DEFAULT_SKEW_MS)) return { kind: 'ok', grant }
  if (!grant.refreshToken) return { kind: 'invalid' }
  try {
    const refreshed = await options.refresh(grant)
    return refreshed ? { kind: 'ok', grant: refreshed } : { kind: 'invalid' }
  } catch (error) {
    return { kind: 'unreachable', error }
  }
}
