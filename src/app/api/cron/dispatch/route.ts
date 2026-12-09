import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Outbox dispatcher, called by Vercel Cron once a minute.
 *
 * Guarded by a shared secret compared in constant time: an early return on a
 * mismatched byte would turn this endpoint into a timing oracle.
 */
function guard(request: Request): Response | null {
  const secret = env.cronSecret
  if (!secret) {
    return Response.json(
      {
        ok: false,
        error:
          'CRON_SECRET is not configured. Set it in the environment before scheduling cron.',
      },
      { status: 503 },
    )
  }

  const header = request.headers.get('authorization') ?? ''
  if (!constantTimeEqual(header, `Bearer ${secret}`)) {
    return Response.json({ ok: false, error: 'Unauthorized.' }, { status: 401 })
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

  // TODO(email phase): replace this probe with the outbox processor.
  //
  // Intended loop, in one transaction per batch:
  //   1. SELECT id FROM email_outbox
  //        WHERE status = 'queued' AND scheduled_at <= now()
  //        ORDER BY priority DESC, scheduled_at ASC
  //        LIMIT 20
  //        FOR UPDATE SKIP LOCKED;
  //   2. Claim each row (status = 'sending', attempt = attempt + 1, locked_at),
  //      commit, then send outside the transaction so a slow SMTP call never
  //      holds a row lock.
  //   3. Mark 'sent' with the provider id, or 'failed' with the mapped
  //      retryable flag and exponential backoff; after the attempt ceiling move
  //      to 'dead' and raise the delivery banner (PLAN §4.1.8, §4.1.10).
  //   4. Throttle to Gmail's messages/minute limit across batches, and honour
  //      the suppression list before every send.
  // `SKIP LOCKED` is what keeps two concurrent cron invocations from sending
  // the same message twice.
  return Response.json({
    ok: true,
    processed: 0,
    note: 'outbox processor lands with the email phase',
  })
}
