import type { CSSProperties, ReactNode } from 'react'

/**
 * Shared email chrome.
 *
 * Plain JSX and inline styles only: email clients strip <style>, ignore CSS
 * variables and have no idea what Tailwind is. Layout is a table because that
 * is the one place where tables are the correct technology. Hex values are
 * literal on purpose — the design tokens in globals.css do not reach an inbox.
 */

export const emailPalette = {
  navy: '#0B2545',
  navyDeep: '#071A32',
  gold: '#C9A96E',
  goldText: '#A9873F',
  paper: '#FBFAF7',
  surface: '#FFFFFF',
  line: '#E4E1D9',
  ink: '#0B2545',
  inkMuted: '#2C4F7C',
  inkSoft: '#7E97B8',
  success: '#2F6B4F',
  warning: '#9A6B1F',
  danger: '#8C2F2F',
} as const

export const emailFonts = {
  sans: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
} as const

export interface EmailBalance {
  entitled: number
  used: number
  pending: number
  available: number
}

export const emailStyles = {
  paragraph: {
    margin: '0 0 14px',
    fontFamily: emailFonts.sans,
    fontSize: '14px',
    lineHeight: '1.65',
    color: emailPalette.ink,
  },
  small: {
    margin: '0 0 8px',
    fontFamily: emailFonts.sans,
    fontSize: '12px',
    lineHeight: '1.6',
    color: emailPalette.inkMuted,
  },
  link: {
    color: emailPalette.inkMuted,
    textDecoration: 'underline',
  },
  strong: {
    fontWeight: 600,
    color: emailPalette.navy,
  },
} satisfies Record<string, CSSProperties>

export interface EmailShellProps {
  /** Inbox preview line, hidden in the rendered page. */
  previewText: string
  eyebrow?: string
  heading: string
  reference?: string
  children: ReactNode
  portalUrl?: string
}

