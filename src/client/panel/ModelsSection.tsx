/** Models section: load the gateway catalog and write selected callable ids into DSH. */
import * as React from 'react'

import { gradeOptionLabel, groupModels, type GatewayModel } from '../../models.js'
import { errorText, postAction, type AccountState, type ControlResponse } from '../control.js'
import { format, type PanelKey } from './locales.js'
import {
  Button,
  Card,
  EmptyLine,
  Field,
  Hint,
  MetaGrid,
  Notice,
  Pill,
  Row,
  inputStyle,
  palette,
  radius,
} from './ui.js'

export interface ModelsSectionProps {
  t: (key: PanelKey, values?: Record<string, string | number>) => string
  account?: AccountState
  busy: boolean
  run: (body: Record<string, unknown>, successText?: string) => Promise<ControlResponse | undefined>
}

const chip: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '4px 9px',
  borderRadius: 999,
  border: `1px solid ${palette.border}`,
  fontSize: 12,
  lineHeight: '18px',
  cursor: 'pointer',
}

export function ModelsSection(props: ModelsSectionProps): React.ReactElement {
  const { t, account, busy, run } = props
  const loggedIn = account?.loggedIn === true
  const [catalog, setCatalog] = React.useState<GatewayModel[] | null>(null)
  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState('')
  const [manualOpen, setManualOpen] = React.useState(false)
  const [manualKey, setManualKey] = React.useState('')
  const [manualApplied, setManualApplied] = React.useState(false)
  const [keepDefault, setKeepDefault] = React.useState(true)
  const [expanded, setExpanded] = React.useState(false)
  const [justSaved, setJustSaved] = React.useState(false)

  const key = manualApplied ? manualKey.trim() : ''
  const groups = React.useMemo(() => (catalog ? groupModels(catalog) : []), [catalog])
  const available = catalog !== null && catalog.length > 0

  React.useEffect(() => {
    if (loggedIn) return
    setError('')
    setCatalog(null)
    setExpanded(false)
    setManualApplied(false)
  }, [loggedIn])

  async function load(apiKey?: string): Promise<void> {
    if (loading) return
    setLoading(true)
    setError('')
    try {
      const response = await postAction({
        action: 'account.setup.preview',
        ...(apiKey ? { apiKey } : {}),
      })
      const models = (response.data?.models ?? []).filter(
        (m) => m.modelType === undefined || m.modelType === 'text',
      )
      const defaults = response.data?.defaultIds ?? []
      setCatalog(models)
      setSelected(new Set(defaults.filter((id) => models.some((model) => model.id === id))))
      setExpanded(true)
      setJustSaved(false)
      if (apiKey) {
        setManualApplied(true)
        setManualKey(apiKey)
      } else {
        setManualApplied(false)
      }
    } catch (err) {
      setError(errorText(err))
      setCatalog(null)
    } finally {
      setLoading(false)
    }
  }

  function toggleId(id: string): void {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleGroup(ids: string[]): void {
    setSelected((previous) => {
      const next = new Set(previous)
      const all = ids.length > 0 && ids.every((id) => next.has(id))
      for (const id of ids) {
        if (all) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  async function apply(): Promise<void> {
    if (!available || selected.size === 0) return
    const response = await run({
      action: 'account.setup.apply',
      ids: [...selected],
      models: true,
      search: false,
      keepDefault,
      ...(manualApplied && key ? { apiKey: key } : {}),
    })
    if (!response) return
    setExpanded(false)
    setManualOpen(false)
    setJustSaved(true)
  }

  const configured = account?.configured === true
  const modelsDisabled = busy || loading

  return (
    <Card
      title={t('models')}
      description={t('modelsDesc')}
      action={
        <Button
          disabled={modelsDisabled || (!loggedIn && (!manualOpen || !manualKey.trim()))}
          onClick={() => {
            if (available && !expanded) {
              setExpanded(true)
              return
            }
            void load(manualOpen && manualKey.trim() ? manualKey.trim() : undefined)
          }}
        >
          {loading ? t('loading') : available ? (expanded ? t('reloadModels') : t('reconfigureModels')) : t('loadModels')}
        </Button>
      }
    >
      <MetaGrid
        rows={[
          [t('currentProvider'), account?.providerId || t('notConfigured')],
          [t('currentModel'), account?.model || t('notConfigured')],
          [
            t('configuredAt'),
            configured && account?.configuredAt ? new Date(account.configuredAt).toLocaleString() : t('notConfigured'),
          ],
        ]}
      />
      {justSaved ? <Pill tone="ok">{t('saved')}</Pill> : null}

      {expanded && !loggedIn ? (
        <EmptyLine>
          {t('loginHint')}{' '}
          <button
            type="button"
            onClick={() => setManualOpen(true)}
            style={{
              border: 'none',
              background: 'transparent',
              color: palette.primary,
              font: 'inherit',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            {t('manualKey')}
          </button>
        </EmptyLine>
      ) : expanded ? (
        <Hint>{t('modelIntro')}</Hint>
      ) : null}

      {expanded && manualOpen ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Field label={t('manualKey')} hint={t('manualKeyHint')}>
            <Row gap={8}>
              <input
                type="password"
                aria-label={t('manualKey')}
                autoComplete="off"
                value={manualKey}
                placeholder={t('apiKeyPlaceholder')}
                onChange={(event) => setManualKey((event.target as { value?: string }).value ?? '')}
                style={{ ...inputStyle, flex: '1 1 220px', minWidth: 0 }}
              />
              <Button disabled={modelsDisabled || !manualKey.trim()} onClick={() => void load(manualKey.trim())}>
                {t('loadModels')}
              </Button>
            </Row>
          </Field>
          {manualApplied && key ? <Pill tone="ok">{t('keySourceManual')}</Pill> : null}
        </div>
      ) : expanded && loggedIn ? (
        <Row>
          <Button variant="ghost" onClick={() => setManualOpen(true)}>
            {t('manualKey')}
          </Button>
        </Row>
      ) : null}

      {error ? <Notice notice={{ tone: 'error', text: `${t('loadModelsFailed')}：${error}` }} /> : null}

      {available && expanded ? (
        <div
          style={{
            border: `1px solid ${palette.border}`,
            borderRadius: radius.md,
            maxHeight: '46vh',
            overflow: 'auto',
          }}
        >
          {groups.map((group) => {
            const ids = [...group.ids.values()]
            const all = ids.length > 0 && ids.every((id) => selected.has(id))
            return (
              <div
                key={group.baseModel}
                style={{ padding: '10px 12px', borderTop: `1px solid ${palette.borderSoft}` }}
              >
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={all}
                    disabled={modelsDisabled}
                    onChange={() => toggleGroup(ids)}
                    style={{ marginTop: 2 }}
                  />
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 13, lineHeight: '18px', fontWeight: 600, color: palette.text }}>
                      {group.displayName || group.baseModel}
                    </span>
                    <span style={{ display: 'block', fontSize: 11, lineHeight: '16px', color: palette.tertiary }}>
                      {group.baseModel}
                      {group.vendor ? ` · ${group.vendor}` : ''}
                    </span>
                  </span>
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8, paddingLeft: 22 }}>
                  {group.grades.map((grade) => {
                    const id = group.ids.get(grade)
                    if (!id) return null
                    return (
                      <label key={id} style={{ ...chip, opacity: modelsDisabled ? 0.6 : 1 }}>
                        <input
                          type="checkbox"
                          checked={selected.has(id)}
                          disabled={modelsDisabled}
                          onChange={() => toggleId(id)}
                        />
                        <span>{gradeOptionLabel(grade, group.suffixes.get(grade) ?? '')}</span>
                      </label>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}

      {catalog !== null && catalog.length === 0 ? <EmptyLine>{t('modelsEmpty')}</EmptyLine> : null}

      {available && expanded ? (
        <>
          <Hint>{t('applyModelsHint')}</Hint>
          <Row align="center">
            <Button disabled={modelsDisabled} onClick={() => setSelected(new Set(catalog!.map((model) => model.id)))}>
              {t('selectAll')}
            </Button>
            <Button disabled={modelsDisabled || selected.size === 0} onClick={() => setSelected(new Set())}>
              {t('clearAll')}
            </Button>
            <span style={{ fontSize: 12, color: palette.tertiary }}>
              {format(t('selectedCount'), { n: selected.size })}
            </span>
          </Row>
          <Row align="center">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: palette.secondary }}>
              <input type="checkbox" checked={keepDefault} onChange={() => setKeepDefault((value) => !value)} />
              {t('keepDefault')}
            </label>
            <Button
              variant="primary"
              disabled={modelsDisabled || selected.size === 0}
              onClick={() => void apply()}
            >
              {busy ? t('loading') : t('applyModels')}
            </Button>
          </Row>
        </>
      ) : null}
    </Card>
  )
}
