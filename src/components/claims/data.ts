import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import { hasAnyRole } from '@/lib/rbac'
import type { SessionUser } from '@/server/auth/session'
import type { ClaimStatus, Database } from '@/types/database'

import { type ClaimKind, type ClaimRoute, routeSummary } from './routing'

/**
 * Claim reads used by the detail page and the approvals queue.
 *
 * Each query names its columns and returns a narrow shape. The guide check
 * mirrors `app.is_advisor_of()` and the `claims_update_guide` policy from
 * migration 0022, but Postgres remains the authority: this only decides what to
 * render and lets the action fail with a clear sentence before the insert.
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

/** True when `advisorId` is the claimant's live, accepted guide. */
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
    .is('effective_to', null)
    .limit(1)

  return (data ?? []).length > 0
}

export interface ClaimAuthorityTarget {
  route: ClaimRoute
  stage: number
  claimantId: string
}

/**
 * Whether the signed-in member is the approver at the claim's current stage.
 *
 * Office and chair stages are role checks; the guide stage is the accepted
 * advisor assignment. Nobody decides their own claim.
 */
export async function canDecideClaim(
  client: ClaimClient,
  session: SessionUser,
  target: ClaimAuthorityTarget,
): Promise<boolean> {
  if (session.status !== 'active') return false
  if (target.claimantId === session.id) return false

  if (target.route === 'office') {
    return hasAnyRole(session.roles, ['office', 'super_admin'])
  }

  if (target.route === 'guide_chair' && target.stage >= 2) {
    return hasAnyRole(session.roles, ['chair', 'super_admin'])
  }

  if (hasAnyRole(session.roles, ['super_admin'])) return true
  return isAcceptedGuideOf(client, session.id, target.claimantId)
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
      'id, ref, title, kind, scheme, total_amount, status, stage, route, claimant_id, submitted_at',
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
    .is('effective_to', null)

  const adviseeIds = new Set((advice ?? []).map((row) => row.student_id))

  const mine = rows.filter((row) => {
    if (row.claimant_id === session.id) return false
    if (row.route === 'office') {
      return hasAnyRole(session.roles, ['office', 'super_admin'])
    }
    if (row.route === 'guide_chair' && row.stage >= 2) {
      return hasAnyRole(session.roles, ['chair', 'super_admin'])
    }
    return adviseeIds.has(row.claimant_id)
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
