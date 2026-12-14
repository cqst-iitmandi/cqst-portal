'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import {
  BUG_CATEGORY_VALUES,
  BUG_DECISION_VALUES,
  BUG_SEVERITY_VALUES,
  bugCategoryLabel,
  bugSeverityLabel,
  bugStatusLabel,
} from '@/components/bugs/copy'
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'
import { env } from '@/lib/env'
import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import { brandedEmail } from '@/server/email/brand'
import { queueAndSendEmail } from '@/server/email/queue'
import { bugReportRecipients } from '@/server/email/recipients'
import type { EmailAddress } from '@/server/email/types'
import { writeAuditRow, type AuditClient } from '@/server/services/audit-writer'

import { actionEmailOrg } from './email-org'

/**
 * In-portal bug reports — the portal's own issue tracker.
 *
 * This is deliberately separate from `/tickets`: a ticket is a complaint about
 * the centre (facilities, maintenance), a bug report is about the portal
 * software itself. RLS in `0041_bug_reports.sql` lets any active member see
 * only their own reports and staff see the queue; these actions mirror that so
 * a bad request fails with a readable message instead of a silent no-row.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STAFF = ['office', 'chair', 'super_admin'] as const

export type CreateBugReportResult =
  | { ok: true; id: string; ref: string | null }
  | { ok: false; message: string }

export type BugReportActionResult = { ok: true } | { ok: false; message: string }

/** Trimmed optional text; an empty field is stored as NULL, not "". */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep this under ${max} characters.`)
    .optional()
    .transform((value) => (value && value.length > 0 ? value : null))

const createBugReportSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Give the report a title of at least three characters.')
    .max(200, 'Titles stop at 200 characters.'),
  description: z
    .string()
    .trim()
    .min(10, 'Describe what happened in at least ten characters.')
    .max(8000, 'The description is too long; summarise and add detail in a follow-up.'),
  category: z.enum(BUG_CATEGORY_VALUES),
  severity: z.enum(BUG_SEVERITY_VALUES),
  pageUrl: optionalText(500),
  browserInfo: optionalText(500),
})

const updateBugReportSchema = z.object({
  reportId: z.string().regex(UUID),
  status: z.enum(BUG_DECISION_VALUES),
  assignedTo: z.string().regex(UUID).optional(),
  note: z.string().trim().max(2000).optional(),
})

const reopenBugReportSchema = z.object({
  reportId: z.string().regex(UUID),
})

function fieldMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Check the form and try again.'
}

/** Best-effort notification: the ledger row is what matters. */
async function notify(args: {
  to: EmailAddress[]
  subject: string
  text: string
  html: string
  reportId: string
  orgId: string | null
}): Promise<void> {
  if (args.to.length === 0) return
  try {
    await queueAndSendEmail({
      to: args.to,
      subject: args.subject,
      text: args.text,
      html: args.html,
      template: 'bug-report',
      entityType: 'bug_report',
      entityId: args.reportId,
      orgId: args.orgId,
    })
  } catch (error) {
    console.error('bug report email failed:', error)
  }
}

/**
 * The org a report belongs to. `bug_reports.org_id` arrived with 0060 but is
 * not in the generated row type, so it is read explicitly rather than widening
 * the shared type file.
 */
async function bugReportOrgId(
  client: Awaited<ReturnType<typeof createClient>>,
  reportId: string,
): Promise<string | null> {
  const { data } = await client
    .from('bug_reports')
    .select('id, org_id')
    .eq('id', reportId)
    .limit(1)
    .overrideTypes<{ id: string; org_id: string | null }[], { merge: false }>()
  return data?.[0]?.org_id ?? null
}

async function writeAudit(args: {
  actorId: string
  actorRole: string
  orgId: string | null
  reportId: string
  before: Record<string, string | null>
  after: Record<string, string | null>
}): Promise<void> {
  // `public.write_audit` derives the actor from the request and stamps the org,
  // so the row is not an org-less, service-role-only write that the org's own
  // office cannot read (audit 09 F4).
  try {
    const user = (await createClient()) as unknown as AuditClient
    const admin = createAdminClient() as unknown as AuditClient

    const ok = await writeAuditRow(
      {
        actorId: args.actorId,
        actorRole: args.actorRole,
        action: 'bug_report.update',
        entityType: 'bug_report',
        entityId: args.reportId,
        before: args.before,
        after: args.after,
        orgId: args.orgId,
      },
      { user, admin },
    )

    if (!ok) console.error('bug_report.update audit write failed')
  } catch (error) {
    console.error('bug_report.update audit write failed:', error)
  }
}

// ── Create ─────────────────────────────────────────────────────────────────

export async function createBugReportAction(input: unknown): Promise<CreateBugReportResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Sign in to report a bug.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can report a bug.' }
  }

  const parsed = createBugReportSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: fieldMessage(parsed.error) }

  const data = parsed.data
  const supabase = await createClient()

  // `ref` is assigned by the `bug_reports_ref` trigger; status must be `open`
  // for the insert policy, so neither is trusted from the request body.
  const { data: created, error } = await supabase
    .from('bug_reports')
    .insert({
      title: data.title,
      description: data.description,
      category: data.category,
      severity: data.severity,
      page_url: data.pageUrl,
      browser_info: data.browserInfo,
      status: 'open',
      created_by: session.id,
    })
    .select('id, ref')
    .single()

  if (error || !created) {
    if (error) console.error('bug report insert failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'Could not save the report. Please try again.' }
  }

  const ref = created.ref ?? 'CQST/BUG'
  const url = `${env.appUrl}/bugs/${created.id}`
  const mail = await actionEmailOrg({
    orgId: (await bugReportOrgId(supabase, created.id)) ?? session.orgId,
  })
  const lines = [
    `${session.fullName} <${session.email}> reported a portal problem.`,
    '',
    `Reference: ${ref}`,
    `Category: ${bugCategoryLabel(data.category)}`,
    `Severity: ${bugSeverityLabel(data.severity)}`,
    `Page: ${data.pageUrl ?? 'not given'}`,
    `Browser: ${data.browserInfo ?? 'not given'}`,
    '',
    data.title,
    '',
    data.description,
    '',
    `Open in the portal: ${url}`,
  ]

  const html = brandedEmail(
    `<p style="margin:0 0 12px"><strong>${escapeHtml(session.fullName)}</strong> reported a portal problem.</p>
