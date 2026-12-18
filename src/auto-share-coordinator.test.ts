import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createAutoShareCoordinator,
  type AutoShareCoordinator,
  type AutoShareGrantStatus,
} from './auto-share-coordinator'
import type { Logger } from './config'
import type { SessionToggleResult } from './session-bridge'

interface Harness {
  coordinator: AutoShareCoordinator
  log: Record<keyof Logger, ReturnType<typeof vi.fn>>
  shared: Set<string>
  state: { enabled: boolean; grant: AutoShareGrantStatus }
  pendingEvents: Array<[string, boolean]>
  toggle: ReturnType<typeof vi.fn<(sessionId: string, enabled: boolean) => Promise<SessionToggleResult>>>
  checkGrant: ReturnType<typeof vi.fn<() => Promise<AutoShareGrantStatus>>>
}

const active: AutoShareCoordinator[] = []

function createHarness(options: { enabled?: boolean; grant?: AutoShareGrantStatus; shared?: string[]; retryDelaysMs?: number[]; canShare?: () => Promise<boolean> } = {}): Harness {
  const log = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }
  const shared = new Set(options.shared ?? [])
  const state: Harness['state'] = { enabled: options.enabled ?? true, grant: options.grant ?? 'ok' }
  const pendingEvents: Harness['pendingEvents'] = []
  const toggle = vi.fn(async (sessionId: string, enabled: boolean): Promise<SessionToggleResult> => {
    if (enabled) shared.add(sessionId)
    else shared.delete(sessionId)
    return { ok: true }
  })
  const checkGrant = vi.fn(async (): Promise<AutoShareGrantStatus> => state.grant)
  const coordinator = createAutoShareCoordinator({
    log,
    canShare: options.canShare ?? (async () => state.enabled),
    isShared: (sessionId) => shared.has(sessionId),
    checkGrant,
    toggle,
    onPendingChange: (sessionId, pending) => {
      pendingEvents.push([sessionId, pending])
    },
    ...(options.retryDelaysMs === undefined ? {} : { retryDelaysMs: options.retryDelaysMs }),
  })
  active.push(coordinator)
  return { coordinator, log, shared, state, pendingEvents, toggle, checkGrant }
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const coordinator of active.splice(0)) coordinator.dispose()
  vi.useRealTimers()
})

