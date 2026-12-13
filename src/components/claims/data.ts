import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import { hasAnyRole } from '@/lib/rbac'
import { hasChairAuthority, hasOfficeAuthority } from '@/lib/authority'
import type { SessionUser } from '@/server/auth/session'
import type { ClaimStatus, Database } from '@/types/database'

import { type ClaimKind, type ClaimRoute, isRelationshipStage, routeSummary } from './routing'
import { proxyRaiserCannotDecide } from './lifecycle'

/**
 * Claim reads used by the detail page and the approvals queue.
 *
 * Each query names its columns and returns a narrow shape. The guide check
 * mirrors `app.is_primary_guide_of()` and the project check mirrors
 * `app.is_project_lead_of()` from migration 0046, but Postgres remains the
 * authority: this only decides what to render and lets the action fail with a
 * clear sentence before the insert.
 */

export type ClaimClient = SupabaseClient<Database>

export interface ClaimPerson {
  id: string
  fullName: string
  roleTitle: string | null
}

/** Names come from the `directory` view, which every member can read. */
export async function claimPeople(
  client: ClaimClient,
  ids: readonly string[],
): Promise<Map<string, ClaimPerson>> {
  const unique = [...new Set(ids)]
  const people = new Map<string, ClaimPerson>()
  if (unique.length === 0) return people

  const { data } = await client
    .from('directory')
    .select('id, full_name, display_name, role_title')
    .in('id', unique)

  for (const row of data ?? []) {
    people.set(row.id, {
      id: row.id,
      fullName: row.display_name ?? row.full_name,
      roleTitle: row.role_title,
    })
  }

  return people
}

export interface ClaimApprovalEntry {
  id: string
  stage: number
  decision: 'approve' | 'reject' | 'return'
  comments: string | null
  decidedAt: string
  approverId: string
  approverName: string
  approverTitle: string | null
}

export async function listClaimApprovals(
  client: ClaimClient,
  claimId: string,
): Promise<ClaimApprovalEntry[]> {
  const { data } = await client
    .from('claim_approvals')
    .select('id, stage, decision, comments, decided_at, approver_id')
    .eq('claim_id', claimId)
    .order('decided_at', { ascending: true })
    .order('stage', { ascending: true })

  const rows = data ?? []
  if (rows.length === 0) return []

  const people = await claimPeople(
    client,
    rows.map((row) => row.approver_id),
  )

  return rows.map((row) => {
    const person = people.get(row.approver_id)
    return {
      id: row.id,
      stage: row.stage,
      decision: row.decision,
      comments: row.comments,
      decidedAt: row.decided_at,
      approverId: row.approver_id,
      approverName: person?.fullName ?? 'Approver',
      approverTitle: person?.roleTitle ?? null,
    }
  })
}

/** True when `advisorId` is the claimant's live, accepted *primary* guide. */
export async function isAcceptedGuideOf(
  client: ClaimClient,
  advisorId: string,
  claimantId: string,
): Promise<boolean> {
  const { data } = await client
    .from('advisor_assignments')
    .select('id')
    .eq('student_id', claimantId)
    .eq('advisor_id', advisorId)
    .eq('status', 'accepted')
    .eq('is_primary', true)
    .is('effective_to', null)
    .limit(1)

  return (data ?? []).length > 0
}

/**
 * Mirror of `app.is_project_lead_of()`: the caller is the resolved lead (PI,
 * or the sole Co-PI of a PI-less project) of an active project the claimant
 * belongs to. A Co-PI never outranks a PI.
 */
