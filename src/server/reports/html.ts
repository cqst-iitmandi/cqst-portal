import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { ReportSheet } from './sheet'
import type { ReportDocument } from './types'

/**
 * Standalone printable document.
 *
 * Used by the claim record (and any caller that needs a file rather than a
 * route). The portal page renders `ReportSheet` directly; this wrapper only
 * adds a paper background and the A4 print rules.
 */
export function renderReportHtml(doc: ReportDocument, qrDataUrl?: string): string {
  const markup = renderToStaticMarkup(
    createElement(ReportSheet, { doc, ...(qrDataUrl ? { qrDataUrl } : {}) }),
  )

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(doc.formTitle)} — ${escapeHtml(doc.reference)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px 14px;
    background: #edeae1;
    font-family: Helvetica, Arial, sans-serif;
    color: #12233b;
  }
  .sheet-wrap {
    max-width: 860px;
    margin: 0 auto;
    background: #ffffff;
    border: 1px solid #d9d2c1;
  }
  @page { size: A4; margin: 12mm; }
  @media print {
    body { padding: 0; background: #ffffff; }
    .sheet-wrap { max-width: none; border: 0; }
    .sheet-wrap article { max-width: none !important; padding: 0 !important; }
  }
</style>
</head>
<body>
<div class="sheet-wrap">${markup}</div>
</body>
</html>`
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
