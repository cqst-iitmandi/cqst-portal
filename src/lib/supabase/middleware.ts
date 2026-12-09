import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

import type { Database } from '@/types/database'

/**
 * Session refresh + route guards.
 *
 * Two jobs only:
 *   1. Refresh the Supabase auth cookie on every navigation so a Server
 *      Component never sees a stale token (the documented `getUser()` dance —
 *      never use `getSession()` here, it trusts the cookie without verifying it).
 *   2. Send anonymous visitors away from protected areas, and signed-in
 *      visitors away from `/login`.
 *
 * Deliberately no CSP and no AAL/MFA gate: CSP is issued in `next.config.ts`,
 * and the MFA challenge needs the profile's roles, which this layer does not
 * read. Both live in the `(app)` layout guard.
 */

/** Everything that requires a session. */
export const PROTECTED_PREFIXES = [
  '/dashboard',
  '/leave',
  '/approvals',
  '/calendar',
  '/bookings',
  '/meetings',
  '/conferences',
  '/announcements',
  '/directory',
  '/projects',
  '/admin',
  '/profile',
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
  let isAuthenticated = false
  try {
    const { data } = await supabase.auth.getUser()
    isAuthenticated = data.user !== null
  } catch {
    // Network/provider failure: treat as anonymous, never as signed in.
    isAuthenticated = false
  }

  const { pathname, search } = request.nextUrl

  if (!isAuthenticated && isProtectedPath(pathname)) {
    const loginUrl = new URL(LOGIN_PATH, request.url)
    loginUrl.searchParams.set('next', `${pathname}${search}`)
    return withRefreshedCookies(NextResponse.redirect(loginUrl), response)
  }

  if (isAuthenticated && (pathname === LOGIN_PATH || pathname === `${LOGIN_PATH}/`)) {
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
    '/((?!api/cron(?:/|$)|api/inbound(?:/|$)|api/action(?:/|$)|api/ics(?:/|$)|verify(?:/|$)|_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|bmp|css|js|map|txt|xml|woff2?|ttf|otf)$).*)',
  ],
}
