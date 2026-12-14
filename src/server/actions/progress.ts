'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import {
  PROGRESS_SCHOLAR_ROLES,
  kindForScholarRoles,
  progressStatusLabel,
  scholarshipProgram,
} from '@/components/committees/format'
import {
  annualReportLabel,
  annualReportWindowState,
  isAnnualReportForWindow,
  type AnnualReportWindow,
} from '@/components/progress/window'
import { istTodayKey } from '@/lib/datetime'
import { env } from '@/lib/env'
import { escapeHtml } from '@/lib/escape-html'
import { hasAnyRole, isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { canManageOrg, isAuthorityDenial } from '@/server/auth/authority'
import { getSession, type SessionUser } from '@/server/auth/session'
import { brandedEmail } from '@/server/email/brand'
import { queueAndSendEmail } from '@/server/email/queue'
import { loadAnnualReportWindow } from '@/server/queries/report-window'
import { writeAuditRow, type AuditClient } from '@/server/services/audit-writer'

import { actionEmailOrg } from './email-org'

/**
 * The annual DC/APC report.
 *
 * The CQST office sets one report window per committee kind and year
 * (`review_cycles`). A scholar files once inside that window; the row records
 * the window id, its dates and a `DC annual report 2026` label. Only the guide
 * (or the office, chair or administrator) may approve or return it. Approval is
 * the moment the committee can see it: the review policies expose `approved`
 * rows only, so the approval also mails the members their review link.
 *
 * The PDF lives in the `documents` bucket. Its path keeps an explicit
 * `progress/<scholarId>/` prefix, which the storage policy cannot express (it
 * expects the scholar uuid in the first folder), so the checked upload and the
 * signing of short-lived download URLs both use the service client after the
 * actor has been authorised.
 */

export type ProgressActionResult =
  { ok: true; message: string; id?: string } | { ok: false; message: string }

const MAX_PDF_BYTES = 10 * 1024 * 1024

const REPORT_WINDOW_CLOSED_MESSAGE =
  'The annual DC/APC report window is closed for this scholar. The report can be filed once the CQST office opens the window.'

const REPORT_WINDOW_NOT_SET_MESSAGE =
  'The CQST office has not set this year’s DC/APC report window yet. The report can be filed once the office publishes it.'

const REPORT_WINDOW_FROZEN_MESSAGE =
  'The DC/APC report window is frozen. The CQST office must reopen it before a report can be filed.'

const REPORT_ALREADY_FILED_MESSAGE =
  'An annual report is already recorded for this window. A returned report can be corrected and resubmitted.'

const REPORT_FROZEN_MESSAGE =
  'The annual report is frozen for this scholar. The CQST office must clear the freeze before a report can be submitted, corrected or decided.'

/**
 * The scholar's DC/APC cycle, read from Postgres (0046). An unapplied helper
 * reads as open so the action never becomes the only gate; the restrictive
 * policies deny the write when the migration is present.
 */
async function reportWindowOpen(
  supabase: Awaited<ReturnType<typeof createClient>>,
  scholarId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc('report_cycle_open', {
    p_scholar: scholarId,
  })
  return error ? true : data !== false
}

/**
 * A freeze stops every write. The yearly DC/APC window only stops a *new*
 * submission: a report already filed must still be decided after the cycle
 * closes (0055, audit H3). This asks the freeze question alone.
 */
async function reportFrozen(
  supabase: Awaited<ReturnType<typeof createClient>>,
  scholarId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_frozen', {
    p_module: 'reports',
    p_user: scholarId,
  })
  return error ? false : data === true
}

function todayISO(): string {
  return istTodayKey()
}

/**
 * The scholar's live annual window, plus the reason a new report may not be
 * filed. `app.report_cycle_open()` remains the authority in Postgres; this
 * mirror lets the action explain a refusal and stamp the right window id.
 */
async function annualReportGate(
  supabase: Awaited<ReturnType<typeof createClient>>,
  scholarId: string,
): Promise<{ ok: true; window: AnnualReportWindow } | { ok: false; message: string }> {
  const roles = await liveRolesOf(scholarId)
  const kind = kindForScholarRoles(roles)
  if (!kind) {
    return {
      ok: false,
      message: 'Only a DC or APC scholar files an annual report.',
    }
  }

  const today = todayISO()
  const year = Number(today.slice(0, 4))
  const { data: scholarProfile } = await supabase
    .from('profiles')
    .select('org_id')
    .eq('id', scholarId)
    .maybeSingle()
  const window = await loadAnnualReportWindow(
    supabase,
    kind,
    year,
    scholarProfile?.org_id ?? null,
  )
  if (!window) return { ok: false, message: REPORT_WINDOW_NOT_SET_MESSAGE }

  const state = annualReportWindowState(window, today)
  if (state === 'frozen') return { ok: false, message: REPORT_WINDOW_FROZEN_MESSAGE }
  if (state !== 'open') return { ok: false, message: REPORT_WINDOW_CLOSED_MESSAGE }

  return { ok: true, window }
}

