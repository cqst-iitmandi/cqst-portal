import 'server-only'

import { createServerClient } from '@supabase/ssr'
import {
  createClient as createSupabaseClient,
  type SupabaseClient,
} from '@supabase/supabase-js'
import { cookies, headers } from 'next/headers'

import { env } from '@/lib/env'
import { ORG_HEADER, parseOrgId } from '@/lib/org-context'
import type { Database } from '@/types/database'

/**
 * Server Supabase clients.
 *
 * `createClient()` runs as the signed-in user and is subject to RLS — use it for
 * every read and for any mutation the user is allowed to make directly.
 *
 * The client carries the active org the proxy validated on this request
 * (`x-org-id`, 0061), so a defaulted `org_id` and every
 * `org_id = app.active_org_id()` policy scope a write to the org the person is
 * looking at. The header is dropped unless it is a well-formed uuid; Postgres
 * re-validates it against membership and falls back to the primary membership,
 * so a request outside the proxy (or a stale header) behaves exactly as before.
 *
 * `createAdminClient()` bypasses RLS. It exists for exactly four jobs: creating
 * an account after an invitation is accepted, writing the inbound-email ledger,
 * the cron dispatcher, and recording audit rows the user cannot forge. Reach for
 * it only when there is no policy that could express the operation.
 *
 * `cookies()` and `headers()` are async in Next 16.
 */

function requirePublicConfig(): { url: string; anonKey: string } {
  const url = env.supabaseUrl
  const anonKey = env.supabaseAnonKey

  if (!url || !anonKey) {
    throw new Error(
      'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (see .env.example).',
    )
  }

  return { url, anonKey }
}

/** Request-scoped client that carries the user's session cookies. */
export async function createClient(): Promise<SupabaseClient<Database>> {
  const { url, anonKey } = requirePublicConfig()
  const [cookieStore, requestHeaders] = await Promise.all([cookies(), headers()])

  // `headers()` exposes what the proxy stamped. Re-validate the shape here so a
  // malformed value never reaches PostgREST; membership is still checked in SQL.
  const activeOrgId = parseOrgId(requestHeaders.get(ORG_HEADER))

  return createServerClient<Database>(url, anonKey, {
    ...(activeOrgId
      ? { global: { headers: { [ORG_HEADER]: activeOrgId } } }
      : {}),
    cookies: {
      getAll() {
        return cookieStore.getAll()
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options)
          }
        } catch {
          // A Server Component cannot set response cookies. This is expected:
          // `src/middleware.ts` -> `updateSession()` is what actually refreshes
          // the session on navigation. Swallowing here keeps rendering working.
        }
      },
    },
  })
}

/**
 * Service-role client. Bypasses RLS — never import this from a Client Component,
 * and never pass its result to anything that serialises to the browser.
 */
export function createAdminClient(): SupabaseClient<Database> {
  const url = env.supabaseUrl
  if (!url) {
    throw new Error(
      'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL (see .env.example).',
    )
  }

  const secret = env.supabaseSecretKey
  if (!secret) {
    throw new Error(
      'The Supabase secret key is not configured. Set SUPABASE_SECRET_KEY (Dashboard → Project Settings → API Keys → Secret keys), or the legacy SUPABASE_SERVICE_ROLE_KEY.',
    )
  }

  return createSupabaseClient<Database>(url, secret, {
    auth: {
      // A server-side client must never persist or refresh a session.
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
}
