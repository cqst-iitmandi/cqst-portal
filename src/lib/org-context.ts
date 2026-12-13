/**
 * Active-organisation plumbing shared by the proxy, the server client, the
 * browser client and `src/lib/org.ts`.
 *
 * Deliberately framework-free and `server-only`-free: the proxy and the browser
 * bundle both import it, so nothing here may touch `cookies()`, `headers()` or
 * the Supabase clients.
 *
 * The value stored in the cookie is an **org id**, not a code, and it is never
 * a grant: the proxy re-validates it against `org_memberships` before stamping
 * `x-org-id`, and Postgres independently re-validates the header inside
 * `app.active_org_id()`. See `supabase/migrations/0061_active_org_context.sql`.
 */

/** Cookie carrying the chosen org *id*. Readable by JS so the browser client can echo it. */
export const ORG_COOKIE = 'co_org'

/** Request header the proxy stamps with the validated org id; read by Postgres. */
export const ORG_HEADER = 'x-org-id'

/** Mirrors `org_units_code_shape`. Applied to a *requested code*, never to a stored id. */
export const ORG_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/

/** A Postgres `uuid` in canonical form. */
const ORG_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The parts of an org row the resolver needs. */
export interface ActiveOrgChoice {
  id: string
  code: string
  isPrimary: boolean
}

/** A well-formed org id from an untrusted cookie/header value, or `null`. */
export function parseOrgId(value: string | null | undefined): string | null {
  const raw = value?.trim()
  if (!raw || !ORG_ID_PATTERN.test(raw)) return null
  return raw.toLowerCase()
}

/**
 * The org the person is looking at, given their live memberships and the
 * requested id.
 *
 *   1. the requested org, but only when it is one of their live memberships;
 *   2. their primary membership;
 *   3. their first membership (the caller sorts primary-first).
 *
 * A requested value that names no membership is ignored rather than rejected:
 * a stale cookie after a membership ends falls back exactly where Postgres
 * falls back (`app.active_org_id()`), so the chrome and the write target never
 * disagree.
 */
export function pickActiveOrg<T extends ActiveOrgChoice>(
  orgs: readonly T[],
  requested: string | null | undefined,
): T | null {
  if (orgs.length === 0) return null

  const wanted = parseOrgId(requested)
  if (wanted) {
    const match = orgs.find((org) => org.id.toLowerCase() === wanted)
    if (match) return match
  }

  return orgs.find((org) => org.isPrimary) ?? orgs[0] ?? null
}

/**
 * Read the active org id out of a `document.cookie` string.
 *
 * The browser client echoes the id on every PostgREST call. Wrong or stale
 * values are safe: the database re-checks membership and falls back to the
 * primary membership when the value does not validate.
 */
export function orgIdFromCookieString(
  cookieHeader: string | null | undefined,
): string | null {
  if (!cookieHeader) return null

  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1) continue
    const name = part.slice(0, separator).trim()
    if (name !== ORG_COOKIE) continue
    try {
      return parseOrgId(decodeURIComponent(part.slice(separator + 1).trim()))
    } catch {
      return null
    }
  }

  return null
}
