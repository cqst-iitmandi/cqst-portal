import type { CSSProperties, ReactNode } from 'react'

import {
  PORTAL_URL,
  emailFonts,
  emailInstitute,
  emailOrgBrand,
  emailPalette,
} from './theme'

/**
 * Shared email chrome — one coherent system for every message the portal sends.
 *
 * Plain JSX and inline styles only: email clients strip <style>, ignore CSS
 * variables and have no idea what Tailwind is. Layout is table-based because a
 * table is the one place it is still the correct technology. Hex values are
 * literal on purpose (see `theme.ts`).
 *
 * The design has four fixed parts:
 *   1. a navy header carrying a text wordmark (no image dependency),
 *   2. a gold hairline,
 *   3. a paper body with a monospaced reference plate and data table,
 *   4. a quiet footer with the portal address.
 *
 * IIT Mandi is always the common mark; `orgCode` picks the operational mark and
 * falls back to a neutral "Portal" wordmark when the sender knows no org. The
 * text wordmark is deliberate — a blocked image never leaves a message
 * unbranded.
 */

export { PORTAL_URL, emailFonts, emailPalette } from './theme'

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
    lineHeight: '1.68',
    color: emailPalette.ink,
  },
  small: {
    margin: '0 0 8px',
    fontFamily: emailFonts.sans,
    fontSize: '12px',
    lineHeight: '1.65',
    color: emailPalette.inkMuted,
  },
  link: {
    color: emailPalette.ink,
    textDecoration: 'none',
    borderBottom: `1px solid ${emailPalette.gold}`,
  },
  strong: {
    fontWeight: 600,
    color: emailPalette.navy,
  },
  heading: {
    margin: '10px 0 0',
    fontFamily: emailFonts.display,
    fontSize: '25px',
    fontWeight: 600,
    lineHeight: '1.28',
    letterSpacing: '-0.01em',
    color: emailPalette.navy,
  },
} satisfies Record<string, CSSProperties>

export interface EmailShellProps {
  /** Inbox preview line, hidden in the rendered page. */
  previewText: string
  eyebrow?: string
  heading: string
  reference?: string
  /** Active org code; the neutral "Portal" mark when the sender knows none. */
  orgCode?: string | null
  children: ReactNode
  /** Defaults to the campus address; callers may pass a deep link instead. */
  portalUrl?: string
}

