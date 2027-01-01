import * as React from 'react'

import {
  errorText,
  onControlChanged,
  postAction,
  requestStatus,
  type ControlResponse,
  type ControlStatusData,
} from '../control.js'
import { AccountSection } from './AccountSection.js'
import { ModelsSection } from './ModelsSection.js'
import { UsageSection } from './UsageSection.js'
import { RemoteSection } from './RemoteSection.js'
import { SearchSection } from './SearchSection.js'
import { format, zh, type PanelKey } from './locales.js'
import { Button, ErrorText, Toast, palette } from './ui.js'

export interface GoofTokenPanelProps {
  t?: (key: string) => string
  [key: string]: unknown
}

const POLL_INTERVAL_MS = 2_000

function documentHidden(): boolean {
  const doc = (globalThis as { document?: { visibilityState?: string } }).document
  return doc?.visibilityState === 'hidden'
}

export function GoofTokenPanel(props: GoofTokenPanelProps): React.ReactElement {
  const provided = props.t
  const translate = React.useCallback(
    (key: PanelKey, values?: Record<string, string | number>): string => {
      let template = zh[key] as string
      if (typeof provided === 'function') {
        try {
          const resolved = provided(key)
          if (typeof resolved === 'string' && resolved && resolved !== key) template = resolved
        } catch {
          // Fall back to the bundled Chinese copy.
        }
      }
      return values ? format(template, values) : template
    },
    [provided],
  )

  const [data, setData] = React.useState<ControlStatusData>({})
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [actionToast, setActionToast] = React.useState<{ seq: number; text: string } | null>(null)

  const refresh = React.useCallback(async (silent = true): Promise<void> => {
    if (!silent) setLoading(true)
    try {
      const response = await requestStatus()
      if (response.ok === false) throw new Error(response.error?.message ?? 'status failed')
      setData(response.data ?? {})
      setLoadError('')
    } catch (err) {
      if (!silent) setLoadError(errorText(err))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      if (!alive) return
      if (!documentHidden()) await refresh()
      if (alive) timer = setTimeout(() => void tick(), POLL_INTERVAL_MS)
    }
    setLoading(true)
    void refresh(false).finally(() => {
      if (alive) timer = setTimeout(() => void tick(), POLL_INTERVAL_MS)
    })
    const off = onControlChanged(() => {
      void refresh()
    })
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      off()
    }
  }, [refresh])

  const run = React.useCallback(
    async (body: Record<string, unknown>): Promise<ControlResponse | undefined> => {
      setBusy(true)
      try {
        const response = await postAction(body)
        const warnings = (response.data?.warnings ?? []).filter(
          (warning): warning is string => typeof warning === 'string' && warning.trim().length > 0,
        )
        if (warnings.length > 0) {
          setActionToast((previous) => ({
            seq: (previous?.seq ?? 0) + 1,
            text: warnings.join('\n'),
          }))
        } else {
          setActionToast(null)
        }
        await refresh()
        return response
      } catch (err) {
        setActionToast((previous) => ({
          seq: (previous?.seq ?? 0) + 1,
          text: `${translate('actionFailed')}：${errorText(err)}`,
        }))
        return undefined
      } finally {
        setBusy(false)
      }
    },
    [refresh, translate],
  )

  const account = data.account
  const loggedIn = account?.loggedIn === true
  const panel = data.panel
  const pending = data.pendingApprovals ?? []
  const clients = data.clients ?? []

  return (
    <div
      data-gt-panel=""
      style={{
        height: '100%',
        overflowY: 'auto',
        background: palette.base,
        color: palette.text,
      }}
    >
      <div
        style={{
          maxWidth: 920,
          margin: '0 auto',
          padding: '26px 28px 48px',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 20, lineHeight: '28px', fontWeight: 700, color: palette.text }}>
              {translate('panel')}
            </h1>
            <p style={{ margin: '2px 0 0', fontSize: 12, lineHeight: '18px', color: palette.secondary }}>
              {translate('subtitle')}
              {loggedIn && (account?.email || account?.name) ? ` · ${account?.email || account?.name}` : ''}
            </p>
          </div>
          <Button variant="ghost" disabled={loading} onClick={() => void refresh(false)}>
            {loading ? translate('loading') : translate('refresh')}
          </Button>
        </header>

        {actionToast ? <Toast key={actionToast.seq} text={actionToast.text} holdMs={6000} onDone={() => setActionToast(null)} /> : null}
        {loadError ? <ErrorText>{`${translate('loadFailed')}：${loadError}`}</ErrorText> : null}

        <AccountSection t={translate} account={account} busy={busy} run={run} />
        <UsageSection t={translate} account={account} />
        <ModelsSection t={translate} account={account} busy={busy} run={run} />
        <SearchSection t={translate} account={account} busy={busy} run={run} />
        <RemoteSection
          t={translate}
          panel={panel}
          pending={pending}
          clients={clients}
          busy={busy}
          run={run}
        />
      </div>
    </div>
  )
}