/** True when this scholar already has the year's report on record. */
async function alreadyFiled(
  supabase: Awaited<ReturnType<typeof createClient>>,
  scholarId: string,
  window: AnnualReportWindow,
): Promise<boolean> {
  const { data } = await supabase
    .from('scholar_progress_reports')
    .select('id, review_cycle_id, period_start')
    .eq('scholar_id', scholarId)

  return (data ?? []).some((row) =>
    isAnnualReportForWindow(
      { reviewCycleId: row.review_cycle_id, periodStart: row.period_start },
      window,
    ),
  )
}

function mfaPending(session: SessionUser): boolean {
  return session.mfaRequired && session.aal !== 'aal2'
}

function isLiveGrant(expiresAt: string | null): boolean {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

async function liveRolesOf(userId: string): Promise<RoleKey[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)

  const roles = new Set<RoleKey>()
  for (const row of data ?? []) {
    if (isLiveGrant(row.expires_at) && isRoleKey(row.role_key)) roles.add(row.role_key)
  }
  return [...roles]
}

/** Mirror of `app.is_primary_guide_of()`: an accepted *primary* guide in force today. */
async function isAdvisorOf(actorId: string, scholarId: string): Promise<boolean> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data } = await admin
    .from('advisor_assignments')
    .select('id, effective_from, effective_to')
    .eq('student_id', scholarId)
    .eq('advisor_id', actorId)
    .eq('status', 'accepted')
    .eq('is_primary', true)
    .lte('effective_from', today)
    .order('effective_from', { ascending: false })
    .limit(5)

  return (data ?? []).some(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
}

async function currentGuide(
  scholarId: string,
): Promise<{ id: string; full_name: string } | null> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data: assignments } = await admin
    .from('advisor_assignments')
    .select('advisor_id, effective_from, effective_to')
    .eq('student_id', scholarId)
    .eq('is_primary', true)
    .eq('status', 'accepted')
    .lte('effective_from', today)
    .order('effective_from', { ascending: false })
    .limit(5)

  const active = (assignments ?? []).find(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
  if (!active) return null

  const { data } = await admin
    .from('profiles')
    .select('id, full_name')
    .eq('id', active.advisor_id)
    .maybeSingle()
  return data ?? null
}

/** PDF magic bytes: `%PDF`. An extension is not evidence of a file's type. */
function isPdf(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  )
}

function databaseMessage(
  error: { code?: string; message: string } | null,
  fallback: string,
): string {
  if (!error) return fallback
  if (error.code === '23503') return 'That person or report no longer exists.'
  if (error.code === '23514') return 'The database rejected these values.'
  if (error.code === '42501' || /row-level security/i.test(error.message)) {
    return 'Your role or office seat cannot make this change.'
  }
  return fallback
}

async function writeAudit(
  actor: SessionUser,
  action: string,
  entityId: string,
  before: Record<string, string | null> | null,
  after: Record<string, string | null>,
) {
  // `public.write_audit` derives actor_id from the request and stamps the org,
  // so the row cannot be forged and is visible to the org that owns the record
  // (audit 09 F4: the old service-role insert wrote `org_id = null`, which the
  // ledger reads as a platform-only row).
  try {
    const user = (await createClient()) as unknown as AuditClient
    const admin = createAdminClient() as unknown as AuditClient

    const ok = await writeAuditRow(
      {
        actorId: actor.id,
        actorRole: actor.primaryRole,
        action,
        entityType: 'progress_report',
        entityId,
        before,
        after,
        orgId: actor.orgId,
      },
      { user, admin },
    )

    if (!ok) console.error(`${action} audit write failed`)
  } catch (error) {
    console.error(`${action} audit write failed:`, error)
  }
}

// ── Submit ──────────────────────────────────────────────────────────────────

const submitSchema = z.object({
  summary: z
    .string()
    .trim()
    .min(10, 'Write at least a sentence of progress.')
    .max(20_000),
})

