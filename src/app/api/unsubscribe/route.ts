import { appDisplayName, appShortName } from '@/lib/branding'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import { clientAddress, enforceRateLimit } from '@/server/security/rate-limit'
import {
  applyRoutineUnsubscribe,
  verifyUnsubscribeLink,
} from '@/server/email/unsubscribe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * One-click unsubscribe (RFC 8058).
 *
 * GET only describes the action: corporate mail gateways and link scanners
 * pre-fetch every URL, so a GET must never change a preference. A person clicks
 * the button (or a mail client posts `List-Unsubscribe=One-Click`) and the POST
 * applies the opt-out through the signed token, without a portal session.
 *
 * The token grants nothing except switching the named person's routine mail
 * off. Decision, security and statutory mail keeps sending; the policy engine
 * ignores the routine flag for those classes.
 */

const PAGE_STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #FBFAF7; color: #0B2545;
    font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
  .bar { background: #0B2545; padding: 22px 24px; }
  .wordmark { color: #FFFFFF; font-size: 19px; font-weight: 700; letter-spacing: 0.18em; }
  .org { margin-top: 6px; color: #B6C6DA; font-size: 11px; letter-spacing: 0.02em; }
  .accent { height: 3px; background: #C9A96E; }
  main { max-width: 560px; margin: 0 auto; padding: 32px 20px 64px; }
  .card { background: #FFFFFF; border: 1px solid #E4E1D9; padding: 28px; }
  .eyebrow { font-family: ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace; font-size: 10px;
    letter-spacing: 0.16em; text-transform: uppercase; color: #A9873F; }
  h1 { font-size: 22px; font-weight: 600; line-height: 1.3; margin: 10px 0 18px; letter-spacing: -0.01em; }
  p { font-size: 14px; line-height: 1.65; margin: 0 0 14px; }
  button { display: inline-block; padding: 12px 22px; background: #C9A96E; color: #0B2545;
    border: 1px solid #C9A96E; border-radius: 2px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
  .muted { color: #2C4F7C; font-size: 12px; line-height: 1.6; }
  .ok { border-left: 2px solid #2F6B4F; background: #E7F0EA; padding: 12px 14px; font-size: 13px; margin: 16px 0; }
  a { color: #2C4F7C; }
`

function renderPage(input: {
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
<title>${escapeHtml(input.title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
  <div class="bar">
    <div class="wordmark">${escapeHtml(appShortName())}</div>
    <div class="org">${escapeHtml(appDisplayName())}</div>
  </div>
  <div class="accent"></div>
  <main>
    <div class="card">
      <div class="eyebrow">${escapeHtml(input.eyebrow)}</div>
      <h1>${escapeHtml(input.heading)}</h1>
      ${input.body}
    </div>
    <p class="muted" style="margin-top:18px">
      This page is automated. Do not forward the link it came from.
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
      // The token is in the URL: never cache it and never leak it as referrer.
      'cache-control': 'no-store, max-age=0',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}

function failureMessage(): string {
  // One wording for malformed, forged and expired links. The response must not
  // tell a caller which case they hit: distinguishing "expired" from "does not
  // match" turns the endpoint into an oracle for tokens that were once valid.
  return 'This unsubscribe link is not valid or has expired. Open the newest message from the portal and use its link, or sign in and change the setting in notification preferences.'
}

/**
 * JSON error envelope for the POST path. Every response is `no-store`: the URL
 * carries a token, so nothing about it may be stored by a proxy or a browser.
 */
function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store, max-age=0',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}

function tokenFromRequest(request: Request): string | null {
  const query = new URL(request.url).searchParams.get('t')
  if (query) return query
  return null
}

export async function GET(request: Request): Promise<Response> {
  const token = tokenFromRequest(request)
  if (!token) {
    return htmlResponse(
      renderPage({
        title: 'Missing link',
        eyebrow: 'Unsubscribe',
        heading: 'No unsubscribe token was supplied',
        body: `<p>Open the unsubscribe link from the message again, or change the setting in the portal.</p>
          <p><a href="${escapeHtml(env.appUrl)}/settings#notifications">Open notification settings</a></p>`,
      }),
      400,
    )
  }

  const verified = verifyUnsubscribeLink(token)
  if (!verified.ok) {
    return htmlResponse(
      renderPage({
        title: 'Link cannot be used',
        eyebrow: 'Invalid link',
        heading: 'This unsubscribe link cannot be used',
        body: `<p>${escapeHtml(failureMessage())}</p>
          <p><a href="${escapeHtml(env.appUrl)}/settings#notifications">Open notification settings</a></p>`,
      }),
      400,
    )
  }

  // GET describes, POST acts. A mail scanner that fetches this URL changes
  // nothing.
  return htmlResponse(
    renderPage({
      title: 'Unsubscribe from routine email',
      eyebrow: 'Unsubscribe',
      heading: 'Stop routine email?',
      body: `<p>This switches off email for routine notices: approvals waiting, bookings, meetings, announcements and digests.</p>
        <p><strong>Formal decisions and security alerts will still be emailed</strong>, because those are the record and the account-safety channel.</p>
        <form method="post" action="/api/unsubscribe">
          <input type="hidden" name="t" value="${escapeHtml(token)}" />
          <button type="submit">Unsubscribe from routine email</button>
        </form>
        <p class="muted" style="margin-top:16px">
          You can turn individual categories back on in the portal:
          <a href="${escapeHtml(env.appUrl)}/settings#notifications">notification settings</a>.
        </p>`,
    }),
  )
}

function wantsHtml(request: Request): boolean {
  const accept = request.headers.get('accept') ?? ''
  const contentType = request.headers.get('content-type') ?? ''
  return accept.includes('text/html') && !contentType.includes('application/json')
}

async function readPostToken(request: Request): Promise<string | null> {
  const query = tokenFromRequest(request)
  const contentType = request.headers.get('content-type') ?? ''

  if (contentType.includes('application/json')) {
    try {
      const raw = (await request.json()) as { t?: unknown; token?: unknown }
      const value =
        typeof raw.t === 'string'
          ? raw.t
          : typeof raw.token === 'string'
            ? raw.token
            : null
      return value ?? query
    } catch {
      return query
    }
  }

  try {
    const form = await request.formData()
    const value = form.get('t') ?? form.get('token')
    return typeof value === 'string' && value.length > 0 ? value : query
  } catch {
    // RFC 8058 sends `List-Unsubscribe=One-Click` with the token in the URL;
    // an empty or unparseable body is normal and the query carries the token.
    return query
  }
}

export async function POST(request: Request): Promise<Response> {
  const html = wantsHtml(request)
  const address = await clientAddress()
  const allowed = await enforceRateLimit('email-unsubscribe', address, 10, 60)
  if (!allowed) {
    return html
      ? htmlResponse(
          renderPage({
            title: 'Too many requests',
            eyebrow: 'Unsubscribe',
            heading: 'Please try again shortly',
            body: `<p>Too many unsubscribe requests arrived from this address. Wait a minute and try again.</p>`,
          }),
          429,
        )
      : jsonResponse({ ok: false, error: 'Too many requests.' }, 429)
  }

  const token = await readPostToken(request)
  if (!token) {
    return html
      ? htmlResponse(
          renderPage({
            title: 'Missing link',
            eyebrow: 'Unsubscribe',
            heading: 'No unsubscribe token was supplied',
            body: `<p>Open the unsubscribe link from the message again.</p>`,
          }),
          400,
        )
      : jsonResponse({ ok: false, error: 'Missing token.' }, 400)
  }

  const verified = verifyUnsubscribeLink(token)
  if (!verified.ok) {
    // Neutral for malformed, forged and expired alike: the caller learns
    // nothing about which tokens ever existed (see `failureMessage`).
    return html
      ? htmlResponse(
          renderPage({
            title: 'Link cannot be used',
            eyebrow: 'Invalid link',
            heading: 'This unsubscribe link cannot be used',
            body: `<p>${escapeHtml(failureMessage())}</p>`,
          }),
          400,
        )
      : jsonResponse({ ok: false, error: failureMessage() }, 400)
  }

  const result = await applyRoutineUnsubscribe({
    userId: verified.payload.u,
    source: html ? 'link' : 'one-click',
  })

  if (!result.ok) {
    return html
      ? htmlResponse(
          renderPage({
            title: 'Could not unsubscribe',
            eyebrow: 'Unsubscribe',
            heading: 'The setting could not be changed',
            body: `<p>The portal could not record the opt-out. Sign in and change it in notification settings, or contact the office.</p>
              <p><a href="${escapeHtml(env.appUrl)}/settings#notifications">Open notification settings</a></p>`,
          }),
          500,
        )
      : jsonResponse(
          { ok: false, error: 'The setting could not be changed.' },
          500,
        )
  }

  if (html) {
    return htmlResponse(
      renderPage({
        title: 'Unsubscribed',
        eyebrow: 'Unsubscribe',
        heading: 'Routine email is off',
        body: `<div class="ok">${result.alreadyOff ? 'Routine email was already off for this address.' : 'You will no longer receive routine email at this address.'}</div>
          <p>Formal decisions and security alerts will still be sent to you.</p>
          <p><a href="${escapeHtml(env.appUrl)}/settings#notifications">Change individual categories</a></p>`,
      }),
    )
  }

  return new Response('Unsubscribed.', {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store, max-age=0',
      'referrer-policy': 'no-referrer',
    },
  })
}
