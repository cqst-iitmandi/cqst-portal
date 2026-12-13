import { createServerClient } from '@supabase/ssr'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { NextResponse, type NextRequest } from 'next/server'

import { isPrivileged, isRoleKey, type RoleKey } from '@/lib/rbac'
import type { Database } from '@/types/database'

/**
 * Session refresh + route guards.
 *
 * Three jobs:
 *   1. Refresh the Supabase auth cookie on every navigation so a Server
 *      Component never sees a stale token (the documented `getUser()` dance —
 *      never use `getSession()` here, it trusts the cookie without verifying it).
 *   2. Sign out and redirect `blocked` or `suspended` accounts on the response
 *      so cookies are cleared immediately (Server Components cannot clear cookies).
 *   3. Send anonymous visitors away from protected areas, signed-in visitors away
 *      from `/login`, and an AAL1 session away from every privileged surface.
 *
 * The AAL2 gate lives here, at the boundary, so a privileged page, a Server
 * Action POST and an API export are all covered. Previously it existed only in
 * `requirePageAccess()` and a couple of route handlers, so a password-only
 * session could call the leave/claims exports or a server action directly.
 * CSP is issued in `next.config.ts`.
 */

/** Everything that requires a session. */
export const PROTECTED_PREFIXES = [
  '/dashboard',
  '/leave',
  '/approvals',
  '/claims',
  '/calendar',
  '/bookings',
  '/meetings',
  '/conferences',
  '/announcements',
  '/directory',
  '/projects',
  '/tickets',
  '/resources',
  '/compute',
  '/tasks',
  '/chat',
  '/progress',
  '/requests',
  '/bugs',
  '/admin',
  '/profile',
  '/guide',
  '/settings',
  '/mfa',
] as const

const LOGIN_PATH = '/login'
const HOME_PATH = '/dashboard'

function withRefreshedCookies(target: NextResponse, source: NextResponse): NextResponse {
  for (const cookie of source.cookies.getAll()) {
    target.cookies.set(cookie)
  }
  return target
}

function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

export async function updateSession(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request })

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  // An unconfigured clone must still render (see src/lib/env.ts). Nothing can be
  // authenticated in that state, so there is nothing to guard either.
  if (!url || !anonKey) {
    return response
  }

  const supabase = createServerClient<Database>(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value)
        }
        // Rebuild the response so the request carries the refreshed cookies.
        response = NextResponse.next({ request })
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options)
        }
      },
    },
  })

  // Touch the session. `getUser()` validates the JWT with the auth server, which
  // is what makes this the right place to refresh it.
  let userId: string | null = null
  try {
    const { data } = await supabase.auth.getUser()
    userId = data.user?.id ?? null
  } catch {
    // Network/provider failure: treat as anonymous, never as signed in.
    userId = null
  }

  const isAuthenticated = userId !== null
  const { pathname, search, searchParams } = request.nextUrl

  if (userId) {
    let accountStatus: string | null = null
    try {
      const { data: profile } = await supabase
        .from('profiles')
        .select('status')
        .eq('id', userId)
        .maybeSingle()

      accountStatus = profile?.status ?? null

      // `profiles_select` denies blocked/suspended users via `app.can_access_portal()`,
      // so fall back to the secret key when configured to distinguish lifecycle states.
      if (!accountStatus) {
        const secretKey =
          process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY
        if (secretKey) {
          const admin = createSupabaseClient<Database>(url, secretKey, {
            auth: {
              persistSession: false,
              autoRefreshToken: false,
              detectSessionInUrl: false,
            },
          })
          const { data: adminProfile } = await admin
            .from('profiles')
            .select('status')
            .eq('id', userId)
            .maybeSingle()
          accountStatus = adminProfile?.status ?? null
        }
      }
    } catch {
      accountStatus = null
    }

    if (accountStatus === 'blocked' || accountStatus === 'suspended') {
      try {
        await supabase.auth.signOut()
      } catch {
        // Still redirect away from protected surfaces even if sign-out RPC fails.
      }
      const loginUrl = new URL(LOGIN_PATH, request.url)
      loginUrl.searchParams.set('error', accountStatus)
      return withRefreshedCookies(NextResponse.redirect(loginUrl), response)
    }
  }

  if (!isAuthenticated && isProtectedPath(pathname)) {
    const loginUrl = new URL(LOGIN_PATH, request.url)
    loginUrl.searchParams.set('next', `${pathname}${search}`)
    return withRefreshedCookies(NextResponse.redirect(loginUrl), response)
  }

  if (isAuthenticated && userId && isProtectedPath(pathname)) {
    const onMfaPath = pathname === '/mfa' || pathname.startsWith('/mfa/')

    if (!onMfaPath) {
      const [{ data: roleRows }, { data: seatRows }, aalResult, { data: mfaFlag }] =
        await Promise.all([
          supabase.from('user_roles').select('role_key, expires_at').eq('user_id', userId),
          supabase
            .from('org_role_seats')
            .select('starts_on, ends_on')
            .eq('holder_id', userId),
          supabase.auth.mfa.getAuthenticatorAssuranceLevel().catch(() => ({
            data: null,
            error: null,
          })),
          supabase
            .from('feature_flags')
            .select('enabled')
            .eq('key', 'policy.mfa_required')
            .maybeSingle(),
        ])

      const roles: RoleKey[] = (roleRows ?? [])
        .filter((row) => row.expires_at === null || Date.parse(row.expires_at) > Date.now())
        .map((row) => row.role_key)
        .filter(isRoleKey)

      const today = new Date().toISOString().slice(0, 10)
      const hasOrgSeat = (seatRows ?? []).some(
        (seat) =>
          seat.starts_on <= today &&
          (seat.ends_on === null || seat.ends_on > today),
      )

      const aalData = aalResult.data
      const enrolled = aalData?.nextLevel === 'aal2'
      const flagEnabled = mfaFlag ? Boolean(mfaFlag.enabled) : true
      const required = enrolled || (flagEnabled && (isPrivileged(roles) || hasOrgSeat))

      if (required && aalData?.currentLevel !== 'aal2') {
        if (pathname.startsWith('/api/')) {
          return NextResponse.json(
            { ok: false, error: 'Complete two-factor authentication first.' },
            { status: 403 },
          )
        }
        const mfaUrl = new URL('/mfa', request.url)
        mfaUrl.searchParams.set('next', `${pathname}${search}`)
        return withRefreshedCookies(NextResponse.redirect(mfaUrl), response)
      }
    }
  }

  const authError = searchParams.get('error')
  const hasLifecycleError = authError === 'blocked' || authError === 'suspended'

  if (
    isAuthenticated &&
    !hasLifecycleError &&
    (pathname === LOGIN_PATH || pathname === `${LOGIN_PATH}/`)
  ) {
    const homeUrl = new URL(HOME_PATH, request.url)
    return withRefreshedCookies(NextResponse.redirect(homeUrl), response)
  }

  return response
}

/**
 * Matcher for `src/proxy.ts`. Everything that cannot need a session is
 * excluded: static assets, images, the cron/inbound/action/ICS API routes, the
 * public `/verify` page, and the framework's own paths.
 */
export const config = {
  matcher: [
    '/((?!api/cron(?:/|$)|api/inbound(?:/|$)|api/action(?:/|$)|api/ics(?:/|$)|api/checkin(?:/|$)|join(?:/|$)|committee(?:/|$)|verify(?:/|$)|events(?:/|$)|_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|bmp|css|js|map|txt|xml|woff2?|ttf|otf)$).*)',
  ],
}