export function EmailShell({
  previewText,
  eyebrow,
  heading,
  reference,
  orgCode,
  children,
  portalUrl = PORTAL_URL,
}: EmailShellProps) {
  const org = emailOrgBrand(orgCode)
  // "<short> Portal", or just the label when no org is known (the neutral
  // fallback must not read "Portal Portal").
  const portalLabel = org.code ? `${org.shortName} Portal` : org.shortName
  return (
    <html lang="en">
      {/* eslint-disable-next-line @next/next/no-head-element -- an email document needs a real <head>, not next/head */}
      <head>
        <meta httpEquiv="Content-Type" content="text/html; charset=utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light only" />
        <meta name="supported-color-schemes" content="light only" />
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
              <td align="center" style={{ padding: '30px 14px' }}>
                <table
                  role="presentation"
                  width={600}
                  cellPadding={0}
                  cellSpacing={0}
                  style={{
                    width: '100%',
                    maxWidth: '600px',
                    backgroundColor: emailPalette.surface,
                    border: `1px solid ${emailPalette.line}`,
                    borderCollapse: 'collapse',
                  }}
                >
                  <tbody>
                    <tr>
                      <td style={{ backgroundColor: emailPalette.navy, padding: 0 }}>
                        <table
                          role="presentation"
                          width="100%"
                          cellPadding={0}
                          cellSpacing={0}
                          style={{ width: '100%', borderCollapse: 'collapse' }}
                        >
                          <tbody>
                            <tr>
                              <td
                                width="60%"
                                style={{
                                  padding: '24px 26px 22px',
                                  verticalAlign: 'top',
                                }}
                              >
                                <Wordmark
                                  shortName={org.shortName}
                                  accent={org.wordmarkAccent}
                                />
                                <div
                                  style={{
                                    marginTop: '9px',
                                    fontFamily: emailFonts.sans,
                                    fontSize: '10px',
                                    lineHeight: '1.5',
                                    letterSpacing: '0.08em',
                                    textTransform: 'uppercase',
                                    color: '#C3D0E0',
                                  }}
                                >
                                  {org.name}
                                </div>
                              </td>
                              <td
                                width="40%"
                                align="right"
                                style={{
                                  padding: '24px 26px 22px',
                                  verticalAlign: 'top',
                                }}
                              >
                                <div
                                  style={{
                                    fontFamily: emailFonts.mono,
                                    fontSize: '9px',
                                    lineHeight: '1.5',
                                    letterSpacing: '0.18em',
                                    textTransform: 'uppercase',
                                    color: emailPalette.gold,
                                  }}
                                >
                                  {emailInstitute.shortName}
                                </div>
                                <div
                                  style={{
                                    marginTop: '5px',
                                    fontFamily: emailFonts.sans,
                                    fontSize: '10px',
                                    lineHeight: '1.5',
                                    color: '#9FB3CB',
                                  }}
                                >
                                  {emailInstitute.address}
                                </div>
                              </td>
                            </tr>
                          </tbody>
                        </table>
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
                      <td style={{ padding: '30px 34px 0' }}>
                        {eyebrow ? (
                          <div
                            style={{
                              fontFamily: emailFonts.mono,
                              fontSize: '10px',
                              fontWeight: 700,
                              letterSpacing: '0.16em',
                              textTransform: 'uppercase',
                              color: emailPalette.goldText,
                            }}
                          >
                            {eyebrow}
                          </div>
                        ) : null}
                        <h1 style={emailStyles.heading}>{heading}</h1>
                        {reference ? (
                          <ReferencePlate reference={reference} />
                        ) : (
                          <div
                            style={{
                              marginTop: '16px',
                              height: '3px',
                              width: '46px',
                              backgroundColor: emailPalette.gold,
                              fontSize: '1px',
                              lineHeight: '3px',
                            }}
                          >
                            &nbsp;
                          </div>
                        )}
                      </td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          padding: '20px 34px 28px',
                          fontFamily: emailFonts.sans,
                          fontSize: '14px',
                          lineHeight: '1.68',
                          color: emailPalette.ink,
                        }}
                      >
                        {children}
                      </td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          padding: '20px 34px 22px',
                          backgroundColor: emailPalette.cream,
                          borderTop: `1px solid ${emailPalette.line}`,
                        }}
                      >
                        <table
                          role="presentation"
                          width="100%"
                          cellPadding={0}
                          cellSpacing={0}
                          style={{ width: '100%', borderCollapse: 'collapse' }}
                        >
                          <tbody>
                            <tr>
                              <td style={{ verticalAlign: 'top', paddingRight: '18px' }}>
                                <div
                                  style={{
                                    fontFamily: emailFonts.display,
                                    fontSize: '13px',
                                    fontWeight: 700,
                                    letterSpacing: '0.22em',
                                    color: emailPalette.navy,
                                  }}
                                >
                                  {org.shortName}
                                </div>
                                <div
                                  style={{
                                    marginTop: '5px',
                                    fontFamily: emailFonts.sans,
                                    fontSize: '11px',
                                    lineHeight: '1.6',
                                    color: emailPalette.inkMuted,
                                  }}
                                >
                                  {org.name}
                                  <br />
                                  {emailInstitute.name}
                                </div>
                              </td>
                              <td align="right" style={{ verticalAlign: 'top' }}>
                                <div
                                  style={{
                                    fontFamily: emailFonts.mono,
                                    fontSize: '9px',
                                    letterSpacing: '0.14em',
                                    textTransform: 'uppercase',
                                    color: emailPalette.inkSoft,
                                  }}
                                >
                                  Portal
                                </div>
                                <a
                                  href={portalUrl}
                                  style={{
                                    fontFamily: emailFonts.mono,
                                    fontSize: '11px',
                                    lineHeight: '1.6',
                                    color: emailPalette.inkMuted,
                                    textDecoration: 'none',
                                  }}
                                >
                                  {cleanUrl(portalUrl)}
                                </a>
                              </td>
                            </tr>
                          </tbody>
                        </table>

                        <p
                          style={{
                            margin: '14px 0 0',
                            paddingTop: '12px',
                            borderTop: `1px solid ${emailPalette.line}`,
                            fontFamily: emailFonts.sans,
                            fontSize: '10px',
                            lineHeight: '1.6',
                            color: emailPalette.inkSoft,
                          }}
                        >
                          This is an automated message from the {portalLabel}. Do
                          not reply with medical details.
                        </p>
                        {reference ? (
                          <p
                            style={{
                              margin: '6px 0 0',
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

function Wordmark({ shortName, accent }: { shortName: string; accent?: number }) {
  return (
    <div
      style={{
        fontFamily: emailFonts.display,
        fontSize: '23px',
        fontWeight: 700,
        lineHeight: '26px',
        letterSpacing: '0.26em',
        color: emailPalette.surface,
      }}
    >
      {Array.from(shortName).map((character, index) => (
        <span
          key={`${character}-${index}`}
          style={index === accent ? { color: emailPalette.gold } : undefined}
        >
          {character}
        </span>
      ))}
    </div>
  )
}

function cleanUrl(value: string): string {
  return value.replace(/\/+$/, '')
}

export function ReferencePlate({ reference }: { reference: string }) {
  const segments = reference.split('/')
  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={{
        width: '100%',
        marginTop: '16px',
        backgroundColor: emailPalette.cream,
        border: `1px solid ${emailPalette.line}`,
        borderLeft: `3px solid ${emailPalette.gold}`,
        borderCollapse: 'collapse',
      }}
    >
      <tbody>
        <tr>
          <td style={{ padding: '9px 13px' }}>
            <div
              style={{
                fontFamily: emailFonts.mono,
                fontSize: '8px',
                letterSpacing: '0.18em',
                textTransform: 'uppercase',
                color: emailPalette.inkSoft,
              }}
            >
              Reference
            </div>
            <div
              style={{
                marginTop: '3px',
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
          </td>
        </tr>
      </tbody>
    </table>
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
        margin: '20px 0 10px',
        borderTop: `2px solid ${emailPalette.navy}`,
      }}
    >
      <tbody>
        {rows.map((row, index) => (
          <tr key={`${row.label}-${index}`}>
            <td
              style={{
                width: '40%',
                padding: '10px 12px 10px 0',
                borderBottom: `1px solid ${emailPalette.line}`,
                verticalAlign: 'top',
                fontFamily: emailFonts.sans,
                fontSize: '11px',
                lineHeight: '1.55',
                letterSpacing: '0.02em',
                color: emailPalette.inkMuted,
              }}
            >
              {row.label}
            </td>
            <td
              style={{
                padding: '10px 0',
                borderBottom: `1px solid ${emailPalette.line}`,
                verticalAlign: 'top',
                fontFamily: row.mono ? emailFonts.mono : emailFonts.sans,
                fontSize: row.mono ? '12px' : '13px',
                lineHeight: '1.55',
                color: emailPalette.ink,
                fontWeight: row.emphasis ? 600 : 400,
                textAlign: 'right',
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
        margin: '12px 0 6px',
        border: `1px solid ${emailPalette.line}`,
      }}
    >
      <tbody>
        <tr>
          {items.map((item, index) => (
            <td
              key={item.label}
              width="25%"
              style={{
                padding: '11px 10px',
                borderLeft: index === 0 ? undefined : `1px solid ${emailPalette.line}`,
                verticalAlign: 'top',
                backgroundColor:
                  index === items.length - 1 ? emailPalette.cream : emailPalette.surface,
              }}
            >
              <div
                style={{
                  fontFamily: emailFonts.mono,
                  fontSize: '8px',
                  letterSpacing: '0.14em',
                  textTransform: 'uppercase',
                  color: emailPalette.inkSoft,
                }}
              >
                {item.label}
              </div>
              <div
                style={{
                  marginTop: '5px',
                  fontFamily: emailFonts.display,
                  fontSize: '19px',
                  lineHeight: '1.15',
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
        margin: '18px 0 6px',
        backgroundColor: emailPalette.cream,
        border: `1px solid ${emailPalette.line}`,
        borderLeft: `3px solid ${emailPalette.gold}`,
      }}
    >
      <tbody>
        <tr>
          <td style={{ padding: '12px 14px' }}>
            <div
              style={{
                fontFamily: emailFonts.mono,
                fontSize: '8px',
                letterSpacing: '0.16em',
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
                lineHeight: '1.65',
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
      style={{ margin: '22px 0 14px', borderCollapse: 'collapse' }}
    >
      <tbody>
        <tr>
          <td
            style={{
              backgroundColor: emailPalette.gold,
              border: `1px solid ${emailPalette.gold}`,
            }}
          >
            <a
              href={href}
              style={{
                display: 'inline-block',
                padding: '13px 26px',
                fontFamily: emailFonts.sans,
                fontSize: '12px',
                fontWeight: 700,
                lineHeight: '1.2',
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                color: emailPalette.navy,
                textDecoration: 'none',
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

export interface StatusLineProps {
  label: string
  value: string
  tone: 'success' | 'warning' | 'danger' | 'ink'
}

export function StatusLine({ label, value, tone }: StatusLineProps) {
  const colour =
    tone === 'success'
      ? emailPalette.success
      : tone === 'warning'
        ? emailPalette.warning
        : tone === 'danger'
          ? emailPalette.danger
          : emailPalette.navy
  const tint =
    tone === 'success'
      ? emailPalette.successTint
      : tone === 'warning'
        ? emailPalette.warningTint
        : tone === 'danger'
          ? emailPalette.dangerTint
          : emailPalette.infoTint

  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        margin: '0 0 16px',
        backgroundColor: tint,
        border: `1px solid ${emailPalette.line}`,
        borderLeft: `3px solid ${colour}`,
      }}
    >
      <tbody>
        <tr>
          <td style={{ padding: '11px 14px' }}>
            <span
              style={{
                fontFamily: emailFonts.mono,
                fontSize: '9px',
                fontWeight: 700,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                color: colour,
              }}
            >
              {label}
            </span>
            <span
              style={{
                marginLeft: '10px',
                fontFamily: emailFonts.sans,
                fontSize: '13px',
                fontWeight: 600,
                color: emailPalette.ink,
              }}
            >
              {value}
            </span>
          </td>
        </tr>
      </tbody>
    </table>
  )
}

/** A quiet rule between content groups, used sparingly. */
export function Divider() {
  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      style={{ width: '100%', borderCollapse: 'collapse', margin: '20px 0' }}
    >
      <tbody>
        <tr>
          <td
            style={{
              height: '1px',
              backgroundColor: emailPalette.line,
              fontSize: '1px',
              lineHeight: '1px',
            }}
          >
            &nbsp;
          </td>
        </tr>
      </tbody>
    </table>
  )
}