export async function submitProgressReportAction(
  formData: FormData,
): Promise<ProgressActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can file a report.' }
  }
  if (!hasAnyRole(session.roles, PROGRESS_SCHOLAR_ROLES)) {
    return { ok: false, message: 'Only a scholar files an annual DC/APC report.' }
  }

  const parsed = submitSchema.safeParse({
    summary: formData.get('summary'),
  })

  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const document = formData.get('document')
  const file = document instanceof File && document.size > 0 ? document : null
  if (file && file.size > MAX_PDF_BYTES) {
    return { ok: false, message: 'The PDF must be 10 MB or smaller.' }
  }

  let buffer: Buffer | null = null
  if (file) {
    buffer = Buffer.from(await file.arrayBuffer())
    if (!isPdf(buffer)) {
      return { ok: false, message: 'The attachment must be a PDF.' }
    }
  }

  // Every gate runs *before* the object is written: a closed window, a freeze or
  // a duplicate used to upload the PDF and then return, leaving an orphan object
  // in the `documents` bucket that no row could ever reference (audit 09 F11).
  const supabase = await createClient()

  const gate = await annualReportGate(supabase, session.id)
  if (!gate.ok) return { ok: false, message: gate.message }
  const { window } = gate

  if (await reportFrozen(supabase, session.id)) {
    return { ok: false, message: REPORT_FROZEN_MESSAGE }
  }
  if (!(await reportWindowOpen(supabase, session.id))) {
    return { ok: false, message: REPORT_WINDOW_CLOSED_MESSAGE }
  }
  if (await alreadyFiled(supabase, session.id, window)) {
    return { ok: false, message: REPORT_ALREADY_FILED_MESSAGE }
  }

  const periodLabel = annualReportLabel(window.kind, window.year)

  const admin = createAdminClient()
  let storagePath: string | null = null

  if (buffer) {
    storagePath = `progress/${session.id}/${randomUUID()}.pdf`
    const { error: uploadError } = await admin.storage
      .from('documents')
      .upload(storagePath, buffer, { contentType: 'application/pdf', upsert: false })

    if (uploadError) {
      return { ok: false, message: 'The PDF could not be uploaded. Try again.' }
    }
  }

  const guide = await currentGuide(session.id)

  const { data: created, error } = await supabase
    .from('scholar_progress_reports')
    .insert({
      scholar_id: session.id,
      period_label: periodLabel,
      period_start: window.opensOn,
      period_end: window.closesOn,
      review_cycle_id: window.id,
      summary: parsed.data.summary,
      file_path: storagePath,
      status: 'submitted',
      guide_id: guide?.id ?? null,
    })
    .select('id')
    .single()

  if (error || !created) {
    if (storagePath) {
      await admin.storage.from('documents').remove([storagePath])
    }
    if (error?.code === '23505') {
      return { ok: false, message: REPORT_ALREADY_FILED_MESSAGE }
    }
    return {
      ok: false,
      message: databaseMessage(error, 'The report could not be saved.'),
    }
  }

  await writeAudit(session, 'progress.submit', created.id, null, {
    period_label: periodLabel,
    review_cycle_id: window.id,
    has_file: String(Boolean(storagePath)),
  })

  if (guide) {
    const link = `${env.appUrl.replace(/\/+$/, '')}/progress?scholar=${session.id}`
    // A report the scholar submits from their own account belongs to the org
    // they are acting in.
    const mail = await actionEmailOrg({ orgId: session.orgId })
    const text = [
      `Dear ${guide.full_name},`,
      '',
      `${session.fullName} filed the ${periodLabel}.`,
      '',
      'Open the report in the portal to record it or return it with a note.',
      link,
      '',
      mail.signOff,
    ].join('\n')

    const html = brandedEmail(
      `<p>Dear ${escapeHtml(guide.full_name)},</p>
<p><strong>${escapeHtml(session.fullName)}</strong> filed the <strong>${escapeHtml(periodLabel)}</strong>.</p>
<p>Open the report in the portal to record it or return it with a note.</p>`,
      {
        eyebrow: 'Annual DC/APC report',
        action: { label: 'Open annual report', url: link },
        ...(mail.org.code ? { orgCode: mail.org.code } : {}),
        ...(mail.org.name ? { orgName: mail.org.name } : {}),
      },
    )

    try {
      const { data: guideProfile } = await admin
        .from('profiles')
        .select('email')
        .eq('id', guide.id)
        .maybeSingle()

      if (guideProfile?.email) {
        await queueAndSendEmail({
          to: [{ email: guideProfile.email, name: guide.full_name }],
          subject: `Annual DC/APC report from ${session.fullName}`,
          text,
          html,
          template: 'progress.submit',
          entityType: 'progress_report',
          entityId: created.id,
          orgId: mail.orgId,
        })
      }
    } catch (error_) {
      console.error('progress submission email failed:', error_)
    }
  }

  revalidatePath('/progress')
  revalidatePath('/admin/committees')

  return {
    ok: true,
    message: guide
      ? `Annual report submitted to ${guide.full_name}.`
      : 'Annual report submitted. No academic guide is recorded yet, so the office will route it.',
    id: created.id,
  }
}

