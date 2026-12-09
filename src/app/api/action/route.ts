import { verifyToken, type ActionTokenPayload } from '@/lib/crypto'
import { env } from '@/lib/env'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Signed action links.
 *
 * GET renders a confirmation page and MUST NOT mutate. Corporate mail scanners
 * and link previewers pre-fetch every URL in an inbox; if GET acted on the
 * token, simply receiving the email would approve the request. The mutation
 * therefore only ever happens on an explicit POST from the confirmation page.
 */

const ACTION_LABEL: Record<ActionTokenPayload['d'], string> = {
  approve: 'Approve',
  reject: 'Reject',
  return: 'Return for changes',
}

function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }
  return value.replace(/[&<>"']/g, (char) => entities[char] ?? char)
}

function stageLabel(stage: number): string {
  return stage === 2 ? 'Chairperson' : 'Faculty Advisor'
}

function expiryLabel(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000)
  if (Number.isNaN(date.getTime())) return 'unknown'
  return `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC`
}

const PAGE_STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #FBFAF7; color: #0B2545;
    font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
  .bar { background: #0B2545; padding: 22px 24px; }
  .wordmark { color: #FFFFFF; font-size: 19px; font-weight: 700; letter-spacing: 0.18em; }
  .wordmark span { color: #C9A96E; }
  .org { margin-top: 6px; color: #B6C6DA; font-size: 11px; letter-spacing: 0.02em; }
  .accent { height: 3px; background: #C9A96E; }
  main { max-width: 560px; margin: 0 auto; padding: 32px 20px 64px; }
  .card { background: #FFFFFF; border: 1px solid #E4E1D9; padding: 28px; }
  .eyebrow { font-family: ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace; font-size: 10px;
    letter-spacing: 0.16em; text-transform: uppercase; color: #A9873F; }
  h1 { font-size: 22px; font-weight: 600; line-height: 1.3; margin: 10px 0 18px; letter-spacing: -0.01em; }
  p { font-size: 14px; line-height: 1.65; margin: 0 0 14px; }
  .plate { margin: 16px 0; padding: 9px 12px; background: #FBFAF7; border: 1px solid #E4E1D9;
    font-family: ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace; font-size: 13px; letter-spacing: 0.1em; }
  .plate em { color: #C9A96E; font-style: normal; }
  button { display: inline-block; padding: 12px 22px; background: #C9A96E; color: #0B2545;
    border: 1px solid #C9A96E; border-radius: 2px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
  .cancel { display: inline-block; margin-left: 14px; font-size: 13px; color: #2C4F7C; }
  .muted { color: #2C4F7C; font-size: 12px; line-height: 1.6; }
  .warn { border-left: 2px solid #C9A96E; background: #FBFAF7; padding: 12px 14px; font-size: 13px; margin: 16px 0; }
  .danger { border-left: 2px solid #8C2F2F; }
  a { color: #2C4F7C; }
`

function renderPage(args: {
  title: string
  eyebrow: string
  heading: string
  body: string
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escapeHtml(args.title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
  <div class="bar">
    <div class="wordmark">C<span>Q</span>ST</div>
    <div class="org">Centre for Quantum Science and Technologies, IIT Mandi</div>
  </div>
  <div class="accent"></div>
  <main>
    <div class="card">
      <div class="eyebrow">${escapeHtml(args.eyebrow)}</div>
      <h1>${escapeHtml(args.heading)}</h1>
      ${args.body}
    </div>
    <p class="muted" style="margin-top:18px">
      This is an automated page from the CQST Portal. Do not forward the link it came from.
    </p>
  </main>
</body>
</html>`
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Signed links live in the URL: never cache, never leak through referrer.
      'cache-control': 'no-store, max-age=0',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}

function failureReason(reason: 'malformed' | 'bad_signature' | 'expired'): string {
  switch (reason) {
    case 'expired':
      return 'This link has expired. Sign in to the portal to review the request and decide there.'
    case 'bad_signature':
      return 'This link does not match our records. If it was copied from a message, use the original button instead.'
    case 'malformed':
      return 'This link is incomplete or not valid. Mail clients sometimes break long links across lines.'
  }
}

export async function GET(request: Request): Promise<Response> {
  const token = new URL(request.url).searchParams.get('t')
  const secret = env.signingSecret
  const portalUrl = env.appUrl

  if (!secret) {
    return htmlResponse(
      renderPage({
        title: 'Not configured',
        eyebrow: 'Configuration error',
        heading: 'Signed links are not available',
        body: `<p>The portal cannot verify action links because <code>APP_SIGNING_SECRET</code> is not set in this environment.</p>
          <p class="muted">An administrator must configure it before approval emails are sent.</p>`,
      }),
      503,
    )
  }

  if (!token) {
    return htmlResponse(
      renderPage({
        title: 'Missing token',
        eyebrow: 'Link error',
        heading: 'No action was supplied',
        body: `<p>This address needs the signed token that came with the email. Open the message and use its button.</p>
          <p><a href="${escapeHtml(portalUrl)}">Go to the portal</a></p>`,
      }),
      400,
    )
  }

  const verified = verifyToken(token, secret)
  if (!verified.ok) {
    const isExpired = verified.reason === 'expired'
    return htmlResponse(
      renderPage({
        title: 'Link cannot be used',
        eyebrow: isExpired ? 'Expired link' : 'Invalid link',
        heading: 'This link cannot be used',
        body: `<p>${escapeHtml(failureReason(verified.reason))}</p>
          <p><a href="${escapeHtml(portalUrl)}">Open the CQST Portal</a></p>`,
      }),
      isExpired ? 410 : 400,
    )
  }

  const payload = verified.payload
  const action = ACTION_LABEL[payload.d]
  const warning =
    payload.d === 'reject'
      ? `<div class="warn danger"><strong>Rejection is final.</strong> The reason you give in the portal is recorded verbatim and the applicant will see it.</div>`
      : payload.d === 'approve'
        ? `<div class="warn"><strong>This is a final decision.</strong> Once confirmed, the approval cannot be undone from email; a change must be raised as a new request.</div>`
        : `<div class="warn"><strong>The request will reopen for editing.</strong> The original submission and this decision are both preserved.</div>`

  return htmlResponse(
    renderPage({
      title: `Confirm ${action.toLowerCase()}`,
      eyebrow: 'Confirmation required',
      heading: `Confirm: ${action.toLowerCase()} this leave request`,
      body: `<p>You are about to record <strong>${escapeHtml(action)}</strong> for leave request
          <strong>${escapeHtml(payload.r)}</strong> at the <strong>${escapeHtml(stageLabel(payload.s))}</strong> stage.</p>
        <div class="plate">${escapeHtml(payload.r).split('/').join('<em>/</em>')}</div>
        <p class="muted">Link expires ${escapeHtml(expiryLabel(payload.e))}. Nothing has changed yet — this page only describes what the button will do.</p>
        ${warning}
        <form method="post" action="/api/action">
          <input type="hidden" name="t" value="${escapeHtml(token)}" />
          <button type="submit">Confirm ${escapeHtml(action.toLowerCase())}</button>
          <a class="cancel" href="${escapeHtml(portalUrl)}">Not now</a>
        </form>`,
    }),
    200,
  )
}

export async function POST(request: Request): Promise<Response> {
  const secret = env.signingSecret
  if (!secret) {
    return Response.json(
      {
        ok: false,
        verified: false,
        error: 'APP_SIGNING_SECRET is not configured; signed links cannot be verified.',
      },
      { status: 503 },
    )
  }

  const token = await readToken(request)
  if (!token) {
    return Response.json(
      { ok: false, verified: false, error: 'Missing token.' },
      { status: 400 },
    )
  }

  const verified = verifyToken(token, secret)
  if (!verified.ok) {
    return Response.json(
      { ok: false, verified: false, reason: verified.reason },
      { status: verified.reason === 'expired' ? 410 : 400 },
    )
  }

  // The signature is valid and the token is in date. The leave phase will
  // consume the nonce atomically and apply the decision here; until then this
  // endpoint deliberately changes nothing.
  return Response.json({
    ok: true,
    verified: true,
    note: 'mutation lands with the leave phase',
  })
}

async function readToken(request: Request): Promise<string | null> {
  const fromQuery = new URL(request.url).searchParams.get('t')
  if (fromQuery) return fromQuery

  try {
    const form = await request.formData()
    const value = form.get('t')
    return typeof value === 'string' && value.length > 0 ? value : null
  } catch {
    // Not form-encoded (e.g. an empty body); fall through to "missing token".
    return null
  }
}
