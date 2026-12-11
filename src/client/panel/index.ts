/** Register the GoofToken page in the sidebar and the layout's main panel seat. */
import type { Context } from '@deepseek-ai/cordis'

import { GoofTokenPanel } from './GoofTokenPanel.js'
import { PanelIcon } from './PanelIcon.js'
import { NS, en, zh } from './locales.js'

export const PANEL_ID = 'gooftoken'

interface SlotsLike {
  inject(key: string, callback: () => unknown): unknown
  register(options: Record<string, unknown>, component: unknown): unknown
}

interface LocaleLike {
  register(ns: string, dictionaries: Record<string, Record<string, string>>): unknown
  bind(ns: string): (key: string) => string
}

interface PanelScope {
  readonly slots?: SlotsLike
  readonly locale?: LocaleLike
  effect?(run: () => unknown, label?: string): unknown
}

interface PanelContext {
  inject?(deps: string[], callback: (scope: PanelScope) => void): unknown
}

function fallbackText(key: string): string {
  return (zh as Record<string, string>)[key] ?? key
}

/**
 * Add the sidebar row and its page. Both registrations share the panel id, so
 * selecting the row renders this page in the centre column.
 * @param ctx - browser plugin context.
 */
export function registerGoofTokenPanel(ctx: Context): void {
  const host = ctx as unknown as PanelContext
  if (typeof host.inject !== 'function') return
  try {
    host.inject(['locale', 'slots'], (scope) => {
      let t: (key: string) => string = fallbackText
      const locale = scope.locale
      if (locale?.register && locale.bind) {
        try {
          if (typeof scope.effect === 'function') {
            scope.effect(() => locale.register(NS, { zh, en }), 'gooftoken-panel: dictionaries')
          } else {
            locale.register(NS, { zh, en })
          }
          t = locale.bind(NS)
        } catch {
          // Without the locale service the bundled Chinese copy still renders.
        }
      }
      const slots = scope.slots
      if (!slots?.inject || !slots.register) return
      slots.inject('main', () =>
        slots.register(
          { name: 'main', key: PANEL_ID, locale: NS },
          GoofTokenPanel as unknown,
        ),
      )
      slots.inject('sidebar.panellist', () =>
        slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 5, locale: NS, label: () => t('panel') },
          PanelIcon as unknown,
        ),
      )
    })
  } catch {
    // Slot or locale services missing: the rest of the plugin keeps working.
  }
}
