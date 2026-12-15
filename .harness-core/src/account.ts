/** GoofToken account identity helpers. */
import { USERINFO_PATH } from './constants.js'
import type { Grant } from './types.js'

export interface UserInfo {
  sub?: string
  email?: string
  name?: string
  preferredUsername?: string
  picture?: string
}

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Read OIDC userinfo claims for a grant. */
export async function fetchUserInfo(
  grant: Grant,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<UserInfo> {
  const fetchImpl = options.fetch ?? globalThis.fetch
  const response = await fetchImpl(`${grant.issuer.replace(/\/+$/, '')}${USERINFO_PATH}`, {
    headers: { authorization: `Bearer ${grant.accessToken}`, accept: 'application/json' },
    signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
  })
  if (!response.ok) throw new Error(`GoofToken userinfo 返回 HTTP ${response.status}`)
  const payload: unknown = await response.json()
  if (!isDict(payload)) throw new Error('GoofToken userinfo 返回了无法识别的结果')
  return {
    sub: readString(payload.sub),
    email: readString(payload.email),
    name: readString(payload.name),
    preferredUsername: readString(payload.preferred_username),
    picture: readString(payload.picture),
  }
}

export function accountLabel(info: UserInfo | undefined, fallback = 'GoofToken 账号'): string {
  return info?.name ?? info?.preferredUsername ?? info?.email ?? fallback
}
