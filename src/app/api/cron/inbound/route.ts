import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'
import { getInboundProvider, NotConfiguredError } from '@/server/email'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Inbound connectivity probe.
 *
 * It reads exactly one message and stores nothing — the storage, hashing and
 * classification pipeline belongs to the ledger phase. Its only job is to prove
 * that the Gmail credentials and the IMAP label work from the deployed
 * environment.
 *
 * The endpoint is secret-guarded because it can read the mailbox.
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
  return probe(request)
}

export async function POST(request: Request): Promise<Response> {
  return probe(request)
}

async function probe(request: Request): Promise<Response> {
  const denied = guard(request)
  if (denied) return denied

  if (!env.gmailUser || !env.gmailAppPassword) {
    return Response.json(
      {
        ok: false,
        error:
          'Inbound email is not configured: GMAIL_USER and GMAIL_APP_PASSWORD must both be set. ' +
          'The app password requires 2-step verification on the Google account (see .env.example).',
      },
      { status: 503 },
    )
  }

  try {
    const provider = getInboundProvider()
    const { messages } = await provider.fetchSince(null, 1)
    const first = messages[0]

    return Response.json({
      ok: true,
      provider: provider.name,
      messageId: first ? first.messageId : null,
      subject: first ? first.subject : null,
      // Deliberately diagnostic only: no body, no attachments, nothing stored.
      note: first
        ? 'probe read one message; nothing was persisted'
        : `probe connected; no messages in label "${env.gmailInboundLabel}"`,
    })
  } catch (error) {
    const provider =
      error instanceof NotConfiguredError ? error.adapter : env.emailProvider

    if (error instanceof NotConfiguredError) {
      return Response.json({ ok: false, provider, error: error.message }, { status: 503 })
    }

    const message = error instanceof Error ? error.message : 'Unknown inbound failure.'
    return Response.json(
      { ok: false, provider, error: message.slice(0, 300) },
      { status: 502 },
    )
  }
}
