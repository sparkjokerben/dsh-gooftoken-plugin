/** GoofToken account identity helpers. */
import type { Grant } from './credentials.js'

export interface UserInfo {
  sub?: string
  email?: string
  name?: string
  preferredUsername?: string
  picture?: string
}

interface Dict {
  [key: string]: unknown
}

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Read the OIDC userinfo claims for a grant. */
export async function fetchUserInfo(
  grant: Grant,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<UserInfo> {
  const fetchImpl = options.fetch ?? globalThis.fetch
  const url = `${grant.issuer.replace(/\/+$/, '')}/oidc/oauth2/userinfo`
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${grant.accessToken}`, accept: 'application/json' },
    signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
  })
  if (!response.ok) {
    throw new Error(`GoofToken userinfo 返回 HTTP ${response.status}`)
  }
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

/** Display label for the account, preferring the full name. */
export function accountLabel(info: UserInfo | undefined, fallback = 'GoofToken 账号'): string {
  return info?.name ?? info?.preferredUsername ?? info?.email ?? fallback
}
