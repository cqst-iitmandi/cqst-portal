import { constantTimeEqual } from '@/lib/crypto'
import { env } from '@/lib/env'
import { getInboundProvider, NotConfiguredError } from '@/server/email'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' } as const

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
    // Fail closed, and do not tell the caller which variable is missing.
    console.error('cron inbound refused: CRON_SECRET is not configured')
    return Response.json(
      { ok: false, error: 'Cron inbound is not configured.' },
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
      { status: 503, headers: NO_STORE },
    )
  }

  try {
    const provider = getInboundProvider()
    const { messages } = await provider.fetchSince(null, 1)
    const first = messages[0]

    return Response.json(
      {
        ok: true,
        provider: provider.name,
        messageId: first ? first.messageId : null,
        subject: first ? first.subject : null,
        // Deliberately diagnostic only: no body, no attachments, nothing stored.
        note: first
          ? 'probe read one message; nothing was persisted'
          : `probe connected; no messages in label "${env.gmailInboundLabel}"`,
      },
      { headers: NO_STORE },
    )
  } catch (error) {
    const provider =
      error instanceof NotConfiguredError ? error.adapter : env.emailProvider

    if (error instanceof NotConfiguredError) {
      return Response.json(
        { ok: false, provider, error: error.message },
        { status: 503, headers: NO_STORE },
      )
    }

    const message = error instanceof Error ? error.message : 'Unknown inbound failure.'
    return Response.json(
      { ok: false, provider, error: message.slice(0, 300) },
      { status: 502, headers: NO_STORE },
    )
  }
}
