import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'
import { NotConfiguredError } from '@/server/email'
import { processEmailOutbox } from '@/server/email/queue'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Outbox dispatcher, called once a minute by the systemd timer
 * (`deploy/install-email-timer.sh`) or any scheduler.
 *
 * Guarded by a shared secret compared in constant time: an early return on a
 * mismatched byte would turn this endpoint into a timing oracle.
 */
const NO_STORE = { 'cache-control': 'no-store' } as const

/**
 * The bearer token from the request, scheme matched case-insensitively
 * (RFC 9110 §11.1) but compared to the secret in constant time.
 */
function bearerToken(request: Request): string {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]?.trim() ?? ''
}

function guard(request: Request): Response | null {
  const secret = env.cronSecret
  if (!secret) {
    // Fail closed. The operator gets the precise reason in the log; the caller
    // gets a status only, so an anonymous scanner cannot map the deployment's
    // missing configuration.
    console.error('cron dispatch refused: CRON_SECRET is not configured')
    return Response.json(
      { ok: false, error: 'Cron dispatch is not configured.' },
      { status: 503, headers: NO_STORE },
    )
  }

  if (!constantTimeEqual(bearerToken(request), secret)) {
    return Response.json(
      { ok: false, error: 'Unauthorized.' },
      { status: 401, headers: NO_STORE },
    )
  }

  return null
}

export async function GET(request: Request): Promise<Response> {
  return dispatch(request)
}

export async function POST(request: Request): Promise<Response> {
  return dispatch(request)
}

async function dispatch(request: Request): Promise<Response> {
  const denied = guard(request)
  if (denied) return denied

  try {
    const result = await processEmailOutbox(20)
    return Response.json({ ok: true, ...result }, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof NotConfiguredError) {
      return Response.json(
        { ok: false, error: error.message },
        { status: 503, headers: NO_STORE },
      )
    }
    const message = error instanceof Error ? error.message : 'Outbox dispatch failed.'
    console.error('cron dispatch failed:', message)
    return Response.json(
      { ok: false, error: 'Outbox dispatch failed.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
