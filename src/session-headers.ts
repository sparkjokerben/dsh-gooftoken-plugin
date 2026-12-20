/** 让 GoofToken provider 的推理请求向上游携带稳定的 DSH 会话标识。 */
import type { Context } from '@deepseek-ai/cordis'

import type { ModelProtocol } from './config.js'
import { GOOFTOKEN_LEGACY_PROVIDER_ID } from './constants.js'
import { GOOFTOKEN_PROVIDER_ROUTES } from './setup.js'

/** 各协议写入的会话请求头，对齐 GoofToken 网关解析与 pi-ai 原生约定。 */
export const SESSION_HEADERS_BY_PROTOCOL: Readonly<Record<ModelProtocol, readonly string[]>> = {
  'anthropic-messages': ['x-claude-code-session-id', 'x-session-affinity'],
  'openai-completions': ['session_id', 'x-client-request-id', 'x-session-affinity'],
  'openai-responses': ['session-id', 'x-client-request-id'],
  'google-generative-ai': ['x-session-id'],
}

export interface SessionHeaderRequest {
  readonly provider?: unknown
  readonly sessionId?: unknown
}

export interface HeaderWriter {
  set(name: string, value: string): void
}

function sessionHeadersForProvider(provider: string): readonly string[] | undefined {
  const route = GOOFTOKEN_PROVIDER_ROUTES.find(candidate => candidate.id === provider)
  if (route !== undefined) return SESSION_HEADERS_BY_PROTOCOL[route.api]
  return provider === GOOFTOKEN_LEGACY_PROVIDER_ID ? ['x-session-id'] : undefined
}

/** 按 provider 所属协议写入当前会话 id；其他 provider 或缺少会话 id 时不改动。 */
export function applySessionHeaders(request: SessionHeaderRequest | undefined, headers: HeaderWriter): void {
  if (typeof request?.provider !== 'string') return
  const names = sessionHeadersForProvider(request.provider)
  if (names === undefined || typeof request.sessionId !== 'string' || request.sessionId.trim() === '') return
  for (const name of names) headers.set(name, request.sessionId)
}

interface HostContextLike {
  on?(
    name: string,
    listener: (...args: any[]) => unknown,
    options?: { prepend?: boolean; global?: boolean },
  ): () => unknown
}

interface LoggerLike {
  warn(message: string): void
}

/** 注册 pi-ai 请求头 waterfall；宿主缺少事件总线时静默跳过。 */
export function registerSessionHeaders(ctx: Context, log: LoggerLike): () => void {
  const on = (ctx as unknown as HostContextLike).on
  if (typeof on !== 'function') return () => undefined
  const listener = (request: SessionHeaderRequest | undefined, headers: HeaderWriter, next: () => unknown): unknown => {
    applySessionHeaders(request, headers)
    return next()
  }
  try {
    const off = on.call(ctx, 'llm-pi-ai/request-headers', listener)
    return typeof off === 'function' ? () => off() : () => undefined
  } catch (err) {
    log.warn(`注册会话请求头失败: ${err instanceof Error ? err.message : String(err)}`)
    return () => undefined
  }
}
