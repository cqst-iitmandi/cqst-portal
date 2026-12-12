import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

import { hasAnyRole, isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient } from '@/lib/supabase/server'
import type { SessionUser } from '@/server/auth/session'
import {
  academicHalfFor,
  academicYearFor,
  ANNUAL_QUOTA_DAYS,
  approvalChainFor,
  LIVE_STATUSES,
  proratedEntitlement,
  todayIST,
  type Balance,
  type LeaveStatus,
  type LeaveWindow,
  type SanctioningAuthority,
} from '@/server/services/leave-policy'
import type { Database, LeaveStatus as DbLeaveStatus } from '@/types/database'
import type { TypeUsage } from './types'

/**
 * Leave reads.
 *
 * Every query uses an explicit column list and returns a narrow shape; nothing
 * here composes HTML. Uses `LeaveRequestRow` from `src/types/database.ts`.
 */

export type LeaveClient = SupabaseClient<Database>

export { academicHalfFor, academicYearFor, proratedEntitlement }

export function defaultBalance(): Balance {
  return {
    entitled: ANNUAL_QUOTA_DAYS,
    used: 0,
    pending: 0,
    carryForward: 0,
  }
}

// ── Row shapes ──────────────────────────────────────────────────────────────

interface LeaveRequestCompatRow {
  id: string
  ref: string | null
  applicant_id: string
  leave_type: string
  academic_year: string | null
  starts_on: string
  ends_on: string
  half_day_start: boolean
  half_day_end: boolean
  total_days: number
  reason: string
  destination: string | null
  contact_during_leave: string | null
  status: DbLeaveStatus
  current_stage: number
  submitted_at: string | null
  decided_at: string | null
  cancelled_at: string | null
  cancellation_reason: string | null
  attempt: number
  created_at: string
  updated_at: string
  raised_by: string | null
  on_behalf_of: string | null
  raised_by_note: string | null
  leaving_station: boolean
  ta_duty_held: boolean
  ta_supervisor_name: string | null
  ta_arrangement: string | null
  apc_dc_note: string | null
  medical_officer_verified: boolean
  fitness_certificate_submitted: boolean
  emergency_exception: boolean
  emergency_reason: string | null
  sanctioning_authority: SanctioningAuthority
  prior_sanction_acknowledged: boolean
  public_token: string | null
}

const LEAVE_COLUMNS =
  'id, ref, applicant_id, leave_type, academic_year, starts_on, ends_on, ' +
  'half_day_start, half_day_end, total_days, reason, destination, ' +
  'contact_during_leave, status, current_stage, submitted_at, decided_at, ' +
  'cancelled_at, cancellation_reason, attempt, created_at, updated_at, ' +
  'raised_by, on_behalf_of, raised_by_note, leaving_station, ta_duty_held, ' +
  'ta_supervisor_name, ta_arrangement, apc_dc_note, medical_officer_verified, ' +
  'fitness_certificate_submitted, emergency_exception, emergency_reason, ' +
  'sanctioning_authority, prior_sanction_acknowledged, public_token'

export interface LeaveRecord {
  id: string
  ref: string | null
  applicantId: string
  leaveType: string
  academicYear: string | null
  startsOn: string
  endsOn: string
  halfDayStart: boolean
  halfDayEnd: boolean
  totalDays: number
  reason: string
  destination: string | null
  contactDuringLeave: string | null
  status: LeaveStatus
  currentStage: number
  submittedAt: string | null
  decidedAt: string | null
  cancelledAt: string | null
  cancellationReason: string | null
  attempt: number
  createdAt: string
  raisedBy: string | null
  onBehalfOf: string | null
  raisedByNote: string | null
  leavingStation: boolean
  taDutyHeld: boolean
  taSupervisorName: string | null
  taArrangement: string | null
  apcDcNote: string | null
  medicalOfficerVerified: boolean
  fitnessCertificateSubmitted: boolean
  emergencyException: boolean
  emergencyReason: string | null
  sanctioningAuthority: SanctioningAuthority
  priorSanctionAcknowledged: boolean
  publicToken: string | null
}

