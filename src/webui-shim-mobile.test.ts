import { runInNewContext } from 'node:vm'

import { describe, expect, it } from 'vitest'

import { POPUP_FALLBACK_JS, VISIBILITY_SHIM_JS } from './webui-bridge'

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface FakeElement {
  nodeType: number
  style: FakeStyle
  offsetWidth: number
  offsetHeight: number
  isConnected: boolean
  getBoundingClientRect(): Rect & { left: number; top: number; right: number; bottom: number }
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
}

interface FakeStyle {
  getPropertyValue(name: string): string
  getPropertyPriority(name: string): string
  setProperty(name: string, value: string, priority?: string): void
}

function fakeElement(
  rect: Rect,
  options: { inlineStyle?: Record<string, string>; attrs?: Record<string, string> } = {},
): FakeElement & { props: Map<string, string> } {
  const props = new Map<string, string>()
  for (const [name, value] of Object.entries(options.inlineStyle ?? {})) props.set(name, value)
  const style: FakeStyle = {
    getPropertyValue: (name) => props.get(name) ?? '',
    getPropertyPriority: () => '',
    setProperty: (name, value) => {
      props.set(name, value)
    },
  }
  return {
    nodeType: 1,
    style,
    offsetWidth: rect.w,
    offsetHeight: rect.h,
    isConnected: true,
    getBoundingClientRect: () => ({
      ...rect,
      left: rect.x,
      top: rect.y,
      right: rect.x + rect.w,
      bottom: rect.y + rect.h,
    }),
    getAttribute: (name) => options.attrs?.[name] ?? null,
    hasAttribute: (name) => (options.attrs?.[name] ?? null) !== null,
    props,
  }
}

function runFallback(options: {
  popups: Array<ReturnType<typeof fakeElement>>
  anchors?: Array<ReturnType<typeof fakeElement>>
  tapTarget?: ReturnType<typeof fakeElement>
  width?: number
  height?: number
}): void {
  const handlers = new Map<string, Array<(event?: unknown) => void>>()
  const documentMock = {
    addEventListener(type: string, fn: (event?: unknown) => void) {
      const list = handlers.get(type) ?? []
      list.push(fn)
      handlers.set(type, list)
    },
    querySelectorAll(selector: string) {
      return selector.includes('anchor-name') ? (options.anchors ?? []) : options.popups
    },
  }
  const sandbox: Record<string, unknown> = {
    window: {
      addEventListener: () => undefined,
      __proto__: null,
    },
    document: documentMock,
    innerWidth: options.width ?? 390,
    innerHeight: options.height ?? 844,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    setTimeout: (fn: () => void) => {
      fn()
      return 0
    },
  }
  runInNewContext(POPUP_FALLBACK_JS, sandbox)
  for (const handler of handlers.get('pointerdown') ?? []) handler({ target: options.tapTarget })
}

describe('webui popup fallback', () => {
  it('pins an off-screen menu above the element it anchors to', () => {
    const anchor = fakeElement(
      { x: 20, y: 700, w: 120, h: 36 },
      { inlineStyle: { 'anchor-name': '--dsh-menu-trigger-1' } },
    )
    const menu = fakeElement(
      { x: 0, y: 2000, w: 144, h: 76 },
      { inlineStyle: { 'position-anchor': '--dsh-menu-trigger-1' }, attrs: { role: 'menu' } },
    )

    runFallback({ popups: [menu], anchors: [anchor] })

    expect(menu.props.get('position')).toBe('fixed')
    expect(menu.props.get('left')).toBe('20px')
    // 停在触发器上方，留 8px 间距。
    expect(menu.props.get('top')).toBe('616px')
    expect(menu.props.get('bottom')).toBe('auto')
  })

  it('prefers the space above the trigger and clamps inside the viewport', () => {
    const anchor = fakeElement(
      { x: 300, y: 500, w: 80, h: 36 },
      { inlineStyle: { 'anchor-name': '--dsh-menu-trigger-2' } },
    )
    const menu = fakeElement(
      { x: 0, y: -400, w: 144, h: 120 },
      { inlineStyle: { 'position-anchor': '--dsh-menu-trigger-2' }, attrs: { role: 'menu' } },
    )

    runFallback({ popups: [menu], anchors: [anchor] })

    expect(menu.props.get('top')).toBe('372px')
    expect(menu.props.get('left')).toBe('238px')
  })

  it('leaves visible popups and hidden ones alone', () => {
    const visible = fakeElement({ x: 12, y: 300, w: 144, h: 76 }, { attrs: { role: 'menu' } })
    const ariaHidden = fakeElement(
      { x: 0, y: 2000, w: 144, h: 76 },
      { attrs: { role: 'menu', 'aria-hidden': 'true' } },
    )

    runFallback({ popups: [visible, ariaHidden], anchors: [] })

    expect(visible.props.has('top')).toBe(false)
    expect(ariaHidden.props.has('top')).toBe(false)
  })

  it('falls back to the last tapped element when the popup names no anchor', () => {
    const trigger = fakeElement({ x: 40, y: 780, w: 90, h: 32 })
    const dialog = fakeElement({ x: 0, y: -999, w: 200, h: 120 }, { attrs: { role: 'dialog' } })

    runFallback({ popups: [dialog], tapTarget: trigger })

    expect(dialog.props.get('position')).toBe('fixed')
    // 触发器上方放得下：贴住触发器上沿。
    expect(dialog.props.get('top')).toBe('652px')
    expect(dialog.props.get('left')).toBe('40px')
  })
})