export function EmailShell({
  previewText,
  eyebrow,
  heading,
  reference,
  children,
  portalUrl,
}: EmailShellProps) {
  return (
    <html lang="en">
      {/* eslint-disable-next-line @next/next/no-head-element -- an email document needs a real <head>, not next/head */}
      <head>
        <meta httpEquiv="Content-Type" content="text/html; charset=utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{heading}</title>
      </head>
      <body
        style={{
          margin: 0,
          padding: 0,
          backgroundColor: emailPalette.paper,
          WebkitTextSizeAdjust: '100%',
        }}
      >
        <div
          style={{
            display: 'none',
            maxHeight: 0,
            overflow: 'hidden',
            opacity: 0,
            color: 'transparent',
            fontSize: '1px',
            lineHeight: '1px',
          }}
        >
          {previewText}
        </div>

        <table
          role="presentation"
          width="100%"
          cellPadding={0}
          cellSpacing={0}
          style={{
            width: '100%',
            backgroundColor: emailPalette.paper,
            borderCollapse: 'collapse',
          }}
        >
          <tbody>
            <tr>
              <td align="center" style={{ padding: '32px 16px' }}>
                <table
                  role="presentation"
                  width={560}
                  cellPadding={0}
                  cellSpacing={0}
                  style={{
                    width: '100%',
                    maxWidth: '560px',
                    backgroundColor: emailPalette.surface,
                    border: `1px solid ${emailPalette.line}`,
                    borderCollapse: 'collapse',
                  }}
                >
                  <tbody>
                    <tr>
                      <td
                        style={{
                          backgroundColor: emailPalette.navy,
                          padding: '22px 28px',
                        }}
                      >
                        <div
                          style={{
                            fontFamily: emailFonts.sans,
                            fontSize: '19px',
                            fontWeight: 700,
                            letterSpacing: '0.18em',
                            lineHeight: '24px',
                            color: emailPalette.surface,
                          }}
                        >
                          C<span style={{ color: emailPalette.gold }}>Q</span>ST
                        </div>
                        <div
                          style={{
                            marginTop: '6px',
                            fontFamily: emailFonts.sans,
                            fontSize: '11px',
                            lineHeight: '1.5',
                            letterSpacing: '0.02em',
                            color: '#B6C6DA',
                          }}
                        >
                          Centre for Quantum Science and Technologies, IIT Mandi
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          height: '3px',
                          backgroundColor: emailPalette.gold,
                          fontSize: '1px',
                          lineHeight: '3px',
                        }}
                      >
                        &nbsp;
                      </td>
                    </tr>
                    <tr>
                      <td style={{ padding: '28px 28px 0' }}>
                        {eyebrow ? (
                          <div
                            style={{
                              fontFamily: emailFonts.mono,
                              fontSize: '10px',
                              fontWeight: 500,
                              letterSpacing: '0.16em',
                              textTransform: 'uppercase',
                              color: emailPalette.goldText,
                            }}
                          >
                            {eyebrow}
                          </div>
                        ) : null}
                        <h1
                          style={{
                            margin: '10px 0 0',
                            fontFamily: emailFonts.sans,
                            fontSize: '22px',
                            fontWeight: 600,
                            lineHeight: '1.3',
                            letterSpacing: '-0.01em',
                            color: emailPalette.navy,
                          }}
                        >
                          {heading}
                        </h1>
                        {reference ? <ReferencePlate reference={reference} /> : null}
                      </td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          padding: '18px 28px 26px',
                          fontFamily: emailFonts.sans,
                          fontSize: '14px',
                          lineHeight: '1.65',
                          color: emailPalette.ink,
                        }}
                      >
                        {children}
                      </td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          padding: '18px 28px 22px',
                          backgroundColor: emailPalette.paper,
                          borderTop: `1px solid ${emailPalette.line}`,
                        }}
                      >
                        <p
                          style={{
                            margin: '0 0 6px',
                            fontFamily: emailFonts.sans,
                            fontSize: '11px',
                            lineHeight: '1.6',
                            color: emailPalette.inkMuted,
                          }}
                        >
                          This is an automated message from the CQST Portal. Do not reply
                          with medical details.
                        </p>
                        {portalUrl ? (
                          <p
                            style={{
                              margin: '0 0 6px',
                              fontFamily: emailFonts.sans,
                              fontSize: '11px',
                              lineHeight: '1.6',
                              color: emailPalette.inkMuted,
                            }}
                          >
                            Portal:{' '}
                            <a href={portalUrl} style={emailStyles.link}>
                              {portalUrl}
                            </a>
                          </p>
                        ) : null}
                        {reference ? (
                          <p
                            style={{
                              margin: 0,
                              fontFamily: emailFonts.mono,
                              fontSize: '10px',
                              letterSpacing: '0.08em',
                              color: emailPalette.inkSoft,
                            }}
                          >
                            {reference}
                          </p>
                        ) : null}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  )
}

export function ReferencePlate({ reference }: { reference: string }) {
  const segments = reference.split('/')
  return (
    <div
      style={{
        marginTop: '16px',
        padding: '9px 12px',
        backgroundColor: emailPalette.paper,
        border: `1px solid ${emailPalette.line}`,
        fontFamily: emailFonts.mono,
        fontSize: '13px',
        letterSpacing: '0.1em',
        color: emailPalette.navy,
      }}
    >
      {segments.map((segment, index) => (
        <span key={`${segment}-${index}`}>
          {index > 0 ? <span style={{ color: emailPalette.gold }}>/</span> : null}
          {segment}
        </span>
      ))}
    </div>
  )
}

export interface DataRow {
  label: string
  value: string
  mono?: boolean
  emphasis?: boolean
}

