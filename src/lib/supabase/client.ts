import { createBrowserClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/types/database'

/**
 * Browser Supabase client.
 *
 * `@supabase/ssr` memoises one client per (url, key) internally, so this is
 * cheap to call from any client island. Public credentials only — the
 * service-role key must never reach this module (see `./server.ts`).
 *
 * `NEXT_PUBLIC_*` is read with dot notation so Next can inline it at build time;
 * bracket access would break that.
 */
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

  return createBrowserClient<Database>(url, anonKey)
}