function mapLeaveRow(row: LeaveRequestCompatRow): LeaveRecord {
  return {
    id: row.id,
    ref: row.ref,
    applicantId: row.applicant_id,
    leaveType: row.leave_type,
    academicYear: row.academic_year,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    halfDayStart: row.half_day_start,
    halfDayEnd: row.half_day_end,
    totalDays: Number(row.total_days),
    reason: row.reason,
    destination: row.destination,
    contactDuringLeave: row.contact_during_leave,
    status: row.status,
    currentStage: row.current_stage,
    submittedAt: row.submitted_at,
    decidedAt: row.decided_at,
    cancelledAt: row.cancelled_at,
    cancellationReason: row.cancellation_reason,
    attempt: row.attempt,
    createdAt: row.created_at,
    raisedBy: row.raised_by,
    onBehalfOf: row.on_behalf_of,
    raisedByNote: row.raised_by_note,
    leavingStation: Boolean(row.leaving_station),
    taDutyHeld: Boolean(row.ta_duty_held),
    taSupervisorName: row.ta_supervisor_name,
    taArrangement: row.ta_arrangement,
    apcDcNote: row.apc_dc_note,
    medicalOfficerVerified: Boolean(row.medical_officer_verified),
    fitnessCertificateSubmitted: Boolean(row.fitness_certificate_submitted),
    emergencyException: Boolean(row.emergency_exception),
    emergencyReason: row.emergency_reason,
    sanctioningAuthority:
      row.sanctioning_authority === 'dean_academics' ? 'dean_academics' : 'chair',
    priorSanctionAcknowledged: row.prior_sanction_acknowledged ?? true,
    publicToken: row.public_token ?? null,
  }
}

/** True when the office entered the request for someone else. */
export function isProxyRequest(record: LeaveRecord): boolean {
  return (
    record.raisedBy !== null &&
    record.onBehalfOf !== null &&
    record.raisedBy !== record.onBehalfOf
  )
}

// ── Balance & usage ─────────────────────────────────────────────────────────

const balanceSummarySchema = z.object({
  entitled_days: z.coerce.number(),
  used_days: z.coerce.number(),
  pending_days: z.coerce.number(),
  carry_forward_days: z.coerce.number(),
})

/**
 * One academic year of balance. The RPC materialises the default 30 days when
 * no row exists yet, and refuses another person's balance unless the caller is
 * their advisor, the office, the chair or the super admin.
 */
export async function readBalance(
  client: LeaveClient,
  userId: string,
  year: string,
): Promise<Balance> {
  const { data, error } = await client.rpc('leave_balance_for', {
    p_user: userId,
    p_year: year,
  })

  if (error) {
    // Never fall back to a fabricated 30/0/0 balance: it disables every quota
    // and overlap check and tells the applicant a wrong number.
    throw new Error('Could not read the leave balance. Try again.')
  }

  if (data === null) return defaultBalance()

  const parsed = balanceSummarySchema.safeParse(data)
  if (!parsed.success) return defaultBalance()

  return {
    entitled: parsed.data.entitled_days,
    used: parsed.data.used_days,
    pending: parsed.data.pending_days,
    carryForward: parsed.data.carry_forward_days,
  }
}

const USAGE_STATUSES: readonly DbLeaveStatus[] = [
  'submitted',
  'advisor_review',
  'chair_review',
  'approved',
  'active',
  'completed',
]

/**
 * Days used/pending in `academicYear` and lifetime uses (for once-per-tenure
 * checks like Maternity/Paternity) for one leave type.
 */
export async function readTypeUsage(
  client: LeaveClient,
  applicantId: string,
  leaveType: string,
  academicYear: string,
): Promise<TypeUsage> {
  const { data, error } = await client
    .from('leave_requests')
    .select('academic_year, total_days')
    .eq('applicant_id', applicantId)
    .eq('leave_type', leaveType)
    .in('status', [...USAGE_STATUSES])

  if (error) {
    throw new Error('Could not read prior leave usage. Try again.')
  }

  let ayDays = 0
  let lifetimeCount = 0

  for (const row of data ?? []) {
    lifetimeCount += 1
    if (row.academic_year === academicYear) {
      ayDays += Number(row.total_days)
    }
  }

  return {
    ayDays: Math.round(ayDays * 2) / 2,
    lifetimeCount,
  }
}

