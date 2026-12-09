import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Keep-alive probe.
 *
 * Supabase's free tier pauses a project after a week without activity. A paused
 * database is an outage for an approval system, so this endpoint performs one
 * trivial authenticated REST read. Any request to the project's API resets the
 * inactivity clock.
 *
 * Scheduled every five days (see `vercel.json`), which leaves two days of slack
 * below the seven-day limit. If pg_cron is enabled it already keeps the project
 * warm; this is the belt-and-braces path.
 */
function guard(request: Request): Response | null {
  const secret = env.cronSecret
  if (!secret) {
    return Response.json(
      {
        ok: false,
        error: 'CRON_SECRET is not configured.',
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
  return ping(request)
}

export async function POST(request: Request): Promise<Response> {
  return ping(request)
}

async function ping(request: Request): Promise<Response> {
  const denied = guard(request)
  if (denied) return denied

  const url = env.supabaseUrl
  const key = env.supabaseAnonKey

  if (!url || !key) {
    return Response.json(
      { ok: false, error: 'Supabase is not configured.' },
      { status: 503 },
    )
  }

  const startedAt = Date.now()

  try {
    // A HEAD on the REST root still counts as project activity and costs no rows.
    const response = await fetch(`${url}/rest/v1/`, {
      method: 'HEAD',
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })

    return Response.json({
      ok: response.ok || response.status === 404,
      status: response.status,
      latencyMs: Date.now() - startedAt,
      at: new Date().toISOString(),
    })
  } catch (error) {
    return Response.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : 'keep-alive failed',
        latencyMs: Date.now() - startedAt,
      },
      { status: 502 },
    )
  }
}
