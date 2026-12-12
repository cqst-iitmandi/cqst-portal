'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { requestCategoryLabel, requestStatusLabel } from '@/components/requests/copy'
import { requestDay, requestMoney } from '@/components/requests/format'
import { env } from '@/lib/env'
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'
import { hasAnyRole, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession, type SessionUser } from '@/server/auth/session'
import { brandedEmail } from '@/server/email/brand'
import { queueAndSendEmail } from '@/server/email/queue'

/**
 * Arrangement / procurement requests to the CQST office.
 *
 * Any active CQST member raises a request; any member records support on it
 * (one row each, guarded by the unique key); the office, the chair or a super
 * admin decides. Reads and writes use the user client so RLS stays the
 * authority — the service client is reached only for lookups the member cannot
 * read (other people's roles) and for notification mail.
 */

export type OfficeRequestActionResult =
  | { ok: true; message: string; id?: string; ref?: string }
  | { ok: false; message: string }

const UUID = z.uuid('Choose a valid request.')
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const OFFICE_EMAIL_CAP = 10
const DECIDER_ROLES: readonly RoleKey[] = ['office', 'chair', 'super_admin']
const CATEGORIES = ['arrangement', 'procurement', 'maintenance', 'it', 'other'] as const

const blank = (value: unknown): unknown =>
  value === null || (typeof value === 'string' && value.trim() === '') ? undefined : value

/** `2026-02-30` matches ISO_DATE but is not a day that exists. */
function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

const createRequestSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Give the request a short title (at least 3 characters).')
    .max(200, 'Keep the title under 200 characters.'),
  description: z
    .string()
    .trim()
    .min(10, 'Describe what is needed (at least 10 characters).')
    .max(8000, 'Keep the description under 8000 characters.'),
  category: z.enum(CATEGORIES, 'Choose a category.'),
  neededBy: z.preprocess(
    blank,
    z
      .string()
      .regex(ISO_DATE, 'Use a date as YYYY-MM-DD.')
      .refine(isRealDate, 'That date does not exist.')
      .optional(),
  ),
  estimatedCost: z.preprocess(
    blank,
    z.coerce
      .number()
      .nonnegative('The estimate cannot be negative.')
      .max(99_999_999_999.99, 'That estimate is too large.')
      .optional(),
  ),
  currency: z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, e.g. INR.'))
    .default('INR'),
  justification: z.preprocess(
    blank,
    z.string().trim().max(4000, 'Keep the justification under 4000 characters.').optional(),
  ),
})

const supportSchema = z.object({
  requestId: UUID,
  comment: z.preprocess(
    blank,
    z.string().trim().max(1000, 'Keep the comment under 1000 characters.').optional(),
  ),
})

const withdrawSchema = z.object({ requestId: UUID })
const cancelSchema = z.object({ requestId: UUID })

const decideSchema = z
  .object({
    requestId: UUID,
    status: z.enum(
      ['under_review', 'approved', 'rejected', 'fulfilled'],
      'Choose a decision.',
    ),
    note: z.preprocess(
      blank,
      z.string().trim().max(2000, 'Keep the note under 2000 characters.').optional(),
    ),
  })
  .superRefine((value, ctx) => {
    if (value.status === 'rejected' && (value.note?.length ?? 0) < 5) {
      ctx.addIssue({
        code: 'custom',
        path: ['note'],
        message: 'Give a reason of at least 5 characters when rejecting.',
      })
    }
  })

type MemberGate =
  | { ok: true; session: SessionUser }
  | { ok: false; message: string }

/**
 * Active account whose org membership (or default org) is CQST — the portal
 * account and CQST membership are not the same thing (SPS/SCEE/SMSS members
 * also sign in). Membership is the authority; the free-text `affiliation`
 * column is display-only and is not consulted.
 */
async function requireCqstMember(): Promise<MemberGate> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Sign in to raise or support a request.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active CQST members can use the request ledger.' }
  }

  const belongsToCqst =
    session.orgs.some((org) => org.code.trim().toUpperCase() === 'CQST') ||
    (session.orgCode?.trim().toUpperCase() ?? '') === 'CQST'

  if (!belongsToCqst) {
    return {
      ok: false,
      message: 'Only CQST members can raise or support requests to the office.',
    }
  }

  return { ok: true, session }
}

