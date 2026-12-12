import 'server-only'

import { emailPalette } from '@/emails/theme'
import { env } from '@/lib/env'
import { escapeHtml, escapeHtmlMultiline } from '@/lib/escape-html'
import type { RoleKey } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'

import { brandedEmail } from './brand'
import { dedupeRecipients } from './broadcast'
import { queueAndSendEmail } from './queue'
import type { EmailAddress } from './types'

/**
 * Best-effort workflow notifications.
 *
 * Every domain action that changes somebody's queue or answers a request sends
 * one of these. Two rules hold here so call sites cannot get them wrong:
 *
 * - the HTML is built by `brandedEmail` and every interpolated paragraph is
 *   escaped, while the plain-text alternative carries the same words unescaped;
 * - the body names the record's reference when it has one and always links to
 *   the portal, so a message can be acted on without guessing which record it
 *   is about.
 *
 * Recipients are active profiles only, deduplicated, capped at
 * `MAX_EMAIL_RECIPIENTS` and sent in small batches (Gmail accepts roughly 100
 * recipients per message). The service-role client is used for the lookups
 * because RLS hides other members' emails from the actor.
 */

export const MAX_EMAIL_RECIPIENTS = 200

/** Gmail's practical per-message recipient limit, with headroom. */
const BATCH_SIZE = 40

export interface PortalRecipient {
  id: string
  email: string
  name: string
}

export interface PortalEmailInput {
  to: readonly EmailAddress[]
  subject: string
  /** Body paragraphs, unescaped. The helper escapes them for HTML. */
  paragraphs: readonly string[]
  /** Short uppercase line above the body. */
  eyebrow?: string
  /** Record reference shown in the body and used by the subject tag. */
  reference?: string | null
  /** Call to action; `path` may be relative to the portal. */
  action?: { label: string; path: string } | null
  /** Active org code for the message letterhead; CQST when omitted. */
  orgCode?: string | null
  template?: string
  entityType?: string
  entityId?: string
}

function absoluteUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const base = env.appUrl.replace(/\/+$/, '')
  return `${base}/${path.replace(/^\/+/, '')}`
}

/** A subject never carries a newline into the mail headers. */
function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

/**
 * Queue and attempt one workflow email. Never throws: a notification must not
 * roll back the decision that already committed.
 */
export async function sendPortalEmail(input: PortalEmailInput): Promise<void> {
  const recipients = dedupeRecipients(input.to).slice(0, MAX_EMAIL_RECIPIENTS)
  if (recipients.length === 0) return

  const url = absoluteUrl(input.action?.path ?? '/')
  const paragraphs = input.paragraphs
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)

  const referenceLine = input.reference ? `Reference: ${input.reference}` : null

  const text = [
    ...paragraphs,
    ...(referenceLine ? [referenceLine] : []),
    `Open the CQST Portal: ${url}`,
  ].join('\n\n')

  const bodyHtml = [
    ...paragraphs.map(
      (paragraph) =>
        `<p style="margin:0 0 12px">${escapeHtmlMultiline(paragraph)}</p>`,
    ),
    ...(referenceLine
      ? [
          `<p style="margin:0 0 12px;color:${emailPalette.inkMuted};font-size:12px">${escapeHtmlMultiline(referenceLine)}</p>`,
        ]
      : []),
    `<p style="margin:0;color:${emailPalette.inkMuted};font-size:12px">Open the portal: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`,
  ].join('')

  const html = brandedEmail(bodyHtml, {
    ...(input.eyebrow ? { eyebrow: input.eyebrow } : {}),
    ...(input.orgCode ? { orgCode: input.orgCode } : {}),
    ...(input.action
      ? { action: { label: input.action.label, url } }
      : { action: { label: 'Open the CQST Portal', url } }),
  })

  const subject = singleLine(input.subject)

  try {
    for (let index = 0; index < recipients.length; index += BATCH_SIZE) {
      const batch = recipients.slice(index, index + BATCH_SIZE)
      await queueAndSendEmail({
        to: batch,
        subject,
        text,
        html,
        template: input.template ?? 'notification',
        ...(input.entityType ? { entityType: input.entityType } : {}),
        ...(input.entityId ? { entityId: input.entityId } : {}),
      })
    }
  } catch {
    // Notifications are best-effort; the primary action already succeeded.
  }
}

// ── Recipients ──────────────────────────────────────────────────────────────

interface ProfilePick {
  id: string
  email: string
  full_name: string
  display_name: string | null
}

function toRecipient(row: ProfilePick): PortalRecipient {
  return {
    id: row.id,
    email: row.email,
    name: row.display_name?.trim() || row.full_name,
  }
}

function byEmail(recipients: readonly PortalRecipient[]): PortalRecipient[] {
  const seen = new Set<string>()
  const result: PortalRecipient[] = []
  for (const recipient of recipients) {
    const key = recipient.email.trim().toLowerCase()
    if (!key.includes('@') || seen.has(key)) continue
    seen.add(key)
    result.push(recipient)
    if (result.length >= MAX_EMAIL_RECIPIENTS) break
  }
  return result
}

