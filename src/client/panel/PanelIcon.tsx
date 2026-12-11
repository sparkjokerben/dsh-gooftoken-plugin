/** Sidebar glyph for the GoofToken panel; the sidebar owns the row label and tooltip. */
import * as React from 'react'

export function PanelIcon(props: { size?: number; active?: boolean }): React.ReactElement {
  const size = props.size ?? 16
  const width = size >= 18 ? size : 20
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width,
        height: size,
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        <path d="M12.78 7.44A5.85 7.75 0 1 0 13.9 12L8.05 12" />
        <path d="M15.5 4.25H21.9M18.7 4.25V19.75" />
      </svg>
    </span>
  )
}
