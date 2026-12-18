/** 新会话自动共享：失败退避重试，恢复时补共享。 */
import type { Logger } from './config.js'
import type { SessionToggleResult } from './session-bridge.js'

const DEFAULT_RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000, 60_000] as const

export type AutoShareGrantStatus = 'ok' | 'invalid' | 'unreachable'

export interface AutoShareCoordinatorDeps {
  log: Logger
  /** 远控与自动共享均开启且未在退出登录。 */
  canShare(): boolean | Promise<boolean>
  isShared(sessionId: string): boolean
  /** 只确认登录状态，不查配额。 */
  checkGrant(): Promise<AutoShareGrantStatus>
  toggle(sessionId: string, enabled: boolean): Promise<SessionToggleResult>
  /** 共享往返期间暂按已共享放行远端 WebUI。 */
  onPendingChange?(sessionId: string, pending: boolean): void
  /** 各次失败后的重试间隔；长度即重试上限。 */
  retryDelaysMs?: readonly number[]
}

export interface AutoShareCoordinator {
  offer(sessionId: string): void
  /** 取消候选并阻止自动补回；在途加入由 attempt 回滚。 */
  excludeFromAutoShare(sessionId: string): void
  noteManualToggle(sessionId: string, enabled: boolean): void
  reconcile(): void
  /** 丢弃候选并停止重试；重新开启不追溯此前会话。 */
  pause(): void
  dispose(): void
  isPending(sessionId: string): boolean
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

export function createAutoShareCoordinator(deps: AutoShareCoordinatorDeps): AutoShareCoordinator {
  const delays = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  const candidates = new Set<string>()
  /** 手动关闭或归档的会话；在途加入也要回滚。 */
  const excluded = new Set<string>()
  const inFlight = new Set<string>()
  const pending = new Set<string>()
  const failures = new Map<string, number>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let disposed = false

  function clearTimer(sessionId: string): void {
    const timer = timers.get(sessionId)
    if (timer === undefined) return
    clearTimeout(timer)
    timers.delete(sessionId)
  }

  function isActiveCandidate(sessionId: string): boolean {
    return !disposed && !excluded.has(sessionId) && candidates.has(sessionId)
  }

  function setPending(sessionId: string, value: boolean): void {
    if (value) {
      if (pending.has(sessionId)) return
      pending.add(sessionId)
    } else if (!pending.delete(sessionId)) {
      return
    }
    try {
      deps.onPendingChange?.(sessionId, value)
    } catch (err) {
      deps.log.warn(`自动共享：同步 pending 状态失败: ${messageOf(err)}`)
    }
  }

  function scheduleRetry(sessionId: string, reason: string): void {
    if (disposed || excluded.has(sessionId) || !candidates.has(sessionId)) return
    const count = (failures.get(sessionId) ?? 0) + 1
    failures.set(sessionId, count)
    const delay = delays[count - 1]
    if (delay === undefined) {
      deps.log.warn(`新会话自动共享暂未成功（${sessionId}）：${reason}；已连续 ${count} 次，等待远控恢复后补共享`)
      return
    }
    deps.log.warn(`新会话自动共享暂缓（${sessionId}）：${reason}；${delay}ms 后第 ${count} 次重试`)
    clearTimer(sessionId)
    const timer = setTimeout(() => {
      timers.delete(sessionId)
      void attempt(sessionId)
    }, delay)
    timer.unref?.()
    timers.set(sessionId, timer)
  }

  async function attempt(sessionId: string): Promise<void> {
    if (disposed || inFlight.has(sessionId)) return
    if (excluded.has(sessionId)) {
      candidates.delete(sessionId)
      clearTimer(sessionId)
      return
    }
    if (!candidates.has(sessionId)) return
    inFlight.add(sessionId)
    clearTimer(sessionId)
    let heldPending = false
    try {
      let enabled: boolean
      try {
        enabled = await deps.canShare()
      } catch (err) {
        scheduleRetry(sessionId, `读取自动共享设置失败：${messageOf(err)}`)
        return
      }
      if (!isActiveCandidate(sessionId)) return
      if (!enabled) {
        candidates.delete(sessionId)
        failures.delete(sessionId)
        deps.log.debug(`新会话自动共享已关闭或正在退出，跳过 ${sessionId}`)
        return
      }
      if (deps.isShared(sessionId)) {
        candidates.delete(sessionId)
        failures.delete(sessionId)
        deps.log.debug(`会话已在共享集合中，跳过自动共享 ${sessionId}`)
        return
      }

      let grant: AutoShareGrantStatus
      try {
        grant = await deps.checkGrant()
      } catch (err) {
        scheduleRetry(sessionId, `读取登录状态失败：${messageOf(err)}`)
        return
      }
      if (!isActiveCandidate(sessionId)) return
      if (grant === 'unreachable') {
        scheduleRetry(sessionId, '暂时无法确认登录状态')
        return
      }
      if (grant !== 'ok') {
        scheduleRetry(sessionId, '尚未登录或登录状态已失效')
        return
      }

      setPending(sessionId, true)
      heldPending = true
      let result: SessionToggleResult
      try {
        result = await deps.toggle(sessionId, true)
      } catch (err) {
        scheduleRetry(sessionId, `开启共享失败：${messageOf(err)}`)
        return
      }
      if (!result.ok) {
        scheduleRetry(sessionId, `开启共享失败：${result.error ?? 'unknown error'}`)
        return
      }
      // 往返期间被手动关闭、归档或暂停：回滚刚加入的共享。
      if (excluded.has(sessionId) || !candidates.has(sessionId)) {
        if (!disposed) {
          try {
            const undo = await deps.toggle(sessionId, false)
            if (!undo.ok) deps.log.warn(`自动共享回滚失败（${sessionId}）：${undo.error ?? 'unknown error'}`)
          } catch (err) {
            deps.log.warn(`自动共享回滚失败（${sessionId}）：${messageOf(err)}`)
          }
        }
        return
      }
      if (disposed) return
      const recovered = failures.get(sessionId) ?? 0
      candidates.delete(sessionId)
      failures.delete(sessionId)
      deps.log.info(
        recovered > 0
          ? `新会话自动共享已恢复（${sessionId}，重试 ${recovered} 次后成功）`
          : `新会话已自动共享（${sessionId}）`,
      )
    } catch (err) {
      scheduleRetry(sessionId, `自动共享异常：${messageOf(err)}`)
    } finally {
      if (heldPending) setPending(sessionId, false)
      inFlight.delete(sessionId)
    }
  }

  function offer(sessionId: string): void {
    if (disposed) return
    const id = sessionId.trim()
    if (!id) return
    candidates.add(id)
    void attempt(id)
  }

  function excludeFromAutoShare(sessionId: string): void {
    if (disposed) return
    const id = sessionId.trim()
    if (!id) return
    excluded.add(id)
    candidates.delete(id)
    failures.delete(id)
    clearTimer(id)
    setPending(id, false)
  }

  function noteManualToggle(sessionId: string, enabled: boolean): void {
    if (disposed) return
    const id = sessionId.trim()
    if (!id) return
    if (!enabled) {
      excludeFromAutoShare(id)
      return
    }
    excluded.delete(id)
    failures.delete(id)
    clearTimer(id)
    void attempt(id)
  }

  function reconcile(): void {
    if (disposed) return
    for (const id of [...candidates]) {
      if (excluded.has(id)) {
        candidates.delete(id)
        continue
      }
      clearTimer(id)
      void attempt(id)
    }
  }

  function pause(): void {
    for (const id of [...timers.keys()]) clearTimer(id)
    candidates.clear()
    failures.clear()
    for (const id of [...pending]) setPending(id, false)
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    for (const id of [...timers.keys()]) clearTimer(id)
    for (const id of [...pending]) setPending(id, false)
    candidates.clear()
    excluded.clear()
    failures.clear()
    inFlight.clear()
  }

  return {
    offer,
    excludeFromAutoShare,
    noteManualToggle,
    reconcile,
    pause,
    dispose,
    isPending: (sessionId) => pending.has(sessionId),
  }
}
