'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { canRaiseFor } from '@/lib/access'
import { sha256Hex } from '@/lib/crypto'
import { hasAnyRole, hasRole, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession, type SessionUser } from '@/server/auth/session'
import {
  academicYearFor,
  leaveRequestSchema,
  sanctioningAuthorityFor,
  todayIST,
  validateLeaveRequest,
  type Balance,
  type LeaveWindow,
} from '@/server/services/leave-policy'
import type { TablesInsert, TablesUpdate } from '@/types/database'

import {
  canDecideNow,
  readAllTypeUsage,
  readApplicantMeta,
  readBalance,
  readLiveWindows,
  readTypeUsage,
} from '@/components/leave/data'
import type {
  CancelLeaveResult,
  DecideLeaveResult,
  PreviewLeaveResult,
  SubmitLeaveResult,
} from '@/components/leave/types'

/**
 * Leave mutations.
 *
 * Every action re-derives identity from the session, verifies active account
 * status (and AAL2 for privileged approvers), and re-validates its input:
 * a `userId`, a `ref`, a day count or a status arriving from the browser is
 * never trusted. Postgres remains the authority.
 */

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

const MIME_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SCHOLAR_ROLES: readonly RoleKey[] = ['phd', 'mtech', 'project_staff']
const SELF_LEAVE_ROLES: readonly RoleKey[] = [
  'phd',
  'mtech',
  'project_staff',
  'prof',
  'office',
]

const decisionSchema = z.object({
  requestId: z.string().regex(UUID, 'Unknown request.'),
  decision: z.enum(['approve', 'return', 'reject']),
  comments: z.string().trim().max(2000).default(''),
})

const cancelSchema = z.object({
  requestId: z.string().regex(UUID, 'Unknown request.'),
  reason: z.string().trim().min(5, 'Say why you are withdrawing the request.').max(500),
})

function inactiveStatusMessage(status: SessionUser['status']): string {
  switch (status) {
    case 'blocked':
      return 'This account is blocked. Contact the CQST office.'
    case 'suspended':
      return 'This account is suspended. Contact the CQST office.'
    case 'on_hold':
      return 'This account is on hold and cannot submit or decide requests. Contact the CQST office.'
    case 'alumni':
      return 'Alumni accounts have read-only historical access and cannot submit or decide requests.'
    default:
      return 'Only active accounts may perform this action.'
  }
}

function requiresMfaStepUp(session: SessionUser): boolean {
  const withMfa = session as SessionUser & {
    mfaRequired?: boolean
    aal?: string | null
  }
  return Boolean(withMfa.mfaRequired) && withMfa.aal !== 'aal2'
}

function optionalText(value: FormDataEntryValue | null): string | undefined {
  const text = typeof value === 'string' ? value.trim() : ''
  return text.length > 0 ? text : undefined
}

/** Magic-byte check: an extension is not evidence of a file's type. */
function sniffMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return 'application/pdf'
  }
  return null
}

