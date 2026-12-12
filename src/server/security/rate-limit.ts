import 'server-only'

import { headers } from 'next/headers'

import { createAdminClient } from '@/lib/supabase/server'

/**
 * Database-backed rate limit for the unauthenticated forms.
 *
 * The old `public.rate_limits` table existed only in the type file. Onboarding
 * submit/resend and the public event opt-in could therefore send unlimited mail
 * from the institute identity and fill storage. The bucket is consumed through
 * `consume_rate_limit`, which is service-role only.
 *
 * A missing function (an un-migrated environment) fails open and logs, so a
 * deployment cannot become completely unusable because of the limiter.
 */
export async function enforceRateLimit(
  bucket: string,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<boolean> {
  try {
    const admin = createAdminClient()
    const { data, error } = await admin.rpc('consume_rate_limit', {
      p_bucket: bucket,
      p_key: key,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    })

    if (error) {
      console.error('rate limit unavailable:', error.message)
      return true
    }

    return Boolean(data)
  } catch (error) {
    console.error('rate limit failed:', error instanceof Error ? error.message : error)
    return true
  }
}

/** Best-effort client address. `x-forwarded-for` is set by the deployed proxy. */
export async function clientAddress(): Promise<string> {
  try {
    const store = await headers()
    const forwarded = store.get('x-forwarded-for')
    if (forwarded) {
      const first = forwarded.split(',')[0]?.trim()
      if (first) return first
    }
    return store.get('x-real-ip') ?? 'unknown'
  } catch {
    return 'unknown'
  }
}