/** Active, sendable profiles for the given ids. */
export async function profileRecipients(
  userIds: readonly string[],
): Promise<PortalRecipient[]> {
  const ids = [...new Set(userIds.filter((id) => id.length > 0))]
  if (ids.length === 0) return []

  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, email, full_name, display_name')
    .in('id', ids.slice(0, MAX_EMAIL_RECIPIENTS))
    .eq('status', 'active')

  return byEmail((data ?? []).map(toRecipient))
}

export async function profileRecipient(
  userId: string | null | undefined,
): Promise<PortalRecipient | null> {
  if (!userId) return null
  const [recipient] = await profileRecipients([userId])
  return recipient ?? null
}

/** Active holders of any of `roles`, with expired grants ignored. */
export async function roleRecipients(
  roles: readonly RoleKey[],
): Promise<PortalRecipient[]> {
  if (roles.length === 0) return []

  const admin = createAdminClient()
  const { data } = await admin
    .from('user_roles')
    .select('user_id, expires_at')
    .in('role_key', [...roles])
    .limit(MAX_EMAIL_RECIPIENTS * 5)

  const now = Date.now()
  const userIds = (data ?? [])
    .filter((row) => row.expires_at === null || Date.parse(row.expires_at) > now)
    .map((row) => row.user_id)

  return profileRecipients([...new Set(userIds)])
}

/** Every active member, used by a centre-wide publication. */
export async function allActiveRecipients(): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, email, full_name, display_name')
    .eq('status', 'active')
    .order('created_at', { ascending: true })
    .limit(MAX_EMAIL_RECIPIENTS)

  return byEmail((data ?? []).map(toRecipient))
}

/**
 * The applicant's live advisors. Primaries win when a scholar has several, so
 * the first-stage approver is the person actually responsible.
 */
export async function advisorRecipients(
  studentId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const today = new Date().toISOString().slice(0, 10)

  const { data } = await admin
    .from('advisor_assignments')
    .select('advisor_id, is_primary, effective_to')
    .eq('student_id', studentId)
    .eq('status', 'accepted')
    .lte('effective_from', today)

  const live = (data ?? []).filter(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
  const primaries = live.filter((row) => row.is_primary)
  const chosen = primaries.length > 0 ? primaries : live

  return profileRecipients([...new Set(chosen.map((row) => row.advisor_id))])
}

/** A professor's advisees, for an `advisees` announcement audience. */
export async function adviseeRecipients(
  advisorId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const today = new Date().toISOString().slice(0, 10)

  const { data } = await admin
    .from('advisor_assignments')
    .select('student_id, effective_to')
    .eq('advisor_id', advisorId)
    .eq('status', 'accepted')
    .lte('effective_from', today)

  const live = (data ?? []).filter(
    (row) => row.effective_to === null || row.effective_to >= today,
  )

  return profileRecipients([...new Set(live.map((row) => row.student_id))])
}

export function officeRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['office', 'super_admin'])
}

export function chairRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['chair', 'super_admin'])
}

export function resourceManagerRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['resources_manager', 'super_admin'])
}

export function computeManagerRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['resources_manager', 'super_admin'])
}

export async function groupMemberRecipients(
  groupId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, email, full_name, display_name')
    .eq('group_id', groupId)
    .eq('status', 'active')
    .limit(MAX_EMAIL_RECIPIENTS)

  return byEmail((data ?? []).map(toRecipient))
}

export async function projectMemberRecipients(
  projectId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('project_members')
    .select('user_id')
    .eq('project_id', projectId)
    .eq('status', 'active')
    .limit(MAX_EMAIL_RECIPIENTS * 2)

  return profileRecipients([...new Set((data ?? []).map((row) => row.user_id))])
}

/**
 * Who a leave request waits on: the advisor (or the office when the applicant
 * is faculty) at stage 1, the chair at stage 2.
 */
export async function leaveStageRecipients(
  stage: number,
  applicantId: string,
): Promise<PortalRecipient[]> {
  if (stage >= 2) return chairRecipients()

  const advisors = await advisorRecipients(applicantId)
  if (advisors.length > 0) return advisors

  // No advisor: the office decides a faculty member's stage-1 request.
  return officeRecipients()
}

/**
 * Who a claim waits on, mirroring `claims/routing.ts`: the office, the guide,
 * or the chair at the second stage of a guide → chair route.
 */
export async function claimStageRecipients(
  route: 'office' | 'guide' | 'guide_chair',
  stage: number,
  claimantId: string,
): Promise<PortalRecipient[]> {
  if (route === 'guide_chair' && stage >= 2) return chairRecipients()
  if (route === 'office') return officeRecipients()

  const guides = await advisorRecipients(claimantId)
  return guides.length > 0 ? guides : officeRecipients()
}

/** The office and the requester's guide may both decide a hall booking. */
export async function bookingApproverRecipients(
  requesterId: string,
): Promise<PortalRecipient[]> {
  const [office, guides] = await Promise.all([
    officeRecipients(),
    advisorRecipients(requesterId),
  ])
  return byEmail([...office, ...guides])
}
