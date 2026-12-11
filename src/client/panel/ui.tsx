/** Small shared presentation primitives for the GoofToken panel (inline theme styles). */
import * as React from 'react'

export const palette = {
  base: 'var(--dsw-alias-bg-base)',
  card: 'var(--dsw-alias-bg-layer-1)',
  layer2: 'var(--dsw-alias-bg-layer-2)',
  text: 'var(--dsw-alias-label-primary)',
  secondary: 'var(--dsw-alias-label-secondary)',
  tertiary: 'var(--dsw-alias-label-tertiary)',
  border: 'var(--dsw-alias-border-l2)',
  borderSoft: 'var(--dsw-alias-border-l4)',
  primary: 'var(--dsw-alias-brand-primary)',
  primaryFill: 'var(--dsw-alias-button-primary-fill)',
  primaryHover: 'var(--dsw-alias-button-primary-hover)',
  primaryText: 'var(--dsw-alias-label-primary-foreground)',
  hover: 'var(--dsw-alias-interactive-bg-hover)',
  danger: 'var(--dsw-alias-state-error-primary)',
  dangerHover: 'var(--dsw-alias-interactive-bg-hover-danger)',
  success: 'var(--dsw-alias-state-success-primary)',
  warn: 'var(--dsw-alias-state-warn-primary)',
  focus: 'var(--dsw-focus-ring-color)',
} as const

export const radius = {
  sm: 'var(--dsw-radius-sm, 6px)',
  md: 'var(--dsw-radius-md, 8px)',
  lg: 'var(--dsw-radius-lg, 12px)',
} as const

export interface NoticeState {
  tone: 'success' | 'error' | 'plain'
  text: string
}

export function Card(props: {
  title: string
  description?: string
  action?: React.ReactNode
  children?: React.ReactNode
}): React.ReactElement {
  return (
    <section
      style={{
        border: `1px solid ${palette.border}`,
        borderRadius: radius.lg,
        background: palette.card,
        padding: '18px 20px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 15, lineHeight: '22px', fontWeight: 600, color: palette.text }}>
            {props.title}
          </h2>
          {props.description ? (
            <p style={{ margin: '2px 0 0', fontSize: 12, lineHeight: '18px', color: palette.secondary }}>
              {props.description}
            </p>
          ) : null}
        </div>
        {props.action ? <div style={{ flex: '0 0 auto', display: 'flex', gap: 8 }}>{props.action}</div> : null}
      </header>
      {props.children}
    </section>
  )
}

const buttonBase: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  height: 30,
  padding: '0 12px',
  borderRadius: radius.sm,
  border: `1px solid ${palette.border}`,
  background: 'transparent',
  color: palette.text,
  font: 'inherit',
  fontSize: 13,
  lineHeight: '18px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

export function Button(props: {
  children: React.ReactNode
  variant?: 'default' | 'primary' | 'danger' | 'ghost'
  disabled?: boolean
  title?: string
  onClick?: () => void
}): React.ReactElement {
  const [hover, setHover] = React.useState(false)
  const variant = props.variant ?? 'default'
  const style: React.CSSProperties = { ...buttonBase }
  if (variant === 'primary') {
    style.borderColor = 'transparent'
    style.background = hover ? palette.primaryHover : palette.primaryFill
    style.color = palette.primaryText
    style.fontWeight = 600
  } else if (variant === 'danger') {
    style.color = palette.danger
    style.borderColor = palette.danger
    if (hover) style.background = palette.dangerHover
  } else if (variant === 'ghost') {
    style.borderColor = 'transparent'
    if (hover) style.background = palette.hover
  } else if (hover) {
    style.background = palette.hover
  }
  if (props.disabled) {
    style.opacity = 0.5
    style.cursor = 'not-allowed'
  }
  return (
    <button
      type="button"
      title={props.title}
      disabled={props.disabled}
      style={style}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  )
}

/** Two-step destructive action: the first press asks for a second confirmation. */
export function ConfirmButton(props: {
  children: React.ReactNode
  confirmLabel: string
  disabled?: boolean
  onConfirm: () => void
}): React.ReactElement {
  const [confirming, setConfirming] = React.useState(false)
  React.useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), 4000)
    return () => clearTimeout(timer)
  }, [confirming])
  return (
    <Button
      variant="danger"
      disabled={props.disabled}
      onClick={() => {
        if (!confirming) {
          setConfirming(true)
          return
        }
        setConfirming(false)
        props.onConfirm()
      }}
    >
      {confirming ? props.confirmLabel : props.children}
    </Button>
  )
}

