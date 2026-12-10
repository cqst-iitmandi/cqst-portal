import { createAdminClient, createClient } from '@/lib/supabase/server'
import { env } from '@/lib/env'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Liveness/readiness probe for the on-premise deployment.
 *
 * Reports only boolean/status values — never configuration values, never
 * record data. Used by systemd, Caddy, and the backup timer to decide whether
 * the stack is healthy before taking a dump.
 */
export async function GET(): Promise<Response> {
  const checks: Record<string, boolean> = {
    configured: Boolean(env.supabaseUrl && env.supabaseAnonKey),
    mail: Boolean(
      (env.gmailUser && env.gmailAppPassword) ||
        (env.gmailUser && env.gmailOauthClientId && env.gmailOauthRefreshToken) ||
        (env.smtpHost && env.smtpUser && env.smtpPassword),
    ),
    signing: Boolean(env.signingSecret),
  }

  let database = false
  let storage = false

  if (checks.configured) {
    // Anon privileges on public tables/storage are revoked; use the service-role
    // client when configured to verify real database & storage reachability.
    const useAdmin = Boolean(env.supabaseSecretKey)

    try {
      const client = useAdmin ? createAdminClient() : await createClient()
      const { error } = await client.from('rooms').select('id').limit(1)
      database = !error
    } catch {
      database = false
    }

    try {
      const client = useAdmin ? createAdminClient() : await createClient()
      const { error } = await client.storage.from('avatars').list('', { limit: 1 })
      storage = !error
    } catch {
      storage = false
    }
  }

  checks.database = database
  checks.storage = storage

  const ok = Object.values(checks).every(Boolean)

  return Response.json(
    { ok, checks, at: new Date().toISOString() },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  )
}
