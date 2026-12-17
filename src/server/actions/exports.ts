'use server'

import { ROLES, roleLabel, type RoleKey } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import { auditExport, resolveExportScope } from '@/server/reports/export-guard'
import {
  buildExportMeta,
  EXPORT_ROW_LIMIT,
  ExportError,
  validateExportRange,
  type ExportMeta,
} from '@/server/reports/export-safety'
import type { LeaveStatus } from '@/types/database'

/**
 * Data assembly for the register exports.
 *
 * These are the only reads in the portal that leave the building as a file, so
 * each builder owns its whole authority chain rather than trusting the route:
 * this module is `'use server'`, which makes every exported async function a
 * callable endpoint. A `POST` to the action id therefore meets the same AAL2,
 * seat and org gate plus the same range validation the route applies.
 *
 * Every query is service role (the registers span other people's rows, which no
 * policy shows the office as a whole) and therefore carries an explicit
 * `org_id = <actor's org>` predicate. RLS cannot be the backstop here.
 */

export interface ExportRequest {
  /** Inclusive ISO `YYYY-MM-DD`. */
  from?: string | null
  /** Inclusive ISO `YYYY-MM-DD`. */
  to?: string | null
  /**
   * Org code or id. Optional for a member (the active org is used); required
   * only when a platform administrator with no membership names a tenant.
   */
  org?: string | null
}

export interface LeaveExportRow {
  roll: string
  name: string
  programme: string
  department: string
  guide: string
  leaveType: string
  reason: string
  from: string
  to: string
  days: number
  status: string
  submitted: string
  decided: string
}

export interface LeaveExportResult {
  rows: LeaveExportRow[]
  totalDays: number
  from: string
  to: string
  meta: ExportMeta
}

export interface ClaimExportRow {
  ref: string
  claimant: string
  roll: string
  kind: string
  scheme: string
  title: string
  incurredOn: string
  amount: number
  status: string
  route: string
  submitted: string
  decided: string
}

export interface ClaimExportResult {
  rows: ClaimExportRow[]
  totalAmount: number
  from: string
  to: string
  meta: ExportMeta
}

const STATUS_LABEL: Record<LeaveStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  advisor_review: 'With advisor',
  chair_review: 'With chair',
  approved: 'Approved',
  rejected: 'Rejected',
  returned: 'Returned',
  withdrawn: 'Withdrawn',
  active: 'On leave',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

interface RequestRow {
  id: string
  applicant_id: string
  leave_type: string
  reason: string | null
  starts_on: string
  ends_on: string
  total_days: number
  status: LeaveStatus
  submitted_at: string | null
  decided_at: string | null
}

interface ProfileRow {
  id: string
  full_name: string
  roll_number: string | null
  role_title: string | null
  department: string | null
}

interface RoleRow {
  user_id: string
  role_key: RoleKey
  expires_at: string | null
}

interface AdvisorRow {
  student_id: string
  advisor_id: string
  is_primary: boolean
  effective_from: string
  effective_to: string | null
}

interface LeaveTypeRow {
  key: string
  label: string
}

function isLiveGrant(expiresAt: string | null): boolean {
  if (expiresAt === null) return true
  const ms = Date.parse(expiresAt)
  return Number.isFinite(ms) && ms > Date.now()
}

function timestampLabel(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toISOString().slice(0, 16).replace('T', ' ')
}

function bestRole(rows: readonly RoleRow[]): RoleKey | null {
  let role: RoleKey | null = null
  for (const row of rows) {
    if (!isLiveGrant(row.expires_at)) continue
    if (role === null || ROLES[row.role_key].rank > ROLES[role].rank) {
      role = row.role_key
    }
  }
  return role
}

/**
 * Returns leave records that intersect the requested range. Overlap, rather
 * than a start-date filter, means a leave spanning two quarters appears in the
 * register for both quarters instead of silently falling outside both.
 */
