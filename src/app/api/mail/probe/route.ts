import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'
import { getEmailProvider } from '@/server/email'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Guarded end-to-end mail probe.
 *
 * POST with header `x-probe-secret: <MAIL_PROBE_SECRET>` and body
 * `{ "to": "someone@example.com" }`. It sends through the same provider the
 * application uses, so a success proves the real outbound path.
 *
 * The probe used to accept APP_SIGNING_SECRET, which meant anyone allowed to
 * test mail could also mint approval tokens. It now has its own secret, a
 * recipient allow-list and a one-per-minute throttle.
 */
const PROBE_INTERVAL_MS = 60_000
let lastProbeAt = 0

function allowedRecipient(address: string): boolean {
  const allowlist = (process.env.MAIL_PROBE_ALLOWLIST ?? '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)

  if (allowlist.length === 0) return true

  const domain = address.split('@')[1]?.toLowerCase() ?? ''
  return allowlist.includes(address.toLowerCase()) || allowlist.includes(domain)
}

export async function POST(request: Request): Promise<Response> {
  const provided = request.headers.get('x-probe-secret')
  const secret = env.mailProbeSecret
  if (!secret || !provided || !constantTimeEqual(provided, secret)) {
    return Response.json({ ok: false, error: 'Unauthorized.' }, { status: 401 })
  }

  const now = Date.now()
  if (now - lastProbeAt < PROBE_INTERVAL_MS) {
    return Response.json(
      { ok: false, error: 'A probe ran less than a minute ago.' },
      { status: 429 },
    )
  }

  let to: string | undefined
  try {
    const body = (await request.json()) as { to?: string }
    to = body.to
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON.' }, { status: 400 })
  }

  if (!to || !to.includes('@')) {
    return Response.json({ ok: false, error: 'A valid "to" is required.' }, { status: 422 })
  }

  if (!allowedRecipient(to)) {
    return Response.json(
      { ok: false, error: 'That recipient is not on the probe allow-list.' },
      { status: 403 },
    )
  }

  lastProbeAt = now

  try {
    const result = await getEmailProvider().send({
      to: [{ email: to }],
      subject: '[CQST Portal] End-to-end delivery test',
      text: 'This message was sent by the CQST Portal application using its configured provider.',
      html: '<p>This message was sent by the <strong>CQST Portal</strong> application using its configured provider.</p>',
    })

    return Response.json(result, { status: result.ok ? 200 : 502 })
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : 'send failed' },
      { status: 502 },
    )
  }
}