<p style="margin:0 0 6px"><strong>${escapeHtml(data.title)}</strong></p>
<p style="margin:0 0 12px">${escapeHtmlMultiline(data.description)}</p>
<p style="margin:0 0 4px"><strong>Severity:</strong> ${escapeHtml(bugSeverityLabel(data.severity))}</p>
<p style="margin:0 0 4px"><strong>Category:</strong> ${escapeHtml(bugCategoryLabel(data.category))}</p>
<p style="margin:0 0 4px"><strong>Page:</strong> ${escapeHtml(data.pageUrl ?? 'not given')}</p>
<p style="margin:0"><strong>Browser:</strong> ${escapeHtml(data.browserInfo ?? 'not given')}</p>`,
    {
      eyebrow: `New bug report · ${ref}`,
      action: { label: 'Open in the portal', url },
      ...(mail.org.code ? { orgCode: mail.org.code } : {}),
      ...(mail.org.name ? { orgName: mail.org.name } : {}),
    },
  )

  try {
    const recipients = await bugReportRecipients()
    await notify({
      to: recipients,
      subject: `[${ref}] New ${data.severity} ${data.category} report: ${data.title}`,
      text: lines.join('\n'),
      html,
      reportId: created.id,
      orgId: mail.orgId,
    })
  } catch (error) {
    // Notification is best effort: the report is saved either way.
    console.error('bug report notification failed:', error)
  }

  revalidatePath('/bugs')
  revalidatePath('/admin/bugs')
  return { ok: true, id: created.id, ref: created.ref }
}

// ── Triage ─────────────────────────────────────────────────────────────────

export async function updateBugReportAction(input: unknown): Promise<BugReportActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can triage reports.' }
  }
  if (!hasAnyRole(session.roles, STAFF)) {
    return { ok: false, message: 'Only the office, chair or super admin can triage reports.' }
  }

  const parsed = updateBugReportSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: fieldMessage(parsed.error) }

  const { reportId, status, assignedTo, note } = parsed.data
  const supabase = await createClient()

  const { data: existing } = await supabase
    .from('bug_reports')
    .select('id, ref, title, created_by, status')
    .eq('id', reportId)
    .maybeSingle()

  if (!existing) return { ok: false, message: 'That bug report could not be found.' }

  // An assignee in another tenant would be mailed the report and then fail to
  // open it (the restrictive org policy hides the row). Keep the assignment
  // inside the report's own org (audit 09 F9).
  if (assignedTo && session.orgId) {
    const admin = createAdminClient()
    const { data: membership } = await admin
      .from('org_memberships')
      .select('user_id')
      .eq('org_id', session.orgId)
      .eq('user_id', assignedTo)
      .eq('status', 'active')
      .maybeSingle()

    if (!membership) {
      return { ok: false, message: 'Choose an assignee from the same organisation.' }
    }
  }

  const allowedNext: Record<string, readonly string[]> = {
    open: ['triaged', 'in_progress', 'resolved', 'closed'],
    triaged: ['in_progress', 'resolved', 'closed'],
    in_progress: ['resolved', 'closed'],
    resolved: ['closed', 'open'],
    closed: ['open'],
  }
  if (
    existing.status !== status &&
    !(allowedNext[existing.status] ?? []).includes(status)
  ) {
    return {
      ok: false,
      message: `A ${existing.status.replace('_', ' ')} report cannot move straight to ${status.replace('_', ' ')}.`,
    }
  }

  const resolvedAt =
    status === 'resolved'
      ? new Date().toISOString()
      : status === 'closed'
        ? undefined
        : null

  const { error } = await supabase
    .from('bug_reports')
    .update({
      status,
      ...(assignedTo ? { assigned_to: assignedTo } : {}),
      ...(note ? { resolution_note: note } : {}),
      ...(resolvedAt !== undefined ? { resolved_at: resolvedAt } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', reportId)

  if (error) {
    console.error('bug report update failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'The report could not be updated. Reload and try again.' }
  }

  await writeAudit({
    actorId: session.id,
    actorRole: session.primaryRole,
    orgId: session.orgId,
    reportId,
    before: { status: existing.status },
    after: {
      status,
      assigned_to: assignedTo ?? null,
      resolution_note: note ?? null,
    },
  })

  const ref = existing.ref ?? 'CQST/BUG'
  const url = `${env.appUrl}/bugs/${reportId}`
  const statusLabel = bugStatusLabel(status)
  const noteLine = note ? `\n\nNote from the office: ${note}` : ''

  try {
    const admin = createAdminClient()
    const { data: reporter } = await admin
      .from('profiles')
      .select('email, full_name, status')
      .eq('id', existing.created_by)
      .maybeSingle()

    if (reporter?.status === 'active') {
      const mail = await actionEmailOrg({
        orgId: (await bugReportOrgId(supabase, reportId)) ?? session.orgId,
      })
      const text = [
        `Your bug report "${existing.title}" is now ${statusLabel}.`,
        '',
        `Reference: ${ref}`,
        `Status: ${statusLabel}${noteLine}`,
        '',
        `Open in the portal: ${url}`,
        '',
        'If this does not look right, reopen the report from the portal.',
      ].join('\n')

      const html = brandedEmail(
        `<p style="margin:0 0 12px">Your bug report <strong>${escapeHtml(existing.title)}</strong> is now <strong>${escapeHtml(statusLabel)}</strong>.</p>
