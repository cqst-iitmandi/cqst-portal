import 'server-only'

import { createAdminClient } from '@/lib/supabase/server'
import { chairRecipients, officeRecipients, profileRecipients } from '@/server/email/recipients'
import type { PortalRecipient } from '@/server/email/types'

import type { ClaimRoute } from '@/components/claims/routing'

/**
 * Who actually decides a claim stage, in this domain.
 *
 * `claim_approvals_insert` (0046) is the authority; this mirrors it for mail so
 * a resubmission tells the real decider. The generic `claimStageRecipients`
 * helper falls back to the office when a claimant has no guide, which mails a
 * queue item the office cannot decide (audit M2). Here a relationship stage with
 * no resolvable guide/PI returns nobody, and the create action refuses such a
 * claim instead of writing a dead record (audit M7).
 *
 * Kept out of `src/server/email/**` so the notification layer stays generic.
 */

const DEPARTMENT_SCHOLAR_ROLES = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'postdoc',
] as const

function todayISO(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function isLive(expiresAt: string | null, now = Date.now()): boolean {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > now
}

/** Mirror of `app.is_primary_guide_of()`: accepted, primary, in force today. */
async function primaryGuideRecipients(claimantId: string): Promise<PortalRecipient[]> {
  const admin = createAdminClient()
  const today = todayISO()

  const { data } = await admin
    .from('advisor_assignments')
    .select('advisor_id, effective_from, effective_to')
    .eq('student_id', claimantId)
    .eq('status', 'accepted')
    .eq('is_primary', true)
    .lte('effective_from', today)
    .order('effective_from', { ascending: false })
    .limit(5)

  const active = (data ?? []).find(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
  if (!active) return []

  return profileRecipients([active.advisor_id])
}

/** Mirror of `app.is_project_staff_member()`: project_staff with no scholar role. */
async function isProjectStaffOnly(userId: string): Promise<boolean> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('user_roles')
    .select('role_key, expires_at')
    .eq('user_id', userId)

  const live = (data ?? [])
    .filter((row) => isLive(row.expires_at))
    .map((row) => row.role_key)

  return (
    live.includes('project_staff') &&
    !live.some((role) =>
      (DEPARTMENT_SCHOLAR_ROLES as readonly string[]).includes(role),
    )
  )
}

/**
 * The resolved lead of each active project the member belongs to, mirroring
 * `app.project_lead_of_project()`: the PI, else the earliest live `pi`/`co_pi`
 * when the project records no PI. A Co-PI never outranks a PI.
 */
async function projectLeadRecipients(memberId: string): Promise<PortalRecipient[]> {
  const admin = createAdminClient()

  const { data: memberships } = await admin
    .from('project_members')
    .select('project_id')
    .eq('user_id', memberId)
    .eq('status', 'active')

  const projectIds = [...new Set((memberships ?? []).map((row) => row.project_id))]
  if (projectIds.length === 0) return []

  const { data: projects } = await admin
    .from('projects')
    .select('id, pi_id')
    .in('id', projectIds)
    .eq('status', 'active')

  const rows = projects ?? []
  const leads = new Set<string>()
  for (const project of rows) {
    if (project.pi_id) leads.add(project.pi_id)
  }

  const withoutPi = rows
    .filter((project) => project.pi_id === null)
    .map((project) => project.id)

  if (withoutPi.length > 0) {
    const { data: coPis } = await admin
      .from('project_members')
      .select('project_id, user_id, member_role, created_at')
      .in('project_id', withoutPi)
      .eq('status', 'active')
      .in('member_role', ['pi', 'co_pi'])

    const ordered = [...(coPis ?? [])].sort((left, right) => {
      const rank = (role: string) => (role === 'pi' ? 0 : 1)
      return (
        rank(left.member_role) - rank(right.member_role) ||
        Date.parse(left.created_at) - Date.parse(right.created_at)
      )
    })

    const chosen = new Map<string, string>()
    for (const row of ordered) {
      if (!chosen.has(row.project_id)) chosen.set(row.project_id, row.user_id)
    }
    for (const userId of chosen.values()) leads.add(userId)
  }

  return profileRecipients([...leads])
}

/** The deciders of `stage` on `route`, or an empty list when none is recorded. */
export async function claimDeciderRecipients(
  route: ClaimRoute,
  stage: number,
  claimantId: string,
): Promise<PortalRecipient[]> {
  if (route === 'guide_chair' && stage >= 2) return chairRecipients()
  if (route === 'office') return officeRecipients()

  if (route === 'guide' && (await isProjectStaffOnly(claimantId))) {
    return projectLeadRecipients(claimantId)
  }

  return primaryGuideRecipients(claimantId)
}