/** Map of leaveType -> TypeUsage across all types for an applicant in one query. */
export async function readAllTypeUsage(
  client: LeaveClient,
  applicantId: string,
  academicYear: string,
): Promise<Record<string, TypeUsage>> {
  const { data } = await client
    .from('leave_requests')
    .select('leave_type, academic_year, total_days')
    .eq('applicant_id', applicantId)
    .in('status', [...USAGE_STATUSES])

  const result: Record<string, TypeUsage> = {}

  for (const row of data ?? []) {
    const entry = result[row.leave_type] ?? { ayDays: 0, lifetimeCount: 0 }
    entry.lifetimeCount += 1
    if (row.academic_year === academicYear) {
      entry.ayDays = Math.round((entry.ayDays + Number(row.total_days)) * 2) / 2
    }
    result[row.leave_type] = entry
  }

  return result
}

// ── Requests ────────────────────────────────────────────────────────────────

export interface LeaveListOptions {
  applicantId?: string
  applicantIds?: readonly string[]
  statuses?: readonly LeaveStatus[]
  limit?: number
}

export async function listLeaveRequests(
  client: LeaveClient,
  options: LeaveListOptions = {},
): Promise<LeaveRecord[]> {
  let query = client.from('leave_requests').select(LEAVE_COLUMNS)

  if (options.applicantId) query = query.eq('applicant_id', options.applicantId)
  if (options.applicantIds && options.applicantIds.length > 0) {
    query = query.in('applicant_id', [...options.applicantIds])
  }
  if (options.statuses && options.statuses.length > 0) {
    query = query.in('status', [...options.statuses])
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(options.limit ?? 100)
    .overrideTypes<LeaveRequestCompatRow[], { merge: false }>()

  if (error) {
    throw new Error('Could not load leave records. Try again.')
  }
  if (!data) return []
  return data.map(mapLeaveRow)
}

/** Live windows for one applicant, used by overlap, stretch & clubbing checks. */
export async function readLiveWindows(
  client: LeaveClient,
  applicantId: string,
  ignoreId?: string,
): Promise<LeaveWindow[]> {
  let query = client
    .from('leave_requests')
    .select('id, ref, leave_type, total_days, starts_on, ends_on, status')
    .eq('applicant_id', applicantId)
    .in('status', [...LIVE_STATUSES])

  if (ignoreId) query = query.neq('id', ignoreId)

  const { data, error } = await query
  if (error) {
    throw new Error('Could not read existing leave. Try again.')
  }
  return (data ?? []).map((row) => ({
    id: row.id,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    status: row.status,
    reference: row.ref ?? undefined,
    leaveType: row.leave_type,
    totalDays: Number(row.total_days),
  }))
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Look a request up by uuid or by the trailing serial of its reference. */
export async function getLeaveByRef(
  client: LeaveClient,
  refParam: string,
): Promise<LeaveRecord | null> {
  const value = refParam.trim()
  if (value.length === 0) return null

  let query = client.from('leave_requests').select(LEAVE_COLUMNS)

  if (UUID.test(value)) {
    query = query.eq('id', value)
  } else if (value.includes('/')) {
    query = query.eq('ref', value)
  } else {
    const serial = value.replace(/[%_]/g, '')
    query = query.like('ref', `CQST/LV/%/${serial}`)
  }

  const { data } = await query
    .limit(1)
    .overrideTypes<LeaveRequestCompatRow[], { merge: false }>()
  const row = data?.[0]
  return row ? mapLeaveRow(row) : null
}

// ── People & applicant metadata ─────────────────────────────────────────────

export interface PersonRef {
  id: string
  fullName: string
  email: string
  roleTitle: string | null
}

const PERSON_COLUMNS = 'id, full_name, email, role_title, display_name'

function personFrom(row: {
  id: string
  full_name: string
  email: string
  role_title: string | null
  display_name: string | null
}): PersonRef {
  return {
    id: row.id,
    fullName: row.display_name ?? row.full_name,
    email: row.email,
    roleTitle: row.role_title,
  }
}

/**
 * Names come from the `directory` view, not `profiles`: the view is readable by
 * every member and exposes only directory-safe columns.
 */
export async function namesFor(
  client: LeaveClient,
  ids: readonly string[],
): Promise<Map<string, PersonRef>> {
  const result = new Map<string, PersonRef>()
  const unique = [...new Set(ids)]
  if (unique.length === 0) return result

  const { data } = await client.from('directory').select(PERSON_COLUMNS).in('id', unique)

  for (const row of data ?? []) result.set(row.id, personFrom(row))
  return result
}

/** Directory list for the office's "on behalf of" picker. */
export async function listActivePeople(
  client: LeaveClient,
  excludeId: string,
  limit = 300,
): Promise<PersonRef[]> {
  const { data } = await client
    .from('directory')
    .select(PERSON_COLUMNS)
    .neq('id', excludeId)
    .order('full_name')
    .limit(limit)

  return (data ?? []).map(personFrom)
}

/**
 * Uses the `SECURITY DEFINER` RPC `leave_applicant_is_faculty` from migration 0015
 * so `office` callers (who cannot query `user_roles` under RLS) get an accurate
 * faculty/office determination.
 */
export async function isFacultyApplicant(
  client: LeaveClient,
  applicantId: string,
): Promise<boolean> {
  const { data, error } = await client.rpc('leave_applicant_is_faculty', {
    p_user: applicantId,
  })
  if (error) return false
  return Boolean(data)
}

export interface ApplicantProfileMeta {
  status: string
  rollNumber: string | null
  joinedOn: string | null
  fundingSource: string | null
  roles: RoleKey[]
  hasActivePrimaryAdvisor: boolean
  primaryAdvisorName: string | null
  /** The project PI a `project_staff` applicant answers to (0046). */
  hasActiveProjectLead: boolean
  projectLeadId: string | null
  projectLeadName: string | null
}

/**
 * Reads an applicant's role/profile/advisor metadata for leave submission or
 * official record rendering. Callers must already have authorized access to the
 * applicant (self, advisor/office/chair/super_admin).
 */
export async function readApplicantMeta(
  applicantId: string,
): Promise<ApplicantProfileMeta> {
  const admin = createAdminClient()
  const today = todayIST()
  const nowIso = new Date().toISOString()

  const [{ data: profile }, { data: roleRows }, { data: advisorRows }] = await Promise.all([
    admin
      .from('profiles')
      .select('status, roll_number, joined_on, funding_source')
      .eq('id', applicantId)
      .maybeSingle(),
    admin
      .from('user_roles')
      .select('role_key, expires_at')
      .eq('user_id', applicantId),
    admin
      .from('advisor_assignments')
      .select('advisor_id, is_primary, effective_from, effective_to')
      .eq('student_id', applicantId)
      .lte('effective_from', today),
  ])

  const roles: RoleKey[] = (roleRows ?? [])
    .filter((r) => r.expires_at === null || r.expires_at > nowIso)
    .map((r) => r.role_key)
    .filter(isRoleKey)

  const activePrimary = (advisorRows ?? []).find(
    (a) => a.is_primary && (a.effective_to === null || a.effective_to >= today),
  )

  const [primaryAdvisorName, projectLead] = await Promise.all([
    activePrimary ? personName(activePrimary.advisor_id) : Promise.resolve(null),
    projectLeadFor(applicantId),
  ])

  return {
    status: profile?.status ?? 'blocked',
    rollNumber: profile?.roll_number ?? null,
    joinedOn: profile?.joined_on ?? null,
    fundingSource: profile?.funding_source ?? null,
    roles,
    hasActivePrimaryAdvisor: Boolean(activePrimary),
    primaryAdvisorName,
    hasActiveProjectLead: projectLead !== null,
    projectLeadId: projectLead?.id ?? null,
    projectLeadName: projectLead?.name ?? null,
  }
}

async function personName(userId: string): Promise<string | null> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('full_name, display_name')
    .eq('id', userId)
    .maybeSingle()
  return data ? (data.display_name ?? data.full_name) : null
}

/**
 * Resolve the project lead a member answers to, mirroring
 * `app.project_lead_for()` (0046): the PI of an active project first, else the
 * sole Co-PI of a project that records no PI. A Co-PI never outranks a PI.
 */
async function projectLeadFor(
  memberId: string,
): Promise<{ id: string; name: string | null } | null> {
  const admin = createAdminClient()

  const { data: memberships } = await admin
    .from('project_members')
    .select('project_id')
    .eq('user_id', memberId)
    .eq('status', 'active')

  const projectIds = [...new Set((memberships ?? []).map((row) => row.project_id))]
  if (projectIds.length === 0) return null

  const { data: projects } = await admin
    .from('projects')
    .select('id, pi_id, starts_on')
    .in('id', projectIds)
    .eq('status', 'active')
    .order('starts_on', { ascending: true, nullsFirst: false })

  const rows = projects ?? []
  if (rows.length === 0) return null

  const withoutPi = rows.filter((project) => project.pi_id === null).map((p) => p.id)
  const coPiByProject = new Map<string, string>()

  if (withoutPi.length > 0) {
    const { data: coPis } = await admin
      .from('project_members')
      .select('project_id, user_id')
      .in('project_id', withoutPi)
      .eq('status', 'active')
      .in('member_role', ['pi', 'co_pi'])
      .order('created_at', { ascending: true })

    for (const row of coPis ?? []) {
      if (!coPiByProject.has(row.project_id)) coPiByProject.set(row.project_id, row.user_id)
    }
  }

  // Same order as `app.project_lead_for`: the earliest live project whose lead
  // resolves wins; a PI always outranks a Co-PI within one project.
  for (const project of rows) {
    const leadId =
      project.pi_id ?? coPiByProject.get(project.id) ?? null
    if (leadId) return { id: leadId, name: await personName(leadId) }
  }

  return null
}

// ── Approvals ───────────────────────────────────────────────────────────────

export interface ApprovalEntry {
  id: string
  stage: number
  attempt: number
  decision: 'approve' | 'reject' | 'return' | 'delegate'
  comments: string | null
  decidedAt: string
  approverId: string
  approverRole: string | null
  signatureHash: string
  source: string
}

export async function listApprovals(
  client: LeaveClient,
  requestId: string,
): Promise<ApprovalEntry[]> {
  const { data } = await client
    .from('leave_approvals')
    .select(
      'id, stage, attempt, decision, comments, decided_at, approver_id, approver_role, signature_hash, source',
    )
    .eq('request_id', requestId)
    .order('seq', { ascending: true })

  return (data ?? []).map((row) => ({
    id: row.id,
    stage: row.stage,
    attempt: row.attempt,
    decision: row.decision,
    comments: row.comments,
    decidedAt: row.decided_at,
    approverId: row.approver_id,
    approverRole: row.approver_role,
    signatureHash: row.signature_hash,
    source: row.source,
  }))
}

// ── Attachments ─────────────────────────────────────────────────────────────

export interface AttachmentEntry {
  id: string
  fileName: string
  mimeType: string
  sizeBytes: number
  url: string | null
}

export async function listAttachments(
  client: LeaveClient,
  requestId: string,
): Promise<AttachmentEntry[]> {
  const { data } = await client
    .from('leave_attachments')
    .select('id, storage_path, file_name, mime_type, size_bytes')
    .eq('request_id', requestId)
    .order('created_at', { ascending: true })

  const rows = data ?? []
  if (rows.length === 0) return []

  const { data: signed } = await client.storage.from('documents').createSignedUrls(
    rows.map((row) => row.storage_path),
    60,
  )

  return rows.map((row) => ({
    id: row.id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    url: signed?.find((entry) => entry.path === row.storage_path)?.signedUrl ?? null,
  }))
}

// ── Authority ───────────────────────────────────────────────────────────────

export interface AuthorityFacts {
  roles: readonly string[]
  stage: number
  applicantIsFaculty: boolean
  isAdvisee: boolean
  isDelegate: boolean
  isChairDelegate: boolean
  /** True when the caller is the applicant's project PI (0046). */
  isProjectLead?: boolean
  /** True when the request is a time-based / emergency request that office can support. */
  isTimeBased?: boolean
  /** Optional self-approval check (mirrors `v_applicant <> auth.uid()` in `0015`). */
  isSelf?: boolean
}

/**
 * TypeScript mirror of `app.can_approve_leave()` (migration 0015 + 0043 + 0046).
 * Postgres is the authority — this only decides what to show and lets an action
 * fail with a clear sentence before the insert.
 *
 * `isAdvisee` means the caller is the scholar's *primary* guide. A co-guide is a
 * reader, never a decider. A project member's single stage is the PI's.
 */
export function mayDecide(facts: AuthorityFacts): boolean {
  if (facts.isSelf) return false

  const isChair = hasAnyRole(facts.roles, ['chair', 'super_admin'])
  const isOffice = hasAnyRole(facts.roles, ['office', 'super_admin'])
  const isProf = hasAnyRole(facts.roles, ['prof'])

  if (facts.stage === 2) {
    // The final decision is the chair's. `emergency_exception` only waives
    // advance notice; it no longer lets the office decide at this stage.
    return isChair || facts.isChairDelegate
  }
  if (facts.stage !== 1) return false

  // Project member: the PI closes the request in one stage.
  if (facts.isProjectLead) return true

  if (isChair) return true
  if (facts.isDelegate) return true
  if (facts.applicantIsFaculty) return isOffice
  if (isOffice && facts.isAdvisee) return true
  return isProf && facts.isAdvisee
}

interface ActiveDelegationRow {
  delegator_id: string
  scope: unknown
  starts_on: string
  ends_on: string | null
}

function delegationMatchesScope(scope: unknown, studentId: string): boolean {
  if (scope === null || scope === undefined) return true
  if (typeof scope !== 'object' || Array.isArray(scope)) return false
  const record = scope as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0) return true
  return record.advisor_group === studentId
}

