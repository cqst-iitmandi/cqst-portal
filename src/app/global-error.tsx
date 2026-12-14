'use client'

import { useEffect, type CSSProperties } from 'react'

import { digestOf, incidentReportPath, safeReportRef } from '@/lib/error-report'
import { appDisplayName } from '@/lib/branding'

/**
 * The last line of defence: rendered when the root layout itself fails.
 *
 * Next replaces the whole document here, so this file must supply `<html>` and
 * `<body>` and cannot rely on the app shell, the design tokens or Tailwind —
 * the stylesheet may be exactly what failed to load. Colours are therefore
 * inline. The page deliberately shows no error message, stack or path: only the
 * digest a person can quote, a reload, and the incident form (audit 08 §3, §36).
 *
 * `error` is narrowed rather than trusted: Next forwards whatever was thrown,
 * which is a raw value when a Client Component raised it.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown
  retry?: () => void
}) {
  const ref = safeReportRef(digestOf(error))

  useEffect(() => {
    // The digest is the only value that is safe to print, and in production it
    // is the only thing that ties the screen to the server log.
    console.error('fatal: the portal shell could not render', ref ?? 'no reference')
  }, [ref])

  const body: CSSProperties = {
    margin: 0,
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '48px 24px',
    background: '#fbfaf7',
    color: '#1c1a17',
    fontFamily:
      "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
    lineHeight: 1.55,
  }

  const panel: CSSProperties = { width: '100%', maxWidth: '32rem' }

  const eyebrow: CSSProperties = {
    margin: 0,
    fontSize: '11px',
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: '#8a5a00',
  }

  const heading: CSSProperties = {
    margin: '16px 0 0',
    fontSize: '28px',
    lineHeight: 1.2,
    fontWeight: 600,
  }

  const paragraph: CSSProperties = {
    margin: '12px 0 0',
    fontSize: '14px',
    color: '#57534e',
  }

  const reference: CSSProperties = {
    margin: '16px 0 0',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: '12px',
    color: '#78716c',
  }

  const actions: CSSProperties = {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '10px',
    marginTop: '28px',
  }

  const primary: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '9px 16px',
    borderRadius: '3px',
    border: '1px solid #1c1a17',
    background: '#1c1a17',
    color: '#fbfaf7',
    fontSize: '13px',
    fontWeight: 500,
    textDecoration: 'none',
    cursor: 'pointer',
  }

  const secondary: CSSProperties = {
    ...primary,
    background: 'transparent',
    color: '#1c1a17',
    borderColor: '#d6d3d1',
  }

  const footer: CSSProperties = {
    margin: '40px 0 0',
    paddingTop: '16px',
    borderTop: '1px solid #e7e5e4',
    fontSize: '11px',
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: '#a8a29e',
  }

  return (
    <html lang="en">
      <body style={body}>
        <main style={panel} role="alert">
          <p style={eyebrow}>Something went wrong</p>
          <h1 style={heading}>The portal could not start.</h1>
          <p style={paragraph}>
            Nothing on this screen was saved. Reload the portal; if it happens again,
            report it so the office can trace it.
          </p>

          {ref ? <p style={reference}>Reference: {ref}</p> : null}

          <div style={actions}>
            {/* Plain anchors: the client router is part of what just failed.
                `retry()` re-fetches the tree; without it a full document load
                is the same recovery. */}
            <button
              type="button"
              onClick={() => {
                if (retry) retry()
                else window.location.reload()
              }}
              style={primary}
            >
              Try again
            </button>
            <a href={incidentReportPath(ref)} style={secondary}>
              Report this
            </a>
            <a href="/dashboard" style={secondary}>
              Reload the portal
            </a>
          </div>

          <p style={footer}>{appDisplayName()} · IIT Mandi</p>
        </main>
      </body>
    </html>
  )
}
