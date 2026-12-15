/**
 * Web 路由的 owner 准入：DSH 0.3 的 WebServer 完成认证后向 handler 传入 Peer；
 * 旧版 WebServer 不传 Peer，回退到 connection.admit。
 */
import type { IncomingHttpHeaders } from 'node:http'

import type { Context } from '@deepseek-ai/cordis'

export type RouteAdmission =
  | { ok: true }
  | { ok: false; status: number; message: string }

interface AdmissionLike {
  peer?: unknown
  rejection?: number
}

interface ConnectionLike {
  admit?(request: { headers: IncomingHttpHeaders }): AdmissionLike
}

const OWNER_REQUIRED = 'a valid owner browser session is required'
const UNTRUSTED = 'request origin or host is not trusted'

function isOwnerPeer(peer: unknown): boolean {
  if (typeof peer !== 'object' || peer === null) return false
  const principal = (peer as { principal?: unknown }).principal
  return typeof principal === 'object' && principal !== null && (principal as { kind?: unknown }).kind === 'owner'
}

function serviceOf<T>(ctx: Context, name: string): T | undefined {
  try {
    const read = (ctx as unknown as { get?: (name: string) => unknown }).get
    return typeof read === 'function' ? (read.call(ctx, name) as T | undefined) : undefined
  } catch {
    return undefined
  }
}

/** 已传入 Peer 时直接校验；旧版 Host 才调用 connection.admit。 */
export function admitOwnerRoute(ctx: Context, headers: IncomingHttpHeaders, peer?: unknown): RouteAdmission {
  if (peer !== undefined) {
    return isOwnerPeer(peer) ? { ok: true } : { ok: false, status: 403, message: OWNER_REQUIRED }
  }
  let admission: AdmissionLike
  try {
    admission = serviceOf<ConnectionLike>(ctx, 'connection')?.admit?.({ headers }) ?? { rejection: 401 }
  } catch {
    admission = { rejection: 401 }
  }
  if (admission.rejection !== undefined) {
    return admission.rejection === 403
      ? { ok: false, status: 403, message: UNTRUSTED }
      : { ok: false, status: admission.rejection, message: OWNER_REQUIRED }
  }
  return isOwnerPeer(admission.peer) ? { ok: true } : { ok: false, status: 403, message: OWNER_REQUIRED }
}
