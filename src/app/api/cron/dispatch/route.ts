import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'
import { NotConfiguredError } from '@/server/email'
import { processEmailOutbox } from '@/server/email/queue'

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

  try {
    const result = await processEmailOutbox(20)
    return Response.json({ ok: true, ...result })
  } catch (error) {
    if (error instanceof NotConfiguredError) {
      return Response.json({ ok: false, error: error.message }, { status: 503 })
    }
    const message = error instanceof Error ? error.message : 'Outbox dispatch failed.'
    console.error('cron dispatch failed:', message)
    return Response.json({ ok: false, error: 'Outbox dispatch failed.' }, { status: 500 })
  }
}
