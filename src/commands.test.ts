import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'

import type { Logger } from './config'
import { registerGoofTokenCommand, type RemoteCommandController, type RemoteCommandResult } from './commands'

const LOG: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

const OK: RemoteCommandResult = { kind: 'success', text: 'ok' }

function harness(overrides: Partial<RemoteCommandController> = {}) {
  const controller: RemoteCommandController = {
    session: vi.fn(async () => OK),
    status: vi.fn(async () => OK),
    account: vi.fn(async () => ({})),
    login: vi.fn(async () => OK),
    setup: vi.fn(async () => OK),
    setupPreview: vi.fn(async () => ({ kind: 'success' as const, preview: { models: [], defaultIds: [] } })),
    setupApply: vi.fn(async () => OK),
    manualSetup: vi.fn(async () => OK),
    logout: vi.fn(async () => OK),
    approve: vi.fn(async () => OK),
    reset: vi.fn(async () => OK),
    name: vi.fn(async () => OK),
    hostName: vi.fn(async () => 'DeepSeek Harness'),
    ...overrides,
  }
  let definition:
    | {
        name: string
        description: string
        input?: { hint: string }
        handler: (invocation: { agent?: { id: unknown }; rawInput: string }) => Promise<RemoteCommandResult>
      }
    | undefined
  const unregister = vi.fn()
  const commands = {
    register(registered: NonNullable<typeof definition>) {
      definition = registered
      return unregister
    },
  }
  const ctx = {
    get: (serviceName: string) => (serviceName === 'commands' ? commands : undefined),
  } as unknown as Context
  const dispose = registerGoofTokenCommand(ctx, controller, LOG)
  return {
    controller,
    definition: () => definition,
    dispose,
    unregister,
    run: (rawInput: string, id: unknown = 'session-1') =>
      definition!.handler({ rawInput, ...(id === null ? {} : { agent: { id } }) }),
  }
}

describe('/gt command', () => {
  it('registers only the gt command', () => {
    const harnessed = harness()
    expect(harnessed.definition()?.name).toBe('gt')
    expect(harnessed.definition()?.input?.hint).toContain('setup')
    expect(harnessed.definition()?.input?.hint).toContain('login')
    expect(harnessed.definition()?.input?.hint).toContain('remote')
  })

  it('returns status for a bare /gt and /gt status', async () => {
    const harnessed = harness()
    expect((await harnessed.run('')).kind).toBe('success')
    expect(harnessed.controller.status).toHaveBeenCalledTimes(1)
    await harnessed.run('status')
    expect(harnessed.controller.status).toHaveBeenCalledTimes(2)
  })

  it('routes login with the current session and rejects extra arguments', async () => {
    const harnessed = harness()
    await harnessed.run('login')
    expect(harnessed.controller.login).toHaveBeenLastCalledWith('session-1')
    expect((await harnessed.run('login extra')).kind).toBe('error')
  })

  it('routes one-click setup and the keep-default flag', async () => {
    const harnessed = harness()
    await harnessed.run('setup')
    expect(harnessed.controller.setup).toHaveBeenLastCalledWith('session-1', false)
    await harnessed.run('setup keep-default')
    expect(harnessed.controller.setup).toHaveBeenLastCalledWith('session-1', true)
    expect((await harnessed.run('setup nope')).kind).toBe('error')
  })

  it('routes remote subcommands without a /remote command', async () => {
    const harnessed = harness()
    await harnessed.run('remote on')
    expect(harnessed.controller.session).toHaveBeenLastCalledWith('session-1', true)
    await harnessed.run('remote off')
    expect(harnessed.controller.session).toHaveBeenLastCalledWith('session-1', false)
    await harnessed.run('remote status')
    expect(harnessed.controller.status).toHaveBeenCalled()
    await harnessed.run('remote approve 12345 67890 12345 67890')
    expect(harnessed.controller.approve).toHaveBeenLastCalledWith('12345 67890 12345 67890')
    expect((await harnessed.run('remote approve')).kind).toBe('error')
    await harnessed.run('remote reset mp-key')
    expect(harnessed.controller.reset).toHaveBeenLastCalledWith('mp-key')
    expect((await harnessed.run('remote reset')).kind).toBe('error')
    await harnessed.run('remote name 我的 Mac')
    expect(harnessed.controller.name).toHaveBeenLastCalledWith('我的 Mac')
    await harnessed.run('remote name')
    expect(harnessed.controller.name).toHaveBeenLastCalledWith(undefined)
    await harnessed.run('remote name reset')
    expect(harnessed.controller.name).toHaveBeenLastCalledWith('reset')
  })

  it('rejects unknown arguments and missing sessions', async () => {
    const harnessed = harness()
    expect((await harnessed.run('maybe')).kind).toBe('error')
    expect((await harnessed.run('remote maybe')).kind).toBe('error')
    expect((await harnessed.run('remote on extra')).kind).toBe('error')
    expect((await harnessed.run('remote off extra')).kind).toBe('error')
    expect((await harnessed.run('remote on', null)).kind).toBe('error')
    expect(harnessed.controller.session).not.toHaveBeenCalled()
  })

  it('turns controller exceptions into error results and unregisters', async () => {
    const harnessed = harness({
      status: async () => {
        throw new Error('boom')
      },
    })
    const result = await harnessed.run('status')
    expect(result).toEqual({ kind: 'error', text: '/gt 失败：boom' })
    harnessed.dispose()
    expect(harnessed.unregister).toHaveBeenCalledTimes(1)
  })
})