async function requireDecider(): Promise<MemberGate> {
  const gate = await requireCqstMember()
  if (!gate.ok) return gate

  if (!hasAnyRole(gate.session.roles, DECIDER_ROLES)) {
    return {
      ok: false,
      message: 'Only the office, the chair or a super administrator may decide a request.',
    }
  }

  return gate
}

function revalidateRequest(requestId: string): void {
  revalidatePath('/requests')
  revalidatePath(`/requests/${requestId}`)
  revalidatePath('/admin/requests')
}

function databaseMessage(
  error: { code?: string; message: string } | null,
  fallback: string,
): string {
  if (!error) return fallback
  if (error.code === '23503') return 'That request no longer exists.'
  if (error.code === '23514') return 'The database rejected these values.'
  if (error.code === '42501' || /row-level security/i.test(error.message)) {
    return 'Your account cannot make this change.'
  }
  return fallback
}

/** `CQST/REQ/2026/0001` is already a full tag; a bare number still tags cleanly. */
function subjectTag(ref: string): string {
  return ref.startsWith('CQST/') ? `[${ref}]` : `[CQST/REQ/${ref}]`
}

/** A title must not inject line breaks into a subject header. */
function subjectSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').slice(0, 120)
}

interface MailRecipient {
  email: string
  name: string
}

function dedupeRecipients(rows: readonly MailRecipient[]): MailRecipient[] {
  const seen = new Set<string>()
  const recipients: MailRecipient[] = []

  for (const row of rows) {
    const key = row.email.trim().toLowerCase()
    if (key.length === 0 || seen.has(key)) continue
    seen.add(key)
    recipients.push({ email: row.email, name: row.name })
  }

  return recipients
}

/** Live `office` grants, active accounts, deduplicated and capped. */
async function loadOfficeRecipients(): Promise<MailRecipient[]> {
  const admin = createAdminClient()
  const now = Date.now()

  const { data: grants } = await admin
    .from('user_roles')
    .select('user_id, expires_at')
    .eq('role_key', 'office')

  const ids = [
    ...new Set(
      (grants ?? [])
        .filter((grant) => grant.expires_at === null || Date.parse(grant.expires_at) > now)
        .map((grant) => grant.user_id),
    ),
  ]
  if (ids.length === 0) return []

  const { data: profiles } = await admin
    .from('profiles')
    .select('id, email, full_name')
    .in('id', ids)
    .eq('status', 'active')

  return dedupeRecipients(
    (profiles ?? []).map((profile) => ({ email: profile.email, name: profile.full_name })),
  ).slice(0, OFFICE_EMAIL_CAP)
}

async function loadMember(userId: string): Promise<MailRecipient | null> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('email, full_name')
    .eq('id', userId)
    .maybeSingle()

  if (!data) return null
  return { email: data.email, name: data.full_name }
}

/** Members who recorded support, minus the requester who is mailed separately. */
async function loadSupporterRecipients(
  requestId: string,
  excludeUserId: string,
): Promise<MailRecipient[]> {
  const admin = createAdminClient()
  const { data: support } = await admin
    .from('office_request_supporters')
    .select('user_id')
    .eq('request_id', requestId)

  const ids = [
    ...new Set(
      (support ?? []).map((row) => row.user_id).filter((id) => id !== excludeUserId),
    ),
  ]
  if (ids.length === 0) return []

  const { data: profiles } = await admin
    .from('profiles')
    .select('email, full_name')
    .in('id', ids)
    .eq('status', 'active')

  return dedupeRecipients(
    (profiles ?? []).map((profile) => ({ email: profile.email, name: profile.full_name })),
  )
}

async function sendMailSafe(args: {
  to: MailRecipient[]
  subject: string
  text: string
  html: string
  entityId: string
  template: string
}): Promise<void> {
  if (args.to.length === 0) return
  try {
    await queueAndSendEmail({
      to: args.to.map((recipient) => ({ email: recipient.email, name: recipient.name })),
      subject: args.subject,
      text: args.text,
      html: args.html,
      template: args.template,
      entityType: 'office_request',
      entityId: args.entityId,
    })
  } catch (error) {
    // Notification is best effort: the ledger row is what matters.
    console.error('office request email failed:', error)
  }
}

