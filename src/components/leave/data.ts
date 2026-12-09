import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

import { hasAnyRole } from '@/lib/rbac'
import type { SessionUser } from '@/server/auth/session'
import {
  ANNUAL_QUOTA_DAYS,
  approvalChainFor,
  LIVE_STATUSES,
  type Balance,
  type LeaveStatus,
  type LeaveWindow,
} from '@/server/services/leave-policy'
import type { Database, LeaveStatus as DbLeaveStatus } from '@/types/database'

/**
 * Leave reads.
 *
 * Lives beside the components because the leave and approvals routes are the
 * only consumers, and both are owned by the same module. Every query uses an
 * explicit column list and returns a narrow shape; nothing here composes HTML.
 *
 * `raised_by` / `on_behalf_of` / `raised_by_note` exist in the database
 * (migration 0009) but are missing from `LeaveRequestRow` in src/types. The
 * typed client therefore types any read that includes them as an error, so the
 * row shape is declared here and applied with `overrideTypes<>()`. That is the
 * only loosening in this module: the columns are selected by name and mapped
 * explicitly, never `select('*')`.
 */

export type LeaveClient = SupabaseClient<Database>

// ── Calendar ────────────────────────────────────────────────────────────────

/** Mirrors `app.academic_year_for()`: the year turns over on 1 July. */
export function academicYearFor(date: Date = new Date()): string {
  const year = date.getUTCMonth() >= 6 ? date.getUTCFullYear() : date.getUTCFullYear() - 1
  return `${year}-${String((year + 1) % 100).padStart(2, '0')}`
}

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
}

const LEAVE_COLUMNS =
  'id, ref, applicant_id, leave_type, academic_year, starts_on, ends_on, ' +
  'half_day_start, half_day_end, total_days, reason, destination, ' +
  'contact_during_leave, status, current_stage, submitted_at, decided_at, ' +
  'cancelled_at, cancellation_reason, attempt, created_at, updated_at, ' +
  'raised_by, on_behalf_of, raised_by_note'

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

// ── Balance ─────────────────────────────────────────────────────────────────

const balanceSummarySchema = z.object({
  entitled_days: z.coerce.number(),
  used_days: z.coerce.number(),
  pending_days: z.coerce.number(),
  carry_forward_days: z.coerce.number(),
})

