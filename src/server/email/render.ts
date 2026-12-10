import 'server-only'
import { createRequire } from 'node:module'
import type { ReactElement } from 'react'

// Loaded at runtime: Turbopack rejects a static react-dom/server import inside
// an app route, but email rendering legitimately needs it on the server.
const nodeRequire = createRequire(import.meta.url)
const { renderToStaticMarkup } = nodeRequire('react-dom/server') as typeof import('react-dom/server')

/**
 * Minimal HTML→text conversion for the `multipart/alternative` part.
 *
 * Deliberately boring: a real HTML parser is not worth a dependency for
 * templates we author ourselves, and email clients prefer short text.
 */
export function htmlToText(html: string): string {
  if (!html) return ''

  const stripTags = (input: string) => input.replace(/<[^>]*>/g, '')

  const withLinks = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(
      /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_match: string, href: string, label: string) => {
        const clean = decodeEntities(stripTags(label)).replace(/\s+/g, ' ').trim()
        if (!clean) return href
        // Keep the destination visible: text mail has no clickable links in
        // plain-text clients, and the action URL is the whole point.
        if (href === clean) return clean
        if (href.startsWith('mailto:') && clean.includes('@')) return clean
        return `${clean} (${href})`
      },
    )

  const text = withLinks
    .replace(/<br\s*\/?>/gi, '\n')
    // Table rows become one line each; cells become spaces so a label/value
    // pair reads as "Dates: 12 – 16 Jan 2027" in a plain-text client.
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/(p|section|table|h[1-6]|blockquote|li)>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')

  return decodeEntities(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  copy: '©',
  reg: '®',
  times: '×',
}

function decodeEntities(input: string): string {
  return input.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g,
    (match, body: string) => {
      if (body.startsWith('#x') || body.startsWith('#X')) {
        const code = Number.parseInt(body.slice(2), 16)
        return isValidCodePoint(code) ? String.fromCodePoint(code) : match
      }
      if (body.startsWith('#')) {
        const code = Number.parseInt(body.slice(1), 10)
        return isValidCodePoint(code) ? String.fromCodePoint(code) : match
      }
      return NAMED_ENTITIES[body.toLowerCase()] ?? match
    },
  )
}

function isValidCodePoint(code: number): boolean {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff
}

/**
 * Render synchronously. Kept separate from {@link renderEmail} so the email
 * composer can stay a pure (non-async) function.
 */
export function renderEmailNow(element: ReactElement): { html: string; text: string } {
  const markup = renderToStaticMarkup(element)
  // Email clients are old; an explicit doctype avoids quirks mode in desktop
  // Outlook and Apple Mail.
  const html = markup.startsWith('<html') ? `<!DOCTYPE html>${markup}` : markup
  return { html, text: htmlToText(markup) }
}

/**
 * Render a React template to the two parts of a message.
 *
 * The deprecated email component package's renderer is not used: it was
 * retired and pulled in a large dependency tree. `renderToStaticMarkup`
 * produces the same markup for templates that use inline styles only (which
 * ours do, because that is what email supports).
 */
export async function renderEmail(
  element: ReactElement,
): Promise<{ html: string; text: string }> {
  return renderEmailNow(element)
}