async function writeAudit(
  actor: SessionUser,
  action: string,
  entityId: string,
  before: Record<string, string | null> | null,
  after: Record<string, string | null>,
): Promise<void> {
  try {
    const admin = createAdminClient()
    const { error } = await admin.from('audit_log').insert({
      actor_id: actor.id,
      actor_role: actor.primaryRole,
      action,
      entity_type: 'office_request',
      entity_id: entityId,
      before,
      after,
    })
    if (error) console.error(`${action} audit write failed:`, error.message)
  } catch (error) {
    console.error(`${action} audit write failed:`, error)
  }
}

// ── Create ───────────────────────────────────────────────────────────────────

export async function createOfficeRequestAction(
  input: unknown,
): Promise<OfficeRequestActionResult> {
  const gate = await requireCqstMember()
  if (!gate.ok) return gate

  const parsed = createRequestSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const data = parsed.data
  const session = gate.session
  const supabase = await createClient()

  const { data: created, error } = await supabase
    .from('office_requests')
    .insert({
      title: data.title,
      description: data.description,
      category: data.category,
      requested_by: session.id,
      needed_by: data.neededBy ?? null,
      estimated_cost: data.estimatedCost ?? null,
      currency: data.currency,
      justification: data.justification ?? null,
      status: 'open',
    })
    .select('id, ref, title, category')
    .maybeSingle()

  if (error || !created) {
    return {
      ok: false,
      message: databaseMessage(error, 'Could not raise the request.'),
    }
  }

  const ref = created.ref ?? created.id.slice(0, 8)

  await writeAudit(session, 'office_request.create', created.id, null, {
    ref,
    status: 'open',
    category: created.category,
  })

  const recipients = await loadOfficeRecipients().catch(() => [])
  const text = [
    `${session.fullName} raised a ${requestCategoryLabel(created.category).toLowerCase()} request.`,
    '',
    `Reference: ${ref}`,
    `Title: ${created.title}`,
    data.neededBy ? `Needed by: ${requestDay(data.neededBy)}` : null,
    data.estimatedCost !== undefined
      ? `Estimated cost: ${requestMoney(data.estimatedCost, data.currency)}`
      : null,
    '',
    data.description,
    '',
    data.justification ? `Justification: ${data.justification}` : null,
    data.justification ? '' : null,
    `Open: ${env.appUrl}/requests/${created.id}`,
    '',
    'CQST, IIT Mandi',
  ]
    .filter((line): line is string => line !== null)
    .join('\n')

  const html = brandedEmail(
    `<p><strong>${escapeHtml(session.fullName)}</strong> raised a ` +
      `<strong>${escapeHtml(requestCategoryLabel(created.category))}</strong> request.</p>` +
      `<p><strong>${escapeHtml(created.title)}</strong><br>` +
      `<span style="font-size:12px;color:#5c6470">${escapeHtml(ref)}` +
      (data.neededBy ? ` &middot; needed by ${escapeHtml(requestDay(data.neededBy))}` : '') +
      (data.estimatedCost !== undefined
        ? ` &middot; estimate ${escapeHtml(requestMoney(data.estimatedCost, data.currency))}`
        : '') +
      `</span></p>` +
      `<p>${escapeHtmlMultiline(data.description)}</p>` +
      (data.justification
        ? `<p><em>Justification:</em><br>${escapeHtmlMultiline(data.justification)}</p>`
        : ''),
    {
      eyebrow: 'New office request',
      action: { label: 'Review the request', url: `${env.appUrl}/requests/${created.id}` },
    },
  )

  await sendMailSafe({
    to: recipients,
    subject: `${subjectTag(ref)} New ${created.category} request: ${subjectSafe(created.title)}`,
    text,
    html,
    entityId: created.id,
    template: 'office_request.created',
  })

  revalidateRequest(created.id)
  return { ok: true, message: `Request ${ref} sent to the office.`, id: created.id, ref }
}