export function Toggle(props: {
  label: string
  description?: string
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}): React.ReactElement {
  const { checked, disabled } = props
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={props.label}
      disabled={disabled}
      onClick={() => props.onChange(!checked)}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 16,
        width: '100%',
        padding: '10px 0',
        border: 'none',
        borderTop: `1px solid ${palette.borderSoft}`,
        background: 'transparent',
        font: 'inherit',
        textAlign: 'left',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 13, lineHeight: '20px', color: palette.text }}>{props.label}</span>
        {props.description ? (
          <span style={{ display: 'block', fontSize: 12, lineHeight: '18px', color: palette.tertiary }}>
            {props.description}
          </span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        style={{
          flex: '0 0 auto',
          width: 36,
          height: 20,
          marginTop: 2,
          borderRadius: 999,
          background: checked ? palette.primaryFill : palette.border,
          position: 'relative',
          transition: 'background 120ms ease',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 2,
            left: checked ? 18 : 2,
            width: 16,
            height: 16,
            borderRadius: '50%',
            background: '#fff',
            boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
            transition: 'left 120ms ease',
          }}
        />
      </span>
    </button>
  )
}

export function Notice(props: { notice: NoticeState; onDismiss?: () => void }): React.ReactElement {
  const color = props.notice.tone === 'error'
    ? palette.danger
    : props.notice.tone === 'success' ? palette.success : palette.secondary
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 12,
        padding: '8px 12px',
        borderRadius: radius.sm,
        border: `1px solid ${props.notice.tone === 'error' ? palette.danger : palette.borderSoft}`,
        background: palette.layer2,
        color,
        fontSize: 12,
        lineHeight: '18px',
        whiteSpace: 'pre-wrap',
      }}
    >
      <span style={{ minWidth: 0 }}>{props.notice.text}</span>
      {props.onDismiss ? (
        <button
          type="button"
          aria-label="dismiss"
          onClick={props.onDismiss}
          style={{ border: 'none', background: 'transparent', color, cursor: 'pointer', font: 'inherit', padding: 0 }}
        >
          ×
        </button>
      ) : null}
    </div>
  )
}

export function Field(props: { label: string; hint?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: palette.secondary }}>
      <span>{props.label}</span>
      {props.children}
      {props.hint ? <span style={{ color: palette.tertiary, lineHeight: '17px' }}>{props.hint}</span> : null}
    </div>
  )
}

export const inputStyle: React.CSSProperties = {
  height: 32,
  padding: '0 10px',
  borderRadius: radius.sm,
  border: `1px solid ${palette.border}`,
  background: palette.base,
  color: palette.text,
  font: 'inherit',
  fontSize: 13,
  outline: 'none',
}

export function MetaGrid(props: { rows: Array<[string, React.ReactNode]> }): React.ReactElement {
  return (
    <dl
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
        gap: '10px 20px',
        margin: 0,
      }}
    >
      {props.rows.map(([label, value]) => (
        <div key={label} style={{ minWidth: 0 }}>
          <dt style={{ fontSize: 11, lineHeight: '16px', color: palette.tertiary }}>{label}</dt>
          <dd
            style={{
              margin: '1px 0 0',
              fontSize: 13,
              lineHeight: '20px',
              color: palette.text,
              overflowWrap: 'anywhere',
            }}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function Pill(props: { children: React.ReactNode; tone?: 'ok' | 'warn' | 'muted' }): React.ReactElement {
  const tone = props.tone ?? 'muted'
  const color = tone === 'ok' ? palette.success : tone === 'warn' ? palette.warn : palette.secondary
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '1px 8px',
        borderRadius: 999,
        border: `1px solid ${tone === 'muted' ? palette.border : color}`,
        color,
        fontSize: 11,
        lineHeight: '18px',
        fontWeight: 500,
      }}
    >
      {props.children}
    </span>
  )
}

export function Progress(props: { value: number; max: number }): React.ReactElement {
  const ratio = props.max > 0 ? Math.max(0, Math.min(1, props.value / props.max)) : 0
  return (
    <div style={{ height: 6, borderRadius: 999, background: palette.borderSoft, overflow: 'hidden' }}>
      <div
        style={{
          width: `${Math.round(ratio * 100)}%`,
          height: '100%',
          borderRadius: 999,
          background: ratio >= 1 ? palette.danger : palette.primary,
          transition: 'width 160ms ease',
        }}
      />
    </div>
  )
}

export function Hint(props: { children: React.ReactNode }): React.ReactElement {
  return <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: palette.tertiary }}>{props.children}</p>
}

export function Row(props: { children: React.ReactNode; align?: 'center' | 'start'; gap?: number }): React.ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: props.align ?? 'center',
        gap: props.gap ?? 8,
      }}
    >
      {props.children}
    </div>
  )
}

export function EmptyLine(props: { children: React.ReactNode }): React.ReactElement {
  return (
    <div
      style={{
        padding: '14px 16px',
        border: `1px dashed ${palette.border}`,
        borderRadius: radius.md,
        color: palette.tertiary,
        fontSize: 12,
        lineHeight: '18px',
      }}
    >
      {props.children}
    </div>
  )
}
