/**
 * 宿主 WebUI 插件图变化后整页重载。
 *
 * 同时兼容两代宿主传输：
 * - DSH 0.2.2 及更早：`GET /plugins/events` SSE，首帧图跳过，后续 rev 变化整页刷新；
 * - DSH 0.2.3+：`pluginEvents/follow` Remote 流（baseline/graph），断流按退避重连。
 * 重载后新页面的首帧同样跳过，不会循环刷新。
 */

export interface PluginGraphFrame {
  type?: unknown
  graph?: { rev?: unknown }
}

export interface PluginEventSourceLike {
  addEventListener(type: 'message', listener: (event: { data?: unknown }) => void): void
  removeEventListener(type: 'message', listener: (event: { data?: unknown }) => void): void
  close(): void
}

export interface PluginReloadOptions {
  follow?(signal: AbortSignal): AsyncIterable<unknown>
  createEventSource?(): PluginEventSourceLike
  reload(): void
  retryDelayMs?: number
}

export type PluginReloadTransport = 'remote' | 'sse'

const RELEASE_VERSION = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?$/

/** 0.2.2 及更早版本走 SSE；0.2.3+（含预发布）走 Remote 流；无法识别的版本返回 undefined。 */
export function pluginReloadTransport(version: unknown): PluginReloadTransport | undefined {
  if (typeof version !== 'string') return undefined
  const match = RELEASE_VERSION.exec(version.trim())
  if (!match) return undefined
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = match[3] === undefined ? 0 : Number(match[3])
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return undefined
  if (major > 0 || minor > 2 || (minor === 2 && patch >= 3)) return 'remote'
  return 'sse'
}

/**
 * 订阅插件图变化；返回取消订阅函数。同时传入时优先 follow，均未传时为空操作。
 */
export function watchPluginGraphReload(options: PluginReloadOptions): () => void {
  if (typeof options.follow === 'function') {
    return watchRemoteGraph(options.follow, options.reload, options.retryDelayMs)
  }
  if (typeof options.createEventSource === 'function') {
    return watchSseGraph(options.createEventSource, options.reload)
  }
  return () => undefined
}

type FollowGraph = (signal: AbortSignal) => AsyncIterable<unknown>

function watchRemoteGraph(follow: FollowGraph, reload: () => void, retryDelayMs?: number): () => void {
  let stopped = false
  let lastRev: string | null = null
  const controller = new AbortController()

  const handleFrame = (raw: unknown): void => {
    if (stopped || raw === null || typeof raw !== 'object') return
    try {
      const frame = raw as PluginGraphFrame
      if (frame.type !== 'baseline' && frame.type !== 'graph') return
      const rev = frame.graph?.rev
      if (typeof rev !== 'string' || rev.length === 0) return
      if (lastRev === null) {
        lastRev = rev
        return
      }
      if (rev === lastRev) return
      lastRev = rev
      reload()
    } catch {
      // 未知帧忽略，不影响宿主页面。
    }
  }

  const wait = (ms: number): Promise<void> => new Promise((resolve) => {
    if (stopped) {
      resolve()
      return
    }
    const done = (): void => {
      controller.signal.removeEventListener('abort', done)
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, ms)
    controller.signal.addEventListener('abort', done, { once: true })
  })

  const consume = async (): Promise<void> => {
    while (!stopped) {
      try {
        for await (const frame of follow(controller.signal)) {
          handleFrame(frame)
          if (stopped) break
        }
      } catch {
        // 流中断由重连处理；取消导致的结束直接退出循环。
      }
      if (stopped) break
      await wait(retryDelayMs ?? 2000)
    }
  }

  void consume()
  return () => {
    if (stopped) return
    stopped = true
    controller.abort()
  }
}

function watchSseGraph(createEventSource: () => PluginEventSourceLike, reload: () => void): () => void {
  let source: PluginEventSourceLike
  try {
    source = createEventSource()
  } catch {
    return () => undefined
  }
  let firstGraph = true
  let lastRev: string | null = null
  let stopped = false

  const onMessage = (event: { data?: unknown }): void => {
    if (stopped) return
    try {
      const raw = typeof event.data === 'string' ? event.data : ''
      if (!raw) return
      const frame = JSON.parse(raw) as PluginGraphFrame
      if (!frame || frame.type !== 'graph') return
      const rev = frame.graph?.rev
      if (typeof rev !== 'string' || rev.length === 0) return
      if (firstGraph) {
        firstGraph = false
        lastRev = rev
        return
      }
      if (rev === lastRev) return
      lastRev = rev
      reload()
    } catch {
      // 非 JSON 或未知帧忽略，不影响宿主页面。
    }
  }

  try {
    source.addEventListener('message', onMessage)
  } catch {
    try {
      source.close()
    } catch {
      // 关闭失败时无需处理。
    }
    return () => undefined
  }

  return () => {
    stopped = true
    try {
      source.removeEventListener('message', onMessage)
    } catch {
      // 已关闭的事件源无需移除监听。
    }
    try {
      source.close()
    } catch {
      // 重复关闭时忽略。
    }
  }
}
