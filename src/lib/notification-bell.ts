/**
 * The topbar bell's wire contract and poll cadence.
 *
 * The badge used to be refreshed by calling a Server Action every minute from
 * every open tab: a POST, never cached, never coalesced, and still firing while
 * the tab was hidden (audit 08 §15). The authoritative number now comes from
 * `GET /api/notifications/count`, which answers `304 Not Modified` against an
 * `ETag` when nothing changed, so an idle tab costs one conditional request.
 *
 * Everything here is pure — no database, no React, no clock — so the route
 * handler and the client component share one definition and a unit test can
 * assert the schedule without a browser.
 */

/** Where the bell reads the count. Same-origin, authenticated by cookie. */
export const UNREAD_COUNT_PATH = '/api/notifications/count'

/** One minute while something is waiting: the count is worth being fresh. */
export const UNREAD_POLL_ACTIVE_MS = 60_000

/**
 * Five minutes at zero. An empty badge does not need a per-minute round trip,
 * and an idle tab should not generate traffic at all — the poll is also skipped
 * entirely while the document is hidden.
 */
export const UNREAD_POLL_IDLE_MS = 300_000

/** Delay before the next poll for a known (or still unknown) count. */
export function nextUnreadPollDelayMs(count: number | null): number {
  if (count !== null && Number.isFinite(count) && count <= 0) return UNREAD_POLL_IDLE_MS
  return UNREAD_POLL_ACTIVE_MS
}

/** A short FNV-1a fingerprint. Cheap, stable, and not a security boundary. */
function fingerprint(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * The `ETag` for one person's unread count.
 *
 * The tag carries a fingerprint of the user id as well as the count, so a
 * shared cache or a proxy that ignores `Vary` can never validate one person's
 * tag against another person's body. The count is part of the tag, so a new
 * notification always produces a new representation.
 */
export function unreadCountEtag(userId: string, count: number): string {
  const safe = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0
  return `W/"n${fingerprint(userId)}-${safe}"`
}

/**
 * True when an `If-None-Match` header names the tag we would issue.
 *
 * Handles the normal list form (`"a", W/"b"`), the `*` wildcard and weak-tag
 * comparison (RFC 9110 §13.1.2 compares the opaque tag, not the weakness
 * prefix).
 */
export function requestMatchesEtag(
  headerValue: string | null | undefined,
  etag: string,
): boolean {
  if (!headerValue) return false
  const normalise = (value: string) => value.trim().replace(/^W\//i, '')
  const target = normalise(etag)

  return headerValue
    .split(',')
    .map((part) => part.trim())
    .some((part) => part === '*' || normalise(part) === target)
}

/**
 * The count from an API body, or `null` when the payload is not the shape this
 * client expects. A bell must never show `NaN`, a negative number or a count
 * borrowed from an error envelope.
 */
export function readUnreadCountPayload(value: unknown): number | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const record = value as { ok?: unknown; count?: unknown }
  if (record.ok !== true) return null
  if (typeof record.count !== 'number' || !Number.isFinite(record.count)) return null
  if (record.count < 0) return null

  return Math.trunc(record.count)
}