// ── Decide ──────────────────────────────────────────────────────────────────

const decisionSchema = z
  .object({
    reportId: z.uuid('Choose a valid report.'),
    decision: z.enum(['approved', 'returned'], 'Choose approve or return.'),
    note: z.string().trim().max(2000).default(''),
  })
  .refine((value) => value.decision !== 'returned' || value.note.length >= 3, {
    message: 'Say what needs to change before returning the report.',
    path: ['note'],
  })

export async function decideProgressReportAction(
  input: unknown,
): Promise<ProgressActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can decide a report.' }
  }
  if (mfaPending(session)) {
    return {
      ok: false,
      message: 'Complete two-factor authentication before deciding a report.',
    }
  }

  const parsed = decisionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const supabase = await createClient()
  const { data: report } = await supabase
    .from('scholar_progress_reports')
    .select('id, scholar_id, period_label, status, guide_id, attempt')
    .eq('id', parsed.data.reportId)
    .maybeSingle()

  if (!report) return { ok: false, message: 'That report is not available to you.' }

  if (await reportFrozen(supabase, report.scholar_id)) {
    return { ok: false, message: REPORT_FROZEN_MESSAGE }
  }

  const actorIsGuide = await isAdvisorOf(session.id, report.scholar_id)
  if (!canManageOrg(session) && !actorIsGuide) {
    return {
      ok: false,
      message:
        'Only the guide, the office, the chair or an administrator may decide a report.',
    }
  }
  if (report.status !== 'submitted') {
    return {
      ok: false,
      message: `This report is already ${progressStatusLabel(report.status).toLowerCase()}.`,
    }
  }

  const note = parsed.data.note.length > 0 ? parsed.data.note : null
  const approved = parsed.data.decision === 'approved'
  const decidedAt = new Date().toISOString()

  // The trail row is the evidence; the report update follows it, and a failed
  // update removes its own row (mirrors `decideClaim`).
  const { data: trail, error: trailError } = await supabase
    .from('progress_report_decisions')
    .insert({
      report_id: report.id,
      actor_id: session.id,
      decision: parsed.data.decision,
      note,
      attempt: report.attempt ?? 1,
      decided_at: decidedAt,
    })
    .select('id')
    .single()

  if (trailError || !trail) {
    return {
      ok: false,
      message: databaseMessage(trailError, 'The decision could not be recorded.'),
    }
  }

  const { data: updated, error } = await supabase
    .from('scholar_progress_reports')
    .update({
      status: parsed.data.decision,
      // The assigned guide stays on the report; the actor is recorded
      // separately, so an office decision no longer inherits the guide's name.
      decided_by: session.id,
      decided_at: decidedAt,
      returned_at: approved ? null : decidedAt,
      guide_note: note,
      approved_at: approved ? decidedAt : null,
    })
    .eq('id', report.id)
    .eq('status', 'submitted')
    .select('id')

  if (error || !updated || updated.length === 0) {
    try {
      const admin = createAdminClient()
      await admin.from('progress_report_decisions').delete().eq('id', trail.id)
    } catch {
      // The report did not move; the message below is still accurate.
    }
    return {
      ok: false,
      message: error
        ? databaseMessage(error, 'The decision could not be saved.')
        : 'That report changed while you were looking. Refresh and try again.',
    }
  }

  await writeAudit(
    session,
    approved ? 'progress.approve' : 'progress.return',
    report.id,
    {
      status: report.status,
    },
    {
      status: parsed.data.decision,
      note,
    },
  )

  if (approved) {
    await notifyCommittee(report.scholar_id, report.period_label, report.id)
  }

  revalidatePath('/progress')
  revalidatePath('/admin/committees')

  return {
    ok: true,
    message: approved
      ? 'Annual report recorded. The committee has been emailed the review link.'
      : 'Annual report returned to the scholar with your note.',
  }
}

// ── Correct and resubmit ────────────────────────────────────────────────────

const resubmitSchema = z.object({
  reportId: z.uuid('Choose a valid report.'),
  summary: z
    .string()
    .trim()
    .min(10, 'Write at least a sentence of progress.')
    .max(20_000),
})

/**
 * The scholar's half of the return loop (0055, audit H4).
 *
 * A returned report used to be terminal: only the guide/office could update the
 * row, and there was no second submit. The scholar may now correct the summary
 * and replace the PDF, which puts the report back to `submitted` as a new
 * attempt. The assigned guide is left untouched and is told it is waiting.
 */
