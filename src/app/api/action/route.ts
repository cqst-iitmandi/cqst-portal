import type { SupabaseClient } from '@supabase/supabase-js'

import {
  sha256Hex,
  verifyTokenWithSecrets,
  type ActionTokenPayload,
  type SecretSource,
} from '@/lib/crypto'
import { env } from '@/lib/env'
import { createAdminClient } from '@/lib/supabase/server'
import type { Database } from '@/types/database'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Signed action links.
 *
 * GET renders a confirmation page and MUST NOT mutate. Corporate mail scanners
 * and link previewers pre-fetch every URL in an inbox; if GET acted on the
 * token, simply receiving the email would approve the request. Mutations happen
 * exclusively on an explicit POST, which atomically consumes the single-use
 * nonce in `email_action_tokens`, verifies live authority, records the
 * hash-chained approval, advances `leave_requests`, and writes `audit_log`.
 */

const ACTION_LABEL: Record<ActionTokenPayload['d'], string> = {
  approve: 'Approve',
  reject: 'Reject',
  return: 'Return for changes',
}

const ACTION_PAST_LABEL: Record<ActionTokenPayload['d'], string> = {
  approve: 'Approved',
  reject: 'Rejected',
  return: 'Returned for changes',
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
  return stage === 2 ? 'Chairperson' : 'First-stage reviewer'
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
  label { display: block; font-size: 13px; font-weight: 600; margin: 16px 0 6px; }
  textarea { width: 100%; min-height: 84px; padding: 10px 12px; border: 1px solid #E4E1D9; border-radius: 2px;
    font: inherit; font-size: 13px; color: #0B2545; background: #FFFFFF; resize: vertical; margin-bottom: 16px; }
  button { display: inline-block; padding: 12px 22px; background: #C9A96E; color: #0B2545;
    border: 1px solid #C9A96E; border-radius: 2px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
  .cancel { display: inline-block; margin-left: 14px; font-size: 13px; color: #2C4F7C; }
  .muted { color: #2C4F7C; font-size: 12px; line-height: 1.6; }
  .warn { border-left: 2px solid #C9A96E; background: #FBFAF7; padding: 12px 14px; font-size: 13px; margin: 16px 0; }
  .danger { border-left: 2px solid #8C2F2F; }
  .ok { border-left: 2px solid #2F6B4F; background: #E7F0EA; padding: 12px 14px; font-size: 13px; margin: 16px 0; }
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

function getSigningSecrets(): string[] {
  // Exactly the current key and the one previous key. Accepting every
  // `APP_SIGNING_SECRET_V*` in the environment meant a retired secret stayed
  // valid for ever, so "rotation" never actually retired a leaked key.
  return [env.signingSecret, env.signingSecretPrevious].filter(
    (secret): secret is string => Boolean(secret),
  )
}

function verifyActionSecrets(token: string, secrets: readonly string[]) {
  const source: SecretSource = secrets.length === 1 ? (secrets[0] ?? '') : secrets
  return verifyTokenWithSecrets(token, source)
}

/**
 * Authority comes from the database. `public.can_decide_leave()` wraps the one
 * actor-parameterised authority function, so the email page cannot drift from
 * the portal: primary guide only, PI-only project stage, chair own-leave
 * exclusion and the freeze check all come from the same source (P1-2, P1-8).
 */
async function canDecide(
  admin: SupabaseClient<Database>,
  approverId: string,
  requestId: string,
): Promise<boolean> {
  const { data, error } = await admin.rpc('can_decide_leave', {
    p_request: requestId,
    p_actor: approverId,
  })
  return !error && data === true
}


export async function GET(request: Request): Promise<Response> {
  const token = new URL(request.url).searchParams.get('t')
  const secrets = getSigningSecrets()
  const portalUrl = env.appUrl

  if (secrets.length === 0 || !env.supabaseUrl || !env.supabaseSecretKey) {
    return htmlResponse(
      renderPage({
        title: 'Not configured',
        eyebrow: 'Configuration error',
        heading: 'Signed links are not available',
        body: `<p>The portal cannot verify action links because signing or server credentials are not configured in this environment.</p>
          <p class="muted">An administrator must configure them before approval emails are processed.</p>`,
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

  const verified = verifyActionSecrets(token, secrets)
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
  const admin = createAdminClient()

  const { data: tokenRow } = await admin
    .from('email_action_tokens')
    .select('id, nonce, request_id, stage, approver_id, decision, expires_at, used_at')
    .eq('nonce', payload.n)
    .maybeSingle()

  if (!tokenRow) {
    return htmlResponse(
      renderPage({
        title: 'Unknown link',
        eyebrow: 'Invalid link',
        heading: 'This link is not recognised',
        body: `<p>No matching approval token exists in our records. Open the portal to review the request.</p>
          <p><a href="${escapeHtml(portalUrl)}">Open the CQST Portal</a></p>`,
      }),
      404,
    )
  }

  if (tokenRow.used_at !== null) {
    return htmlResponse(
      renderPage({
        title: 'Link already used',
        eyebrow: 'Already processed',
        heading: 'This link has already been used',
        body: `<p>A decision was already recorded using this single-use link. Open the portal to view the current status.</p>
          <p><a href="${escapeHtml(portalUrl)}">Open the CQST Portal</a></p>`,
      }),
      410,
    )
  }

  if (
    Date.parse(tokenRow.expires_at) <= Date.now() ||
    tokenRow.stage !== payload.s ||
    tokenRow.approver_id !== payload.a ||
    tokenRow.decision !== payload.d
  ) {
    return htmlResponse(
      renderPage({
        title: 'Link cannot be used',
        eyebrow: 'Expired or mismatched link',
        heading: 'This link cannot be used',
        body: `<p>This link has expired or no longer matches the recorded approval token. Sign in to the portal to review the request.</p>
          <p><a href="${escapeHtml(portalUrl)}">Open the CQST Portal</a></p>`,
      }),
      410,
    )
  }

  const { data: leaveReq } = await admin
    .from('leave_requests')
    .select('id, ref, applicant_id, leave_type, starts_on, ends_on, total_days, status, current_stage')
    .eq('id', tokenRow.request_id)
    .maybeSingle()

  const expectedStatus = payload.s === 2 ? 'chair_review' : 'advisor_review'

  if (
    !leaveReq ||
    leaveReq.ref !== payload.r ||
    leaveReq.current_stage !== payload.s ||
    leaveReq.status !== expectedStatus
  ) {
    return htmlResponse(
      renderPage({
        title: 'Stage no longer active',
        eyebrow: 'Request moved',
        heading: 'This request is no longer awaiting this decision',
        body: `<p>Request <strong>${escapeHtml(payload.r)}</strong> has already moved past this stage, been decided, or been withdrawn.</p>
          <p><a href="${escapeHtml(portalUrl)}">Open the CQST Portal</a></p>`,
      }),
      409,
    )
  }

  const { data: approverProfile } = await admin
    .from('profiles')
    .select('status')
    .eq('id', payload.a)
    .maybeSingle()

  if (approverProfile?.status !== 'active') {
    return htmlResponse(
      renderPage({
        title: 'Account inactive',
        eyebrow: 'Access denied',
        heading: 'Your account is not active',
        body: `<p>Only active accounts can record leave decisions. Contact the CQST office if you believe this is an error.</p>
          <p><a href="${escapeHtml(portalUrl)}">Open the CQST Portal</a></p>`,
      }),
      403,
    )
  }

  const allowed = await canDecide(admin, payload.a, leaveReq.id)

  if (!allowed) {
    return htmlResponse(
      renderPage({
        title: 'Not authorised',
        eyebrow: 'Access denied',
        heading: 'You cannot decide this request',
        body: `<p>You no longer hold live approval authority for this stage, the request has moved, or leave is frozen for the applicant.</p>
          <p><a href="${escapeHtml(portalUrl)}">Open the CQST Portal</a></p>`,
      }),
      403,
    )
  }

  const action = ACTION_LABEL[payload.d]
  const commentRequired = payload.d === 'reject' || payload.d === 'return'
  const warning =
    payload.d === 'reject'
      ? `<div class="warn danger"><strong>Rejection is final.</strong> Your reason is recorded verbatim and the applicant will see it.</div>`
      : payload.d === 'approve'
        ? `<div class="warn"><strong>This is a final decision for this stage.</strong> Once confirmed, it cannot be undone from email.</div>`
        : `<div class="warn"><strong>The request will reopen for editing.</strong> The original submission and this decision are both preserved.</div>`

  return htmlResponse(
    renderPage({
      title: `Confirm ${action.toLowerCase()}`,
      eyebrow: 'Confirmation required',
      heading: `Confirm: ${action.toLowerCase()} this leave request`,
      body: `<p>You are about to record <strong>${escapeHtml(action)}</strong> for leave request
          <strong>${escapeHtml(payload.r)}</strong> at the <strong>${escapeHtml(stageLabel(payload.s))}</strong> stage
          (${escapeHtml(leaveReq.starts_on)} to ${escapeHtml(leaveReq.ends_on)}, ${escapeHtml(String(leaveReq.total_days))} days).</p>
        <div class="plate">${escapeHtml(payload.r).split('/').join('<em>/</em>')}</div>
        <p class="muted">Link expires ${escapeHtml(expiryLabel(payload.e))}. Nothing has changed yet — this page only describes what confirmation will do.</p>
        ${warning}
        <form method="post" action="/api/action">
          <input type="hidden" name="t" value="${escapeHtml(token)}" />
          <label for="comments">${commentRequired ? 'Reason / comments (required)' : 'Comments (optional)'}</label>
          <textarea id="comments" name="comments" maxlength="2000" ${commentRequired ? 'required minlength="3"' : ''} placeholder="${commentRequired ? 'Explain what needs correction or why this request is rejected.' : 'Optional note for the applicant or Chairperson.'}"></textarea>
          <button type="submit">Confirm ${escapeHtml(action.toLowerCase())}</button>
          <a class="cancel" href="${escapeHtml(portalUrl)}">Not now</a>
        </form>`,
    }),
    200,
  )
}

function wantsHtmlResponse(request: Request): boolean {
  const accept = request.headers.get('accept') ?? ''
  const contentType = request.headers.get('content-type') ?? ''
  return accept.includes('text/html') && !contentType.includes('application/json')
}

function respondPostError(
  wantsHtml: boolean,
  status: number,
  code: string,
  heading: string,
  message: string,
): Response {
  if (wantsHtml) {
    return htmlResponse(
      renderPage({
        title: heading,
        eyebrow: 'Action not applied',
        heading,
        body: `<p>${escapeHtml(message)}</p>
          <p><a href="${escapeHtml(env.appUrl)}">Open the CQST Portal</a></p>`,
      }),
      status,
    )
  }

  return Response.json(
    { ok: false, verified: false, reason: code, error: message },
    { status },
  )
}

export async function POST(request: Request): Promise<Response> {
  const wantsHtml = wantsHtmlResponse(request)
  const secrets = getSigningSecrets()

  if (secrets.length === 0 || !env.supabaseUrl || !env.supabaseSecretKey) {
    return respondPostError(
      wantsHtml,
      503,
      'not_configured',
      'Signed links are not available',
      'APP_SIGNING_SECRET or server credentials are not configured; signed links cannot be processed.',
    )
  }

  const { token, comments } = await readActionSubmission(request)
  if (!token) {
    return respondPostError(
      wantsHtml,
      400,
      'missing_token',
      'Missing token',
      'No signed action token was supplied.',
    )
  }

  const verified = verifyActionSecrets(token, secrets)
  if (!verified.ok) {
    return respondPostError(
      wantsHtml,
      verified.reason === 'expired' ? 410 : 400,
      verified.reason,
      'This link cannot be used',
      failureReason(verified.reason),
    )
  }

  const payload = verified.payload
  const trimmedComments = comments.trim().slice(0, 2000)

  if ((payload.d === 'reject' || payload.d === 'return') && trimmedComments.length < 3) {
    return respondPostError(
      wantsHtml,
      422,
      'comment_required',
      'Reason required',
      'Give at least 3 characters explaining why this request is returned or rejected.',
    )
  }

  const admin = createAdminClient()

  const { data: tokenRow } = await admin
    .from('email_action_tokens')
    .select('id, nonce, request_id, stage, approver_id, decision, expires_at, used_at')
    .eq('nonce', payload.n)
    .maybeSingle()

  if (!tokenRow) {
    return respondPostError(
      wantsHtml,
      404,
      'unknown_token',
      'Unknown link',
      'No matching approval token exists in our records.',
    )
  }

  if (tokenRow.used_at !== null) {
    return respondPostError(
      wantsHtml,
      410,
      'already_used',
      'Link already used',
      'This single-use action link has already been consumed.',
    )
  }

  if (
    Date.parse(tokenRow.expires_at) <= Date.now() ||
    tokenRow.stage !== payload.s ||
    tokenRow.approver_id !== payload.a ||
    tokenRow.decision !== payload.d
  ) {
    return respondPostError(
      wantsHtml,
      410,
      'expired',
      'This link cannot be used',
      'This token has expired or does not match our records.',
    )
  }

  const { data: leaveReq } = await admin
    .from('leave_requests')
    .select(
      'id, ref, applicant_id, leave_type, academic_year, starts_on, ends_on, total_days, status, current_stage, attempt',
    )
    .eq('id', tokenRow.request_id)
    .maybeSingle()

  const expectedStatus = payload.s === 2 ? 'chair_review' : 'advisor_review'

  if (
    !leaveReq ||
    leaveReq.ref !== payload.r ||
    (payload.s !== 1 && payload.s !== 2) ||
    leaveReq.current_stage !== payload.s ||
    leaveReq.status !== expectedStatus
  ) {
    return respondPostError(
      wantsHtml,
      409,
      'stage_mismatch',
      'Request no longer at this stage',
      'This leave request has already moved past this stage, been decided, or been withdrawn.',
    )
  }

  const { data: approverProfile } = await admin
    .from('profiles')
    .select('id, status')
    .eq('id', payload.a)
    .maybeSingle()

  if (!approverProfile || approverProfile.status !== 'active') {
    return respondPostError(
      wantsHtml,
      403,
      'inactive_approver',
      'Account inactive',
      'Only active accounts can record leave decisions.',
    )
  }

  const allowed = await canDecide(admin, payload.a, leaveReq.id)

  if (!allowed) {
    return respondPostError(
      wantsHtml,
      403,
      'forbidden',
      'Not authorised',
      'You are not authorised to decide this leave request at its current stage.',
    )
  }

  // Atomically consume the single-use nonce before recording the decision.
  const nowIso = new Date().toISOString()
  const { data: consumed } = await admin
    .from('email_action_tokens')
    .update({ used_at: nowIso })
    .eq('nonce', payload.n)
    .is('used_at', null)
    .gt('expires_at', nowIso)
    .select('id')
    .maybeSingle()

  if (!consumed) {
    return respondPostError(
      wantsHtml,
      410,
      'already_used',
      'Link already used',
      'This single-use action link was already consumed or just expired.',
    )
  }

  const ipRaw =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip')?.trim() ??
    null
  const uaRaw = request.headers.get('user-agent')?.trim() ?? null
  const ipHash = ipRaw ? sha256Hex(ipRaw) : null
  const uaHash = uaRaw ? sha256Hex(uaRaw) : null

  // The same RPC the portal uses. It re-checks authority, freeze, balance,
  // primary-guide/PI routing, writes the approval row, the audit row and the
  // stage advance in one transaction (P1-2, P1-5, P1-8). A project member's
  // single-stage PI approval closes the request here exactly as it does on the
  // portal.
  const { data: decided, error: decideError } = await admin.rpc('decide_leave', {
    p_request: leaveReq.id,
    p_decision: payload.d,
    p_comments: trimmedComments,
    p_source: 'email',
    p_actor: payload.a,
    p_ip_hash: ipHash,
    p_ua_hash: uaHash,
    p_nonce: payload.n,
  })

  if (decideError || !decided) {
    await admin
      .from('email_action_tokens')
      .update({ used_at: null })
      .eq('id', consumed.id)

    const code = (decideError as { code?: string } | null)?.code
    const message =
      (decideError as { message?: string } | null)?.message ??
      'The decision could not be recorded. Please decide in the portal.'

    if (code === '23505') {
      return respondPostError(
        wantsHtml,
        409,
        'approval_exists',
        'Decision already recorded',
        'A decision has already been recorded at this stage.',
      )
    }

    if (code === '42501' || code === '28000') {
      return respondPostError(
        wantsHtml,
        403,
        'forbidden',
        'Not authorised',
        message,
      )
    }

    return respondPostError(
      wantsHtml,
      409,
      'decision_failed',
      'Could not record decision',
      message,
    )
  }

  const decidedResult = decided as {
    status?: unknown
    current_stage?: unknown
  }
  const decidedStatus =
    typeof decidedResult.status === 'string' ? decidedResult.status : 'unknown'

  if (wantsHtml) {
    const pastLabel = ACTION_PAST_LABEL[payload.d]
    return htmlResponse(
      renderPage({
        title: `${pastLabel} — ${payload.r}`,
        eyebrow: 'Decision recorded',
        heading: `${pastLabel}: ${payload.r}`,
        body: `<div class="ok">Your decision (<strong>${escapeHtml(pastLabel)}</strong>) at the <strong>${escapeHtml(stageLabel(payload.s))}</strong> stage has been recorded and hash-chained.</div>
          <div class="plate">${escapeHtml(payload.r).split('/').join('<em>/</em>')}</div>
          <p class="muted">Current request status: <strong>${escapeHtml(decidedStatus)}</strong>.</p>
          <p><a href="${escapeHtml(env.appUrl)}/leave">Open CQST Portal</a></p>`,
      }),
      200,
    )
  }

  return Response.json({
    ok: true,
    verified: true,
    ref: payload.r,
    decision: payload.d,
    status: decidedStatus,
  })
}

async function readActionSubmission(
  request: Request,
): Promise<{ token: string | null; comments: string }> {
  const fromQuery = new URL(request.url).searchParams.get('t')
  const contentType = request.headers.get('content-type') ?? ''

  if (contentType.includes('application/json')) {
    try {
      const raw = (await request.json()) as { t?: unknown; comments?: unknown }
      const token =
        typeof raw.t === 'string' && raw.t.length > 0 ? raw.t : fromQuery
      const comments = typeof raw.comments === 'string' ? raw.comments : ''
      return { token, comments }
    } catch {
      return { token: fromQuery, comments: '' }
    }
  }

  try {
    const form = await request.formData()
    const tokenVal = form.get('t')
    const commentsVal = form.get('comments')
    const token =
      typeof tokenVal === 'string' && tokenVal.length > 0 ? tokenVal : fromQuery
    const comments = typeof commentsVal === 'string' ? commentsVal : ''
    return { token, comments }
  } catch {
    return { token: fromQuery, comments: '' }
  }
}