function academicYearOf(isoDate: string): string {
  const parsed = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`)
  return academicYearFor(Number.isNaN(parsed.getTime()) ? undefined : parsed)
}

function refTail(ref: string | null, id: string): string {
  return ref?.split('/').pop() ?? id
}

/**
 * Remove a draft and anything written beside it.
 *
 * `leave_requests` has no DELETE policy for the authenticated role, so cleanup
 * after a failed submission uses the service-role client.
 */
async function discardDraft(draftId: string, storagePath: string | null) {
  try {
    const admin = createAdminClient()
    if (storagePath) {
      await admin.storage.from('documents').remove([storagePath])
    }
    await admin.from('leave_requests').delete().eq('id', draftId)
  } catch {
    // Failure is already surfaced to the caller.
  }
}

/** Read the balance and clash windows for a new request. */
async function contextFor(
  applicantId: string,
  academicYear: string,
  ignoreId?: string,
): Promise<{ balance: Balance; existing: LeaveWindow[] }> {
  const supabase = await createClient()
  const [balance, existing] = await Promise.all([
    readBalance(supabase, applicantId, academicYear),
    readLiveWindows(supabase, applicantId, ignoreId),
  ])
  return { balance, existing }
}

/**
 * The live calculator calls this when the office picks a different person. It
 * shares the same authorisation rule as submission: yourself, or someone the
 * office may raise for.
 */
export async function previewLeaveContext(
  applicantId: string,
  startsOn?: string,
): Promise<PreviewLeaveResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }

  const parsed = z.string().regex(UUID).safeParse(applicantId)
  if (!parsed.success) return { ok: false, message: 'Choose an applicant.' }

  if (parsed.data !== session.id && !canRaiseFor(session.roles)) {
    return { ok: false, message: 'You cannot raise leave for another person.' }
  }

  const year =
    startsOn && /^\d{4}-\d{2}-\d{2}$/.test(startsOn)
      ? academicYearOf(startsOn)
      : academicYearFor()

  const supabase = await createClient()
  const [{ balance, existing }, typeUsage, meta] = await Promise.all([
    contextFor(parsed.data, year),
    readAllTypeUsage(supabase, parsed.data, year),
    readApplicantMeta(parsed.data),
  ])

  if (meta.status !== 'active') {
    return {
      ok: false,
      message: 'Selected applicant account is not active and cannot take new leave.',
    }
  }

  return {
    ok: true,
    balance,
    existing,
    applicantRoles: meta.roles,
    typeUsage,
    joinedOn: meta.joinedOn,
    fundingSource: meta.fundingSource,
    hasActivePrimaryAdvisor: meta.hasActivePrimaryAdvisor,
  }
}

/**
 * Create and submit a request in one go.
 */
export async function submitLeaveRequest(formData: FormData): Promise<SubmitLeaveResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }

  const onBehalfRaw = optionalText(formData.get('onBehalfOf')) ?? ''
  const note = optionalText(formData.get('raisedByNote')) ?? ''
  const isProxy = onBehalfRaw.length > 0 && onBehalfRaw !== session.id

  if (isProxy) {
    if (!UUID.test(onBehalfRaw)) {
      return { ok: false, message: 'Choose who this request is for.' }
    }
    if (!canRaiseFor(session.roles)) {
      return {
        ok: false,
        message: 'Only the CQST office may raise leave for another person.',
      }
    }
    if (note.length < 5) {
      return {
        ok: false,
        message: 'Say why you are raising this request on their behalf.',
      }
    }
  } else {
    if (
      hasRole(session.roles, 'chair') ||
      !hasAnyRole(session.roles, SELF_LEAVE_ROLES)
    ) {
      return {
        ok: false,
        message:
          hasRole(session.roles, 'chair')
            ? 'The Chairperson cannot self-submit leave here. Contact the CQST office.'
            : 'Your role cannot submit a self-leave request.',
      }
    }
  }

  const applicantId = isProxy ? onBehalfRaw : session.id

  const applicantMeta = await readApplicantMeta(applicantId)
  if (applicantMeta.status !== 'active') {
    return {
      ok: false,
      message: 'The applicant account is not active and cannot submit leave.',
    }
  }

  if (
    hasAnyRole(applicantMeta.roles, SCHOLAR_ROLES) &&
    !applicantMeta.hasActivePrimaryAdvisor
  ) {
    return {
      ok: false,
      message:
        'No active primary Faculty Advisor is assigned to this scholar. Contact the CQST office to assign an advisor before submitting leave.',
    }
  }

  const parsed = leaveRequestSchema.safeParse({
    leaveType: formData.get('leaveType'),
    startsOn: formData.get('startsOn'),
    endsOn: formData.get('endsOn'),
    halfDayStart: formData.get('halfDayStart') === 'true',
    halfDayEnd: formData.get('halfDayEnd') === 'true',
    reason: formData.get('reason'),
    leavingStation: formData.get('leavingStation') === 'true',
    destination: optionalText(formData.get('destination')),
    contactDuringLeave: optionalText(formData.get('contactDuringLeave')),
    taDutyHeld: formData.get('taDutyHeld') === 'true',
    taSupervisorName: optionalText(formData.get('taSupervisorName')),
    taArrangement: optionalText(formData.get('taArrangement')),
    apcDcNote: optionalText(formData.get('apcDcNote')),
    medicalOfficerVerified: formData.get('medicalOfficerVerified') === 'true',
    fitnessCertificateSubmitted: formData.get('fitnessCertificateSubmitted') === 'true',
    emergencyException: formData.get('emergencyException') === 'true',
    emergencyReason: optionalText(formData.get('emergencyReason')),
    priorSanctionAcknowledged: formData.get('priorSanctionAcknowledged') === 'true',
  })

  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the form.',
    }
  }

  const document = formData.get('document')
  const file = document instanceof File && document.size > 0 ? document : null

  if (file && file.size > MAX_DOCUMENT_BYTES) {
    return { ok: false, message: 'The document is over 10 MB.' }
  }

  const supabase = await createClient()
  const academicYear = academicYearOf(parsed.data.startsOn)

  const [{ balance, existing }, typeUsage] = await Promise.all([
    contextFor(applicantId, academicYear),
    readTypeUsage(supabase, applicantId, parsed.data.leaveType, academicYear),
  ])

  const validation = validateLeaveRequest(parsed.data, {
    balance,
    existing,
    hasDocument: file !== null,
    typeUsedDays: typeUsage.ayDays,
    priorLifetimeUses: typeUsage.lifetimeCount,
    today: todayIST(),
    applicantRoles: applicantMeta.roles,
    emergencyException: parsed.data.emergencyException,
    emergencyReason: parsed.data.emergencyReason,
  })

  if (!validation.ok) {
    return {
      ok: false,
      message: validation.issues.map((issue) => issue.message).join(' '),
    }
  }

  const sanctioningAuthority = sanctioningAuthorityFor(parsed.data.leaveType)

  const draftPayload: TablesInsert<'leave_requests'> = {
    applicant_id: applicantId,
    leave_type: parsed.data.leaveType,
    starts_on: parsed.data.startsOn,
    ends_on: parsed.data.endsOn,
    half_day_start: parsed.data.halfDayStart,
    half_day_end: parsed.data.halfDayEnd,
    reason: parsed.data.reason,
    destination: parsed.data.destination ?? null,
    contact_during_leave: parsed.data.contactDuringLeave ?? null,
    status: 'draft',
    current_stage: 0,
    raised_by: session.id,
    on_behalf_of: applicantId,
    raised_by_note: isProxy ? note : null,
    leaving_station: parsed.data.leavingStation,
    ta_duty_held: parsed.data.taDutyHeld,
    ta_supervisor_name: parsed.data.taDutyHeld
      ? (parsed.data.taSupervisorName ?? null)
      : null,
    ta_arrangement: parsed.data.taDutyHeld ? (parsed.data.taArrangement ?? null) : null,
    apc_dc_note: parsed.data.apcDcNote ?? null,
    medical_officer_verified: parsed.data.medicalOfficerVerified,
    fitness_certificate_submitted: parsed.data.fitnessCertificateSubmitted,
    emergency_exception: parsed.data.emergencyException,
    emergency_reason: parsed.data.emergencyException
      ? (parsed.data.emergencyReason ?? null)
      : null,
    sanctioning_authority: sanctioningAuthority,
    prior_sanction_acknowledged: parsed.data.priorSanctionAcknowledged,
  }

  const { data: draft, error: draftError } = await supabase
    .from('leave_requests')
    .insert(draftPayload)
    .select('id, ref')
    .single()

  if (draftError || !draft) {
    return {
      ok: false,
      message: draftError?.message ?? 'The request could not be created.',
    }
  }

  let storagePath: string | null = null

  if (file) {
    const buffer = Buffer.from(await file.arrayBuffer())
    const mime = sniffMime(buffer)

    if (!mime) {
      await discardDraft(draft.id, null)
      return {
        ok: false,
        message: 'The document must be a JPEG, PNG or PDF.',
      }
    }

    const extension = MIME_EXTENSION[mime] ?? 'bin'
    const path = `${applicantId}/${draft.id}/${randomUUID()}.${extension}`
    const storageClient = isProxy ? createAdminClient() : supabase

    const { error: uploadError } = await storageClient.storage
      .from('documents')
      .upload(path, buffer, { contentType: mime, upsert: false })

    if (uploadError) {
      await discardDraft(draft.id, null)
      return { ok: false, message: 'The document could not be uploaded.' }
    }

    storagePath = path

    const { error: attachmentError } = await supabase.from('leave_attachments').insert({
      request_id: draft.id,
      storage_path: path,
      file_name: file.name.slice(0, 200) || `document.${extension}`,
      mime_type: mime,
      size_bytes: buffer.byteLength,
      sha256: sha256Hex(buffer),
      uploaded_by: session.id,
    })

    if (attachmentError) {
      await discardDraft(draft.id, storagePath)
      return { ok: false, message: 'The document could not be attached.' }
    }
  }

  const advance: TablesUpdate<'leave_requests'> = {
    status: 'advisor_review',
    current_stage: 1,
    submitted_at: new Date().toISOString(),
  }

  const writer = isProxy ? createAdminClient() : supabase

  const { data: advanced, error: advanceError } = await writer
    .from('leave_requests')
    .update(advance)
    .eq('id', draft.id)
    .eq('status', 'draft')
    .select('id, status')
    .maybeSingle()

  if (advanceError || !advanced) {
    await discardDraft(draft.id, storagePath)
    return {
      ok: false,
      message:
        advanceError?.code === '23514'
          ? 'The balance or the dates could not hold this request. Nothing was submitted.'
          : (advanceError?.message ?? 'The request could not be submitted.'),
    }
  }

  revalidatePath('/leave')
  revalidatePath('/approvals')

  return { ok: true, id: draft.id, ref: draft.ref ?? draft.id }
}

/**
 * Record a decision and move the request.
 */
export async function decideLeave(
  requestId: string,
  decision: 'approve' | 'return' | 'reject',
  comments: string,
): Promise<DecideLeaveResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }
  if (requiresMfaStepUp(session)) {
    return {
      ok: false,
      message:
        'Two-factor authentication (AAL2) is required to decide leave requests. Complete MFA verification first.',
    }
  }

  const parsed = decisionSchema.safeParse({ requestId, decision, comments })
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the decision.',
    }
  }

  const input = parsed.data

  if (input.decision !== 'approve' && input.comments.length < 5) {
    return {
      ok: false,
      message: 'Give a short reason so the applicant knows what to correct.',
    }
  }

  const supabase = await createClient()

  const { data: request } = await supabase
    .from('leave_requests')
    .select('id, ref, applicant_id, status, current_stage, attempt')
    .eq('id', input.requestId)
    .maybeSingle()

  if (!request) {
    return { ok: false, message: 'That request no longer exists.' }
  }

  if (request.applicant_id === session.id) {
    return {
      ok: false,
      message: 'You cannot approve, return, or reject your own leave request.',
    }
  }

  if (request.status !== 'advisor_review' && request.status !== 'chair_review') {
    return {
      ok: false,
      message: 'This request is no longer awaiting a decision.',
    }
  }

  const stage = request.current_stage
  if (stage !== 1 && stage !== 2) {
    return { ok: false, message: 'This request is not at a decidable stage.' }
  }

  const allowed = await canDecideNow(supabase, session, request.applicant_id, stage)

  if (!allowed) {
    return {
      ok: false,
      message:
        stage === 1
          ? 'This request is not waiting on you at the first stage.'
          : 'Only the Chairperson can record the final decision.',
    }
  }

  const decidedAt = new Date().toISOString()

  const { data: approval, error: approvalError } = await supabase
    .from('leave_approvals')
    .insert({
      request_id: request.id,
      stage,
      attempt: request.attempt,
      approver_id: session.id,
      approver_role: session.primaryRole,
      decision: input.decision,
      comments: input.comments.length > 0 ? input.comments : null,
      decided_at: decidedAt,
      source: 'portal',
    })
    .select('id')
    .single()

  if (approvalError || !approval) {
    return {
      ok: false,
      message:
        approvalError?.code === '23505'
          ? 'A decision has already been recorded at this stage. Reload the queue.'
          : (approvalError?.message ?? 'The decision could not be recorded.'),
    }
  }

  let advance: TablesUpdate<'leave_requests'>

  if (input.decision === 'approve') {
    advance =
      stage === 1
        ? { status: 'chair_review', current_stage: 2 }
        : { status: 'approved', current_stage: 2, decided_at: decidedAt }
  } else if (input.decision === 'return') {
    advance = { status: 'returned' }
  } else {
    advance = { status: 'rejected', decided_at: decidedAt }
  }

  const { data: updated, error: updateError } = await supabase
    .from('leave_requests')
    .update(advance)
    .eq('id', request.id)
    .eq('current_stage', stage)
    .select('id, status')
    .maybeSingle()

  if (updateError || !updated) {
    try {
      const admin = createAdminClient()
      await admin.from('leave_approvals').delete().eq('id', approval.id)
    } catch {
      // The message below is still accurate: the request did not move.
    }

    return {
      ok: false,
      message:
        updateError?.message ?? 'The request could not be moved. Reload and try again.',
    }
  }

  const tail = refTail(request.ref, request.id)
  revalidatePath('/approvals')
  revalidatePath('/leave')
  revalidatePath(`/leave/${tail}`)
  revalidatePath(`/leave/${tail}/record`)
  revalidatePath(`/verify/${tail}`)

  return { ok: true, status: updated.status }
}

/**
 * Withdraw a request the applicant still owns.
 */
export async function cancelLeave(
  requestId: string,
  reason: string,
): Promise<CancelLeaveResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }

  const parsed = cancelSchema.safeParse({ requestId, reason })
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the form.',
    }
  }

  const supabase = await createClient()

  const { data: request } = await supabase
    .from('leave_requests')
    .select('id, ref, applicant_id, status')
    .eq('id', parsed.data.requestId)
    .maybeSingle()

  if (!request) {
    return { ok: false, message: 'That request no longer exists.' }
  }

  if (request.applicant_id !== session.id) {
    return { ok: false, message: 'Only the applicant can withdraw a request.' }
  }

  if (
    request.status !== 'draft' &&
    request.status !== 'returned' &&
    request.status !== 'advisor_review'
  ) {
    return {
      ok: false,
      message:
        request.status === 'chair_review'
          ? 'A request already with the Chairperson cannot be withdrawn from the portal. Contact the CQST office.'
          : 'Only a draft, a returned request or one with your advisor can be withdrawn.',
    }
  }

  const { data: updated, error } = await supabase
    .from('leave_requests')
    .update({
      status: 'withdrawn',
      current_stage: 0,
      cancelled_at: new Date().toISOString(),
      cancellation_reason: parsed.data.reason,
    })
    .eq('id', request.id)
    .eq('applicant_id', session.id)
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return {
      ok: false,
      message: error?.message ?? 'The request could not be withdrawn.',
    }
  }

  const tail = refTail(request.ref, request.id)
  revalidatePath('/leave')
  revalidatePath(`/leave/${tail}`)
  revalidatePath(`/leave/${tail}/record`)
  revalidatePath('/approvals')

  return { ok: true }
}