// ── Support ──────────────────────────────────────────────────────────────────

export async function supportOfficeRequestAction(
  input: unknown,
): Promise<OfficeRequestActionResult> {
  const gate = await requireCqstMember()
  if (!gate.ok) return gate

  const parsed = supportSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const session = gate.session
  const supabase = await createClient()

  const { data: request } = await supabase
    .from('office_requests')
    .select('id, ref, title, status, requested_by')
    .eq('id', parsed.data.requestId)
    .maybeSingle()

  if (!request) return { ok: false, message: 'That request no longer exists.' }
  if (request.status !== 'open' && request.status !== 'under_review') {
    return {
      ok: false,
      message: 'This request is already decided; support can no longer be recorded.',
    }
  }

  const { error } = await supabase.from('office_request_supporters').insert({
    request_id: request.id,
    user_id: session.id,
    comment: parsed.data.comment ?? null,
  })

  if (error) {
    if (error.code === '23505') {
      return { ok: false, message: 'You have already recorded support for this request.' }
    }
    return { ok: false, message: databaseMessage(error, 'Could not record your support.') }
  }

  const requester = await loadMember(request.requested_by).catch(() => null)
  if (requester) {
    const ref = request.ref ?? request.id.slice(0, 8)
    const comment = parsed.data.comment

    const text = [
      `${session.fullName} recorded support for your request.`,
      '',
      `Reference: ${ref}`,
      `Title: ${request.title}`,
      comment ? `Comment: ${comment}` : 'No comment left.',
      '',
      `Open: ${env.appUrl}/requests/${request.id}`,
      '',
      'CQST, IIT Mandi',
    ].join('\n')

    const html = brandedEmail(
      `<p><strong>${escapeHtml(session.fullName)}</strong> recorded support for your request ` +
        `<strong>${escapeHtml(request.title)}</strong> (${escapeHtml(ref)}).</p>` +
        (comment ? `<p><em>Comment:</em><br>${escapeHtmlMultiline(comment)}</p>` : ''),
      {
        eyebrow: 'Support recorded',
        action: { label: 'Open the request', url: `${env.appUrl}/requests/${request.id}` },
      },
    )

    await sendMailSafe({
      to: [requester],
      subject: `${subjectTag(ref)} ${subjectSafe(session.fullName)} supports your request`,
      text,
      html,
      entityId: request.id,
      template: 'office_request.support',
    })
  }

  revalidateRequest(request.id)
  return { ok: true, message: 'Your support is recorded.' }
}

export async function withdrawSupportAction(
  input: unknown,
): Promise<OfficeRequestActionResult> {
  const gate = await requireCqstMember()
  if (!gate.ok) return gate

  const parsed = withdrawSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const { data: removed, error } = await supabase
    .from('office_request_supporters')
    .delete()
    .eq('request_id', parsed.data.requestId)
    .eq('user_id', gate.session.id)
    .select('id')

  if (error) {
    return { ok: false, message: databaseMessage(error, 'Could not withdraw your support.') }
  }

  if (!removed || removed.length === 0) {
    return { ok: false, message: 'You were not recorded as supporting this request.' }
  }

  revalidateRequest(parsed.data.requestId)
  return { ok: true, message: 'Your support was withdrawn.' }
}

// ── Decide ───────────────────────────────────────────────────────────────────