/**
 * One academic year of balance. The RPC materialises the default 30 days when
 * no row exists yet, and refuses another person's balance unless the caller is
 * their advisor, the office, the chair or the super admin — the same rule the
 * balances table enforces.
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

  if (error || data === null) return defaultBalance()

  const parsed = balanceSummarySchema.safeParse(data)
  if (!parsed.success) return defaultBalance()

  return {
    entitled: parsed.data.entitled_days,
    used: parsed.data.used_days,
    pending: parsed.data.pending_days,
    carryForward: parsed.data.carry_forward_days,
  }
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

  if (error || !data) return []
  return data.map(mapLeaveRow)
}

/** Live windows for one applicant, used by the clash checker. */
export async function readLiveWindows(
  client: LeaveClient,
  applicantId: string,
  ignoreId?: string,
): Promise<LeaveWindow[]> {
  let query = client
    .from('leave_requests')
    .select('id, ref, starts_on, ends_on, status')
    .eq('applicant_id', applicantId)
    .in('status', [...LIVE_STATUSES])

  if (ignoreId) query = query.neq('id', ignoreId)

  const { data } = await query
  return (data ?? []).map((row) => ({
    id: row.id,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    status: row.status,
    reference: row.ref ?? undefined,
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
    // The URL carries only the serial (`0042`); `%` and `_` are LIKE wildcards,
    // so strip them rather than letting a crafted segment widen the match.
    const serial = value.replace(/[%_]/g, '')
    query = query.like('ref', `CQST/LV/%/${serial}`)
  }

  const { data } = await query
    .limit(1)
    .overrideTypes<LeaveRequestCompatRow[], { merge: false }>()
  const row = data?.[0]
  return row ? mapLeaveRow(row) : null
}

// ── People ──────────────────────────────────────────────────────────────────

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
 * every member and exposes only directory-safe columns, so a name never depends
 * on whether the viewer happens to be the person's advisor.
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

export async function isFacultyApplicant(
  client: LeaveClient,
  applicantId: string,
): Promise<boolean> {
  const { data } = await client
    .from('user_roles')
    .select('role_key')
    .eq('user_id', applicantId)
    .eq('role_key', 'prof')
    .maybeSingle()

  return data !== null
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
}

/**
 * TypeScript mirror of `app.can_approve_leave()` (migration 0010). Postgres is
 * the authority — this only decides what to show and lets an action fail with a
 * clear sentence before the insert is attempted.
 */
export function mayDecide(facts: AuthorityFacts): boolean {
  const isChair = hasAnyRole(facts.roles, ['chair', 'super_admin'])
  const isOffice = hasAnyRole(facts.roles, ['office', 'super_admin'])
  const isProf = hasAnyRole(facts.roles, ['prof'])

  if (facts.stage === 2) return isChair || facts.isChairDelegate
  if (facts.stage !== 1) return false

  if (isChair) return true
  if (facts.isDelegate) return true
  if (facts.applicantIsFaculty) return isOffice
  return isProf && facts.isAdvisee
}

async function hasActiveDelegation(
  client: LeaveClient,
  delegatorIds: readonly string[],
  delegateId: string,
  today: string,
): Promise<boolean> {
  if (delegatorIds.length === 0) return false

  const { data } = await client
    .from('leave_delegations')
    .select('delegator_id, starts_on, ends_on')
    .in('delegator_id', [...delegatorIds])
    .eq('delegate_id', delegateId)
    .is('revoked_at', null)
    .lte('starts_on', today)

  return (data ?? []).some((row) => row.ends_on === null || row.ends_on >= today)
}

async function isChairDelegate(
  client: LeaveClient,
  userId: string,
  today: string,
): Promise<boolean> {
  const { data: chairs } = await client
    .from('user_roles')
    .select('user_id')
    .eq('role_key', 'chair')

  const chairIds = (chairs ?? []).map((row) => row.user_id)
  return hasActiveDelegation(client, chairIds, userId, today)
}

export interface ApplicantFacts {
  applicantIsFaculty: boolean
  isAdvisee: boolean
  isDelegate: boolean
  isChairDelegate: boolean
}

export async function applicantFacts(
  client: LeaveClient,
  session: SessionUser,
  applicantId: string,
  stage: number,
): Promise<ApplicantFacts> {
  const today = new Date().toISOString().slice(0, 10)

  const [faculty, advice, delegate, chairDelegate] = await Promise.all([
    isFacultyApplicant(client, applicantId),
    client
      .from('advisor_assignments')
      .select('id, effective_from, effective_to')
      .eq('student_id', applicantId)
      .eq('advisor_id', session.id)
      .lte('effective_from', today),
    hasActiveDelegation(client, [applicantId], session.id, today),
    stage === 2 ? isChairDelegate(client, session.id, today) : Promise.resolve(false),
  ])

  const adviceRows = advice.data ?? []
  const isAdvisee = adviceRows.some(
    (row) => row.effective_to === null || row.effective_to >= today,
  )

  return {
    applicantIsFaculty: faculty,
    isAdvisee,
    isDelegate: delegate,
    isChairDelegate: chairDelegate,
  }
}

export async function canDecideNow(
  client: LeaveClient,
  session: SessionUser,
  applicantId: string,
  stage: number,
): Promise<boolean> {
  const facts = await applicantFacts(client, session, applicantId, stage)
  return mayDecide({ roles: session.roles, stage, ...facts })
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
 * decide now and what is waiting on someone else. RLS already refuses requests
 * the caller has no business reading (an advisor only sees advisees).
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

  const [names, faculty, advice] = await Promise.all([
    namesFor(client, applicantIds),
    client
      .from('user_roles')
      .select('user_id')
      .eq('role_key', 'prof')
      .in('user_id', applicantIds),
    client
      .from('advisor_assignments')
      .select('student_id, effective_to')
      .eq('advisor_id', session.id)
      .in('student_id', applicantIds),
  ])

  const today = new Date().toISOString().slice(0, 10)
  const facultyIds = new Set((faculty.data ?? []).map((row) => row.user_id))
  const adviseeIds = new Set(
    (advice.data ?? [])
      .filter((row) => row.effective_to === null || row.effective_to >= today)
      .map((row) => row.student_id),
  )

  const decidable: QueueItem[] = []
  const readOnly: QueueItem[] = []

  for (const record of records) {
    const applicantIsFaculty = facultyIds.has(record.applicantId)
    const allowed = mayDecide({
      roles: session.roles,
      stage: record.currentStage,
      applicantIsFaculty,
      isAdvisee: adviseeIds.has(record.applicantId),
      // Delegations are enforced by the policy; the letter of the queue does
      // not expand for them, so a delegate still reaches the request from the
      // record itself.
      isDelegate: false,
      isChairDelegate: false,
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
export function chainFor(applicantIsFaculty: boolean) {
  return approvalChainFor(applicantIsFaculty ? 'faculty' : 'scholar')
}