async function listActiveDelegationsForUser(
  client: LeaveClient,
  delegateId: string,
  today: string,
): Promise<ActiveDelegationRow[]> {
  const { data } = await client
    .from('leave_delegations')
    .select('delegator_id, scope, starts_on, ends_on')
    .eq('delegate_id', delegateId)
    .is('revoked_at', null)
    .lte('starts_on', today)

  return (data ?? []).filter(
    (row) => row.ends_on === null || row.ends_on >= today,
  )
}

export interface ApplicantFacts {
  applicantIsFaculty: boolean
  isAdvisee: boolean
  isDelegate: boolean
  isChairDelegate: boolean
  isProjectLead: boolean
}

export async function applicantFacts(
  client: LeaveClient,
  session: SessionUser,
  applicantId: string,
  stage: number,
): Promise<ApplicantFacts> {
  const today = todayIST()
  const nowIso = new Date().toISOString()

  const [faculty, delegations, projectLead] = await Promise.all([
    isFacultyApplicant(client, applicantId),
    listActiveDelegationsForUser(client, session.id, today),
    isProjectLeadOfApplicant(client, session.id, applicantId),
  ])

  const admin = createAdminClient()

  // Direct advisor check: only the *primary* guide may decide (0046).
  const { data: advisorRows } = await admin
    .from('advisor_assignments')
    .select('advisor_id, effective_to')
    .eq('student_id', applicantId)
    .eq('status', 'accepted')
    .eq('is_primary', true)
    .lte('effective_from', today)

  const activeAdvisorIds = new Set(
    (advisorRows ?? [])
      .filter((row) => row.effective_to === null || row.effective_to >= today)
      .map((row) => row.advisor_id),
  )

  const isAdvisee = activeAdvisorIds.has(session.id)

  // Advisor delegate: caller holds active delegation from one of applicant's active advisors
  const isDelegate = delegations.some(
    (d) =>
      activeAdvisorIds.has(d.delegator_id) &&
      delegationMatchesScope(d.scope, applicantId),
  )

  // Chair delegate: caller holds active delegation from an active chair holder
  let isChairDelegate = false
  if (stage === 2 && delegations.length > 0) {
    const delegatorIds = [...new Set(delegations.map((d) => d.delegator_id))]
    const { data: chairRows } = await admin
      .from('user_roles')
      .select('user_id, expires_at')
      .eq('role_key', 'chair')
      .in('user_id', delegatorIds)

    isChairDelegate = (chairRows ?? []).some(
      (r) => r.expires_at === null || r.expires_at > nowIso,
    )
  }

  return {
    applicantIsFaculty: faculty,
    isAdvisee,
    isDelegate,
    isChairDelegate,
    isProjectLead: projectLead,
  }
}

