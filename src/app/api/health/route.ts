import { createAdminClient, createClient } from '@/lib/supabase/server'
import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Liveness/readiness probe for the on-premise deployment.
 *
 * The public response is only `{ ok }`: an anonymous scanner must not learn
 * which defences are configured. The detailed map is available to the cron
 * secret holder (systemd/Caddy use that form).
 */
export async function GET(request: Request): Promise<Response> {
  const checks: Record<string, boolean> = {
    configured: Boolean(env.supabaseUrl && env.supabaseAnonKey),
    mail: Boolean(
      (env.gmailUser && env.gmailAppPassword) ||
        (env.gmailUser && env.gmailOauthClientId && env.gmailOauthRefreshToken) ||
        (env.smtpHost && env.smtpUser && env.smtpPassword),
    ),
    signing: Boolean(env.signingSecret),
    cron: Boolean(env.cronSecret),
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

  const provided =
    request.headers.get('x-health-secret') ??
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ??
    ''
  const detailed = Boolean(env.cronSecret && provided && constantTimeEqual(provided, env.cronSecret))

  return Response.json(
    detailed ? { ok, checks, at: new Date().toISOString() } : { ok },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  )
}
