'use server'

import { hasAnyRole, ROLES, roleLabel, type RoleKey } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import type { LeaveStatus } from '@/types/database'

/**
 * Data assembly for the quarterly leave register export.
 *
 * The route that serves this (`/api/export/leave`) owns authentication and role
 * checks. This module only reads the rows and maps them into flat, Excel-friendly
 * shapes, using the service-role client because the export is already gated to
 * office/chair/super-admin at the route boundary.
 */

export interface LeaveExportRange {
  /** Inclusive ISO `YYYY-MM-DD`. */
  from: string
  /** Inclusive ISO `YYYY-MM-DD`. */
  to: string
}

export interface LeaveExportRow {
  roll: string
  name: string
  programme: string
  department: string
  guide: string
  leaveType: string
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
  range: LeaveExportRange,
): Promise<LeaveExportResult> {
  // This is a `'use server'` module, so re-derive the caller rather than trust
  // the route's check alone. Postgres is not involved (the query is service
  // role), which makes the identity check here the authority for this read.
  const session = await getSession()
  if (!session) {
    throw new Error('Sign in to export the leave register.')
  }
  if (session.status === 'blocked' || session.status === 'suspended') {
    throw new Error('This account cannot export records.')
  }
  if (!hasAnyRole(session.roles, ['super_admin', 'chair', 'office'])) {
    throw new Error('Only the office, chair or a super admin may export leave records.')
  }

  const admin = createAdminClient()

  const { data: requestRows, error } = await admin
    .from('leave_requests')
    .select(
      'id, applicant_id, leave_type, starts_on, ends_on, total_days, status, submitted_at, decided_at',
    )
    .lte('starts_on', range.to)
    .gte('ends_on', range.from)
    .order('starts_on', { ascending: true })
    .order('id', { ascending: true })
    .limit(5000)
    .overrideTypes<RequestRow[], { merge: false }>()

  if (error) {
    throw new Error(error.message)
  }

  const requests = requestRows ?? []
  if (requests.length === 0) {
    return { rows: [], totalDays: 0, from: range.from, to: range.to }
  }

  const applicantIds = [...new Set(requests.map((row) => row.applicant_id))]
  const today = new Date().toISOString().slice(0, 10)

  const [profileResult, roleResult, advisorResult, typeResult] = await Promise.all([
    admin
      .from('profiles')
      .select('id, full_name, roll_number, role_title, department')
      .in('id', applicantIds)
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
    const programme =
      profile?.role_title?.trim() ||
      (role ? roleLabel(role) : '—')

    return {
      roll: profile?.roll_number ?? '—',
      name: profile?.full_name ?? '—',
      programme,
      department: profile?.department ?? '—',
      guide: advisor ? (advisorNames.get(advisor.advisor_id) ?? '—') : '—',
      leaveType: leaveTypeLabels.get(request.leave_type) ?? request.leave_type,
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

  const totalDays = rows.reduce((sum, row) => sum + row.days, 0)

  return {
    rows,
    totalDays: Math.round(totalDays * 100) / 100,
    from: range.from,
    to: range.to,
  }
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
}

export async function buildClaimsExport(
  range: LeaveExportRange,
): Promise<ClaimExportResult> {
  const session = await getSession()
  if (!session) {
    throw new Error('Sign in to export the claims register.')
  }
  if (session.status === 'blocked' || session.status === 'suspended') {
    throw new Error('This account cannot export records.')
  }
  if (!hasAnyRole(session.roles, ['super_admin', 'chair', 'office'])) {
    throw new Error('Only the office, chair or a super admin may export bills and claims.')
  }

  const admin = createAdminClient()

  const { data: claimRows, error } = await admin
    .from('claims')
    .select(
      'id, ref, claimant_id, kind, scheme, title, incurred_on, total_amount, status, route, submitted_at, decided_at',
    )
    .gte('incurred_on', range.from)
    .lte('incurred_on', range.to)
    .order('incurred_on', { ascending: true })
    .limit(5000)

  if (error) {
    throw new Error(error.message)
  }

  const claims = claimRows ?? []
  if (claims.length === 0) {
    return { rows: [], totalAmount: 0, from: range.from, to: range.to }
  }

  const claimantIds = [...new Set(claims.map((c) => c.claimant_id))]
  const { data: profileRows } = await admin
    .from('profiles')
    .select('id, full_name, roll_number')
    .in('id', claimantIds)

  const profiles = new Map<string, { full_name: string; roll_number: string | null }>()
  for (const p of profileRows ?? []) {
    profiles.set(p.id, { full_name: p.full_name, roll_number: p.roll_number })
  }

  const rows: ClaimExportRow[] = claims.map((c) => {
    const person = profiles.get(c.claimant_id)
    return {
      ref: c.ref ?? c.id.slice(0, 8),
      claimant: person?.full_name ?? '—',
      roll: person?.roll_number ?? '—',
      kind: c.kind === 'contingency' ? 'Contingency' : 'Bill',
      scheme: c.scheme ?? '—',
      title: c.title,
      incurredOn: c.incurred_on,
      amount: Number(c.total_amount),
      status: c.status,
      route: c.route,
      submitted: timestampLabel(c.submitted_at),
      decided: timestampLabel(c.decided_at),
    }
  })

  const totalAmount = rows.reduce((sum, r) => sum + r.amount, 0)
  return {
    rows,
    totalAmount: Math.round(totalAmount * 100) / 100,
    from: range.from,
    to: range.to,
  }
}