/**
 * Mirror of `app.is_project_lead_of()` using the caller's RLS visibility. The
 * project PI reads the roster of their own active project; an unrelated
 * professor sees nothing and is denied.
 */
export async function isProjectLeadOfApplicant(
  client: LeaveClient,
  leadId: string,
  applicantId: string,
): Promise<boolean> {
  if (!leadId || !applicantId || leadId === applicantId) return false

  const { data: memberships } = await client
    .from('project_members')
    .select('project_id')
    .eq('user_id', applicantId)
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

export async function canDecideNow(
  client: LeaveClient,
  session: SessionUser,
  applicantId: string,
  stage: number,
  isTimeBased = false,
): Promise<boolean> {
  if (applicantId === session.id) return false
  const facts = await applicantFacts(client, session, applicantId, stage)
  return mayDecide({
    roles: session.roles,
    stage,
    ...facts,
    isTimeBased,
    isSelf: applicantId === session.id,
  })
}

export interface QueueItem extends LeaveRecord {
  applicantName: string
  applicantTitle: string | null
  applicantIsFaculty: boolean
  decidable: boolean
}

export interface LeaveQueue {
  decidable: QueueItem[]
  readOnly: QueueItem[]
}

const QUEUE_STATUSES: readonly LeaveStatus[] = ['advisor_review', 'chair_review']

/**
 * Everything in the chain that the caller can see, split into what they may
 * decide now and what is waiting on someone else.
 */
export async function loadLeaveQueue(
  client: LeaveClient,
  session: SessionUser,
): Promise<LeaveQueue> {
  const records = await listLeaveRequests(client, {
    statuses: QUEUE_STATUSES,
    limit: 200,
  })

  const applicantIds = [...new Set(records.map((row) => row.applicantId))]
  if (applicantIds.length === 0) return { decidable: [], readOnly: [] }

  const today = todayIST()
  const nowIso = new Date().toISOString()

  const [names, facultyRpc, advice, delegations] = await Promise.all([
    namesFor(client, applicantIds),
    client.rpc('leave_faculty_ids', { p_users: applicantIds }),
    client
      .from('advisor_assignments')
      .select('student_id, effective_to')
      .eq('advisor_id', session.id)
      .eq('is_primary', true)
      .lte('effective_from', today)
      .in('student_id', applicantIds),
    listActiveDelegationsForUser(client, session.id, today),
  ])

  const facultyIds = new Set(facultyRpc.data ?? [])
  const adviseeIds = new Set(
    (advice.data ?? [])
      .filter((row) => row.effective_to === null || row.effective_to >= today)
      .map((row) => row.student_id),
  )

  // Project members this caller leads (PI, or sole Co-PI of a PI-less project).
  const projectLeadIds = await membersLedBy(client, session.id, applicantIds)

  // Resolve any active advisor/chair delegations held by `session.id`.
  const delegatedStudentIds = new Set<string>()
  let callerIsChairDelegate = false

  if (delegations.length > 0) {
    const admin = createAdminClient()
    const delegatorIds = [...new Set(delegations.map((d) => d.delegator_id))]

    const [{ data: advRows }, { data: chairRows }] = await Promise.all([
      admin
        .from('advisor_assignments')
        .select('student_id, advisor_id, effective_to')
        .in('advisor_id', delegatorIds)
        .in('student_id', applicantIds)
        .lte('effective_from', today),
      admin
        .from('user_roles')
        .select('user_id, expires_at')
        .eq('role_key', 'chair')
        .in('user_id', delegatorIds),
    ])

    callerIsChairDelegate = (chairRows ?? []).some(
      (r) => r.expires_at === null || r.expires_at > nowIso,
    )

    for (const row of advRows ?? []) {
      if (row.effective_to !== null && row.effective_to < today) continue
      const matching = delegations.some(
        (d) =>
          d.delegator_id === row.advisor_id &&
          delegationMatchesScope(d.scope, row.student_id),
      )
      if (matching) delegatedStudentIds.add(row.student_id)
    }
  }

  const decidable: QueueItem[] = []
  const readOnly: QueueItem[] = []

  for (const record of records) {
    const applicantIsFaculty = facultyIds.has(record.applicantId)
    const isSelf = record.applicantId === session.id
    const allowed = mayDecide({
      roles: session.roles,
      stage: record.currentStage,
      applicantIsFaculty,
      isAdvisee: adviseeIds.has(record.applicantId),
      isDelegate: delegatedStudentIds.has(record.applicantId),
      isChairDelegate: callerIsChairDelegate,
      isProjectLead: projectLeadIds.has(record.applicantId),
      isTimeBased: record.emergencyException,
      isSelf,
    })

    const person = names.get(record.applicantId)
    const item: QueueItem = {
      ...record,
      applicantName: person?.fullName ?? 'Unknown applicant',
      applicantTitle: person?.roleTitle ?? null,
      applicantIsFaculty,
      decidable: allowed,
    }

    if (allowed) decidable.push(item)
    else readOnly.push(item)
  }

  return { decidable, readOnly }
}

/** Stage labels for the chain, given who is applying. */
export function chainFor(applicantIsFaculty: boolean, projectLead = false) {
  if (projectLead) {
    return [{ stage: 1 as const, role: 'advisor' as const, label: 'Project PI' }]
  }
  return approvalChainFor(applicantIsFaculty ? 'faculty' : 'scholar')
}

// ── Authority route (mirror of `app.leave_authority_route`, 0046) ───────────

const DEPARTMENT_SCHOLAR_ROLES: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'postdoc',
]