export async function isProjectLeadOf(
  client: ClaimClient,
  leadId: string,
  memberId: string,
): Promise<boolean> {
  if (!leadId || !memberId || leadId === memberId) return false

  const { data: memberships } = await client
    .from('project_members')
    .select('project_id')
    .eq('user_id', memberId)
    .eq('status', 'active')

  const projectIds = [...new Set((memberships ?? []).map((row) => row.project_id))]
  if (projectIds.length === 0) return false

  const { data: projects } = await client
    .from('projects')
    .select('id, pi_id')
    .in('id', projectIds)
    .eq('status', 'active')

  const rows = projects ?? []
  if (rows.some((project) => project.pi_id === leadId)) return true

  const withoutPi = rows
    .filter((project) => project.pi_id === null)
    .map((project) => project.id)
  if (withoutPi.length === 0) return false

  const { data: coPis } = await client
    .from('project_members')
    .select('project_id')
    .in('project_id', withoutPi)
    .eq('user_id', leadId)
    .eq('status', 'active')
    .in('member_role', ['pi', 'co_pi'])

  return (coPis ?? []).length > 0
}

export interface ClaimAuthorityTarget {
  route: ClaimRoute
  stage: number
  claimantId: string
  /** Who entered the claim; the raiser never decides a relationship stage. */
  raisedBy?: string | null
  /** Claim org when the caller knows it; otherwise the active-org seat flags. */
  orgId?: string | null
}

/**
 * A live office/chair seat in the claim's org. `getSession()` has already
 * applied the 0045 bridge, so an explicit false means a seat exists for someone
 * else and the stale global role must not decide.
 */
function hasSeat(
  session: SessionUser,
  orgId: string | null | undefined,
  seat: 'office' | 'chair',
): boolean {
  if (orgId) {
    const org = session.orgs.find((entry) => entry.id === orgId)
    if (org) return seat === 'office' ? org.office : org.chair
  }
  return seat === 'office' ? session.isOrgOffice : session.isOrgChair
}

/**
 * Whether the signed-in member is the approver at the claim's current stage.
 *
 * Office and chair stages are role checks; the guide stage is the accepted
 * *primary* advisor assignment in force today, or the project PI for a project
 * member. Nobody decides their own claim, and the person who raised a claim on
 * somebody else's behalf does not decide its guide stage (0055, audit C1).
 */
export async function canDecideClaim(
  client: ClaimClient,
  session: SessionUser,
  target: ClaimAuthorityTarget,
): Promise<boolean> {
  if (session.status !== 'active') return false
  if (target.claimantId === session.id) return false
  if (
    proxyRaiserCannotDecide(session.id, {
      route: target.route,
      stage: target.stage,
      claimantId: target.claimantId,
      raisedBy: target.raisedBy ?? null,
    })
  ) {
    return false
  }

  const isSuperAdmin = hasAnyRole(session.roles, ['super_admin'])
  const isOffice = hasOfficeAuthority({
    roles: session.roles,
    isOrgOffice: hasSeat(session, target.orgId, 'office'),
  })
  const isChair = hasChairAuthority({
    roles: session.roles,
    isOrgChair: hasSeat(session, target.orgId, 'chair'),
  })

  if (target.route === 'office') {
    return isOffice
  }

  if (target.route === 'guide_chair' && target.stage >= 2) {
    return isChair
  }

  if (isSuperAdmin) return true

  if (isRelationshipStage(target.route, target.stage)) {
    if (await isAcceptedGuideOf(client, session.id, target.claimantId)) return true
    // A project member's single stage is the PI's decision. `isProjectLeadOf`
    // is false when the caller merely shares a project as a peer.
    return isProjectLeadOf(client, session.id, target.claimantId)
  }

  return false
}

export interface ClaimQueueItem {
  id: string
  ref: string | null
  title: string
  kind: ClaimKind
  scheme: string | null
  totalAmount: number
  status: ClaimStatus
  stage: number
  route: ClaimRoute
  claimantId: string
  claimantName: string
  claimantTitle: string | null
  submittedAt: string | null
  summary: string
}

/**
 * Claims awaiting the signed-in member. RLS already narrows what they can see
 * (a professor only sees advisees); this picks the rows whose current stage is
 * theirs.
 */
