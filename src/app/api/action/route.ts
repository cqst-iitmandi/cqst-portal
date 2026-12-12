import type { SupabaseClient } from '@supabase/supabase-js'

import {
  hashChain,
  sha256Hex,
  verifyTokenWithSecrets,
  type ActionTokenPayload,
  type SecretSource,
} from '@/lib/crypto'
import { env } from '@/lib/env'
import { isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'
import type { Database, Json, TablesUpdate } from '@/types/database'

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

function isLiveGrant(expiresAt: string | null): boolean {
  if (expiresAt === null) return true
  const ms = Date.parse(expiresAt)
  return Number.isFinite(ms) && ms > Date.now()
}

function academicYearForIsoDate(isoDate: string): string {
  const parsed = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`)
  const d = Number.isNaN(parsed.getTime()) ? new Date() : parsed
  const year = d.getUTCMonth() >= 7 ? d.getUTCFullYear() : d.getUTCFullYear() - 1
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`
}

function isScopeAllowedForStudent(scope: Json, studentId: string): boolean {
  if (scope === null || typeof scope !== 'object' || Array.isArray(scope)) {
    return false
  }
  const entries = Object.entries(scope)
  if (entries.length === 0) return true
  const group = (scope as Record<string, Json | undefined>).advisor_group
  return group === studentId
}

async function hasActiveChairDelegation(
  admin: SupabaseClient<Database>,
  delegateId: string,
  today: string,
): Promise<boolean> {
  const { data: delegations } = await admin
    .from('leave_delegations')
    .select('delegator_id, ends_on')
    .eq('delegate_id', delegateId)
    .is('revoked_at', null)
    .lte('starts_on', today)

  const delegatorIds = (delegations ?? [])
    .filter((row) => row.ends_on === null || row.ends_on >= today)
    .map((row) => row.delegator_id)

  if (delegatorIds.length === 0) return false

  const { data: chairRoles } = await admin
    .from('user_roles')
    .select('user_id, expires_at')
    .in('user_id', delegatorIds)
    .eq('role_key', 'chair')

  return (chairRoles ?? []).some((row) => isLiveGrant(row.expires_at))
}

async function checkApproverAuthority(
  admin: SupabaseClient<Database>,
  approverId: string,
  applicantId: string,
  stage: number,
): Promise<{ allowed: boolean; approverRole: RoleKey | null; reason?: string }> {
  if (approverId === applicantId) {
    return {
      allowed: false,
      approverRole: null,
      reason: 'You cannot decide your own leave request.',
    }
  }

  const { data: approverRoleRows } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', approverId)

  const approverRoles = [
    ...new Set(
      (approverRoleRows ?? [])
        .filter((row) => isLiveGrant(row.expires_at))
        .map((row) => row.role_key)
        .filter(isRoleKey),
    ),
  ].sort((a, b) => ROLES[b].rank - ROLES[a].rank)

  const approverRole: RoleKey | null = approverRoles[0] ?? null
  const today = new Date().toISOString().slice(0, 10)

  if (stage === 2) {
    if (approverRoles.includes('chair') || approverRoles.includes('super_admin')) {
      return { allowed: true, approverRole }
    }
    const chairDelegate = await hasActiveChairDelegation(admin, approverId, today)
    return chairDelegate
      ? { allowed: true, approverRole }
      : {
          allowed: false,
          approverRole,
          reason: 'Only the Chairperson or an active Chair delegate can decide stage 2.',
        }
  }

  if (stage !== 1) {
    return {
      allowed: false,
      approverRole,
      reason: 'This leave stage cannot be decided from email.',
    }
  }

  const { data: applicantFacultyRows } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', applicantId)
    .in('role_key', ['prof', 'office'])

  const applicantIsFaculty = (applicantFacultyRows ?? []).some((row) =>
    isLiveGrant(row.expires_at),
  )

  if (applicantIsFaculty) {
    const facultyAllowed = approverRoles.some(
      (role) => role === 'office' || role === 'chair' || role === 'super_admin',
    )
    return facultyAllowed
      ? { allowed: true, approverRole }
      : {
          allowed: false,
          approverRole,
          reason: 'Only the CQST office or Chairperson can review this faculty request.',
        }
  }

  if (approverRoles.includes('chair') || approverRoles.includes('super_admin')) {
    return { allowed: true, approverRole }
  }

  const { data: advisorRows } = await admin
    .from('advisor_assignments')
    .select('advisor_id, effective_to')
    .eq('student_id', applicantId)
    .lte('effective_from', today)

  const activeAdvisorIds = (advisorRows ?? [])
    .filter((row) => row.effective_to === null || row.effective_to >= today)
    .map((row) => row.advisor_id)

  if (activeAdvisorIds.includes(approverId)) {
    return { allowed: true, approverRole }
  }

  if (activeAdvisorIds.length > 0) {
    const { data: advisorDelegations } = await admin
      .from('leave_delegations')
      .select('scope, ends_on')
      .in('delegator_id', activeAdvisorIds)
      .eq('delegate_id', approverId)
      .is('revoked_at', null)
      .lte('starts_on', today)

    const isAdvisorDelegate = (advisorDelegations ?? []).some(
      (row) =>
        (row.ends_on === null || row.ends_on >= today) &&
        isScopeAllowedForStudent(row.scope, applicantId),
    )

    if (isAdvisorDelegate) {
      return { allowed: true, approverRole }
    }
  }

  const chairDelegate = await hasActiveChairDelegation(admin, approverId, today)
  return chairDelegate
    ? { allowed: true, approverRole }
    : {
        allowed: false,
        approverRole,
        reason: 'You are not currently authorised to decide this request at stage 1.',
      }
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

  const authority = await checkApproverAuthority(
    admin,
    payload.a,
    leaveReq.applicant_id,
    payload.s,
  )

  if (!authority.allowed) {
    return htmlResponse(
      renderPage({
        title: 'Not authorised',
        eyebrow: 'Access denied',
        heading: 'You cannot decide this request',
        body: `<p>${escapeHtml(authority.reason ?? 'You no longer hold approval authority for this stage.')}</p>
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

  const authority = await checkApproverAuthority(
    admin,
    payload.a,
    leaveReq.applicant_id,
    payload.s,
  )

  if (!authority.allowed) {
    return respondPostError(
      wantsHtml,
      403,
      'forbidden',
      'Not authorised',
      authority.reason ?? 'You are not authorised to decide this leave request.',
    )
  }

  // Stage 2 approval: verify leave balance for quota-consuming types.
  if (payload.d === 'approve' && payload.s === 2) {
    const { data: leaveTypeRow } = await admin
      .from('leave_types')
      .select('counts_against_quota')
      .eq('key', leaveReq.leave_type)
      .maybeSingle()

    const countsAgainstQuota = leaveTypeRow?.counts_against_quota ?? true
    if (countsAgainstQuota) {
      const year = leaveReq.academic_year ?? academicYearForIsoDate(leaveReq.starts_on)
      const { data: balanceRow } = await admin
        .from('leave_balances')
        .select('entitled_days, used_days, carry_forward_days')
        .eq('user_id', leaveReq.applicant_id)
        .eq('academic_year', year)
        .maybeSingle()

      const entitled = balanceRow ? Number(balanceRow.entitled_days) : 30
      const carry = balanceRow ? Number(balanceRow.carry_forward_days) : 0
      const used = balanceRow ? Number(balanceRow.used_days) : 0

      if (used + Number(leaveReq.total_days) > entitled + carry) {
        return respondPostError(
          wantsHtml,
          409,
          'insufficient_balance',
          'Insufficient leave balance',
          'The applicant does not have enough available quota to approve this request.',
        )
      }
    }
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

  const { data: prevApproval } = await admin
    .from('leave_approvals')
    .select('signature_hash')
    .eq('request_id', leaveReq.id)
    .order('seq', { ascending: false })
    .limit(1)
    .maybeSingle()

  const evidenceDigest = hashChain(prevApproval?.signature_hash ?? null, {
    requestId: leaveReq.id,
    stage: payload.s,
    attempt: leaveReq.attempt,
    approverId: payload.a,
    decision: payload.d,
    comments: trimmedComments || null,
    decidedAt: nowIso,
    source: 'email',
  })

  const { data: approvalRow, error: approvalError } = await admin
    .from('leave_approvals')
    .insert({
      request_id: leaveReq.id,
      stage: payload.s,
      attempt: leaveReq.attempt,
      approver_id: payload.a,
      approver_role: authority.approverRole,
      decision: payload.d,
      comments: trimmedComments.length > 0 ? trimmedComments : null,
      decided_at: nowIso,
      ip_hash: ipHash,
      ua_hash: uaHash,
      source: 'email',
    })
    .select('id, signature_hash')
    .single()

  if (approvalError || !approvalRow) {
    await admin
      .from('email_action_tokens')
      .update({ used_at: null })
      .eq('id', consumed.id)

    return respondPostError(
      wantsHtml,
      approvalError?.code === '23505' ? 409 : 500,
      'approval_failed',
      'Could not record decision',
      approvalError?.code === '23505'
        ? 'A decision has already been recorded at this stage.'
        : 'The decision could not be recorded. Please decide in the portal.',
    )
  }

  let advance: TablesUpdate<'leave_requests'>
  if (payload.d === 'approve') {
    advance =
      payload.s === 1
        ? { status: 'chair_review', current_stage: 2 }
        : { status: 'approved', current_stage: 2, decided_at: nowIso }
  } else if (payload.d === 'return') {
    advance = { status: 'returned' }
  } else {
    advance = { status: 'rejected', decided_at: nowIso }
  }

  const { data: updatedReq, error: updateError } = await admin
    .from('leave_requests')
    .update(advance)
    .eq('id', leaveReq.id)
    .eq('status', expectedStatus)
    .eq('current_stage', payload.s)
    .select('id, status, current_stage')
    .maybeSingle()

  if (updateError || !updatedReq) {
    await admin.from('leave_approvals').delete().eq('id', approvalRow.id)
    await admin
      .from('email_action_tokens')
      .update({ used_at: null })
      .eq('id', consumed.id)

    return respondPostError(
      wantsHtml,
      409,
      'update_conflict',
      'Could not advance request',
      'The leave request changed while this decision was being saved. Open the portal to check its status.',
    )
  }

  const { error: auditError } = await admin.from('audit_log').insert({
    actor_id: payload.a,
    actor_role: authority.approverRole,
    action: 'leave.decide.email',
    entity_type: 'leave_request',
    entity_id: leaveReq.id,
    before: { status: leaveReq.status, current_stage: leaveReq.current_stage },
    after: {
      status: updatedReq.status,
      current_stage: updatedReq.current_stage,
      decision: payload.d,
      stage: payload.s,
      nonce: payload.n,
      evidence_digest: evidenceDigest,
      approval_signature: approvalRow.signature_hash,
    },
    ip_hash: ipHash,
    ua_hash: uaHash,
  })

  if (auditError) {
    console.error('email decision audit write failed:', auditError.message)
    return respondPostError(
      wantsHtml,
      500,
      'audit_failed',
      'Decision saved, but evidence entry failed',
      `The decision was recorded, but the hash-chained audit entry could not be written (${auditError.message}). Contact the office and quote reference ${payload.r}.`,
    )
  }

  if (wantsHtml) {
    const pastLabel = ACTION_PAST_LABEL[payload.d]
    return htmlResponse(
      renderPage({
        title: `${pastLabel} — ${payload.r}`,
        eyebrow: 'Decision recorded',
        heading: `${pastLabel}: ${payload.r}`,
        body: `<div class="ok">Your decision (<strong>${escapeHtml(pastLabel)}</strong>) at the <strong>${escapeHtml(stageLabel(payload.s))}</strong> stage has been recorded and hash-chained.</div>
          <div class="plate">${escapeHtml(payload.r).split('/').join('<em>/</em>')}</div>
          <p class="muted">Current request status: <strong>${escapeHtml(updatedReq.status)}</strong>.</p>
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
    status: updatedReq.status,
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
