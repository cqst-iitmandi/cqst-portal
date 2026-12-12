import { constantTimeEqual } from '@/lib/crypto'
import { emailPreviewSamples, type EmailPreviewSlug } from '@/emails/previews'
import { env } from '@/lib/env'
import { renderEmailNow } from '@/server/email/render'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Guarded template preview.
 *
 * `GET /api/email-preview/<template>` with `x-preview-secret: <EMAIL_PREVIEW_SECRET>`
 * returns the exact HTML the mail transport would send, so the design can be
 * inspected in a browser without queuing a message. Unknown slugs are a 404;
 * a missing secret response is a 404 too, so an unconfigured server does not
 * advertise the route. The preview secret is deliberately separate from the
 * action-token signing key.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ template: string }> },
): Promise<Response> {
  const secret = env.emailPreviewSecret
  const provided = request.headers.get('x-preview-secret')

  if (!secret) {
    return new Response('Not found.', { status: 404 })
  }

  if (!provided || !constantTimeEqual(provided, secret)) {
    return new Response('Unauthorized.', {
      status: 401,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
      },
    })
  }

  const { template } = await context.params
  if (!isPreviewSlug(template)) {
    return new Response(`Unknown template "${template}".`, {
      status: 404,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
      },
    })
  }

  const sample = emailPreviewSamples[template]
  const { html } = renderEmailNow(sample.element)

  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'x-cqst-preview': template,
    },
  })
}

function isPreviewSlug(value: string): value is EmailPreviewSlug {
  return Object.hasOwn(emailPreviewSamples, value)
}
