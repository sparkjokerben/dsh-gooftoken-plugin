/** Remote-control section: host switches, shared sessions, and paired devices. */
import * as React from 'react'

import type { ControlResponse, E2eeClient, PanelHostState, PanelSession } from '../control.js'
import { shortId } from '../control.js'
import type { PanelKey } from './locales.js'
import {
  Button,
  Card,
  ConfirmButton,
  EmptyLine,
  Field,
  Hint,
  Pill,
  Row,
  Toggle,
  inputStyle,
  palette,
  radius,
} from './ui.js'

type PrefKey = 'remoteEnabled' | 'autoShare' | 'notifyOnTurnEnd' | 'notifyOnApproval'

function tunnelPill(t: (key: PanelKey) => string, status: string): React.ReactElement {
  if (status === 'online') return <Pill tone="ok">{t('tunnelOnline')}</Pill>
  if (status === 'connecting') return <Pill tone="warn">{t('tunnelConnecting')}</Pill>
  if (status === 'error') return <Pill tone="warn">{t('tunnelError')}</Pill>
  return <Pill>{t('tunnelOffline')}</Pill>
}

function SessionRow(props: {
  t: (key: PanelKey) => string
  session: PanelSession
  disabled: boolean
  busy: boolean
  onToggle: (session: PanelSession) => void
}): React.ReactElement {
  const { t, session } = props
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '9px 0',
        borderTop: `1px solid ${palette.borderSoft}`,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 7,
          height: 7,
          flex: '0 0 auto',
          borderRadius: '50%',
          background: session.running ? palette.success : palette.border,
        }}
      />
      <div style={{ minWidth: 0, flex: '1 1 auto' }}>
        <div
          style={{
            fontSize: 13,
            lineHeight: '19px',
            color: palette.text,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={session.title}
        >
          {session.title}
        </div>
        <div
          style={{
            fontSize: 11,
            lineHeight: '16px',
            color: palette.tertiary,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={session.id}
        >
          {session.running ? t('running') : t('idle')} · {session.id}
        </div>
      </div>
      <Button
        variant={session.shared ? 'primary' : 'default'}
        disabled={props.disabled || props.busy}
        title={session.shared ? t('shared') : t('notShared')}
        onClick={() => props.onToggle(session)}
      >
        {session.shared ? t('shared') : t('notShared')}
      </Button>
    </div>
  )
}

export function RemoteSection(props: {
  t: (key: PanelKey, values?: Record<string, string | number>) => string
  panel?: PanelHostState
  pending: E2eeClient[]
  clients: E2eeClient[]
  busy: boolean
  run: (body: Record<string, unknown>, successText?: string) => Promise<ControlResponse | undefined>
}): React.ReactElement {
  const { t, panel, pending, clients, busy, run } = props
  const prefs = panel?.prefs
  const remoteEnabled = prefs?.remoteEnabled !== false
  const [hostName, setHostName] = React.useState(panel?.hostName ?? '')
  const [editingName, setEditingName] = React.useState(false)

  React.useEffect(() => {
    if (!editingName) setHostName(panel?.hostName ?? '')
  }, [panel?.hostName, editingName])

  const setPref = (key: PrefKey, value: boolean): void => {
    void run({ action: 'host.prefs', prefs: { [key]: value } }, t('prefsSaved'))
  }

  const sessions = panel?.sessions ?? []
  const sharedCount = sessions.filter((session) => session.shared).length
  const paired = clients.filter((entry) => entry.pending !== true)

  return (
    <Card
      title={t('remote')}
      description={t('remoteDesc')}
      action={panel ? tunnelPill(t, panel.tunnelStatus) : undefined}
    >
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <Toggle
          label={t('remoteEnabled')}
          description={t('remoteEnabledHint')}
          checked={remoteEnabled}
          disabled={busy}
          onChange={(value) => setPref('remoteEnabled', value)}
        />
        <Toggle
          label={t('autoShare')}
          description={t('autoShareHint')}
          checked={prefs?.autoShare !== false}
          disabled={busy || !remoteEnabled}
          onChange={(value) => setPref('autoShare', value)}
        />
        <Toggle
          label={t('notifyTurnEnd')}
          checked={prefs?.notifyOnTurnEnd !== false}
          disabled={busy || !remoteEnabled}
          onChange={(value) => setPref('notifyOnTurnEnd', value)}
        />
        <Toggle
          label={t('notifyApproval')}
          checked={prefs?.notifyOnApproval !== false}
          disabled={busy || !remoteEnabled}
          onChange={(value) => setPref('notifyOnApproval', value)}
        />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Field label={t('hostName')} hint={t('hostNameHint')}>
          <Row gap={8}>
            <input
              type="text"
              aria-label={t('hostName')}
              value={hostName}
              maxLength={32}
              onChange={(event) => {
                setEditingName(true)
                setHostName((event.target as { value?: string }).value ?? '')
              }}
              style={{ ...inputStyle, flex: '1 1 220px', minWidth: 0 }}
            />
            <Button
              variant="primary"
              disabled={busy || !hostName.trim() || hostName.trim() === panel?.hostName}
              onClick={() => {
                void run({ action: 'host.name', title: hostName.trim() }, t('hostNameSaved')).then(() => {
                  setEditingName(false)
                })
              }}
            >
              {t('save')}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                void run({ action: 'host.name', title: 'reset' }, t('hostNameSaved')).then(() => {
                  setEditingName(false)
                })
              }}
            >
              {t('restoreDefault')}
            </Button>
          </Row>
        </Field>
        {panel ? (
          <Hint>
            {t('tunnel')}：{panel.tunnelStatus} · {t('version')}：{panel.version.plugin} / DSH {panel.version.dsh}
          </Hint>
        ) : null}
      </div>

      {!remoteEnabled ? <EmptyLine>{t('remoteDisabled')}</EmptyLine> : null}

      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: palette.text }}>{t('sessions')}</span>
          <Pill>
            {sharedCount}/{sessions.length}
          </Pill>
        </div>
        <Hint>{t('sessionsHint')}</Hint>
        {sessions.length === 0 ? <EmptyLine>{t('noSessions')}</EmptyLine> : null}
        {sessions.map((session) => (
          <SessionRow
            key={session.id}
            t={t}
            session={session}
            disabled={!remoteEnabled && !session.shared}
            busy={busy}
            onToggle={(target) => {
              void run(
                { action: 'session.toggle', sessionId: target.id, enabled: !target.shared },
                target.shared ? t('sessionOff') : t('sessionOn'),
              )
            }}
          />
        ))}
      </div>

      <div>
        <div style={{ fontSize: 13, fontWeight: 600, color: palette.text, marginBottom: 2 }}>{t('pending')}</div>
        <Hint>{t('pendingHint')}</Hint>
        {pending.length === 0 ? (
          <EmptyLine>{t('noClients')}</EmptyLine>
        ) : (
          pending.map((entry) => (
            <div
              key={`${entry.clientId ?? ''}:${entry.safetyNumber ?? ''}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
                padding: '9px 0',
                borderTop: `1px solid ${palette.borderSoft}`,
              }}
            >
              <code
                style={{
                  fontSize: 13,
                  padding: '2px 8px',
                  borderRadius: radius.sm,
                  background: palette.layer2,
                  border: `1px solid ${palette.borderSoft}`,
                  fontFamily: 'var(--dsw-font-mono, ui-monospace, monospace)',
                }}
              >
                {entry.safetyNumber}
              </code>
              <span style={{ fontSize: 11, color: palette.tertiary }}>{shortId(entry.clientId ?? '')}</span>
              <span style={{ flex: '1 1 auto' }} />
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => void run({ action: 'e2ee.approve', safetyNumber: entry.safetyNumber }, t('clientApproved'))}
              >
                {t('approve')}
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => void run({ action: 'e2ee.reject', safetyNumber: entry.safetyNumber }, t('clientRejected'))}
              >
                {t('reject')}
              </Button>
            </div>
          ))
        )}
      </div>

      <div>
        <div style={{ fontSize: 13, fontWeight: 600, color: palette.text, marginBottom: 2 }}>{t('clients')}</div>
        <Hint>{t('clientsHint')}</Hint>
        {paired.length === 0 ? (
          <EmptyLine>{t('noClients')}</EmptyLine>
        ) : (
          paired.map((entry) => (
            <div
              key={`${entry.clientId ?? ''}:${entry.safetyNumber ?? ''}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
                padding: '9px 0',
                borderTop: `1px solid ${palette.borderSoft}`,
              }}
            >
              <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                <div style={{ fontSize: 12, lineHeight: '18px', color: palette.text }}>
                  {shortId(entry.clientId ?? '')}
                </div>
                <div style={{ fontSize: 11, lineHeight: '16px', color: palette.tertiary }}>
                  {t('safetyCode')} {entry.safetyNumber ?? '—'}
                </div>
              </div>
              <ConfirmButton
                confirmLabel={t('resetClient')}
                disabled={busy || !entry.clientId}
                onConfirm={() => void run({ action: 'e2ee.reset', value: entry.clientId }, t('clientReset'))}
              >
                {t('resetClient')}
              </ConfirmButton>
            </div>
          ))
        )}
      </div>
    </Card>
  )
}