export async function resubmitProgressReportAction(
  formData: FormData,
): Promise<ProgressActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can resubmit a report.' }
  }
  if (!hasAnyRole(session.roles, PROGRESS_SCHOLAR_ROLES)) {
    return { ok: false, message: 'Only the scholar resubmits their report.' }
  }

  const parsed = resubmitSchema.safeParse({
    reportId: formData.get('reportId'),
    summary: formData.get('summary'),
  })
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' }
  }

  const document = formData.get('document')
  const file = document instanceof File && document.size > 0 ? document : null
  if (file && file.size > MAX_PDF_BYTES) {
    return { ok: false, message: 'The PDF must be 10 MB or smaller.' }
  }

  let buffer: Buffer | null = null
  if (file) {
    buffer = Buffer.from(await file.arrayBuffer())
    if (!isPdf(buffer)) {
      return { ok: false, message: 'The attachment must be a PDF.' }
    }
  }

  const supabase = await createClient()
  const { data: report } = await supabase
    .from('scholar_progress_reports')
    .select('id, scholar_id, status, attempt, file_path, period_label')
    .eq('id', parsed.data.reportId)
    .maybeSingle()

  if (!report || report.scholar_id !== session.id) {
    return { ok: false, message: 'That report could not be found.' }
  }
  if (report.status !== 'returned') {
    return { ok: false, message: 'Only a returned report can be corrected and resubmitted.' }
  }
  if (await reportFrozen(supabase, session.id)) {
    return { ok: false, message: REPORT_FROZEN_MESSAGE }
  }

  const admin = createAdminClient()
  let storagePath: string | null = null

  if (buffer) {
    storagePath = `progress/${session.id}/${randomUUID()}.pdf`
    const { error: uploadError } = await admin.storage
      .from('documents')
      .upload(storagePath, buffer, { contentType: 'application/pdf', upsert: false })

    if (uploadError) {
      return { ok: false, message: 'The PDF could not be uploaded. Try again.' }
    }
  }

  const now = new Date().toISOString()
  const nextAttempt = (report.attempt ?? 1) + 1

  const { data: updated, error } = await supabase
    .from('scholar_progress_reports')
    .update({
      summary: parsed.data.summary,
      status: 'submitted',
      attempt: nextAttempt,
      resubmitted_at: now,
      returned_at: null,
      decided_by: null,
      decided_at: null,
      approved_at: null,
      ...(storagePath ? { file_path: storagePath } : {}),
    })
    .eq('id', report.id)
    .eq('scholar_id', session.id)
    .eq('status', 'returned')
    .eq('attempt', report.attempt ?? 1)
    .select('id')

  if (error || !updated || updated.length === 0) {
    if (storagePath) {
      await admin.storage.from('documents').remove([storagePath])
    }
    return {
      ok: false,
      message: 'The report changed while resubmitting. Reload and try again.',
    }
  }

  if (storagePath && report.file_path && report.file_path !== storagePath) {
    try {
      await admin.storage.from('documents').remove([report.file_path])
    } catch {
      // An orphan object is harmless; the report no longer references it.
    }
  }

  await writeAudit(session, 'progress.resubmit', report.id, {
    status: report.status,
    attempt: String(report.attempt ?? 1),
  }, {
    status: 'submitted',
    attempt: String(nextAttempt),
  })

  const guide = await currentGuide(session.id)
  if (guide) {
    const link = `${env.appUrl.replace(/\/+$/, '')}/progress?scholar=${session.id}`
    const mail = await actionEmailOrg({ orgId: session.orgId })
    const text = [
      `Dear ${guide.full_name},`,
      '',
      `${session.fullName} corrected and resubmitted the annual report for ${report.period_label} (attempt ${nextAttempt}).`,
      '',
      'Open the report in the portal to record it or return it with a note.',
      link,
      '',
      mail.signOff,
    ].join('\n')

    const html = brandedEmail(
      `<p>Dear ${escapeHtml(guide.full_name)},</p>
<p><strong>${escapeHtml(session.fullName)}</strong> corrected and resubmitted the annual report for <strong>${escapeHtml(report.period_label)}</strong> (attempt ${nextAttempt}).</p>
<p>Open the report in the portal to record it or return it with a note.</p>`,
      {
        eyebrow: 'Annual report resubmitted',
        action: { label: 'Open annual report', url: link },
        ...(mail.org.code ? { orgCode: mail.org.code } : {}),
        ...(mail.org.name ? { orgName: mail.org.name } : {}),
      },
    )

    try {
      const { data: guideProfile } = await admin
        .from('profiles')
        .select('email')
        .eq('id', guide.id)
        .maybeSingle()

      if (guideProfile?.email) {
        await queueAndSendEmail({
          to: [{ email: guideProfile.email, name: guide.full_name }],
          subject: `Corrected annual report from ${session.fullName}`,
          text,
          html,
          template: 'progress.submit',
          entityType: 'progress_report',
          entityId: report.id,
          orgId: mail.orgId,
        })
      }
    } catch (error_) {
      console.error('progress resubmission email failed:', error_)
    }
  }

  revalidatePath('/progress')
  revalidatePath('/admin/committees')

  return {
    ok: true,
    message: guide
      ? `Annual report resubmitted to ${guide.full_name}.`
      : 'Annual report resubmitted. No academic guide is recorded yet, so the office will route it.',
    id: report.id,
  }
}