export function DataTable({ rows }: { rows: DataRow[] }) {
  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        margin: '18px 0 8px',
        borderTop: `1px solid ${emailPalette.line}`,
      }}
    >
      <tbody>
        {rows.map((row, index) => (
          <tr key={`${row.label}-${index}`}>
            <td
              style={{
                width: '42%',
                padding: '9px 0',
                borderBottom: `1px solid ${emailPalette.line}`,
                verticalAlign: 'top',
                fontFamily: emailFonts.sans,
                fontSize: '12px',
                lineHeight: '1.5',
                color: emailPalette.inkMuted,
              }}
            >
              {row.label}:
            </td>
            <td
              style={{
                padding: '9px 0',
                borderBottom: `1px solid ${emailPalette.line}`,
                verticalAlign: 'top',
                fontFamily: row.mono ? emailFonts.mono : emailFonts.sans,
                fontSize: row.mono ? '12px' : '13px',
                lineHeight: '1.5',
                color: emailPalette.ink,
                fontWeight: row.emphasis ? 600 : 400,
              }}
            >
              {row.value}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function BalanceStrip({ balance }: { balance: EmailBalance }) {
  const items = [
    { label: 'Entitled', value: balance.entitled },
    { label: 'Used', value: balance.used },
    { label: 'Pending', value: balance.pending },
    { label: 'Available', value: balance.available },
  ]
  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        margin: '14px 0 4px',
        border: `1px solid ${emailPalette.line}`,
      }}
    >
      <tbody>
        <tr>
          {items.map((item, index) => (
            <td
              key={item.label}
              style={{
                width: '25%',
                padding: '10px 12px',
                borderLeft: index === 0 ? undefined : `1px solid ${emailPalette.line}`,
                verticalAlign: 'top',
              }}
            >
              <div
                style={{
                  fontFamily: emailFonts.mono,
                  fontSize: '9px',
                  letterSpacing: '0.12em',
                  textTransform: 'uppercase',
                  color: emailPalette.inkMuted,
                }}
              >
                {item.label}
              </div>
              <div
                style={{
                  marginTop: '4px',
                  fontFamily: emailFonts.mono,
                  fontSize: '18px',
                  lineHeight: '1.2',
                  color: emailPalette.navy,
                }}
              >
                {item.value}
              </div>
            </td>
          ))}
        </tr>
      </tbody>
    </table>
  )
}

export function NoteBox({ label, text }: { label: string; text: string }) {
  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        margin: '16px 0 4px',
        backgroundColor: emailPalette.paper,
        borderLeft: `2px solid ${emailPalette.gold}`,
      }}
    >
      <tbody>
        <tr>
          <td style={{ padding: '12px 14px' }}>
            <div
              style={{
                fontFamily: emailFonts.mono,
                fontSize: '9px',
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: emailPalette.goldText,
              }}
            >
              {label}
            </div>
            <div
              style={{
                marginTop: '6px',
                fontFamily: emailFonts.sans,
                fontSize: '13px',
                lineHeight: '1.6',
                color: emailPalette.ink,
                whiteSpace: 'pre-wrap',
              }}
            >
              {text}
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  )
}

export function ActionButton({ href, label }: { href: string; label: string }) {
  return (
    <table
      role="presentation"
      cellPadding={0}
      cellSpacing={0}
      style={{ margin: '22px 0 12px' }}
    >
      <tbody>
        <tr>
          <td
            style={{
              backgroundColor: emailPalette.gold,
              borderRadius: '2px',
              border: `1px solid ${emailPalette.gold}`,
            }}
          >
            <a
              href={href}
              style={{
                display: 'inline-block',
                padding: '12px 22px',
                fontFamily: emailFonts.sans,
                fontSize: '14px',
                fontWeight: 600,
                lineHeight: '1.2',
                color: emailPalette.navy,
                textDecoration: 'none',
                borderRadius: '2px',
              }}
            >
              {label}
            </a>
          </td>
        </tr>
      </tbody>
    </table>
  )
}

export function StatusLine({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone: 'success' | 'warning' | 'danger' | 'ink'
}) {
  const colour =
    tone === 'success'
      ? emailPalette.success
      : tone === 'warning'
        ? emailPalette.warning
        : tone === 'danger'
          ? emailPalette.danger
          : emailPalette.navy
  return (
    <p
      style={{
        margin: '0 0 12px',
        fontFamily: emailFonts.mono,
        fontSize: '11px',
        letterSpacing: '0.12em',
        textTransform: 'uppercase',
        color: colour,
      }}
    >
      {label}: <span style={{ letterSpacing: '0.02em' }}>{value}</span>
    </p>
  )
}