describe('webui visibility shim', () => {
  function runVisibility(options: {
    base?: string | null
    href?: string
    visibility?: string
    beacon?: (url: string) => boolean
  }): { beacons: string[]; fetches: Array<{ url: string; init?: Record<string, unknown> }> } {
    const beacons: string[] = []
    const fetches: Array<{ url: string; init?: Record<string, unknown> }> = []
    const listeners = new Map<string, Array<() => void>>()
    const sandbox: Record<string, unknown> = {
      location: { href: options.href ?? 'https://mp.example.com/dsh/node-1/' },
      URL,
      document: {
        visibilityState: options.visibility ?? 'visible',
        querySelector: (selector: string) =>
          selector.includes('data-gt-remote-base') && options.base !== null
            ? { getAttribute: () => options.base ?? null }
            : null,
        addEventListener(type: string, fn: () => void) {
          listeners.set(type, [...(listeners.get(type) ?? []), fn])
        },
      },
      window: {
        addEventListener(type: string, fn: () => void) {
          listeners.set(type, [...(listeners.get(type) ?? []), fn])
        },
      },
      navigator: options.beacon
        ? {
            sendBeacon: (url: string) => {
              beacons.push(url)
              return options.beacon?.(url) ?? true
            },
          }
        : { sendBeacon: undefined },
      fetch: (url: string, init?: Record<string, unknown>) => {
        fetches.push({ url, init })
        return Promise.resolve()
      },
      setInterval: () => 0,
    }
    runInNewContext(VISIBILITY_SHIM_JS, sandbox)
    return { beacons, fetches }
  }

  it('reports visibility against the BFF prefix so the relay can stop suppressing notices', () => {
    const { beacons } = runVisibility({ base: '/dsh/node-1/', beacon: () => true })
    expect(beacons).toEqual(['https://mp.example.com/dsh/node-1/__gt/visibility?visible=1'])
  })

  it('falls back to the page URL when the base tag is absent', () => {
    const { beacons } = runVisibility({
      base: null,
      href: 'https://mp.example.com/dsh/node-1/?theme=dark',
      beacon: () => true,
    })
    expect(beacons).toEqual(['https://mp.example.com/dsh/node-1/__gt/visibility?visible=1'])
  })

  it('reports hidden pages as not visible', () => {
    const { beacons } = runVisibility({ base: '/dsh/node-1/', visibility: 'hidden', beacon: () => true })
    expect(beacons).toEqual(['https://mp.example.com/dsh/node-1/__gt/visibility?visible=0'])
  })

  it('uses keepalive fetch when sendBeacon is unavailable', () => {
    const { fetches } = runVisibility({ base: '/dsh/node-1/' })
    expect(fetches).toHaveLength(1)
    expect(fetches[0]?.url).toBe('https://mp.example.com/dsh/node-1/__gt/visibility?visible=1')
    expect(fetches[0]?.init).toMatchObject({ method: 'POST', keepalive: true })
  })
})