/**
 * Tell every committee member that a report is visible. Only members with a
 * live token are mailed: an expired link is useless and a closed committee must
 * stop receiving mail.
 */
async function notifyCommittee(
  scholarId: string,
  periodLabel: string,
  reportId: string,
): Promise<void> {
  const admin = createAdminClient()

  const [{ data: committees }, { data: scholar }] = await Promise.all([
    admin
      .from('scholar_committees')
      .select('id')
      .eq('scholar_id', scholarId)
      .eq('status', 'active'),
    admin.from('profiles').select('id, full_name, org_id').eq('id', scholarId).maybeSingle(),
  ])

  const committeeIds = (committees ?? []).map((committee) => committee.id)
  if (committeeIds.length === 0 || !scholar) return

  // The report belongs to the scholar's org, not to whoever approved it.
  const mail = await actionEmailOrg({ orgId: scholar.org_id })

  const { data: members } = await admin
    .from('scholar_committee_members')
    .select(
      'id, user_id, external_name, external_email, access_token, token_expires_at, member_role',
    )
    .in('committee_id', committeeIds)

  const now = Date.now()
  const live = (members ?? []).filter((member) => {
    if (!member.access_token) return false
    if (!member.token_expires_at) return true
    return Date.parse(member.token_expires_at) > now
  })
  if (live.length === 0) return

  const internalIds = [
    ...new Set(
      live.map((member) => member.user_id).filter((id): id is string => id !== null),
    ),
  ]

  const emailById = new Map<string, string>()
  const nameById = new Map<string, string>()
  if (internalIds.length > 0) {
    const { data: people } = await admin
      .from('profiles')
      .select('id, email, full_name')
      .in('id', internalIds)
    for (const person of people ?? []) {
      emailById.set(person.id, person.email)
      nameById.set(person.id, person.full_name)
    }
  }

  const roles = await liveRolesOf(scholarId)
  const program = scholarshipProgram(roles)
  const guide = await currentGuide(scholarId)

  await Promise.all(
    live.map(async (member) => {
      const email =
        member.external_email ??
        (member.user_id ? (emailById.get(member.user_id) ?? null) : null)
      if (!email || !member.access_token) return

      const name =
        member.external_name ??
        (member.user_id ? (nameById.get(member.user_id) ?? null) : null) ??
        'Committee member'
      const link = `${env.appUrl.replace(/\/+$/, '')}/committee/${member.access_token}`
      const guideLine = guide ? `Academic guide: ${guide.full_name}.` : ''

      const lines = [
        `Dear ${name},`,
        '',
        `The annual report for ${periodLabel} of ${scholar.full_name} (${program}) has been recorded and is now available for review.`,
      ]
      if (guideLine) lines.push(guideLine)
      lines.push(
        'Open the private review link below. It shows only the approved annual reports.',
        link,
        '',
        mail.signOff,
      )
      const text = lines.join('\n')

      const html = brandedEmail(
        `<p>Dear ${escapeHtml(name)},</p>
<p>The annual report for <strong>${escapeHtml(periodLabel)}</strong> of <strong>${escapeHtml(scholar.full_name)}</strong> (${escapeHtml(program)}) has been recorded and is now available for review.</p>
${guideLine ? `<p>${escapeHtml(guideLine)}</p>` : ''}
<p>Open the private review link below. It shows only the approved annual reports.</p>`,
        {
          eyebrow: 'Annual report approved',
          action: { label: 'Open review link', url: link },
          ...(mail.org.code ? { orgCode: mail.org.code } : {}),
          ...(mail.org.name ? { orgName: mail.org.name } : {}),
        },
      )

      try {
        await queueAndSendEmail({
          to: [{ email, name }],
          subject: `Approved annual report for ${scholar.full_name}`,
          text,
          html,
          template: 'progress.decision',
          entityType: 'progress_report',
          entityId: reportId,
          orgId: mail.orgId,
        })
      } catch (error) {
        console.error('progress decision email failed:', error)
      }
    }),
  )
}

