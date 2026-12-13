import type { NextRequest } from 'next/server'

import { isJoinGuideId, toFacultyOptions, toGuideOptions } from '@/app/join/guide-options'
import { createAdminClient } from '@/lib/supabase/server'
import { clientAddress, enforceRateLimit } from '@/server/security/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** A public picker; a handful of guide changes per application is plenty. */
const RATE_LIMIT = 30
const RATE_WINDOW_SECONDS = 60

function noStore(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

/** A null expiry is a permanent grant; anything in the past is no longer live. */
function isLiveGrant(expiresAt: string | null): boolean {
  if (expiresAt === null) return true
  const ms = Date.parse(expiresAt)
  return Number.isFinite(ms) && ms > Date.now()
}

/**
 * Minimal guide/faculty options for `/join`.
 *
 * The public page used to serialise every professor, group and project (with
 * `agency` and `pi_id`) into the RSC payload from the service-role client. This
 * route is the only read path now, it is rate limited per client, it fails
 * closed when onboarding is disabled, and it returns only the columns a picker
 * needs (audit 08 §2/§4).
 *
 * `?guide=<uuid>` returns that guide's groups and projects; without it, the
 * faculty list is returned so the applicant can choose a guide.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const allowed = await enforceRateLimit(
    'join-options',
    await clientAddress(),
    RATE_LIMIT,
    RATE_WINDOW_SECONDS,
  )
  if (!allowed) {
    return noStore({ ok: false, error: 'Too many requests. Try again shortly.' }, 429)
  }

  const guide = request.nextUrl.searchParams.get('guide')
  if (guide !== null && !isJoinGuideId(guide)) {
    return noStore({ ok: false, error: 'Unknown guide.' }, 400)
  }

  try {
    const admin = createAdminClient()

    const { data: flag } = await admin
      .from('feature_flags')
      .select('enabled')
      .eq('key', 'onboarding.enabled')
      .maybeSingle()

    if (flag?.enabled !== true) {
      return noStore({ ok: true, enabled: false, faculty: [], groups: [], projects: [] })
    }

    const { data: grants } = await admin
      .from('user_roles')
      .select('user_id, expires_at')
      .in('role_key', ['prof'])

    const profIds = [
      ...new Set(
        (grants ?? [])
          .filter((grant) => isLiveGrant(grant.expires_at))
          .map((grant) => grant.user_id),
      ),
    ]

    if (guide === null) {
      const { data } =
        profIds.length > 0
          ? await admin
              .from('profiles')
              .select('id, full_name')
              .in('id', profIds)
              .eq('status', 'active')
              .eq('affiliation', 'cqst')
              .order('full_name')
          : { data: [] }

      return noStore({ ok: true, enabled: true, faculty: toFacultyOptions(data) })
    }

    // A guide that is not a live CQST professor gets no rows, not an error, so
    // the endpoint cannot be used to probe the rest of the directory.
    if (!profIds.includes(guide)) {
      return noStore({ ok: true, enabled: true, groups: [], projects: [] })
    }

    const [{ data: groups }, { data: projects }] = await Promise.all([
      admin
        .from('prof_groups')
        .select('id, name, advisor_id')
        .eq('advisor_id', guide)
        .order('name'),
      admin
        .from('projects')
        .select('id, code, title, pi_id')
        .eq('pi_id', guide)
        .order('code'),
    ])

    return noStore({
      ok: true,
      enabled: true,
      ...toGuideOptions(groups, projects, guide),
    })
  } catch (error) {
    console.error(
      'join options unavailable:',
      error instanceof Error ? error.message : error,
    )
    return noStore({ ok: false, error: 'Options are unavailable right now.' }, 503)
  }
}
