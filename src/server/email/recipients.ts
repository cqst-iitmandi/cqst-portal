import 'server-only'

import { resolveSeatHolder } from '@/lib/notification-policy'
import type { RoleKey } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'

import { insertNotifications } from './recipient-policy'
import type { PortalRecipient } from './types'

/**
 * The one recipient resolver.
 *
 * Every workflow email asks this module who the office, chair, guide or
 * committee is. A seat is the stable authority: the live `org_role_seats`
 * holder wins and a transfer really moves mail. The legacy `user_roles` grant is
 * consulted only when no live seat row exists at all (the transitional bridge
 * in 0045). A platform `super_admin` is **never** a workflow-body fallback —
 * super-admin is data-blind without break-glass (docs/NOTIFICATIONS_AND_SCALE.md
 * §1). When a live seat exists with no holder, the operational role holders get
 * an in-app row so the queue cannot stall invisibly (audit 06 H8).
 *
 * `resolveSeatHolder` in `src/lib/notification-policy.ts` is the shared pure
 * rule; this module only loads the rows and writes the vacancy notice.
 */

export const MAX_EMAIL_RECIPIENTS = 500

const CHUNK = 100

interface ProfilePick {
  id: string
  email: string
  full_name: string
  display_name: string | null
  org_id: string | null
}

function chunk<T>(items: readonly T[], size: number = CHUNK): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

function toRecipient(row: ProfilePick): PortalRecipient {
  return {
    id: row.id,
    email: row.email,
    name: row.display_name?.trim() || row.full_name,
  }
}