export async function decideOfficeRequestAction(
  input: unknown,
): Promise<OfficeRequestActionResult> {
  const gate = await requireDecider()
  if (!gate.ok) return gate

  const parsed = decideSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the decision.' }
  }

  const { requestId, status, note } = parsed.data
  const session = gate.session
  const supabase = await createClient()

  const { data: request } = await supabase
    .from('office_requests')
    .select('id, ref, title, status, requested_by')
    .eq('id', requestId)
    .maybeSingle()

  if (!request) return { ok: false, message: 'That request no longer exists.' }
  if (request.status === 'cancelled') {
    return { ok: false, message: 'The requester cancelled this request; it cannot be decided.' }
  }
  if (request.status === 'fulfilled' || request.status === 'rejected') {
    return { ok: false, message: 'This request has already been closed.' }
  }
  if (status === 'fulfilled' && request.status !== 'approved') {
    return { ok: false, message: 'Only an approved request can be marked fulfilled.' }
  }
  if (request.status !== 'approved' && request.status !== 'under_review' && request.status !== 'open') {
    return { ok: false, message: 'This request is not waiting for a decision.' }
  }

  const terminal = status !== 'under_review'
  const { data: updated, error } = await supabase
    .from('office_requests')
    .update({
      status,
      office_note: note ?? undefined,
      decided_by: terminal ? session.id : null,
      decided_at: terminal ? new Date().toISOString() : null,
    })
    .eq('id', request.id)
    .eq('status', request.status)
    .select('id, ref, title, status, requested_by, office_note')
    .maybeSingle()

  if (error || !updated) {
    return {
      ok: false,
      message: databaseMessage(error, 'The request changed while you were deciding. Reload and retry.'),
    }
  }

  const ref = updated.ref ?? updated.id.slice(0, 8)

  await writeAudit(session, 'office_request.decide', updated.id, { status: request.status }, {
    status,
    note: note ?? null,
    decided_by: session.id,
  })

  const [requester, supporters] = await Promise.all([
    loadMember(updated.requested_by).catch(() => null),
    loadSupporterRecipients(updated.id, updated.requested_by).catch(() => []),
  ])

  const recipients = requester ? dedupeRecipients([...supporters, requester]) : supporters
  const statusLabel = requestStatusLabel(status)

  const text = [
    requester ? `Hello ${requester.name},` : 'Hello,',
    '',
    `The CQST office recorded a decision on ${ref} — ${updated.title}.`,
    `Decision: ${statusLabel}.`,
    updated.office_note ? `Note: ${updated.office_note}` : null,
    updated.office_note ? '' : null,
    `Open: ${env.appUrl}/requests/${updated.id}`,
    '',
    'CQST, IIT Mandi',
  ]
    .filter((line): line is string => line !== null)
    .join('\n')

  const html = brandedEmail(
    `<p>The CQST office recorded a decision on <strong>${escapeHtml(updated.title)}</strong> ` +
      `(${escapeHtml(ref)}).</p>` +
      `<p><strong>Decision:</strong> ${escapeHtml(statusLabel)}</p>` +
      (updated.office_note
        ? `<p><em>Office note:</em><br>${escapeHtmlMultiline(updated.office_note)}</p>`
        : ''),
    {
      eyebrow: 'Office decision',
      action: { label: 'Open the request', url: `${env.appUrl}/requests/${updated.id}` },
    },
  )

  await sendMailSafe({
    to: recipients,
    subject: `${subjectTag(ref)} ${statusLabel}: ${subjectSafe(updated.title)}`,
    text,
    html,
    entityId: updated.id,
    template: 'office_request.decision',
  })

  revalidateRequest(updated.id)
  return { ok: true, message: `Decision recorded: ${statusLabel.toLowerCase()}.` }
}

// ── Cancel ───────────────────────────────────────────────────────────────────

export async function cancelOwnRequestAction(
  input: unknown,
): Promise<OfficeRequestActionResult> {
  const gate = await requireCqstMember()
  if (!gate.ok) return gate

  const parsed = cancelSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the request.' }
  }

  const session = gate.session
  const supabase = await createClient()

  const { data: request } = await supabase
    .from('office_requests')
    .select('id, ref, status, requested_by')
    .eq('id', parsed.data.requestId)
    .maybeSingle()

  if (!request) return { ok: false, message: 'That request no longer exists.' }
  if (request.requested_by !== session.id) {
    return { ok: false, message: 'Only the requester can cancel this request.' }
  }
  if (request.status !== 'open' && request.status !== 'under_review') {
    return { ok: false, message: 'Only an open request can be cancelled.' }
  }

  const { error } = await supabase
    .from('office_requests')
    .update({ status: 'cancelled' })
    .eq('id', request.id)
    .eq('requested_by', session.id)

  if (error) {
    return { ok: false, message: databaseMessage(error, 'Could not cancel the request.') }
  }

  revalidateRequest(request.id)
  return { ok: true, message: 'Request cancelled.' }
}