<p style="margin:0 0 4px"><strong>Reference:</strong> ${escapeHtml(ref)}</p>
${note ? `<p style="margin:12px 0 0"><strong>Note from the office:</strong><br />${escapeHtmlMultiline(note)}</p>` : ''}
<p style="margin:12px 0 0">If this does not look right, reopen the report from the portal.</p>`,
        {
          eyebrow: 'Bug report update',
          action: { label: 'Open the report', url },
          ...(mail.org.code ? { orgCode: mail.org.code } : {}),
          ...(mail.org.name ? { orgName: mail.org.name } : {}),
        },
      )

      await notify({
        to: [{ email: reporter.email, name: reporter.full_name }],
        subject: `[${ref}] Bug report ${statusLabel.toLowerCase()}: ${existing.title}`,
        text,
        html,
        reportId,
        orgId: mail.orgId,
      })
    }
  } catch (error) {
    console.error('bug report status email failed:', error)
  }

  revalidatePath('/bugs')
  revalidatePath(`/bugs/${reportId}`)
  revalidatePath('/admin/bugs')
  return { ok: true }
}

// ── Reopen ─────────────────────────────────────────────────────────────────

/** The reporter may reopen a report the office has resolved or closed. */
export async function reopenOwnBugAction(input: unknown): Promise<BugReportActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can reopen a report.' }
  }

  const parsed = reopenBugReportSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: fieldMessage(parsed.error) }

  const supabase = await createClient()
  const { data: existing } = await supabase
    .from('bug_reports')
    .select('id, status, created_by')
    .eq('id', parsed.data.reportId)
    .maybeSingle()

  if (!existing || existing.created_by !== session.id) {
    return { ok: false, message: 'That bug report could not be found.' }
  }
  if (existing.status !== 'resolved' && existing.status !== 'closed') {
    return { ok: false, message: 'Only a resolved or closed report can be reopened.' }
  }

  const { error } = await supabase
    .from('bug_reports')
    .update({ status: 'open', resolved_at: null, resolution_note: null, updated_at: new Date().toISOString() })
    .eq('id', existing.id)

  if (error) {
    console.error('bug report reopen failed:', error.code ?? 'unknown', error.message)
    return { ok: false, message: 'The report could not be reopened. Reload and try again.' }
  }

  revalidatePath('/bugs')
  revalidatePath(`/bugs/${existing.id}`)
  revalidatePath('/admin/bugs')
  return { ok: true }
}