// =============================================================================
//  OFFICE / CHAIR: DC/APC WINDOW AND REPORT FREEZE
// =============================================================================
// `review_cycles` is the office calendar; a `freeze_windows` row with module
// `reports` freezes a person/group/org. Both are audited here; the restrictive
// policies in 0046 enforce them in Postgres. No UI is built here.

const CYCLE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CYCLE_DATE = /^\d{4}-\d{2}-\d{2}$/

type CycleAction = { ok: true; id: string } | { ok: false; message: string }

async function auditWindow(
  session: SessionUser,
  action: string,
  entityType: 'review_cycle' | 'freeze_window',
  entityId: string,
  before: Record<string, string | number | boolean | null> | null,
  after: Record<string, string | number | boolean | null>,
) {
  try {
    const user = (await createClient()) as unknown as AuditClient
    const admin = createAdminClient() as unknown as AuditClient

    const ok = await writeAuditRow(
      {
        actorId: session.id,
        actorRole: session.primaryRole,
        action,
        entityType,
        entityId,
        before,
        after,
        orgId: session.orgId,
      },
      { user, admin },
    )

    if (!ok) console.error(`${action} audit write failed`)
  } catch (error) {
    console.error(`${action} audit write failed:`, error)
  }
}

const reviewCycleSchema = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100),
    kind: z.enum(['dc', 'apc']),
    opensOn: z.string().trim().regex(CYCLE_DATE, 'Use YYYY-MM-DD.'),
    closesOn: z.string().trim().regex(CYCLE_DATE, 'Use YYYY-MM-DD.'),
    graceUntil: z.string().trim().regex(CYCLE_DATE).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.closesOn < value.opensOn) {
      ctx.addIssue({ code: 'custom', path: ['closesOn'], message: 'The window must close on or after it opens.' })
    }
    if (value.graceUntil && value.graceUntil < value.closesOn) {
      ctx.addIssue({ code: 'custom', path: ['graceUntil'], message: 'Grace cannot end before the window closes.' })
    }
  })

export async function setReviewCycleAction(input: unknown): Promise<CycleAction> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can set a review window.' }
  }
  if (!canManageOrg(session)) {
    return { ok: false, message: 'Only the CQST office or the Chairperson may set a review window.' }
  }

  const parsed = reviewCycleSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the window.' }
  }

  const supabase = await createClient()
  const { data: existing } = await supabase
    .from('review_cycles')
    .select('id')
    .eq('year', parsed.data.year)
    .eq('kind', parsed.data.kind)
    .eq('opens_on', parsed.data.opensOn)
    .maybeSingle()

  const payload = {
    year: parsed.data.year,
    kind: parsed.data.kind,
    opens_on: parsed.data.opensOn,
    closes_on: parsed.data.closesOn,
    grace_until: parsed.data.graceUntil ?? null,
  }

  const { data, error } = existing
    ? await supabase
        .from('review_cycles')
        .update(payload)
        .eq('id', existing.id)
        .select('id')
        .single()
    : await supabase
        .from('review_cycles')
        .insert({ ...payload, created_by: session.id })
        .select('id')
        .single()

  if (error || !data) {
    if (error && !isAuthorityDenial(error)) {
      console.error('review cycle save failed:', error.code ?? 'unknown', error.message)
    }
    return {
      ok: false,
      message: isAuthorityDenial(error)
        ? 'Only the CQST office or the Chairperson may set a review window.'
        : 'The review window could not be saved. Check the dates and try again.',
    }
  }

  await auditWindow(session, existing ? 'reports.cycle.update' : 'reports.cycle.create', 'review_cycle', data.id, null, {
    year: parsed.data.year,
    kind: parsed.data.kind,
    opens_on: parsed.data.opensOn,
    closes_on: parsed.data.closesOn,
    grace_until: parsed.data.graceUntil ?? null,
  })

  revalidatePath('/progress')
  revalidatePath('/admin/committees')
  return { ok: true, id: data.id }
}

/**
 * Positional arguments are still a request payload: validate them like one
 * (audit 09 F10 — the reason was unbounded, so an oversized string reached the
 * ledger and the button never said how long was too long).
 */
const freezeCycleSchema = z.object({
  cycleId: z.string().regex(CYCLE_UUID, 'Unknown review window.'),
  frozen: z.boolean(),
  reason: z
    .string()
    .trim()
    .min(5, 'Say why the window is changing (at least 5 characters).')
    .max(300, 'Keep the reason under 300 characters.'),
})