export async function buildLeaveExport(
  input: ExportRequest | null,
): Promise<LeaveExportResult> {
  const request = input ?? {}
  const session = await getSession()
  const scope = await resolveExportScope(session, request.org)
  const range = validateExportRange(request.from, request.to)

  const admin = createAdminClient()

  const {
    data: requestRows,
    error,
    count,
  } = await admin
    .from('leave_requests')
    .select(
      'id, applicant_id, leave_type, reason, starts_on, ends_on, total_days, status, submitted_at, decided_at',
      { count: 'exact' },
    )
    // `leave_requests.org_id` (0045) is the tenant boundary and is part of the
    // curated row type, so the predicate stays typed.
    .eq('org_id', scope.orgId)
    .lte('starts_on', range.to)
    .gte('ends_on', range.from)
    .order('starts_on', { ascending: true })
    .order('id', { ascending: true })
    .limit(EXPORT_ROW_LIMIT)
    .overrideTypes<RequestRow[], { merge: false }>()

  if (error) {
    // Never return the database's own message: it names columns and constraints.
    console.error('leave export query failed:', error.code ?? 'unknown', error.message)
    throw new ExportError('The leave register could not be read.', 500)
  }

  const requests = requestRows ?? []
  const meta = buildExportMeta({
    orgId: scope.orgId,
    orgCode: scope.orgCode,
    from: range.from,
    to: range.to,
    rows: requests.length,
    totalRows: count,
  })

  const rows = await mapLeaveRows(admin, requests, scope.orgId)

  await auditExport(scope, {
    action: 'export.leave',
    format: 'spreadsheetml',
    from: range.from,
    to: range.to,
    rows: rows.length,
    totalRows: meta.totalRows,
    truncated: meta.truncated,
    limit: meta.limit,
  })

  const totalDays = rows.reduce((sum, row) => sum + row.days, 0)

  return {
    rows,
    totalDays: Math.round(totalDays * 100) / 100,
    from: range.from,
    to: range.to,
    meta,
  }
}

type AdminClient = ReturnType<typeof createAdminClient>

async function mapLeaveRows(
  admin: AdminClient,
  requests: readonly RequestRow[],
  orgId: string,
): Promise<LeaveExportRow[]> {
  if (requests.length === 0) return []

  const applicantIds = [...new Set(requests.map((row) => row.applicant_id))]
  const today = new Date().toISOString().slice(0, 10)

  const [profileResult, roleResult, advisorResult, typeResult] = await Promise.all([
    admin
      .from('profiles')
      .select('id, full_name, roll_number, role_title, department')
      .in('id', applicantIds)
      .eq('org_id', orgId)
      .overrideTypes<ProfileRow[], { merge: false }>(),
    admin
      .from('user_roles')
      .select('user_id, role_key, expires_at')
      .in('user_id', applicantIds)
      .overrideTypes<RoleRow[], { merge: false }>(),
    admin
      .from('advisor_assignments')
      .select('student_id, advisor_id, is_primary, effective_from, effective_to')
      .in('student_id', applicantIds)
      .eq('status', 'accepted')
      .lte('effective_from', today)
      .overrideTypes<AdvisorRow[], { merge: false }>(),
    admin
      .from('leave_types')
      .select('key, label')
      .overrideTypes<LeaveTypeRow[], { merge: false }>(),
  ])

  const profiles = new Map<string, ProfileRow>()
  for (const profile of profileResult.data ?? []) {
    profiles.set(profile.id, profile)
  }

  const rolesByUser = new Map<string, RoleRow[]>()
  for (const role of roleResult.data ?? []) {
    const list = rolesByUser.get(role.user_id) ?? []
    list.push(role)
    rolesByUser.set(role.user_id, list)
  }

  const advisorsByStudent = new Map<string, AdvisorRow>()
  for (const advisor of advisorResult.data ?? []) {
    if (advisor.effective_to !== null && advisor.effective_to < today) continue
    const existing = advisorsByStudent.get(advisor.student_id)
    if (!existing || (!existing.is_primary && advisor.is_primary)) {
      advisorsByStudent.set(advisor.student_id, advisor)
    }
  }

  const advisorIds = [
    ...new Set([...advisorsByStudent.values()].map((row) => row.advisor_id)),
  ]

  const advisorProfiles =
    advisorIds.length > 0
      ? await admin
          .from('profiles')
          .select('id, full_name, roll_number, role_title, department')
          .in('id', advisorIds)
          .eq('org_id', orgId)
          .overrideTypes<ProfileRow[], { merge: false }>()
      : { data: [] as ProfileRow[] }

  const advisorNames = new Map<string, string>()
  for (const profile of advisorProfiles.data ?? []) {
    advisorNames.set(profile.id, profile.full_name)
  }

  const leaveTypeLabels = new Map<string, string>()
  for (const type of typeResult.data ?? []) {
    leaveTypeLabels.set(type.key, type.label)
  }

  const rows: LeaveExportRow[] = requests.map((request) => {
    const profile = profiles.get(request.applicant_id)
    const role = bestRole(rolesByUser.get(request.applicant_id) ?? [])
    const advisor = advisorsByStudent.get(request.applicant_id)
    const programme = profile?.role_title?.trim() || (role ? roleLabel(role) : '—')

    return {
      roll: profile?.roll_number ?? '—',
      name: profile?.full_name ?? '—',
      programme,
      department: profile?.department ?? '—',
      guide: advisor ? (advisorNames.get(advisor.advisor_id) ?? '—') : '—',
      leaveType: leaveTypeLabels.get(request.leave_type) ?? request.leave_type,
      reason: request.reason?.trim() || '—',
      from: request.starts_on,
      to: request.ends_on,
      days: Number(request.total_days),
      status: STATUS_LABEL[request.status],
      submitted: timestampLabel(request.submitted_at),
      decided: timestampLabel(request.decided_at),
    }
  })

  rows.sort(
    (left, right) =>
      left.roll.localeCompare(right.roll) ||
      left.name.localeCompare(right.name) ||
      left.from.localeCompare(right.from),
  )

  return rows
}

