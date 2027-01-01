import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'

import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'

import type { Logger } from './config'
import type { GoofTokenController, PanelHostState, RemoteCommandResult, SetupPreviewResult, UsageResult } from './controller'
import { CONTROL_ROUTE_PATH, registerControlRoute, type ControlRouteDeps } from './control-route'
import type { ClientInfo, E2eeBridge } from './e2ee-bridge'
import type { SessionBridge } from './session-bridge'

const LOG: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

const OWNER_PEER = { principal: { kind: 'owner' } }

const PANEL: PanelHostState = {
  prefs: { remoteEnabled: true, autoShare: true, notifyOnTurnEnd: true, notifyOnApproval: true },
  tunnelStatus: 'online',
  hostName: 'DeepSeek Harness',
  sessions: [{ id: 'session-1', title: 'Session 1', shared: true, running: false }],
  version: { plugin: '1.1.1', dsh: '0.2.2' },
}

interface FakeResponse {
  headersSent: boolean
  statusCode: number
  body: string
  headers: Record<string, string>
  writeHead(code: number, headers?: Record<string, string>): FakeResponse
  end(chunk?: string): void
}

function createResponse(): FakeResponse {
  const res: FakeResponse = {
    headersSent: false,
    statusCode: 0,
    body: '',
    headers: {},
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = { ...(headers ?? {}) }
      this.headersSent = true
      return this
    },
    end(chunk) {
      if (typeof chunk === 'string') this.body = chunk
    },
  }
  return res
}

function createRequest(method: string, url: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const stream = Readable.from(payload ? [payload] : [])
  return Object.assign(stream, {
    method,
    url,
    headers: { host: '127.0.0.1:3080' },
  }) as unknown as IncomingMessage
}

interface RouteLike {
  kind: string
  path: string
  auth?: string
  handler(req: IncomingMessage, res: ServerResponse, peer?: unknown): void | Promise<void>
}

function setup(options: { admission?: () => unknown; loggedIn?: () => boolean | Promise<boolean> } = {}) {
  const routes: RouteLike[] = []
  const dispose = vi.fn()
  const admit = vi.fn(options.admission ?? (() => ({ peer: OWNER_PEER })))
  const services: Record<string, unknown> = {
    webServer: {
      register(route: RouteLike) {
        routes.push(route)
        return dispose
      },
    },
    connection: {
      admit,
    },
  }
  const ctx = {
    get(name: string) {
      return services[name]
    },
  } as unknown as Context
  const session = {
    shared: ['session-1'],
    isShared: vi.fn((id: string) => id === 'session-1'),
    status: vi.fn(() => ({ shared: true })),
    toggle: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
    stopAll: vi.fn(async () => undefined),
    dispose: vi.fn(),
  } satisfies SessionBridge
  const e2ee = {
    safetyNumbers: vi.fn(() => []),
    pendingApprovals: vi.fn(() => []),
    clients: vi.fn((): ClientInfo[] => []),
    approve: vi.fn(async () => ({ ok: true, approved: 0 })),
    reject: vi.fn(async (): Promise<{ ok: boolean; rejected: number; error?: string }> => ({ ok: true, rejected: 0 })),
    reset: vi.fn(async () => ({ ok: true, reset: 0 })),
    dropAll: vi.fn(),
    handleText: vi.fn(),
    dispose: vi.fn(),
  } satisfies E2eeBridge
  const onChanged = vi.fn()
  const controller = {
    session: vi.fn(async (): Promise<RemoteCommandResult> => ({ kind: 'success', text: 'session ok' })),
    account: vi.fn(async () => ({ loggedIn: true, configured: false })),
    login: vi.fn(async (): Promise<RemoteCommandResult> => ({ kind: 'success', text: 'login ok' })),
    cancelLogin: vi.fn(async (): Promise<RemoteCommandResult> => ({ kind: 'success', text: 'cancelled' })),
    setupPreview: vi.fn(async (): Promise<SetupPreviewResult> => ({ kind: 'success', preview: { models: [], defaultIds: [] } })),
    setupApply: vi.fn(async (): Promise<RemoteCommandResult> => ({ kind: 'success', text: 'applied' })),
    logout: vi.fn(async (): Promise<RemoteCommandResult> => ({ kind: 'success', text: 'logout ok' })),
    name: vi.fn(async (): Promise<RemoteCommandResult> => ({ kind: 'success', text: 'name ok' })),
    host: vi.fn(async (): Promise<PanelHostState> => PANEL),
    savePrefs: vi.fn(async (): Promise<RemoteCommandResult> => ({ kind: 'success', text: 'saved' })),
    usage: vi.fn(async (): Promise<UsageResult> => ({ kind: 'success', usage: { mode: 'subscription', valid: true, planName: 'Pro', unit: 'CNY', remaining: 70, observedAt: 1 } })),
  } satisfies GoofTokenController
  const deps: ControlRouteDeps = {
    runtime: { session, e2ee },
    controller,
    log: LOG,
    onChanged,
    ...(options.loggedIn ? { loggedIn: options.loggedIn } : {}),
  }
  const unregister = registerControlRoute(ctx, deps)
  return { routes, dispose, unregister, session, e2ee, controller, ctx, deps, onChanged, admit }
}