export async function freezeReviewCycleAction(
  cycleId: string,
  frozen: boolean,
  reason: string,
): Promise<CycleAction> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can change a review window.' }
  }
  if (!canManageOrg(session)) {
    return { ok: false, message: 'Only the CQST office or the Chairperson may freeze a review window.' }
  }

  const parsed = freezeCycleSchema.safeParse({ cycleId, frozen, reason })
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the change.' }
  }

  const cleanReason = parsed.data.reason
  const nextFrozen = parsed.data.frozen

  const supabase = await createClient()
  const { data: cycle } = await supabase
    .from('review_cycles')
    .select('id, year, kind, frozen_at')
    .eq('id', parsed.data.cycleId)
    .maybeSingle()

  if (!cycle) return { ok: false, message: 'That review window no longer exists.' }

  const now = new Date().toISOString()
  const { data: updated, error } = await supabase
    .from('review_cycles')
    .update({ frozen_at: nextFrozen ? now : null })
    .eq('id', cycle.id)
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    if (error && !isAuthorityDenial(error)) {
      console.error('review cycle freeze failed:', error.code ?? 'unknown', error.message)
    }
    return {
      ok: false,
      message: isAuthorityDenial(error)
        ? 'Only the CQST office or the Chairperson may freeze a review window.'
        : 'The review window could not be changed. Reload and try again.',
    }
  }

  await auditWindow(session, nextFrozen ? 'reports.cycle.freeze' : 'reports.cycle.reopen', 'review_cycle', cycle.id, {
    frozen_at: cycle.frozen_at,
  }, {
    frozen_at: nextFrozen ? now : null,
    reason: cleanReason,
  })

  revalidatePath('/progress')
  revalidatePath('/admin/committees')
  return { ok: true, id: cycle.id }
}

const reportFreezeSchema = z
  .object({
    scopeType: z.enum(['individual', 'group', 'org']).default('individual'),
    scopeId: z.string().regex(CYCLE_UUID).optional(),
    endsAt: z
      .string()
      .trim()
      .min(1, 'Choose when the freeze ends.')
      .max(40)
      .refine(
        (value) => Number.isFinite(Date.parse(value)),
        'Enter the freeze end as a date and time.',
      ),
    freezeNow: z.boolean().default(false),
    notes: z.string().trim().max(500).default(''),
  })
  .superRefine((value, ctx) => {
    if (value.scopeType === 'org' && value.scopeId) {
      ctx.addIssue({ code: 'custom', path: ['scopeId'], message: 'An org-wide freeze carries no scope id.' })
    }
    if (value.scopeType !== 'org' && !value.scopeId) {
      ctx.addIssue({ code: 'custom', path: ['scopeId'], message: 'Choose the person or group this freeze applies to.' })
    }
  })

export async function setReportFreezeAction(input: unknown): Promise<CycleAction> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can set a report freeze.' }
  }
  if (!canManageOrg(session)) {
    return { ok: false, message: 'Only the CQST office or the Chairperson may freeze reports.' }
  }

  const parsed = reportFreezeSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the freeze.' }
  }

  const supabase = await createClient()
  const now = new Date().toISOString()

  const { data, error } = await supabase
    .from('freeze_windows')
    .insert({
      scope_type: parsed.data.scopeType,
      scope_id: parsed.data.scopeType === 'org' ? null : (parsed.data.scopeId ?? null),
      module: 'reports',
      starts_at: now,
      ends_at: parsed.data.endsAt,
      frozen_at: parsed.data.freezeNow ? now : null,
      active: true,
      created_by: session.id,
      notes: parsed.data.notes.length > 0 ? parsed.data.notes : null,
    })
    .select('id')
    .single()

  if (error || !data) {
    if (error && !isAuthorityDenial(error)) {
      console.error('report freeze save failed:', error.code ?? 'unknown', error.message)
    }
    return {
      ok: false,
      message: isAuthorityDenial(error)
        ? 'Only the CQST office or the Chairperson may freeze reports.'
        : 'The report freeze could not be saved. Check the end date and try again.',
    }
  }

  await auditWindow(session, 'reports.freeze.set', 'freeze_window', data.id, null, {
    module: 'reports',
    scope_type: parsed.data.scopeType,
    scope_id: parsed.data.scopeType === 'org' ? null : (parsed.data.scopeId ?? null),
    ends_at: parsed.data.endsAt,
    frozen_now: parsed.data.freezeNow,
  })

  revalidatePath('/progress')
  return { ok: true, id: data.id }
}
