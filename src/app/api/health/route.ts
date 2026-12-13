import { createAdminClient, createClient } from '@/lib/supabase/server'
import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Checks that must pass before a deploy is considered healthy: the process is
 * configured enough to reach Supabase, the database answers, and storage is
 * reachable. These are the only failures that take the service down.
 */
const REQUIRED_CHECKS = ['configured', 'database', 'storage'] as const

/**
 * Configuration the portal can serve without. A missing mail password must not
 * fail an otherwise good rollout (audit 08 §7), and a first deploy legitimately
 * runs before `CRON_SECRET` or the signing secret is filled in. These are
 * reported in the detailed form so an operator can act on them, but they do not
 * change the status code or the public `{ ok }`.
 */
const OPTIONAL_CHECKS = ['signing', 'cron', 'mail'] as const

/**
 * Liveness/readiness probe for the on-premise deployment.
 *
 * The public response is only `{ ok }`: an anonymous scanner must not learn
 * which defences are configured. The detailed map is available to the cron
 * secret holder (systemd, Caddy and `deploy-safe.sh` use that form).
 *
 * `ok` answers "can this release serve real traffic?" — not "is every optional
 * integration configured?". A deploy gate must use `ok`; alerting on the
 * optional checks belongs in monitoring, not in the rollout.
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

  const requiredFailed = REQUIRED_CHECKS.filter((key) => !checks[key])
  const optionalFailed = OPTIONAL_CHECKS.filter((key) => !checks[key])
  const ok = requiredFailed.length === 0

  const provided =
    request.headers.get('x-health-secret') ??
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ??
    ''
  const detailed = Boolean(
    env.cronSecret && provided && constantTimeEqual(provided, env.cronSecret),
  )

  if (!detailed) {
    return Response.json(
      { ok },
      { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
    )
  }

  return Response.json(
    {
      ok,
      checks,
      required: { ok: requiredFailed.length === 0, failed: requiredFailed },
      optional: { ok: optionalFailed.length === 0, missing: optionalFailed },
      at: new Date().toISOString(),
    },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  )
}
