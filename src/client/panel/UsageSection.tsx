/** Quota section: subscription allowance and pay-as-you-go balance from the gateway. */
import * as React from 'react'

import { errorText, postAction, type AccountState, type GatewayUsage } from '../control.js'
import { expiryText, resetIn, usedPercent, type Translate } from './quota-format.js'
import { Button, Card, EmptyLine, Hint, Notice, Progress, Row, palette, radius } from './ui.js'

function cny(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '—'
  try {
    return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(value)
  } catch {
    return `¥${value.toFixed(2)}`
  }
}

function QuotaRow(props: {
  t: Translate
  label: string
  used: number
  limit: number
  reset?: string
}): React.ReactElement {
  const configured = Number.isFinite(props.limit) && props.limit > 0
  const percent = usedPercent(props.used, props.limit)
  const remaining = 100 - percent
  const tone = !configured
    ? palette.tertiary
    : remaining > 50 ? palette.success : remaining >= 20 ? palette.warn : palette.danger
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <Row align="center" gap={8}>
        <span style={{ fontSize: 13, lineHeight: '20px', color: palette.text }}>{props.label}</span>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '1px 6px',
            borderRadius: radius.sm,
            background: palette.layer2,
            color: tone,
            fontSize: 11,
            lineHeight: '18px',
            fontWeight: 500,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {configured ? props.t('usedPercent', { percent }) : props.t('windowNotConfigured')}
        </span>
        <span style={{ flex: '1 1 auto' }} />
        {props.reset ? (
          <span style={{ fontSize: 12, lineHeight: '18px', color: palette.tertiary }}>{props.reset}</span>
        ) : null}
      </Row>
      {configured ? <Progress value={props.used} max={props.limit} /> : null}
    </div>
  )
}

function SubscriptionBlock(props: {
  t: Translate
  usage: GatewayUsage
  now: number
}): React.ReactElement | null {
  const tier = props.usage.tier
  if (!tier) return null
  const { t, now } = props
  const expiry = expiryText(tier.expiresAt, t)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Row align="center" gap={8}>
        <span style={{ fontSize: 12, lineHeight: '18px', color: palette.secondary }}>{t('tierLabel')}</span>
        <span style={{ flex: '1 1 auto' }} />
        <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 600, color: palette.text }}>
          {tier.tierName || tier.tierCode || '—'}
        </span>
      </Row>

      {tier.weeklyEnabled ? (
        <QuotaRow
          t={t}
          label={t('weeklyWindow')}
          used={tier.weeklyUsedCny}
          limit={tier.quotaWeeklyCny}
          reset={resetIn(tier.weeklyWindowEnd, t, now)}
        />
      ) : null}
      {tier.monthlyEnabled ? (
        <QuotaRow
          t={t}
          label={t('monthlyWindow')}
          used={tier.monthlyUsedCny}
          limit={tier.quotaMonthlyCny}
          reset={resetIn(tier.quotaWindowEnd, t, now)}
        />
      ) : null}

      {tier.fiveHourEnabled ? (
        <Hint>
          {t('fiveHourRemaining')}：{cny(tier.quota5hCny)} · {t('slidingWindow')}
        </Hint>
      ) : null}
      {expiry ? <Hint>{t('expiresAt')}：{expiry}</Hint> : null}
    </div>
  )
}

export function UsageSection(props: {
  t: Translate
  account?: AccountState
}): React.ReactElement {
  const { t, account } = props
  const loggedIn = account?.loggedIn === true
  const [usage, setUsage] = React.useState<GatewayUsage | null>(null)
  const [error, setError] = React.useState('')
  const [loading, setLoading] = React.useState(false)
  const [tick, setTick] = React.useState(0)
  const [now, setNow] = React.useState(() => Date.now())

  React.useEffect(() => {
    if (!loggedIn) {
      setUsage(null)
      setError('')
      return
    }
    let alive = true
    setLoading(true)
    setError('')
    void postAction({ action: 'account.usage' })
      .then((response) => {
        if (!alive) return
        if (response.data?.usage) {
          setUsage(response.data.usage)
          setNow(Date.now())
        }
      })
      .catch((err: unknown) => {
        if (alive) setError(errorText(err))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [loggedIn, tick, account?.configuredAt])

  React.useEffect(() => {
    if (!usage) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [usage])

  const hasBalance = usage !== null
    && (usage.availableBalance !== undefined || usage.balance !== undefined || usage.rewardBalance !== undefined)

  return (
    <Card
      title={t('quota')}
      description={t('quotaDesc')}
      action={
        loggedIn ? (
          <Button variant="ghost" disabled={loading} onClick={() => setTick((value) => value + 1)}>
            {loading ? t('loading') : t('refreshQuota')}
          </Button>
        ) : undefined
      }
    >
      {!loggedIn ? <EmptyLine>{t('quotaLocked')}</EmptyLine> : null}
      {loggedIn && error ? <Notice notice={{ tone: 'error', text: `${t('quotaFailed')}：${error}` }} /> : null}
      {usage?.tier ? <SubscriptionBlock t={t} usage={usage} now={now} /> : null}

      {hasBalance ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            paddingTop: usage?.tier ? 10 : 0,
            borderTop: usage?.tier ? `1px solid ${palette.borderSoft}` : undefined,
          }}
        >
          <Row align="center" gap={10}>
            <span style={{ fontSize: 13, fontWeight: 600, color: palette.text }}>{t('paygBalance')}</span>
            <span style={{ flex: '1 1 auto' }} />
            <span style={{ fontSize: 20, lineHeight: '26px', fontWeight: 700, color: palette.text }}>
              {cny(usage?.availableBalance ?? (usage?.balance ?? 0) + (usage?.rewardBalance ?? 0))}
            </span>
            <span style={{ fontSize: 12, color: palette.tertiary }}>{t('availableBalance')}</span>
          </Row>
          <Hint>
            {t('walletBalance')}：{cny(usage?.balance)} · {t('rewardBalance')}：{cny(usage?.rewardBalance)}
          </Hint>
        </div>
      ) : null}

      {usage?.tier && !hasBalance ? <Hint>{t('balanceUnavailable')}</Hint> : null}

      {usage?.keyQuota ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Row align="center" gap={8}>
            <span style={{ fontSize: 12, color: palette.secondary }}>{t('keyQuota')}</span>
            <span style={{ flex: '1 1 auto' }} />
            <span style={{ fontSize: 12, color: palette.tertiary }}>
              {cny(usage.keyQuota.used)} / {cny(usage.keyQuota.limit)}
            </span>
          </Row>
          {usage.keyQuota.limit > 0 ? <Progress value={usage.keyQuota.used} max={usage.keyQuota.limit} /> : null}
        </div>
      ) : null}

      {usage && (usage.todayCostCny !== undefined || usage.totalCostCny !== undefined) ? (
        <Hint>
          {t('todaySpend')}：{cny(usage.todayCostCny)} · {t('totalSpend')}：{cny(usage.totalCostCny)}
        </Hint>
      ) : null}
      {usage ? <Hint>{t('usageObservedAt')}</Hint> : null}
    </Card>
  )
}