describe('auto-share coordinator', () => {
  it('shares a new top-level session and tracks pending state around the toggle', async () => {
    const h = createHarness()
    h.coordinator.offer('session-1')
    await flush()

    expect(h.toggle).toHaveBeenCalledTimes(1)
    expect(h.toggle).toHaveBeenCalledWith('session-1', true)
    expect(h.shared.has('session-1')).toBe(true)
    expect(h.pendingEvents).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.log.info).toHaveBeenCalledWith(expect.stringContaining('新会话已自动共享'))
  })

  it('does not share when auto-share is disabled, and does not backfill after re-enabling', async () => {
    const h = createHarness({ enabled: false })
    h.coordinator.offer('session-1')
    await flush()
    expect(h.toggle).not.toHaveBeenCalled()

    h.state.enabled = true
    h.coordinator.reconcile()
    await flush()
    expect(h.toggle).not.toHaveBeenCalled()
    expect(h.shared.size).toBe(0)
    expect(h.log.debug).toHaveBeenCalledWith(expect.stringContaining('已关闭'))
  })

  it('skips sessions already in the shared set', async () => {
    const h = createHarness({ shared: ['session-1'] })
    h.coordinator.offer('session-1')
    await flush()
    expect(h.toggle).not.toHaveBeenCalled()
    expect(h.log.debug).toHaveBeenCalledWith(expect.stringContaining('已在共享集合中'))
  })

  it.each<AutoShareGrantStatus>(['invalid', 'unreachable'])(
    'retries while login state is %s and recovers without another session event',
    async (grant) => {
      const h = createHarness({ grant, retryDelaysMs: [1_000, 3_000] })
      h.coordinator.offer('session-1')
      await flush()
      expect(h.toggle).not.toHaveBeenCalled()
      expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('1000ms 后第 1 次重试'))

      h.state.grant = 'ok'
      await vi.advanceTimersByTimeAsync(999)
      expect(h.toggle).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(h.toggle).toHaveBeenCalledTimes(1)
      expect(h.shared.has('session-1')).toBe(true)
      expect(h.log.info).toHaveBeenCalledWith(expect.stringContaining('重试 1 次后成功'))
    },
  )

  it('retries a rejected toggle and reports the recovered share', async () => {
    const h = createHarness({ retryDelaysMs: [500] })
    h.toggle.mockRejectedValueOnce(new Error('credential store busy'))
    h.coordinator.offer('session-1')
    await flush()

    expect(h.shared.has('session-1')).toBe(false)
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('credential store busy'))
    await vi.advanceTimersByTimeAsync(500)
    expect(h.toggle).toHaveBeenCalledTimes(2)
    expect(h.shared.has('session-1')).toBe(true)
    expect(h.log.info).toHaveBeenCalledWith(expect.stringContaining('重试 1 次后成功'))
  })

  it('retries a toggle that reports a quota or bridge error', async () => {
    const h = createHarness({ retryDelaysMs: [250] })
    h.toggle.mockResolvedValueOnce({ ok: false, error: 'REMOTE_QUOTA_EXCEEDED: account limit reached' })
    h.coordinator.offer('session-1')
    await flush()

    expect(h.shared.has('session-1')).toBe(false)
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('REMOTE_QUOTA_EXCEEDED'))
    await vi.advanceTimersByTimeAsync(250)
    expect(h.toggle).toHaveBeenCalledTimes(2)
    expect(h.shared.has('session-1')).toBe(true)
    expect(h.log.info).toHaveBeenCalledWith(expect.stringContaining('重试 1 次后成功'))
  })

  it('stops automatic retries after the configured schedule but keeps the session recoverable', async () => {
    const h = createHarness({ grant: 'unreachable', retryDelaysMs: [100, 200] })
    h.coordinator.offer('session-1')
    await flush()
    await vi.advanceTimersByTimeAsync(100)
    await vi.advanceTimersByTimeAsync(200)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(h.checkGrant).toHaveBeenCalledTimes(3)
    expect(h.log.warn).toHaveBeenCalledWith(expect.stringContaining('等待远控恢复后补共享'))

    h.state.grant = 'ok'
    h.coordinator.reconcile()
    await flush()
    expect(h.toggle).toHaveBeenCalledTimes(1)
    expect(h.shared.has('session-1')).toBe(true)
    expect(h.log.info).toHaveBeenCalledWith(expect.stringContaining('新会话自动共享已恢复'))
  })

  it('rolls back an in-flight automatic share when the user turns sharing off', async () => {
    const h = createHarness()
    h.toggle.mockImplementation(async (sessionId, enabled) => {
      if (enabled) {
        h.shared.add(sessionId)
        h.coordinator.noteManualToggle(sessionId, false)
        h.shared.delete(sessionId)
      } else {
        h.shared.delete(sessionId)
      }
      return { ok: true }
    })
    h.coordinator.offer('session-1')
    await flush()

    expect(h.toggle.mock.calls).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])
    expect(h.shared.has('session-1')).toBe(false)
    expect(h.log.info).not.toHaveBeenCalled()

    h.coordinator.reconcile()
    await flush()
    expect(h.toggle).toHaveBeenCalledTimes(2)
  })

  it('drops pending candidates when a session is archived so it is never auto-shared', async () => {
    const h = createHarness({ grant: 'unreachable', retryDelaysMs: [1_000] })
    h.coordinator.offer('session-1')
    await flush()
    expect(h.checkGrant).toHaveBeenCalledTimes(1)

    h.coordinator.excludeFromAutoShare('session-1')
    h.state.grant = 'ok'
    await vi.advanceTimersByTimeAsync(5_000)
    h.coordinator.reconcile()
    await flush()
    expect(h.toggle).not.toHaveBeenCalled()
    expect(h.shared.has('session-1')).toBe(false)
  })

  it('rolls back an in-flight automatic share when the session is archived', async () => {
    const h = createHarness()
    h.toggle.mockImplementation(async (sessionId, enabled) => {
      if (enabled) {
        h.shared.add(sessionId)
        h.coordinator.excludeFromAutoShare(sessionId)
        h.shared.delete(sessionId)
      } else {
        h.shared.delete(sessionId)
      }
      return { ok: true }
    })
    h.coordinator.offer('session-1')
    await flush()

    expect(h.toggle.mock.calls).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])
    expect(h.shared.has('session-1')).toBe(false)
    expect(h.log.info).not.toHaveBeenCalled()
  })

  it('pause during canShare aborts before checkGrant or toggle', async () => {
    let settleEnabled: ((enabled: boolean) => void) | undefined
    const h = createHarness({
      canShare: () =>
        new Promise<boolean>((resolve) => {
          settleEnabled = resolve
        }),
    })
    h.coordinator.offer('session-1')
    await flush()
    expect(h.checkGrant).not.toHaveBeenCalled()

    h.coordinator.pause()
    settleEnabled?.(true)
    await flush()

    expect(h.checkGrant).not.toHaveBeenCalled()
    expect(h.toggle).not.toHaveBeenCalled()
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.pendingEvents).toEqual([])
  })

  it('archive during checkGrant never sets pending or toggles', async () => {
    let settleGrant: ((status: AutoShareGrantStatus) => void) | undefined
    const h = createHarness()
    h.checkGrant.mockImplementationOnce(
      () =>
        new Promise<AutoShareGrantStatus>((resolve) => {
          settleGrant = resolve
        }),
    )
    h.coordinator.offer('session-1')
    await flush()
    expect(h.checkGrant).toHaveBeenCalledTimes(1)
    expect(h.coordinator.isPending('session-1')).toBe(false)

    h.coordinator.excludeFromAutoShare('session-1')
    settleGrant?.('ok')
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    h.coordinator.reconcile()
    await flush()

    expect(h.toggle).not.toHaveBeenCalled()
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.pendingEvents).toEqual([])
    expect(h.log.info).not.toHaveBeenCalled()
  })

  it('archive during in-flight toggle clears pending immediately and rolls back', async () => {
    let settle: ((result: SessionToggleResult) => void) | undefined
    const h = createHarness()
    h.toggle.mockImplementationOnce((sessionId, enabled) => {
      if (enabled) h.shared.add(sessionId)
      return new Promise<SessionToggleResult>((resolve) => {
        settle = resolve
      })
    })
    h.coordinator.offer('session-1')
    await flush()
    expect(h.coordinator.isPending('session-1')).toBe(true)
    expect(h.pendingEvents).toEqual([['session-1', true]])

    h.coordinator.excludeFromAutoShare('session-1')
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.pendingEvents).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])

    settle?.({ ok: true })
    await flush()
    expect(h.toggle.mock.calls).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])
    expect(h.shared.has('session-1')).toBe(false)
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.pendingEvents).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])
    expect(h.log.info).not.toHaveBeenCalled()

    h.coordinator.reconcile()
    await flush()
    expect(h.toggle).toHaveBeenCalledTimes(2)
  })

  it('pause during checkGrant clears pending and aborts without toggle or retry', async () => {
    let settleGrant: ((status: AutoShareGrantStatus) => void) | undefined
    const h = createHarness({ retryDelaysMs: [100] })
    h.checkGrant.mockImplementationOnce(
      () =>
        new Promise<AutoShareGrantStatus>((resolve) => {
          settleGrant = resolve
        }),
    )
    h.coordinator.offer('session-1')
    await flush()
    expect(h.checkGrant).toHaveBeenCalledTimes(1)
    expect(h.coordinator.isPending('session-1')).toBe(false)

    h.coordinator.pause()
    settleGrant?.('unreachable')
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    h.coordinator.reconcile()
    await flush()

    expect(h.toggle).not.toHaveBeenCalled()
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.pendingEvents).toEqual([])
    expect(h.log.warn).not.toHaveBeenCalled()
    expect(h.log.info).not.toHaveBeenCalled()
  })

  it('pause during in-flight toggle clears pending immediately and rolls back', async () => {
    let settle: ((result: SessionToggleResult) => void) | undefined
    const h = createHarness()
    h.toggle.mockImplementationOnce((sessionId, enabled) => {
      if (enabled) h.shared.add(sessionId)
      return new Promise<SessionToggleResult>((resolve) => {
        settle = resolve
      })
    })
    h.coordinator.offer('session-1')
    await flush()
    expect(h.coordinator.isPending('session-1')).toBe(true)
    expect(h.pendingEvents).toEqual([['session-1', true]])

    h.coordinator.pause()
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.pendingEvents).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])

    settle?.({ ok: true })
    await flush()
    expect(h.toggle.mock.calls).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])
    expect(h.shared.has('session-1')).toBe(false)
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.pendingEvents).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])
    expect(h.log.info).not.toHaveBeenCalled()

    h.coordinator.reconcile()
    await flush()
    expect(h.toggle).toHaveBeenCalledTimes(2)
  })

  it('lets a manual enable take ownership without a duplicate automatic toggle', async () => {
    const h = createHarness({ grant: 'unreachable', retryDelaysMs: [1_000] })
    h.coordinator.offer('session-1')
    await flush()
    expect(h.checkGrant).toHaveBeenCalledTimes(1)

    h.shared.add('session-1')
    h.coordinator.noteManualToggle('session-1', true)
    await flush()

    h.state.grant = 'ok'
    h.coordinator.reconcile()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.toggle).not.toHaveBeenCalled()
    expect(h.shared.has('session-1')).toBe(true)
  })

  it('pause clears candidates and scheduled retries so re-enabling never backfills old sessions', async () => {
    const h = createHarness({ grant: 'unreachable', retryDelaysMs: [1_000] })
    h.coordinator.offer('session-old')
    await flush()
    expect(h.checkGrant).toHaveBeenCalledTimes(1)

    h.state.enabled = false
    h.coordinator.pause()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.checkGrant).toHaveBeenCalledTimes(1)

    h.state.enabled = true
    h.coordinator.reconcile()
    await flush()
    expect(h.toggle).not.toHaveBeenCalled()

    h.state.grant = 'ok'
    h.coordinator.offer('session-new')
    await flush()
    expect(h.toggle).toHaveBeenCalledWith('session-new', true)
  })

  it('dispose clears pending state and prevents late toggle results from reporting success', async () => {
    const h = createHarness()
    let settle: ((result: SessionToggleResult) => void) | undefined
    h.toggle.mockImplementationOnce(
      () =>
        new Promise<SessionToggleResult>((resolve) => {
          settle = resolve
        }),
    )
    h.coordinator.offer('session-1')
    await flush()
    expect(h.coordinator.isPending('session-1')).toBe(true)
    expect(h.pendingEvents).toEqual([['session-1', true]])

    h.coordinator.reconcile()
    await flush()
    expect(h.toggle).toHaveBeenCalledTimes(1)

    h.coordinator.dispose()
    expect(h.coordinator.isPending('session-1')).toBe(false)
    expect(h.pendingEvents).toEqual([
      ['session-1', true],
      ['session-1', false],
    ])
    settle?.({ ok: true })
    await flush()
    expect(h.log.info).not.toHaveBeenCalled()
  })
})
