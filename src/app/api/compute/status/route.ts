import { getSession } from '@/server/auth/session'
import { readServerTelemetry } from '@/server/services/compute-telemetry'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return Response.json({ ok: false, error: 'Unauthorized.' }, { status: 401 })
  }

  const telemetry = await readServerTelemetry()
  return Response.json({ ok: true, telemetry }, { headers: { 'cache-control': 'no-store' } })
}