export function byEmail(
  recipients: readonly PortalRecipient[],
): PortalRecipient[] {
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

/** Active, sendable profiles for the given ids, chunked. */
export async function profileRecipients(
  userIds: readonly string[],
): Promise<PortalRecipient[]> {
  const ids = [...new Set(userIds.filter((id) => id.length > 0))]
  if (ids.length === 0) return []

  const admin = createAdminClient()
  const rows: ProfilePick[] = []

  for (const batch of chunk(ids.slice(0, MAX_EMAIL_RECIPIENTS))) {
    const { data } = await admin
      .from('profiles')
      .select('id, email, full_name, display_name, org_id')
      .in('id', batch)
      .eq('status', 'active')

    rows.push(...((data ?? []) as ProfilePick[]))
  }

  return byEmail(rows.map(toRecipient))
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

/**
 * The org whose office/chair seat applies. An explicit id wins; otherwise the
 * request's active org, then the seeded CQST org (the only org today).
 */
export async function resolveOrgId(
  explicit?: string | null,
): Promise<string | null> {
  if (explicit) return explicit

  try {
    // Imported lazily so a cron worker without a cookie store still resolves
    // the seeded org instead of throwing.
    const { getActiveOrg } = await import('@/lib/org')
    const active = await getActiveOrg()
    if (active) return active.id
  } catch {
    // Outside a request scope there are no cookies to read.
  }

  const admin = createAdminClient()
  const { data } = await admin
    .from('org_units')
    .select('id')
    .eq('code', 'CQST')
    .maybeSingle()

  return data?.id ?? null
}

export type SeatResolutionReason = 'seat' | 'legacy' | 'vacant' | 'none'

export interface SeatResolution {
  recipients: PortalRecipient[]
  reason: SeatResolutionReason
  orgId: string | null
}

/**
 * Resolve an office/chair seat. A vacant live seat falls back to the same
 * role's legacy holders (and, failing that, the other seat) and leaves an
 * in-app trace; it never widens to `super_admin`.
 */
async function resolveSeat(
  role: 'office' | 'chair',
  legacyRoles: readonly RoleKey[],
  orgId?: string | null,
): Promise<SeatResolution> {
  const org = await resolveOrgId(orgId)

  if (org) {
    const admin = createAdminClient()
    const today = new Date().toISOString().slice(0, 10)

    const { data } = await admin
      .from('org_role_seats')
      .select('holder_id, starts_on, ends_on')
      .eq('org_id', org)
      .eq('role_key', role)

    const live = (data ?? []).filter(
      (row) => row.starts_on <= today && (row.ends_on === null || row.ends_on > today),
    )

    if (live.length > 0) {
      const holders = resolveSeatHolder(
        live.map((row) => ({ holderId: row.holder_id })),
        [],
      )
      const recipients = await profileRecipients(holders)

      if (recipients.length > 0) {
        return { recipients, reason: 'seat', orgId: org }
      }

      // The seat is authoritative but empty. Keep the workflow visible without
      // handing a student's record to a platform role.
      const legacy = await roleRecipients(legacyRoles)
      const fallback =
        legacy.length > 0
          ? legacy
          : await roleRecipients([role === 'office' ? 'chair' : 'office'])

      await announceVacantSeat(role, org, fallback)
      return { recipients: fallback, reason: 'vacant', orgId: org }
    }
  }

  const legacy = await roleRecipients(legacyRoles)
  if (legacy.length > 0) {
    return { recipients: legacy, reason: 'legacy', orgId: org }
  }

  await announceVacantSeat(role, org, [])
  return { recipients: [], reason: 'none', orgId: org }
}

/** An in-app trace that an approver seat is vacant; mail to super-admin never. */
async function announceVacantSeat(
  role: 'office' | 'chair',
  orgId: string | null,
  visibleTo: readonly PortalRecipient[],
): Promise<void> {
  console.error(`notification recipient resolution: the ${role} seat is vacant`)

  const recipients =
    visibleTo.length > 0
      ? [...visibleTo]
      : await roleRecipients(['office', 'chair', 'super_admin'])

  if (recipients.length === 0) return

  const day = new Date().toISOString().slice(0, 10)
  await insertNotifications(
    recipients.map((recipient) => ({
      user_id: recipient.id,
      org_id: orgId,
      event_key: `system.seat-vacant:${role}:${day}`,
      category: 'system',
      urgency: 'immediate',
      title: `The ${role} seat is vacant`,
      body:
        'Workflow mail has no seat holder to reach. Transfer or fill the seat from the admin console; in-app notifications continue meanwhile.',
      deep_link: '/admin/org',
      record_type: 'org_role_seats',
      record_id: null,
    })),
  )
}

export async function officeRecipients(
  orgId?: string | null,
): Promise<PortalRecipient[]> {
  return (await resolveSeat('office', ['office'], orgId)).recipients
}

export async function chairRecipients(
  orgId?: string | null,
): Promise<PortalRecipient[]> {
  return (await resolveSeat('chair', ['chair'], orgId)).recipients
}

/** The resolver's reason, for tests and operational logs. */
export function officeSeat(orgId?: string | null): Promise<SeatResolution> {
  return resolveSeat('office', ['office'], orgId)
}

export function chairSeat(orgId?: string | null): Promise<SeatResolution> {
  return resolveSeat('chair', ['chair'], orgId)
}

/** Every active member, used by a centre-wide publication. */
export async function allActiveRecipients(): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, email, full_name, display_name, org_id')
    .eq('status', 'active')
    .order('id', { ascending: true })
    .limit(MAX_EMAIL_RECIPIENTS)

  return byEmail(((data ?? []) as ProfilePick[]).map(toRecipient))
}

/**
 * The applicant's live advisors. Primaries win when a scholar has several, so
 * the first-stage approver is the person actually responsible. A guide/PI is a
 * person: their own address is used, never a seat (§3).
 */
export async function guideRecipients(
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

/** Committee members with a portal account, for a DC/APC review. */
export async function committeeRecipients(
  committeeId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('scholar_committee_members')
    .select('user_id')
    .eq('committee_id', committeeId)
    .not('user_id', 'is', null)
    .limit(MAX_EMAIL_RECIPIENTS)

  return profileRecipients(
    [...new Set((data ?? []).map((row) => row.user_id as string))].filter(Boolean),
  )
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

/**
 * Operational managers. `super_admin` is defensible here: the platform owns
 * resources and compute, and the mail carries no academic record.
 */
export function resourceManagerRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['resources_manager', 'super_admin'])
}

export function computeManagerRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['resources_manager', 'super_admin'])
}

/** Platform incidents go to the platform owner only (§2.1). */
export function bugReportRecipients(): Promise<PortalRecipient[]> {
  return roleRecipients(['super_admin'])
}

export async function groupMemberRecipients(
  groupId: string,
): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('id, email, full_name, display_name, org_id')
    .eq('group_id', groupId)
    .eq('status', 'active')
    .limit(MAX_EMAIL_RECIPIENTS)

  return byEmail(((data ?? []) as ProfilePick[]).map(toRecipient))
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

  const advisors = await guideRecipients(applicantId)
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

  const guides = await guideRecipients(claimantId)
  return guides.length > 0 ? guides : officeRecipients()
}

/** The office and the requester's guide may both decide a hall booking. */
export async function bookingApproverRecipients(
  requesterId: string,
): Promise<PortalRecipient[]> {
  const [office, guides] = await Promise.all([
    officeRecipients(),
    guideRecipients(requesterId),
  ])
  return byEmail([...office, ...guides])
}