export async function loadClaimQueue(
  client: ClaimClient,
  session: SessionUser,
): Promise<ClaimQueueItem[]> {
  if (session.status !== 'active') return []

  const { data } = await client
    .from('claims')
    .select(
      'id, ref, title, kind, scheme, total_amount, status, stage, route, claimant_id, raised_by, org_id, submitted_at',
    )
    .in('status', ['submitted', 'under_review'])
    .order('submitted_at', { ascending: true, nullsFirst: false })
    .limit(200)

  const rows = data ?? []
  if (rows.length === 0) return []

  const { data: advice } = await client
    .from('advisor_assignments')
    .select('student_id')
    .eq('advisor_id', session.id)
    .eq('status', 'accepted')
    .eq('is_primary', true)
    .is('effective_to', null)

  const adviseeIds = new Set((advice ?? []).map((row) => row.student_id))
  const claimantIds = [...new Set(rows.map((row) => row.claimant_id))]

  // Project members the caller leads (PI, or sole Co-PI of a PI-less project).
  const { data: memberRows } = await client
    .from('project_members')
    .select('user_id, project_id')
    .in('user_id', claimantIds)
    .eq('status', 'active')

  const projectIds = [...new Set((memberRows ?? []).map((row) => row.project_id))]
  const leadOfProject = new Map<string, string | null>()

  if (projectIds.length > 0) {
    const { data: projects } = await client
      .from('projects')
      .select('id, pi_id')
      .in('id', projectIds)
      .eq('status', 'active')

    for (const project of projects ?? []) leadOfProject.set(project.id, project.pi_id)

    const withoutPi = (projects ?? [])
      .filter((project) => project.pi_id === null)
      .map((project) => project.id)

    if (withoutPi.length > 0) {
      const { data: coPis } = await client
        .from('project_members')
        .select('project_id, user_id')
        .in('project_id', withoutPi)
        .eq('status', 'active')
        .in('member_role', ['pi', 'co_pi'])

      for (const row of coPis ?? []) {
        if (!leadOfProject.get(row.project_id)) {
          leadOfProject.set(row.project_id, row.user_id)
        }
      }
    }
  }

  const membersLed = new Set(
    (memberRows ?? [])
      .filter((row) => leadOfProject.get(row.project_id) === session.id)
      .map((row) => row.user_id),
  )

  const mine = rows.filter((row) => {
    if (row.claimant_id === session.id) return false
    if (row.route === 'office') {
      return hasOfficeAuthority({
        roles: session.roles,
        isOrgOffice: hasSeat(session, row.org_id, 'office'),
      })
    }
    if (row.route === 'guide_chair' && row.stage >= 2) {
      return hasChairAuthority({
        roles: session.roles,
        isOrgChair: hasSeat(session, row.org_id, 'chair'),
      })
    }
    if (isRelationshipStage(row.route, row.stage)) {
      // The proxy raiser is never the relationship decider (0055).
      if (row.raised_by === session.id) return false
      if (hasAnyRole(session.roles, ['super_admin'])) return true
      return adviseeIds.has(row.claimant_id) || membersLed.has(row.claimant_id)
    }
    return false
  })

  if (mine.length === 0) return []

  const people = await claimPeople(
    client,
    mine.map((row) => row.claimant_id),
  )

  return mine.map((row) => {
    const person = people.get(row.claimant_id)
    return {
      id: row.id,
      ref: row.ref,
      title: row.title,
      kind: row.kind,
      scheme: row.scheme,
      totalAmount: Number(row.total_amount),
      status: row.status,
      stage: row.stage,
      route: row.route,
      claimantId: row.claimant_id,
      claimantName: person?.fullName ?? 'Unknown claimant',
      claimantTitle: person?.roleTitle ?? null,
      submittedAt: row.submitted_at,
      summary: routeSummary(row.route, row.stage),
    }
  })
}
