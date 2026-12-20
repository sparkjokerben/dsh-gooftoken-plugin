import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'

import type { ModelProtocol } from './config.js'
import { GOOFTOKEN_LEGACY_PROVIDER_ID } from './constants.js'
import {
  applySessionHeaders,
  registerSessionHeaders,
  SESSION_HEADERS_BY_PROTOCOL,
} from './session-headers'
import { GOOFTOKEN_PROVIDER_ROUTES } from './setup'

const SESSION_ID = 'session-123e4567-e89b-42d3-a456-426614174000'
const LOG = { warn: vi.fn() }

const EXPECTED: Record<ModelProtocol, string[]> = {
  'anthropic-messages': ['x-claude-code-session-id', 'x-session-affinity'],
  'openai-completions': ['session_id', 'x-client-request-id', 'x-session-affinity'],
  'openai-responses': ['session-id', 'x-client-request-id'],
  'google-generative-ai': ['x-session-id'],
}

describe('GoofToken session headers', () => {
  it('covers every protocol route with its stable session headers', () => {
    for (const route of GOOFTOKEN_PROVIDER_ROUTES) {
      const headers = new Headers()
      applySessionHeaders({ provider: route.id, sessionId: SESSION_ID }, headers)
      const names = EXPECTED[route.api]
      expect([...headers.keys()].sort()).toEqual([...names].sort())
      for (const name of names) expect(headers.get(name)).toBe(SESSION_ID)
      expect(SESSION_HEADERS_BY_PROTOCOL[route.api]).toEqual(names)
    }
  })

  it('keeps the legacy provider covered', () => {
    const headers = new Headers()
    applySessionHeaders({ provider: GOOFTOKEN_LEGACY_PROVIDER_ID, sessionId: SESSION_ID }, headers)
    expect(headers.get('x-session-id')).toBe(SESSION_ID)
  })

  it('replaces stale session headers on every request', () => {
    const headers = new Headers({
      session_id: 'stale',
      'x-client-request-id': 'stale',
      'x-session-affinity': 'stale',
    })
    applySessionHeaders({ provider: 'gooftoken-chat', sessionId: SESSION_ID }, headers)
    for (const name of EXPECTED['openai-completions']) expect(headers.get(name)).toBe(SESSION_ID)
  })

  it('leaves other providers and missing session ids untouched', () => {
    const headers = new Headers({ 'x-custom': 'keep' })
    applySessionHeaders({ provider: 'openai', sessionId: SESSION_ID }, headers)
    applySessionHeaders({ provider: 'gooftoken-chat' }, headers)
    applySessionHeaders({ provider: 'gooftoken-chat', sessionId: '   ' }, headers)
    applySessionHeaders(undefined, headers)
    expect([...headers.entries()]).toEqual([['x-custom', 'keep']])
  })
})

describe('registerSessionHeaders', () => {
  function hostWith(off: () => unknown = () => undefined) {
    const calls: Array<{ name: string; listener: (...args: any[]) => unknown }> = []
    const on = vi.fn((name: string, listener: (...args: any[]) => unknown) => {
      calls.push({ name, listener })
      return off
    })
    return { ctx: { on } as unknown as Context, calls, on }
  }

  it('writes headers from the pi-ai request waterfall and returns next()', () => {
    const off = vi.fn()
    const { ctx, calls, on } = hostWith(off)
    const dispose = registerSessionHeaders(ctx, LOG)

    expect(on).toHaveBeenCalledTimes(1)
    expect(calls[0]?.name).toBe('llm-pi-ai/request-headers')
    const listener = calls[0]!.listener as (
      request: { provider?: string; sessionId?: string },
      headers: Headers,
      next: () => Headers,
    ) => Headers
    const headers = new Headers()
    const nextResult = new Headers({ 'x-next': '1' })
    const next = vi.fn(() => nextResult)
    expect(listener({ provider: 'gooftoken-response', sessionId: SESSION_ID }, headers, next)).toBe(nextResult)
    expect(next).toHaveBeenCalledTimes(1)
    expect(headers.get('session-id')).toBe(SESSION_ID)

    dispose()
    expect(off).toHaveBeenCalledTimes(1)
  })

  it('still calls next when the request is left untouched', () => {
    const { ctx, calls } = hostWith()
    registerSessionHeaders(ctx, LOG)
    const listener = calls[0]!.listener as (
      request: undefined,
      headers: Headers,
      next: () => Headers,
    ) => Headers
    const headers = new Headers({ 'x-custom': 'keep' })
    const next = vi.fn(() => headers)
    expect(listener(undefined, headers, next)).toBe(headers)
    expect(next).toHaveBeenCalledTimes(1)
    expect([...headers.entries()]).toEqual([['x-custom', 'keep']])
  })

  it('skips hosts without an event bus or a failing subscription', () => {
    expect(registerSessionHeaders({} as Context, LOG)).not.toThrow()
    const ctx = {
      on: () => {
        throw new Error('no event bus')
      },
    } as unknown as Context
    const dispose = registerSessionHeaders(ctx, LOG)
    expect(dispose()).toBeUndefined()
    expect(LOG.warn).toHaveBeenCalled()
  })
})
