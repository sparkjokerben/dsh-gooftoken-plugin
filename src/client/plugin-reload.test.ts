import { describe, expect, it, vi } from 'vitest'

import { pluginReloadTransport, watchPluginGraphReload, type PluginEventSourceLike } from './plugin-reload'

class FakeEventSource implements PluginEventSourceLike {
  readonly listeners = new Set<(event: { data?: unknown }) => void>()
  closed = false

  addEventListener(_type: 'message', listener: (event: { data?: unknown }) => void): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: 'message', listener: (event: { data?: unknown }) => void): void {
    this.listeners.delete(listener)
  }

  close(): void {
    this.closed = true
  }

  emit(data: unknown): void {
    for (const listener of this.listeners) listener({ data })
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function pushStream(): {
  follow: (signal: AbortSignal) => AsyncIterable<unknown>
  push(frame: unknown): void
  closed: () => boolean
} {
  const frames: unknown[] = []
  let wake: (() => void) | undefined
  let aborted = false
  return {
    follow(signal) {
      signal.addEventListener('abort', () => {
        aborted = true
        wake?.()
      }, { once: true })
      return (async function* () {
        while (!aborted) {
          if (frames.length > 0) {
            yield frames.shift()
            continue
          }
          const next = deferred<void>()
          wake = next.resolve
          await next.promise
        }
      })()
    },
    push(frame) {
      frames.push(frame)
      const resume = wake
      wake = undefined
      resume?.()
    },
    closed: () => aborted,
  }
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('watchPluginGraphReload', () => {
  it('skips the initial graph and reloads when the rev changes', async () => {
    const stream = pushStream()
    let reloads = 0
    const stop = watchPluginGraphReload({
      follow: stream.follow,
      reload: () => {
        reloads += 1
      },
    })

    stream.push({ type: 'baseline', graph: { rev: 'a' } })
    stream.push({ type: 'graph', graph: { rev: 'a' } })
    await flush()
    expect(reloads).toBe(0)

    stream.push({ type: 'graph', graph: { rev: 'b' } })
    await vi.waitFor(() => {
      expect(reloads).toBe(1)
    })
    stream.push({ type: 'graph', graph: { rev: 'b' } })
    await flush()
    expect(reloads).toBe(1)

    stop()
    expect(stream.closed()).toBe(true)
  })

  it('ignores rebuilt, malformed and unknown frames', async () => {
    const stream = pushStream()
    let reloads = 0
    const stop = watchPluginGraphReload({
      follow: stream.follow,
      reload: () => {
        reloads += 1
      },
    })

    stream.push({ type: 'baseline', graph: { rev: 'a' } })
    stream.push('not-an-object')
    stream.push({ type: 'rebuilt', id: 'x', rev: 'b' })
    stream.push({ type: 'graph' })
    stream.push({ type: 'graph', graph: { rev: 1 } })
    await flush()
    expect(reloads).toBe(0)
    stop()
  })

  it('reopens the stream and reloads when a reconnected baseline has a new rev', async () => {
    let calls = 0
    let reloads = 0
    const stop = watchPluginGraphReload({
      follow() {
        calls += 1
        const rev = calls === 1 ? 'a' : 'b'
        return (async function* () {
          yield { type: 'baseline', graph: { rev } }
        })()
      },
      reload: () => {
        reloads += 1
      },
      retryDelayMs: 0,
    })

    await vi.waitFor(() => {
      expect(reloads).toBe(1)
      expect(calls).toBeGreaterThanOrEqual(2)
    })
    stop()
  })

  it('does not throw when the stream cannot be opened', () => {
    expect(() =>
      watchPluginGraphReload({
        follow() {
          throw new Error('no stream')
        },
        reload: () => undefined,
      }),
    ).not.toThrow()
  })

  it('prefers follow over createEventSource when both are provided', async () => {
    const source = new FakeEventSource()
    const stream = pushStream()
    let reloads = 0
    const stop = watchPluginGraphReload({
      follow: stream.follow,
      createEventSource: () => source,
      reload: () => {
        reloads += 1
      },
    })
    expect(source.listeners.size).toBe(0)
    stream.push({ type: 'baseline', graph: { rev: 'a' } })
    stream.push({ type: 'graph', graph: { rev: 'b' } })
    await vi.waitFor(() => {
      expect(reloads).toBe(1)
    })
    stop()
    await flush()
    expect(reloads).toBe(1)
  })

  it('returns a no-op stop function when no transport is provided', () => {
    const stop = watchPluginGraphReload({ reload: () => undefined })
    expect(() => stop()).not.toThrow()
  })
})

describe('watchPluginGraphReload (SSE)', () => {
  it('skips the initial graph and reloads when the rev changes', () => {
    const source = new FakeEventSource()
    let reloads = 0
    const stop = watchPluginGraphReload({
      createEventSource: () => source,
      reload: () => {
        reloads += 1
      },
    })

    source.emit(JSON.stringify({ type: 'graph', graph: { rev: 'a' } }))
    source.emit(JSON.stringify({ type: 'graph', graph: { rev: 'a' } }))
    expect(reloads).toBe(0)

    source.emit(JSON.stringify({ type: 'graph', graph: { rev: 'b' } }))
    expect(reloads).toBe(1)
    source.emit(JSON.stringify({ type: 'graph', graph: { rev: 'b' } }))
    expect(reloads).toBe(1)

    stop()
    expect(source.closed).toBe(true)
    expect(source.listeners.size).toBe(0)
  })

  it('ignores rebuilt, malformed and unknown frames', () => {
    const source = new FakeEventSource()
    let reloads = 0
    watchPluginGraphReload({
      createEventSource: () => source,
      reload: () => {
        reloads += 1
      },
    })

    source.emit(JSON.stringify({ type: 'graph', graph: { rev: 'a' } }))
    source.emit('not-json')
    source.emit(JSON.stringify({ type: 'rebuilt', id: 'x', rev: 'b' }))
    source.emit(JSON.stringify({ type: 'graph' }))
    source.emit(JSON.stringify({ type: 'graph', graph: { rev: 1 } }))
    expect(reloads).toBe(0)
  })

  it('does not throw when EventSource construction is unavailable', () => {
    expect(() =>
      watchPluginGraphReload({
        createEventSource: () => {
          throw new Error('no EventSource')
        },
        reload: () => undefined,
      }),
    ).not.toThrow()
  })
})

describe('pluginReloadTransport', () => {
  it('selects SSE for DSH 0.2.2 and earlier, remote for 0.2.3+', () => {
    expect(pluginReloadTransport('0.2.2-rc.5')).toBe('sse')
    expect(pluginReloadTransport('0.2.0')).toBe('sse')
    expect(pluginReloadTransport('0.1.7-rc.2')).toBe('sse')
    expect(pluginReloadTransport('0.2.3-alpha.1')).toBe('remote')
    expect(pluginReloadTransport('0.2.3-alpha.2')).toBe('remote')
    expect(pluginReloadTransport('0.2.3-alpha.3')).toBe('remote')
    expect(pluginReloadTransport('0.2.3-alpha.4')).toBe('remote')
    expect(pluginReloadTransport('0.2.3')).toBe('remote')
    expect(pluginReloadTransport('0.3.0-alpha.1')).toBe('remote')
    expect(pluginReloadTransport('0.3.0-rc.1')).toBe('remote')
    expect(pluginReloadTransport('0.3.0-rc.2')).toBe('remote')
    expect(pluginReloadTransport('0.3.0-rc.3')).toBe('remote')
    expect(pluginReloadTransport('0.3.0-rc.4')).toBe('remote')
    expect(pluginReloadTransport('0.3.0-rc.5')).toBe('remote')
    expect(pluginReloadTransport('0.3.0')).toBe('remote')
    expect(pluginReloadTransport('0.4.0-alpha.1')).toBe('remote')
    expect(pluginReloadTransport('0.4.1')).toBe('remote')
    expect(pluginReloadTransport('0.4.1-alpha.2')).toBe('remote')
    expect(pluginReloadTransport('1.0.0')).toBe('remote')
  })

  it('returns undefined for missing or unrecognized versions', () => {
    expect(pluginReloadTransport(undefined)).toBeUndefined()
    expect(pluginReloadTransport(null)).toBeUndefined()
    expect(pluginReloadTransport('')).toBeUndefined()
    expect(pluginReloadTransport('dev')).toBeUndefined()
    expect(pluginReloadTransport(42)).toBeUndefined()
  })
})
