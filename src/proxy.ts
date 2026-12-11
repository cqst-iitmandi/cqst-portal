import type { NextRequest } from 'next/server'

import { updateSession } from '@/lib/supabase/middleware'

/**
 * Proxy entry point (Next 16 renamed the `middleware` convention to `proxy`).
 * All logic lives in `src/lib/supabase/middleware.ts` so it can be unit-tested
 * without the framework; this file only wires it up.
 *
 * Proxy always runs on the Node.js runtime — a `runtime` key in `config` would
 * fail the build, so it is deliberately absent.
 */
export async function proxy(request: NextRequest) {
  return updateSession(request)
}

/**
 * Keep the proxy off everything that cannot need a session.
 *
 * Excluded: static assets, images, the favicon, and the routes that authenticate
 * themselves with their own secret — `/api/cron/*` (CRON_SECRET),
 * `/api/inbound/*` (provider signature), `/api/action/*` (signed token),
 * `/api/ics/*` (signed feed token) — plus the public `/verify/*` page.
 */
export const config = {
  matcher: [
    '/((?!api/cron(?:/|$)|api/inbound(?:/|$)|api/action(?:/|$)|api/ics(?:/|$)|api/checkin(?:/|$)|join(?:/|$)|committee(?:/|$)|verify(?:/|$)|events(?:/|$)|_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|bmp|css|js|map|txt|xml|woff2?|ttf|otf)$).*)',
  ],
}