async function run(route: RouteLike, req: IncomingMessage, res: FakeResponse, peer: unknown = OWNER_PEER): Promise<void> {
  await route.handler(req, res as unknown as ServerResponse, peer)
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function runLegacy(route: RouteLike, req: IncomingMessage, res: FakeResponse): Promise<void> {
  await route.handler(req, res as unknown as ServerResponse)
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function jsonOf(res: FakeResponse): any {
  return JSON.parse(res.body)
}

describe('control route', () => {
  it('registers one exact route and skips silently without a webServer', () => {
    const harness = setup()
    expect(harness.routes).toHaveLength(1)
    expect(harness.routes[0]).toMatchObject({ kind: 'exact', path: CONTROL_ROUTE_PATH, auth: 'required' })
    expect(CONTROL_ROUTE_PATH).toBe('/api/dsh-gooftoken-plugin/control')

    const skip = registerControlRoute({ get: () => undefined } as unknown as Context, harness.deps)
    expect(typeof skip).toBe('function')
    expect(() => skip()).not.toThrow()
  })

  it('reuses the owner peer admitted by WebServer without another admit call', async () => {
    const harness = setup({ admission: () => ({ rejection: 401 }) })
    const res = createResponse()
    await run(harness.routes[0], createRequest('GET', CONTROL_ROUTE_PATH), res)
    expect(res.statusCode).toBe(200)
    expect(harness.admit).not.toHaveBeenCalled()
  })

  it('rejects authenticated peers that are not the owner', async () => {
    const harness = setup()
    const res = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.status' }),
      res,
      { principal: { kind: 'remote' } },
    )
    expect(res.statusCode).toBe(403)
    expect(jsonOf(res)).toEqual({
      ok: false,
      error: { code: 'REMOTE_CONTROL_FORBIDDEN', message: 'a valid owner browser session is required' },
    })
    expect(harness.admit).not.toHaveBeenCalled()
    expect(harness.controller.account).not.toHaveBeenCalled()
  })

  it('falls back to connection.admit when WebServer does not supply a peer', async () => {
    const harness = setup({ admission: () => ({ rejection: 401 }) })
    const res = createResponse()
    await runLegacy(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.status' }), res)
    expect(res.statusCode).toBe(401)
    expect(jsonOf(res)).toEqual({
      ok: false,
      error: { code: 'REMOTE_CONTROL_UNAUTHORIZED', message: 'a valid owner browser session is required' },
    })
    expect(harness.admit).toHaveBeenCalledTimes(1)
    expect(harness.controller.account).not.toHaveBeenCalled()
  })

  it('accepts an owner peer returned by the legacy connection.admit path', async () => {
    const harness = setup()
    const res = createResponse()
    await runLegacy(harness.routes[0], createRequest('GET', CONTROL_ROUTE_PATH), res)
    expect(res.statusCode).toBe(200)
    expect(harness.admit).toHaveBeenCalledTimes(1)
  })

  it('reports forbidden for untrusted hosts on the legacy admission path', async () => {
    const harness = setup({ admission: () => ({ rejection: 403 }) })
    const res = createResponse()
    await runLegacy(harness.routes[0], createRequest('GET', CONTROL_ROUTE_PATH), res)
    expect(res.statusCode).toBe(403)
    expect(jsonOf(res).error.code).toBe('REMOTE_CONTROL_FORBIDDEN')
  })

  it('answers GET status with panel, account, shared sessions and E2EE state', async () => {
    const harness = setup()
    const res = createResponse()
    await run(harness.routes[0], createRequest('GET', `${CONTROL_ROUTE_PATH}?sessionId=session-1`), res)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(jsonOf(res)).toEqual({
      ok: true,
      data: {
        sessions: ['session-1'],
        safetyNumbers: [],
        pendingApprovals: [],
        clients: [],
        session: { shared: true },
        account: { loggedIn: true, configured: false },
        panel: PANEL,
      },
    })
    expect(harness.session.status).toHaveBeenCalledWith('session-1')
  })

  it('keeps serving status when the panel controller read fails', async () => {
    const harness = setup()
    harness.controller.host.mockRejectedValueOnce(new Error('host state unavailable'))
    const res = createResponse()
    await run(harness.routes[0], createRequest('GET', CONTROL_ROUTE_PATH), res)
    expect(res.statusCode).toBe(200)
    expect(jsonOf(res).data).not.toHaveProperty('panel')
    expect(jsonOf(res).data.account).toEqual({ loggedIn: true, configured: false })
  })

  it('reports login state in GET status and tolerates a failing credentials read', async () => {
    const signedIn = setup({ loggedIn: async () => true })
    const getRes = createResponse()
    await run(signedIn.routes[0], createRequest('GET', CONTROL_ROUTE_PATH), getRes)
    expect(jsonOf(getRes).data.loggedIn).toBe(true)

    const failing = setup({
      loggedIn: async () => {
        throw new Error('credentials unavailable')
      },
    })
    const failingRes = createResponse()
    await run(failing.routes[0], createRequest('GET', CONTROL_ROUTE_PATH), failingRes)
    expect(failingRes.statusCode).toBe(200)
    expect(jsonOf(failingRes).data).not.toHaveProperty('loggedIn')
  })

  it('toggles a session through the controller and reports failures', async () => {
    const harness = setup()
    const sessionRes = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'session.toggle', sessionId: 'session-1', enabled: true }),
      sessionRes,
    )
    expect(harness.controller.session).toHaveBeenCalledWith('session-1', true)
    expect(harness.onChanged).toHaveBeenCalledTimes(1)
    expect(jsonOf(sessionRes)).toEqual({
      ok: true,
      data: { text: 'session ok', session: { shared: true } },
    })

    harness.controller.session.mockResolvedValueOnce({ kind: 'error', text: '宿主远控已关闭' })
    const failed = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'session.toggle', sessionId: 'session-1', enabled: false }),
      failed,
    )
    expect(jsonOf(failed)).toMatchObject({
      ok: false,
      error: { code: 'REMOTE_SESSION_TOGGLE_FAILED', message: '宿主远控已关闭' },
    })
    expect(harness.onChanged).toHaveBeenCalledTimes(1)

    const missing = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'session.toggle' }), missing)
    expect(missing.statusCode).toBe(400)
  })

  it('approves, rejects and resets E2EE clients', async () => {
    const harness = setup()
    harness.e2ee.approve.mockResolvedValueOnce({ ok: true, approved: 1 })
    const approved = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, {
        action: 'e2ee.approve',
        safetyNumber: '12345 67890 12345 67890',
      }),
      approved,
    )
    expect(harness.e2ee.approve).toHaveBeenCalledWith('12345 67890 12345 67890')
    expect(jsonOf(approved)).toMatchObject({ ok: true, data: { approved: 1 } })

    harness.e2ee.reject.mockResolvedValueOnce({ ok: true, rejected: 1 })
    const rejected = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'e2ee.reject', safetyNumber: '12345 67890 12345 67890' }),
      rejected,
    )
    expect(jsonOf(rejected)).toMatchObject({ ok: true, data: { rejected: 1 } })

    harness.e2ee.reject.mockResolvedValueOnce({ ok: false, rejected: 0, error: 'no match' })
    const failed = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'e2ee.reject', safetyNumber: '1' }),
      failed,
    )
    expect(jsonOf(failed)).toMatchObject({ ok: false, error: { code: 'REMOTE_E2EE_REJECT_FAILED', message: 'no match' } })

    harness.e2ee.reset.mockResolvedValueOnce({ ok: true, reset: 2 })
    const reset = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'e2ee.reset', value: 'client-1' }),
      reset,
    )
    expect(harness.e2ee.reset).toHaveBeenCalledWith('client-1')
    expect(jsonOf(reset)).toEqual({ ok: true, data: { reset: 2, clients: [] } })
  })

  it('renames the host and persists host switches', async () => {
    const harness = setup()
    const rename = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'host.name', title: '书房主机' }),
      rename,
    )
    expect(harness.controller.name).toHaveBeenCalledWith('书房主机')
    expect(jsonOf(rename)).toMatchObject({ ok: true, data: { text: 'name ok' } })
    expect(harness.onChanged).toHaveBeenCalledTimes(1)

    const prefs = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, {
        action: 'host.prefs',
        prefs: { remoteEnabled: false, autoShare: false },
      }),
      prefs,
    )
    expect(harness.controller.savePrefs).toHaveBeenCalledWith({ remoteEnabled: false, autoShare: false })
    expect(jsonOf(prefs)).toMatchObject({ ok: true, data: { text: 'saved', panel: PANEL } })

    for (const body of [
      { action: 'host.prefs' },
      { action: 'host.prefs', prefs: [] },
      { action: 'host.prefs', prefs: { unknown: true } },
      { action: 'host.prefs', prefs: { remoteEnabled: 'yes' } },
    ]) {
      const bad = createResponse()
      await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, body), bad)
      expect(bad.statusCode).toBe(400)
    }

    harness.controller.savePrefs.mockResolvedValueOnce({ kind: 'error', text: '磁盘写入失败' })
    const failed = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'host.prefs', prefs: { autoShare: true } }),
      failed,
    )
    expect(jsonOf(failed)).toMatchObject({ ok: false, error: { message: '磁盘写入失败' } })
  })

  it('routes account status, login, cancel, usage and logout', async () => {
    const harness = setup()
    const status = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.status' }), status)
    expect(jsonOf(status)).toEqual({ ok: true, data: { loggedIn: true, configured: false } })

    const login = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.login' }), login)
    expect(harness.controller.login).toHaveBeenCalledWith()
    expect(jsonOf(login)).toEqual({ ok: true, data: { text: 'login ok', account: { loggedIn: true, configured: false } } })
    expect(harness.onChanged).toHaveBeenCalledTimes(1)

    const cancel = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.login.cancel' }), cancel)
    expect(harness.controller.cancelLogin).toHaveBeenCalledTimes(1)

    const usage = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.usage' }), usage)
    expect(jsonOf(usage)).toEqual({
      ok: true,
      data: { usage: { mode: 'subscription', valid: true, planName: 'Pro', unit: 'CNY', remaining: 70, observedAt: 1 } },
    })

    harness.controller.usage.mockResolvedValueOnce({ kind: 'error', text: '未登录' })
    const usageFailed = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.usage' }), usageFailed)
    expect(jsonOf(usageFailed)).toMatchObject({ ok: false, error: { code: 'REMOTE_USAGE_FAILED', message: '未登录' } })

    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.logout' }), createResponse())
    expect(harness.controller.logout).toHaveBeenCalledTimes(1)
    expect(harness.onChanged).toHaveBeenCalledTimes(2)
  })

  it('previews the catalog and applies selected ids', async () => {
    const harness = setup()
    harness.controller.setupPreview.mockResolvedValueOnce({
      kind: 'success',
      preview: {
        models: [{ id: 'm1', baseModel: 'm', grade: 1, gradeSuffix: '-lite', displayName: 'M', vendor: 'v' }],
        defaultIds: ['m1'],
      },
    })

    const preview = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.setup.preview' }), preview)
    expect(harness.controller.setupPreview).toHaveBeenCalledWith(undefined)
    expect(jsonOf(preview)).toMatchObject({
      ok: true,
      data: { defaultIds: ['m1'], models: [{ id: 'm1' }] },
    })

    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.setup.preview', apiKey: ' sk-manual ' }),
      createResponse(),
    )
    expect(harness.controller.setupPreview).toHaveBeenCalledWith('sk-manual')

    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.setup.apply', ids: ['m1', 'm2'], keepDefault: true }),
      createResponse(),
    )
    expect(harness.controller.setupApply).toHaveBeenCalledWith(
      ['m1', 'm2'], undefined, true, { models: true, search: true },
    )

    const searchOnly = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, {
        action: 'account.setup.apply', ids: [], models: false, search: true,
      }),
      searchOnly,
    )
    expect(searchOnly.statusCode).toBe(200)
    expect(harness.controller.setupApply).toHaveBeenCalledWith([], undefined, false, { models: false, search: true })

    const empty = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.setup.apply', ids: [] }), empty)
    expect(empty.statusCode).toBe(400)

    const noTargets = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, {
        action: 'account.setup.apply', ids: [], models: false, search: false,
      }),
      noTargets,
    )
    expect(noTargets.statusCode).toBe(400)
  })

  it('passes non-fatal setup warnings through the control response', async () => {
    const harness = setup()
    harness.controller.setupApply.mockResolvedValueOnce({
      kind: 'success',
      text: '',
      warnings: ['注意：默认模型未切换。'],
    })
    const response = createResponse()
    await run(
      harness.routes[0],
      createRequest('POST', CONTROL_ROUTE_PATH, { action: 'account.setup.apply', ids: ['m1'] }),
      response,
    )
    expect(jsonOf(response)).toMatchObject({
      ok: true,
      data: { text: '', warnings: ['注意：默认模型未切换。'] },
    })
  })

  it('rejects unknown actions and unsupported methods', async () => {
    const harness = setup()
    const unknown = createResponse()
    await run(harness.routes[0], createRequest('POST', CONTROL_ROUTE_PATH, { action: 'nope' }), unknown)
    expect(unknown.statusCode).toBe(400)
    expect(jsonOf(unknown).error.code).toBe('REMOTE_CONTROL_BAD_REQUEST')

    const method = createResponse()
    await run(harness.routes[0], createRequest('DELETE', CONTROL_ROUTE_PATH), method)
    expect(method.statusCode).toBe(405)
    expect(jsonOf(method).error.code).toBe('REMOTE_CONTROL_METHOD_NOT_ALLOWED')
  })
})
