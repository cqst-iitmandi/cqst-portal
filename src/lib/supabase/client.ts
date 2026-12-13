import { createBrowserClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'

import { ORG_HEADER, orgIdFromCookieString } from '@/lib/org-context'
import type { Database } from '@/types/database'

/**
 * Browser Supabase client.
 *
 * `@supabase/ssr` memoises one client per (url, key) internally, so this is
 * cheap to call from any client island. Public credentials only — the
 * service-role key must never reach this module (see `./server.ts`).
 *
 * Every PostgREST call echoes the active org cookie as `x-org-id`, the same
 * header the proxy stamps for server renders (0061). Without it a browser-side
 * insert would take its `org_id` default from the primary membership while the
 * page shows the org the person switched to. The wrapper reads the cookie on
 * each call rather than at client construction, so a switch takes effect without
 * rebuilding the (memoised) client. The value is a hint, not a grant: Postgres
 * re-validates it against membership and falls back to the primary org.
 *
 * `NEXT_PUBLIC_*` is read with dot notation so Next can inline it at build time;
 * bracket access would break that.
 */

function withActiveOrgHeader(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const orgId = orgIdFromCookieString(
    typeof document === 'undefined' ? null : document.cookie,
  )

  if (!orgId) return fetch(input, init)

  const headers = new Headers(init?.headers)
  headers.set(ORG_HEADER, orgId)
  return fetch(input, { ...init, headers })
}

export function createClient(): SupabaseClient<Database> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (!url || !anonKey) {
    throw new Error(
      'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (see .env.example).',
    )
  }

  return createBrowserClient<Database>(url, anonKey, {
    global: { fetch: withActiveOrgHeader },
  })
}