/** A department scholar keeps guide recommends -> chair final. */
export function isDepartmentScholar(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => DEPARTMENT_SCHOLAR_ROLES.includes(role))
}

export type LeaveAuthorityRoute = 'faculty' | 'guide_chair' | 'project_lead'

/**
 * Mirror of `app.leave_authority_route()`. Faculty/office -> office then chair;
 * a department scholar -> primary guide then chair; a project member -> the PI
 * in one stage. A department-scholar role always wins over `project_staff`.
 */
export function leaveAuthorityRoute(roles: readonly RoleKey[]): LeaveAuthorityRoute {
  if (roles.includes('prof') || roles.includes('office')) return 'faculty'
  if (isDepartmentScholar(roles)) return 'guide_chair'
  if (roles.includes('project_staff')) return 'project_lead'
  return 'faculty'
}

/**
 * Ids among `applicantIds` whose active project is led by `leadId`. Used by the
 * approvals queue so a PI sees the project member's request without holding an
 * advisor assignment.
 */
async function membersLedBy(
  client: LeaveClient,
  leadId: string,
  applicantIds: readonly string[],
): Promise<Set<string>> {
  if (applicantIds.length === 0) return new Set()

  const { data: memberships } = await client
    .from('project_members')
    .select('user_id, project_id')
    .in('user_id', [...applicantIds])
    .eq('status', 'active')

  const projectIds = [...new Set((memberships ?? []).map((row) => row.project_id))]
  if (projectIds.length === 0) return new Set()

  const { data: projects } = await client
    .from('projects')
    .select('id, pi_id')
    .in('id', projectIds)
    .eq('status', 'active')

  const leadOfProject = new Map<string, string | null>()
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
      if (!leadOfProject.get(row.project_id)) leadOfProject.set(row.project_id, row.user_id)
    }
  }

  return new Set(
    (memberships ?? [])
      .filter((row) => leadOfProject.get(row.project_id) === leadId)
      .map((row) => row.user_id),
  )
}
