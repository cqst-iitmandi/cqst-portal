import { appDisplayName } from '@/lib/branding'
import { constantTimeEqual } from '@/lib/crypto'
import { escapeHtml } from '@/lib/escape-html'
import { env } from '@/lib/env'
import { getEmailProvider } from '@/server/email'
import { clientAddress, enforceRateLimit } from '@/server/security/rate-limit'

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
 * recipient allow-list and a throttle. The allow-list is **required**: an empty
 * list fails closed instead of turning a shared secret into an open relay, and
 * the throttle is a database row so a restart does not clear it (audit 06 M13).
 */
function allowlist(): string[] {
  return (process.env.MAIL_PROBE_ALLOWLIST ?? '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
}

function allowedRecipient(address: string, list: readonly string[]): boolean {
  const domain = address.split('@')[1]?.toLowerCase() ?? ''
  return (
    list.includes(address.toLowerCase()) || (domain.length > 0 && list.includes(domain))
  )
}

export async function POST(request: Request): Promise<Response> {
  const provided = request.headers.get('x-probe-secret')
  const secret = env.mailProbeSecret
  if (!secret || !provided || !constantTimeEqual(provided, secret)) {
    return Response.json({ ok: false, error: 'Unauthorized.' }, { status: 401 })
  }

  const list = allowlist()
  if (list.length === 0) {
    return Response.json(
      {
        ok: false,
        error:
          'MAIL_PROBE_ALLOWLIST is empty. Set at least one address or domain before using the probe.',
      },
      { status: 403 },
    )
  }

  const withinLimit = await enforceRateLimit('mail-probe', await clientAddress(), 1, 60)
  if (!withinLimit) {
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
    return Response.json(
      { ok: false, error: 'A valid "to" is required.' },
      { status: 422 },
    )
  }

  if (!allowedRecipient(to, list)) {
    return Response.json(
      { ok: false, error: 'That recipient is not on the probe allow-list.' },
      { status: 403 },
    )
  }

  try {
    const deployment = appDisplayName()
    const result = await getEmailProvider().send({
      to: [{ email: to }],
      subject: `[${deployment}] End-to-end delivery test`,
      text: `This message was sent by the ${deployment} application using its configured provider.`,
      html: `<p>This message was sent by the <strong>${escapeHtml(deployment)}</strong> application using its configured provider.</p>`,
    })

    return Response.json(result, { status: result.ok ? 200 : 502 })
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : 'send failed' },
      { status: 502 },
    )
  }
}