export async function buildClaimsExport(
  input: ExportRequest | null,
): Promise<ClaimExportResult> {
  const request = input ?? {}
  const session = await getSession()
  const scope = await resolveExportScope(session, request.org)
  const range = validateExportRange(request.from, request.to)

  const admin = createAdminClient()

  const {
    data: claimRows,
    error,
    count,
  } = await admin
    .from('claims')
    .select(
      'id, ref, claimant_id, kind, scheme, title, incurred_on, total_amount, status, route, submitted_at, decided_at',
      { count: 'exact' },
    )
    // Same tenant predicate as the leave register; `claims.org_id` (0045) is in
    // the curated row type, so this stays a typed `.eq()`.
    .eq('org_id', scope.orgId)
    .gte('incurred_on', range.from)
    .lte('incurred_on', range.to)
    .order('incurred_on', { ascending: true })
    .order('id', { ascending: true })
    .limit(EXPORT_ROW_LIMIT)

  if (error) {
    console.error('claims export query failed:', error.code ?? 'unknown', error.message)
    throw new ExportError('The claims register could not be read.', 500)
  }

  const claims = claimRows ?? []
  const meta = buildExportMeta({
    orgId: scope.orgId,
    orgCode: scope.orgCode,
    from: range.from,
    to: range.to,
    rows: claims.length,
    totalRows: count,
  })

  const rows = await mapClaimRows(admin, claims, scope.orgId)

  await auditExport(scope, {
    action: 'export.claims',
    format: 'spreadsheetml',
    from: range.from,
    to: range.to,
    rows: rows.length,
    totalRows: meta.totalRows,
    truncated: meta.truncated,
    limit: meta.limit,
  })

  const totalAmount = rows.reduce((sum, row) => sum + row.amount, 0)

  return {
    rows,
    totalAmount: Math.round(totalAmount * 100) / 100,
    from: range.from,
    to: range.to,
    meta,
  }
}

interface ClaimRow {
  id: string
  ref: string | null
  claimant_id: string
  kind: string
  scheme: string | null
  title: string
  incurred_on: string
  total_amount: number
  status: string
  route: string
  submitted_at: string | null
  decided_at: string | null
}

async function mapClaimRows(
  admin: AdminClient,
  claims: readonly ClaimRow[],
  orgId: string,
): Promise<ClaimExportRow[]> {
  if (claims.length === 0) return []

  const claimantIds = [...new Set(claims.map((claim) => claim.claimant_id))]
  const { data: profileRows } = await admin
    .from('profiles')
    .select('id, full_name, roll_number')
    .in('id', claimantIds)
    .eq('org_id', orgId)

  const profiles = new Map<string, { full_name: string; roll_number: string | null }>()
  for (const profile of profileRows ?? []) {
    profiles.set(profile.id, {
      full_name: profile.full_name,
      roll_number: profile.roll_number,
    })
  }

  return claims.map((claim) => {
    const person = profiles.get(claim.claimant_id)
    return {
      ref: claim.ref ?? claim.id.slice(0, 8),
      claimant: person?.full_name ?? '—',
      roll: person?.roll_number ?? '—',
      kind: claim.kind === 'contingency' ? 'Contingency' : 'Bill',
      scheme: claim.scheme ?? '—',
      title: claim.title,
      incurredOn: claim.incurred_on,
      amount: Number(claim.total_amount),
      status: claim.status,
      route: claim.route,
      submitted: timestampLabel(claim.submitted_at),
      decided: timestampLabel(claim.decided_at),
    }
  })
}
