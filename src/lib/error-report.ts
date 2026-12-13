/**
 * How a failed page reports itself to a human.
 *
 * A crash page must not become a data-leak channel or an amplifier: rendering
 * the error message, the stack or the failing URL can expose internal paths,
 * ids or record content to whoever is looking at the screen (audit 08 §36).
 * The only value a person can usefully quote is Next's `digest`, and the only
 * safe place to send them is a fixed, authenticated, same-origin form.
 *
 * Pure and framework-free so the global error page — which renders outside the
 * app shell and outside the normal CSS — can use it without imports that might
 * themselves be broken.
 */

/** The incident form. A constant path: never built from request input. */
export const INCIDENT_FORM_PATH = '/bugs'

/**
 * Next's digest is a short opaque token. Anything else (a message, a URL, a
 * stack frame) is refused, so a hostile or unexpected value cannot smuggle a
 * path or a query string into the report link.
 */
const DIGEST_PATTERN = /^[A-Za-z0-9_-]{6,64}$/

/** The digest when it is safe to echo and prefill, otherwise `null`. */
export function safeReportRef(digest: string | null | undefined): string | null {
  if (typeof digest !== 'string') return null
  const trimmed = digest.trim()
  return DIGEST_PATTERN.test(trimmed) ? trimmed : null
}

/**
 * The digest of an error boundary's `error` prop.
 *
 * Next 16 hands the boundary whatever was thrown: an `Error` from a Server
 * Component, but a raw value (a string, `null`) when a Client Component threw
 * it. Reading `.digest` without narrowing would crash the last-resort page, so
 * the value is inspected defensively.
 */
export function digestOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  const digest = (error as { digest?: unknown }).digest
  return typeof digest === 'string' && DIGEST_PATTERN.test(digest.trim())
    ? digest.trim()
    : null
}

/**
 * The report link: a fixed same-origin path, with the reference only when it is
 * already known to be a short opaque token.
 *
 * The incident form is free to ignore `ref`; it exists so the reference can ride
 * along to the office once the form reads it, and today the page also prints the
 * same reference for the person to paste.
 */
export function incidentReportPath(digest: string | null | undefined): string {
  const ref = safeReportRef(digest)
  return ref ? `${INCIDENT_FORM_PATH}?ref=${encodeURIComponent(ref)}` : INCIDENT_FORM_PATH
}
