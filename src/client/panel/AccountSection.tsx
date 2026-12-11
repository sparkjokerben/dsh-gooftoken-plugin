/** Account section: sign-in device flow, profile facts, and sign-out. */
import * as React from 'react'

import type { AccountState, ControlResponse } from '../control.js'
import { formatTime, openExternal } from '../control.js'
import type { PanelKey } from './locales.js'
import { Button, Card, ConfirmButton, Hint, MetaGrid, Notice, Pill, Row, palette } from './ui.js'

export interface AccountSectionProps {
  t: (key: PanelKey, values?: Record<string, string | number>) => string
  account?: AccountState
  busy: boolean
  run: (body: Record<string, unknown>, successText?: string) => Promise<ControlResponse | undefined>
}

function LoginCode(props: {
  t: AccountSectionProps['t']
  code: string
}): React.ReactElement {
  const [copied, setCopied] = React.useState(false)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <code
        style={{
          fontSize: 22,
          lineHeight: '30px',
          letterSpacing: 3,
          fontWeight: 700,
          padding: '2px 12px',
          borderRadius: 8,
          background: palette.layer2,
          border: `1px solid ${palette.borderSoft}`,
          color: palette.text,
          fontFamily: 'var(--dsw-font-mono, ui-monospace, monospace)',
        }}
      >
        {props.code}
      </code>
      <Button
        variant="ghost"
        onClick={() => {
          const clipboard = (globalThis as { navigator?: { clipboard?: { writeText?: (text: string) => Promise<void> } } })
            .navigator?.clipboard
          void clipboard?.writeText?.(props.code).then(
            () => {
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            },
            () => undefined,
          )
        }}
      >
        {copied ? props.t('copied') : props.t('copy')}
      </Button>
    </div>
  )
}

export function AccountSection(props: AccountSectionProps): React.ReactElement {
  const { t, account, busy, run } = props
  const loggedIn = account?.loggedIn === true
  const pending = account?.loginPending === true && account.login !== null && account.login !== undefined
  const challenge = account?.login

  const loginButton = (
    <Button variant="primary" disabled={busy} onClick={() => void run({ action: 'account.login' })}>
      {t('login')}
    </Button>
  )

  return (
    <Card
      title={t('account')}
      description={t('accountDesc')}
      action={
        loggedIn ? (
          <ConfirmButton
            confirmLabel={t('confirmLogout')}
            disabled={busy}
            onConfirm={() => void run({ action: 'account.logout' })}
          >
            {t('logout')}
          </ConfirmButton>
        ) : undefined
      }
    >
      {!loggedIn && !pending ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 14, lineHeight: '22px', fontWeight: 600, color: palette.text }}>
                {t('notLoggedIn')}
              </div>
              <Hint>{t('notLoggedInHint')}</Hint>
            </div>
            {loginButton}
          </div>
        </>
      ) : null}

      {pending && challenge ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Row align="center" gap={10}>
            <Pill tone="warn">{t('loginPending')}</Pill>
            {challenge.expiresAt > 0 ? (
              <span style={{ fontSize: 12, color: palette.tertiary }}>
                {formatTime(challenge.expiresAt)}
              </span>
            ) : null}
          </Row>
          <div style={{ fontSize: 12, color: palette.secondary }}>{t('loginCode')}</div>
          <LoginCode t={t} code={challenge.userCode} />
          <Hint>{t('loginHint')}</Hint>
          <Row>
            <Button variant="primary" onClick={() => openExternal(challenge.authorizationUrl)}>
              {t('openAuth')}
            </Button>
            <Button disabled={busy} onClick={() => void run({ action: 'account.login.cancel' })}>
              {t('cancelLogin')}
            </Button>
          </Row>
        </div>
      ) : null}

      {loggedIn ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                width: 48,
                height: 48,
                flex: '0 0 auto',
                borderRadius: '50%',
                overflow: 'hidden',
                background: palette.layer2,
                border: `1px solid ${palette.borderSoft}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 20,
                fontWeight: 600,
                color: palette.secondary,
              }}
            >
              {account?.picture ? (
                <img
                  src={account.picture}
                  alt=""
                  referrerPolicy="no-referrer"
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                (account?.name || account?.email || 'G').trim().slice(0, 1).toUpperCase()
              )}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15, lineHeight: '22px', fontWeight: 600, color: palette.text }}>
                {account?.name || account?.email || account?.sub || t('notAvailable')}
              </div>
              <div style={{ fontSize: 12, lineHeight: '18px', color: palette.secondary }}>
                {account?.email || account?.sub || ''}
              </div>
            </div>
            {account?.tierName || account?.tierCode ? (
              <Pill tone="ok">{account.tierName || account.tierCode}</Pill>
            ) : null}
          </div>

          <MetaGrid
            rows={[
              [t('accountId'), account?.userId ? String(account.userId) : account?.sub || t('notAvailable')],
              [t('tier'), account?.tierName || account?.tierCode || t('notAvailable')],
              [
                t('tokenExpiry'),
                account?.expiresAt
                  ? `${formatTime(account.expiresAt)}${account.expiresAt <= Date.now() ? ` · ${t('expired')}` : ''}`
                  : t('notAvailable'),
              ],
              [
                t('keySource'),
                account?.keySource === 'auto'
                  ? t('keySourceAuto')
                  : account?.keySource === 'manual' ? t('keySourceManual') : t('notAvailable'),
              ],
              [t('keyName'), account?.keyName || t('notAvailable')],
              [t('configuredAt'), account?.configuredAt ? formatTime(account.configuredAt) : t('notAvailable')],
            ]}
          />
        </>
      ) : null}

      {account?.loginError ? (
        <Notice notice={{ tone: 'error', text: `${t('loginError')}：${account.loginError}` }} />
      ) : null}
    </Card>
  )
}
