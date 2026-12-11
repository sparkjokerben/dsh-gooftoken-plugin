/** Web-search section: enable the GoofToken gateway search provider. */
import * as React from 'react'

import type { AccountState, ControlResponse } from '../control.js'
import { GOOFTOKEN_SEARCH_MODEL, GOOFTOKEN_SEARCH_PROVIDER } from '../../constants.js'
import type { PanelKey } from './locales.js'
import { Button, Card, Field, Hint, MetaGrid, Pill, Row, inputStyle, palette } from './ui.js'

export function SearchSection(props: {
  t: (key: PanelKey, values?: Record<string, string | number>) => string
  account?: AccountState
  busy: boolean
  run: (body: Record<string, unknown>, successText?: string) => Promise<ControlResponse | undefined>
}): React.ReactElement {
  const { t, account, busy, run } = props
  const loggedIn = account?.loggedIn === true
  const enabled = account?.searchConfigured === true
  const [manualOpen, setManualOpen] = React.useState(false)
  const [manualKey, setManualKey] = React.useState('')
  const manualReady = manualOpen && manualKey.trim().length > 0

  return (
    <Card
      title={t('search')}
      description={t('searchDesc')}
      action={enabled ? <Pill tone="ok">{t('searchEnabled')}</Pill> : <Pill>{t('searchDisabled')}</Pill>}
    >
      <MetaGrid
        rows={[
          ['web.searchProvider', GOOFTOKEN_SEARCH_PROVIDER],
          ['web-search-deepseek.model', GOOFTOKEN_SEARCH_MODEL],
          [
            t('configuredAt'),
            account?.searchConfigured && account?.configuredAt
              ? new Date(account.configuredAt).toLocaleString()
              : t('notConfigured'),
          ],
        ]}
      />
      <Hint>{t('searchHint')}</Hint>
      {!loggedIn ? (
        manualOpen ? (
          <Field label={t('manualKey')} hint={t('manualKeyHint')}>
            <input
              type="password"
              aria-label={t('manualKey')}
              autoComplete="off"
              value={manualKey}
              placeholder={t('apiKeyPlaceholder')}
              onChange={(event) => setManualKey((event.target as { value?: string }).value ?? '')}
              style={inputStyle}
            />
          </Field>
        ) : (
          <Row>
            <Button variant="ghost" onClick={() => setManualOpen(true)}>
              {t('manualKey')}
            </Button>
            <span style={{ fontSize: 12, color: palette.tertiary }}>{t('loginHint')}</span>
          </Row>
        )
      ) : null}
      <Row>
        <Button
          variant={enabled ? 'default' : 'primary'}
          disabled={busy || (!loggedIn && !manualReady)}
          onClick={() =>
            void run({
              action: 'account.setup.apply',
              ids: [],
              models: false,
              search: true,
              ...(!loggedIn && manualReady ? { apiKey: manualKey.trim() } : {}),
            })
          }
        >
          {t('enableSearch')}
        </Button>
      </Row>
    </Card>
  )
}
