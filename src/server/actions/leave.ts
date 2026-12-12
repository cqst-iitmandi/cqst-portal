'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { canRaiseFor } from '@/lib/access'
import { sha256Hex } from '@/lib/crypto'
import { hasAnyRole, hasRole, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { canActAsOrgOffice, canManageOrg, isAuthorityDenial } from '@/server/auth/authority'
import { getSession, type SessionUser } from '@/server/auth/session'
import {
  leaveStageRecipients,
  officeRecipients,
  profileRecipient,
  sendPortalEmail,
} from '@/server/email/notify'
import { notifyUsersPush } from '@/server/push/send'
import {
  academicYearFor,
  leaveRequestSchema,
  sanctioningAuthorityFor,
  todayIST,
  validateLeaveRequest,
  type Balance,
  type LeaveTypeKey,
  type LeaveWindow,
} from '@/server/services/leave-policy'
import type { TablesInsert, TablesUpdate } from '@/types/database'

import {
  canDecideNow,
  isDepartmentScholar,
  leaveAuthorityRoute,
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
  ResubmitLeaveResult,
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
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const SCHOLAR_ROLES: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'postdoc',
  'project_staff',
]
const SELF_LEAVE_ROLES: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'postdoc',
  'project_staff',
  'prof',
  'office',
]

const LEAVE_FROZEN_MESSAGE =
  'Leave is frozen for this person. The CQST office must reopen the window before a request can be submitted, corrected or decided.'

/**
 * Read the freeze state from Postgres, which is the authority. A missing RPC
 * (older deployment) reads as "not frozen" so the action does not block on an
 * unapplied migration; the database also denies the write at that point.
 */
async function isLeaveFrozen(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_frozen', {
    p_module: 'leave',
    p_user: userId,
  })
  return !error && data === true
}

/**
 * Mirror of `app.leave_balance_bucket`: only these statuses still hold days in
 * `leave_balances`. Used when a request is edited in place so its previous days
 * are not counted twice.
 */
const HOLDING_STATUSES: ReadonlySet<string> = new Set([
  'submitted',
  'advisor_review',
  'chair_review',
  'approved',
  'active',
  'completed',
])

const decisionSchema = z.object({
  requestId: z.string().regex(UUID, 'Unknown request.'),
  decision: z.enum(['approve', 'return', 'reject']),
  comments: z.string().trim().max(2000).default(''),
})

const cancelSchema = z.object({
  requestId: z.string().regex(UUID, 'Unknown request.'),
  reason: z.string().trim().min(5, 'Say why you are withdrawing the request.').max(500),
})

/**
 * Correction of a returned request. The leave type and the declarations are
 * carried over from the stored row, so only the terms an approver asked to
 * correct travel from the browser.
 */
const resubmitSchema = z.object({
  startsOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD'),
  endsOn: z.string().regex(ISO_DATE, 'Use YYYY-MM-DD'),
  halfDayStart: z.boolean().default(false),
  halfDayEnd: z.boolean().default(false),
  reason: z
    .string()
    .trim()
    .min(10, 'Give at least a sentence so the approver has context.')
    .max(2000),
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

  const supabase = await createClient()

  if (await isLeaveFrozen(supabase, applicantId)) {
    return { ok: false, message: LEAVE_FROZEN_MESSAGE }
  }

  // A project member answers to the project PI in one stage (0046); a
  // department scholar answers to the primary guide.
  const projectMember =
    applicantMeta.roles.includes('project_staff') &&
    !isDepartmentScholar(applicantMeta.roles)
  const supervised =
    applicantMeta.hasActivePrimaryAdvisor ||
    (projectMember && applicantMeta.hasActiveProjectLead)

  if (hasAnyRole(applicantMeta.roles, SCHOLAR_ROLES) && !supervised) {
    return {
      ok: false,
      message: projectMember
        ? 'No active project PI or primary Faculty Advisor is recorded for this project member. Contact the CQST office before submitting leave.'
        : 'No active primary Faculty Advisor is assigned to this scholar. Contact the CQST office to assign an advisor before submitting leave.',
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

  const academicYear = academicYearOf(parsed.data.startsOn)
  let balanceEx: Awaited<ReturnType<typeof contextFor>>
  let typeUsage: Awaited<ReturnType<typeof readTypeUsage>>
  try {
    ;[balanceEx, typeUsage] = await Promise.all([
      contextFor(applicantId, academicYear),
      readTypeUsage(supabase, applicantId, parsed.data.leaveType, academicYear),
    ])
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Could not read your leave balance.',
    }
  }
  const { balance, existing } = balanceEx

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

  // Best-effort email to the applicant and to whoever now holds stage 1.
  try {
    const applicant = await profileRecipient(applicantId)
    const refLabel = draft.ref ?? draft.id
    const tail = refTail(draft.ref, draft.id)

    if (applicant) {
      await sendPortalEmail({
        to: [{ email: applicant.email, name: applicant.name }],
        subject: `[CQST/${refLabel}] Leave request submitted`,
        eyebrow: 'Leave request',
        reference: refLabel,
        paragraphs: [
          `Your leave request for ${parsed.data.startsOn} to ${parsed.data.endsOn} has been submitted for review.`,
          ...(isProxy ? ['The CQST office raised this request on your behalf.'] : []),
        ],
        action: { label: 'View request', path: `/leave/${tail}` },
        orgCode: session.orgCode,
        template: 'leave-submitted',
        entityType: 'leave_request',
        entityId: draft.id,
      })
    }

    const approvers = await leaveStageRecipients(1, applicantId)
    await sendPortalEmail({
      to: approvers
        .filter((recipient) => recipient.id !== session.id)
        .map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
      subject: `[CQST/${refLabel}] Leave request awaiting your recommendation`,
      eyebrow: 'Leave approval',
      reference: refLabel,
      paragraphs: [
        `${applicant?.name ?? 'A CQST member'} submitted a leave request for ${parsed.data.startsOn} to ${parsed.data.endsOn}.`,
        'It is waiting for a decision in the approvals queue.',
      ],
      action: { label: 'Open approvals', path: '/approvals' },
      orgCode: session.orgCode,
      template: 'leave-approval',
      entityType: 'leave_request',
      entityId: draft.id,
    })
  } catch {
    // Email notification is best-effort.
  }

  return { ok: true, id: draft.id, ref: draft.ref ?? draft.id }
}

/**
 * Correct a returned request and send it back for review.
 *
 * The applicant owns this transition (the update guard permits `returned` ->
 * `advisor_review`), and the attempt is bumped so the fresh stage-1 decision
 * cannot collide with the row that recorded the return on
 * `leave_approvals (request_id, stage, attempt)`.
 */
export async function resubmitLeave(
  requestId: string,
  input: unknown,
): Promise<ResubmitLeaveResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }

  if (!UUID.test(requestId)) {
    return { ok: false, message: 'Unknown request.' }
  }

  const parsed = resubmitSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the form.',
    }
  }

  const supabase = await createClient()

  const { data: request } = await supabase
    .from('leave_requests')
    .select(
      'id, ref, applicant_id, raised_by, on_behalf_of, status, attempt, leave_type, total_days, academic_year, emergency_exception, emergency_reason',
    )
    .eq('id', requestId)
    .maybeSingle()

  if (!request) {
    return { ok: false, message: 'That request no longer exists.' }
  }

  if (request.applicant_id !== session.id) {
    return {
      ok: false,
      message: 'Only the applicant can correct and resubmit this request.',
    }
  }

  if (request.raised_by !== request.on_behalf_of) {
    return {
      ok: false,
      message:
        'This request was raised by the CQST office. Ask the office to correct it.',
    }
  }

  // Captured before the `returned` gate narrows the type: the release below is
  // decided from the status the row held when it was read.
  const previousStatus: string = request.status

  if (request.status !== 'returned') {
    return {
      ok: false,
      message: 'Only a returned request can be corrected and resubmitted.',
    }
  }

  const applicantMeta = await readApplicantMeta(session.id)
  if (applicantMeta.status !== 'active') {
    return {
      ok: false,
      message: 'Your account is not active and cannot resubmit leave.',
    }
  }

  if (await isLeaveFrozen(supabase, session.id)) {
    return { ok: false, message: LEAVE_FROZEN_MESSAGE }
  }

  const academicYear = academicYearOf(parsed.data.startsOn)

  const readResult = await (async () => {
    try {
      return await Promise.all([
        contextFor(session.id, academicYear, request.id),
        readTypeUsage(supabase, session.id, request.leave_type, academicYear),
        supabase.from('leave_attachments').select('id').eq('request_id', request.id).limit(1),
      ])
    } catch {
      return null
    }
  })()

  if (!readResult) {
    return { ok: false, message: 'Could not read your leave balance. Try again.' }
  }
  const [{ balance, existing }, typeUsage, attachments] = readResult

  // The request is edited in place, so whichever days it still holds must not
  // be counted a second time. `readBalance` reads `leave_balances` and
  // `readTypeUsage` reads the request rows; both follow
  // `app.leave_balance_bucket`, which releases a `returned` request (bucket
  // `none`). The release is derived from that same rule rather than assumed,
  // so it is zero for `returned` and stays correct if the row ever reaches this
  // path while still holding days.
  const releasedDays =
    request.academic_year === academicYear && HOLDING_STATUSES.has(previousStatus)
      ? Number(request.total_days)
      : 0
  const pendingAfterRelease: Balance =
    releasedDays > 0
      ? { ...balance, pending: Math.max(0, balance.pending - releasedDays) }
      : balance

  const validation = validateLeaveRequest(
    {
      leaveType: request.leave_type as LeaveTypeKey,
      startsOn: parsed.data.startsOn,
      endsOn: parsed.data.endsOn,
      halfDayStart: parsed.data.halfDayStart,
      halfDayEnd: parsed.data.halfDayEnd,
    },
    {
      balance: pendingAfterRelease,
      existing,
      hasDocument: (attachments.data?.length ?? 0) > 0,
      ignoreId: request.id,
      typeUsedDays: Math.max(0, typeUsage.ayDays - releasedDays),
      priorLifetimeUses: typeUsage.lifetimeCount,
      today: todayIST(),
      applicantRoles: applicantMeta.roles,
      emergencyException: request.emergency_exception,
      emergencyReason: request.emergency_reason ?? undefined,
    },
  )

  if (!validation.ok) {
    return {
      ok: false,
      message: validation.issues.map((issue) => issue.message).join(' '),
    }
  }

  const { data: updated, error } = await supabase
    .from('leave_requests')
    .update({
      starts_on: parsed.data.startsOn,
      ends_on: parsed.data.endsOn,
      half_day_start: parsed.data.halfDayStart,
      half_day_end: parsed.data.halfDayEnd,
      reason: parsed.data.reason,
      status: 'advisor_review',
      current_stage: 1,
      attempt: request.attempt + 1,
      submitted_at: new Date().toISOString(),
    })
    .eq('id', request.id)
    .eq('applicant_id', session.id)
    .eq('status', 'returned')
    .select('id, ref')
    .maybeSingle()

  if (error || !updated) {
    return {
      ok: false,
      message:
        error?.code === '23514'
          ? 'The balance or the dates could not hold this request. Nothing was resubmitted.'
          : (error?.message ?? 'The request could not be resubmitted.'),
    }
  }

  const refLabel = request.ref ?? request.id
  const tail = refTail(request.ref, request.id)

  revalidatePath('/leave')
  revalidatePath(`/leave/${tail}`)
  revalidatePath('/approvals')

  // Best-effort confirmation to the applicant, and the stage-1 approver's queue.
  try {
    const applicant = await profileRecipient(session.id)

    if (applicant) {
      await sendPortalEmail({
        to: [{ email: applicant.email, name: applicant.name }],
        subject: `[CQST/${refLabel}] Leave request resubmitted`,
        eyebrow: 'Leave request',
        reference: refLabel,
        paragraphs: [
          `Your corrected leave request for ${parsed.data.startsOn} to ${parsed.data.endsOn} has been resubmitted for review.`,
        ],
        action: { label: 'View request', path: `/leave/${tail}` },
        orgCode: session.orgCode,
        template: 'leave-resubmitted',
        entityType: 'leave_request',
        entityId: request.id,
      })
    }

    const approvers = await leaveStageRecipients(1, session.id)
    await sendPortalEmail({
      to: approvers
        .filter((recipient) => recipient.id !== session.id)
        .map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
      subject: `[CQST/${refLabel}] Leave request awaiting your recommendation`,
      eyebrow: 'Leave approval',
      reference: refLabel,
      paragraphs: [
        `${applicant?.name ?? 'A CQST member'} corrected and resubmitted a leave request for ${parsed.data.startsOn} to ${parsed.data.endsOn}.`,
        'It is waiting for a decision in the approvals queue.',
      ],
      action: { label: 'Open approvals', path: '/approvals' },
      orgCode: session.orgCode,
      template: 'leave-approval',
      entityType: 'leave_request',
      entityId: request.id,
    })
  } catch {
    // Email notification is best-effort.
  }

  return { ok: true }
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
    .select('id, ref, applicant_id, status, current_stage, attempt, emergency_exception')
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

  // Frozen: read-only, including for the office and the chair.
  if (await isLeaveFrozen(supabase, request.applicant_id)) {
    return { ok: false, message: LEAVE_FROZEN_MESSAGE }
  }

  // The chain the applicant is on. A project member closes at stage 1 (the PI);
  // a department scholar is recommended by the primary guide and closed by the
  // chair; faculty/office go office -> chair.
  const authorityRoute = leaveAuthorityRoute(
    (await readApplicantMeta(request.applicant_id)).roles,
  )
  const singleStage = authorityRoute === 'project_lead'

  const isOfficeRaiseBack =
    input.decision === 'return' &&
    canActAsOrgOffice(session) &&
    (request.status === 'advisor_review' ||
      request.status === 'chair_review' ||
      request.status === 'approved')

  if (isOfficeRaiseBack && input.comments.length < 15) {
    return {
      ok: false,
      message:
        'Raising a leave request back from the office requires a strong reason (at least 15 characters).',
    }
  }

  if (
    !isOfficeRaiseBack &&
    request.status !== 'advisor_review' &&
    request.status !== 'chair_review'
  ) {
    return {
      ok: false,
      message: 'This request is no longer awaiting a decision.',
    }
  }

  const stage = isOfficeRaiseBack && request.current_stage === 0 ? 2 : request.current_stage
  if (!isOfficeRaiseBack && stage !== 1 && stage !== 2) {
    return { ok: false, message: 'This request is not at a decidable stage.' }
  }

  const allowed = isOfficeRaiseBack
    ? true
    : await canDecideNow(supabase, session, request.applicant_id, stage)

  if (!allowed) {
    return {
      ok: false,
      message: singleStage
        ? 'This request is waiting on the project PI.'
        : stage === 1
          ? 'This request is not waiting on you at the first stage.'
          : 'Only the Chairperson can record the final decision.',
    }
  }

  const decidedAt = new Date().toISOString()

  // An office raise-back reverses a decision that already occupies
  // (request_id, stage, attempt); writing it one attempt ahead keeps the
  // UNIQUE constraint satisfied and lets the resubmission start cleanly at
  // stage 1.
  const approvalAttempt = isOfficeRaiseBack ? request.attempt + 1 : request.attempt

  const { data: approval, error: approvalError } = await supabase
    .from('leave_approvals')
    .insert({
      request_id: request.id,
      stage,
      attempt: approvalAttempt,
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
      stage === 1 && !singleStage
        ? { status: 'chair_review', current_stage: 2 }
        : { status: 'approved', current_stage: stage, decided_at: decidedAt }
  } else if (input.decision === 'return') {
    // A raise-back restarts at stage 1 on the bumped attempt, so the next
    // approver records a decision without colliding with the old one.
    advance = isOfficeRaiseBack
      ? { status: 'returned', current_stage: 0, attempt: approvalAttempt }
      : { status: 'returned' }
  } else {
    advance = { status: 'rejected', decided_at: decidedAt }
  }

  const { data: updated, error: updateError } = await supabase
    .from('leave_requests')
    .update(advance)
    .eq('id', request.id)
    .eq('status', request.status)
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

  // Notify the applicant of the outcome, and the chair when it advances.
  try {
    const applicant = await profileRecipient(request.applicant_id)
    const refLabel = request.ref ?? request.id
    const verb =
      input.decision === 'approve'
        ? updated.status === 'approved'
          ? 'approved'
          : 'recommended to the Chairperson'
        : input.decision === 'return'
          ? 'returned for revision'
          : 'rejected'

    if (applicant) {
      await sendPortalEmail({
        to: [{ email: applicant.email, name: applicant.name }],
        subject: `[CQST/${refLabel}] Leave request ${verb}`,
        eyebrow: 'Leave decision',
        reference: refLabel,
        paragraphs: [
          `Your leave request has been ${verb}.`,
          ...(input.comments ? [`Approver comments: ${input.comments}`] : []),
        ],
        action: { label: 'View request', path: `/leave/${tail}` },
        orgCode: session.orgCode,
        template: 'leave-decision',
        entityType: 'leave_request',
        entityId: request.id,
      })
    }

    if (input.decision === 'approve' && updated.status !== 'approved') {
      const chairs = await leaveStageRecipients(2, request.applicant_id)
      // An emergency/time-based request may also be decided by the office.
      const extra = request.emergency_exception ? await officeRecipients() : []
      await sendPortalEmail({
        to: [...chairs, ...extra]
          .filter((recipient) => recipient.id !== session.id)
          .map((recipient) => ({
            email: recipient.email,
            name: recipient.name,
          })),
        subject: `[CQST/${refLabel}] Leave request awaiting the Chairperson's decision`,
        eyebrow: 'Leave approval',
        reference: refLabel,
        paragraphs: [
          `${applicant?.name ?? 'A CQST member'}'s leave request was recommended by the first-stage approver.`,
          'It is waiting for the final decision in the approvals queue.',
        ],
        action: { label: 'Open approvals', path: '/approvals' },
        orgCode: session.orgCode,
        template: 'leave-approval',
        entityType: 'leave_request',
        entityId: request.id,
      })
    }

    await notifyUsersPush([request.applicant_id], {
      title: `Leave ${refLabel} ${verb}`,
      body: input.comments || `Status: ${updated.status}`,
      url: `/leave/${tail}`,
    })
  } catch {
    // Notification is best-effort.
  }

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
    .select('id, ref, applicant_id, status, starts_on, ends_on')
    .eq('id', parsed.data.requestId)
    .maybeSingle()

  if (!request) {
    return { ok: false, message: 'That request no longer exists.' }
  }

  if (request.applicant_id !== session.id) {
    return { ok: false, message: 'Only the applicant can withdraw a request.' }
  }

  if (await isLeaveFrozen(supabase, request.applicant_id)) {
    return { ok: false, message: LEAVE_FROZEN_MESSAGE }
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
    .in('status', ['draft', 'returned', 'advisor_review'])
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

  // The applicant withdrew it; the approver holding it should stop looking.
  if (request.status === 'advisor_review') {
    try {
      const applicant = await profileRecipient(session.id)
      const refLabel = request.ref ?? request.id
      const approvers = await leaveStageRecipients(1, request.applicant_id)
      await sendPortalEmail({
        to: approvers.map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
        subject: `[CQST/${refLabel}] Leave request withdrawn`,
        eyebrow: 'Leave request',
        reference: refLabel,
        paragraphs: [
          `${applicant?.name ?? 'The applicant'} withdrew the leave request for ${request.starts_on} to ${request.ends_on}.`,
          'No decision is needed from you.',
        ],
        action: { label: 'Open approvals', path: '/approvals' },
        orgCode: session.orgCode,
        template: 'leave-withdrawn',
        entityType: 'leave_request',
        entityId: request.id,
      })
    } catch {
      // Notification is best-effort.
    }
  }

  return { ok: true }
}

/**
 * Office accepts the weekend / academic-holiday bridge exemption on a
 * consecutive short leave (e.g. Friday to Monday) so Saturday, Sunday, and
 * academic public holidays in that span are not counted against the quota.
 */
export async function grantBridgeExemptionAction(
  requestId: string,
): Promise<{ ok: true; exemptDays: number } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!canManageOrg(session)) {
    return { ok: false, message: 'Only the office or chair can grant weekend/holiday exemptions.' }
  }
  if (!UUID.test(requestId)) {
    return { ok: false, message: 'Invalid leave request.' }
  }

  const supabase = await createClient()
  const { data: req } = await supabase
    .from('leave_requests')
    .select(
      'id, ref, applicant_id, status, starts_on, ends_on, leave_type, total_days, office_exempt_weekends',
    )
    .eq('id', requestId)
    .maybeSingle()

  if (!req) return { ok: false, message: 'Leave request not found.' }
  if (!['submitted', 'advisor_review', 'chair_review', 'returned'].includes(req.status)) {
    return {
      ok: false,
      message: 'An exemption can only be applied while the request is still under review.',
    }
  }
  if (req.office_exempt_weekends) {
    return { ok: false, message: 'Weekend/holiday exemption was already applied.' }
  }

  const { data: holidays } = await supabase
    .from('academic_calendar_items')
    .select('starts_on, ends_on')
    .eq('item_type', 'holiday')
    .lte('starts_on', req.ends_on)
    .gte('ends_on', req.starts_on)

  const holidayDates = new Set<string>()
  for (const h of holidays ?? []) {
    const s = new Date(`${h.starts_on}T00:00:00Z`)
    const e = new Date(`${h.ends_on}T00:00:00Z`)
    for (let t = s.getTime(); t <= e.getTime(); t += 86_400_000) {
      holidayDates.add(new Date(t).toISOString().slice(0, 10))
    }
  }

  const { computeBridgeExemption } = await import('@/server/services/leave-policy')
  const bridge = computeBridgeExemption(req.starts_on, req.ends_on, req.leave_type, holidayDates)

  if (!bridge.eligible || bridge.exemptDays <= 0) {
    return {
      ok: false,
      message: 'This request does not qualify as a consecutive weekend/holiday bridge leave.',
    }
  }

  const adjustedTotal = Number(req.total_days) - bridge.exemptDays
  if (adjustedTotal < 0.5) {
    return {
      ok: false,
      message: 'The exemption covers the whole request; at least half a day must remain chargeable.',
    }
  }

  const { data: updated, error } = await supabase
    .from('leave_requests')
    .update({
      bridge_exempt_requested: true,
      office_exempt_weekends: true,
      exempt_days: bridge.exemptDays,
      total_days: adjustedTotal,
    })
    .eq('id', req.id)
    .eq('office_exempt_weekends', false)
    .in('status', ['submitted', 'advisor_review', 'chair_review', 'returned'])
    .select('id')

  if (error) {
    return {
      ok: false,
      message: isAuthorityDenial(error)
        ? 'Only the office or chair can grant weekend/holiday exemptions.'
        : error.message,
    }
  }
  if (!updated || updated.length === 0) {
    return {
      ok: false,
      message: 'The request changed while the exemption was being applied. Reload and retry.',
    }
  }

  const admin = createAdminClient()
  const { error: auditError } = await admin.from('audit_log').insert({
    actor_id: session.id,
    actor_role: session.primaryRole,
    action: 'leave.exemption.grant',
    entity_type: 'leave_request',
    entity_id: req.id,
    before: { total_days: req.total_days, exempt_days: 0 },
    after: { total_days: adjustedTotal, exempt_days: bridge.exemptDays },
  })
  if (auditError) {
    console.error('leave.exemption.grant audit write failed:', auditError.message)
  }

  const tail = refTail(req.ref, req.id)
  revalidatePath('/leave')
  revalidatePath(`/leave/${tail}`)
  revalidatePath('/approvals')

  try {
    const applicant = await profileRecipient(req.applicant_id)
    const refLabel = req.ref ?? req.id
    await sendPortalEmail({
      to: applicant ? [{ email: applicant.email, name: applicant.name }] : [],
      subject: `[CQST/${refLabel}] Weekend/holiday exemption applied`,
      eyebrow: 'Leave request',
      reference: refLabel,
      paragraphs: [
        `The office accepted the weekend/holiday bridge exemption on your leave request for ${req.starts_on} to ${req.ends_on}.`,
        `${bridge.exemptDays} day(s) were exempted, so the request now counts as ${adjustedTotal} day(s).`,
      ],
      action: { label: 'View request', path: `/leave/${tail}` },
      orgCode: session.orgCode,
      template: 'leave-exemption',
      entityType: 'leave_request',
      entityId: req.id,
    })
  } catch {
    // Notification is best-effort.
  }

  return { ok: true, exemptDays: bridge.exemptDays }
}

// =============================================================================
//  OFFICE / CHAIR: FREEZE WINDOWS
// =============================================================================
// The office sets and clears a leave freeze. There is no standing grant in RLS:
// the `leave_requests` restrictive policies in 0046 deny writes while a freeze
// applies, and these actions are the audited way to lift it. A reason is
// mandatory on every change so the correction is attributable.
//
// Authority is seat-aware: a live office or chair seat in the active org is
// enough (0052), and the platform super_admin keeps its break-glass. RLS still
// re-checks the same flags on the insert/update.

const FREEZE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$/

const freezeWindowSchema = z
  .object({
    scopeType: z.enum(['individual', 'group', 'org']).default('individual'),
    scopeId: z.string().regex(UUID).optional(),
    startsAt: z.string().trim().optional(),
    endsAt: z.string().trim().regex(FREEZE_TIMESTAMP, 'Use a date or datetime.'),
    graceUntil: z.string().trim().regex(FREEZE_TIMESTAMP).optional(),
    freezeNow: z.boolean().default(false),
    notes: z.string().trim().max(500).default(''),
  })
  .superRefine((value, ctx) => {
    if (value.scopeType === 'org' && value.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: 'An org-wide freeze carries no scope id.',
      })
    }
    if (value.scopeType !== 'org' && !value.scopeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['scopeId'],
        message: 'Choose the person or group this freeze applies to.',
      })
    }
  })

export type FreezeActionResult =
  | { ok: true; id: string }
  | { ok: false; message: string }

async function auditFreeze(
  session: SessionUser,
  action: string,
  entityId: string,
  before: Record<string, string | number | boolean | null> | null,
  after: Record<string, string | number | boolean | null>,
) {
  try {
    const admin = createAdminClient()
    await admin.from('audit_log').insert({
      actor_id: session.id,
      actor_role: session.primaryRole,
      action,
      entity_type: 'freeze_window',
      entity_id: entityId,
      before,
      after,
    })
  } catch (error) {
    console.error(`${action} audit write failed:`, error)
  }
}

export async function setLeaveFreezeAction(input: unknown): Promise<FreezeActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }
  const denial = 'Only the CQST office or the Chairperson may set a freeze.'
  if (!canManageOrg(session)) {
    return { ok: false, message: denial }
  }

  const parsed = freezeWindowSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the freeze.' }
  }

  const supabase = await createClient()
  const now = new Date().toISOString()

  const { data, error } = await supabase
    .from('freeze_windows')
    .insert({
      scope_type: parsed.data.scopeType,
      scope_id: parsed.data.scopeType === 'org' ? null : (parsed.data.scopeId ?? null),
      module: 'leave',
      starts_at: parsed.data.startsAt ?? now,
      ends_at: parsed.data.endsAt,
      grace_until: parsed.data.graceUntil ?? null,
      frozen_at: parsed.data.freezeNow ? now : null,
      active: true,
      created_by: session.id,
      notes: parsed.data.notes.length > 0 ? parsed.data.notes : null,
    })
    .select('id')
    .single()

  if (error || !data) {
    // Postgres is the authority: a seat that lapsed after the session read is
    // refused here, and the person reads the same denial the gate would give.
    return {
      ok: false,
      message: isAuthorityDenial(error) ? denial : (error?.message ?? 'The freeze could not be saved.'),
    }
  }

  await auditFreeze(session, 'leave.freeze.set', data.id, null, {
    module: 'leave',
    scope_type: parsed.data.scopeType,
    scope_id: parsed.data.scopeType === 'org' ? null : (parsed.data.scopeId ?? null),
    ends_at: parsed.data.endsAt,
    frozen_now: parsed.data.freezeNow,
  })

  revalidatePath('/leave')
  revalidatePath('/approvals')
  return { ok: true, id: data.id }
}

export async function clearLeaveFreezeAction(
  windowId: string,
  reason: string,
): Promise<FreezeActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }
  if (!canManageOrg(session)) {
    return { ok: false, message: 'Only the CQST office or the Chairperson may clear a freeze.' }
  }
  if (!UUID.test(windowId)) return { ok: false, message: 'Unknown freeze window.' }

  const cleanReason = reason.trim()
  if (cleanReason.length < 5) {
    return { ok: false, message: 'Say why the freeze is being lifted (at least 5 characters).' }
  }

  const supabase = await createClient()
  const { data: window } = await supabase
    .from('freeze_windows')
    .select('id, scope_type, scope_id, module, ends_at, frozen_at, active')
    .eq('id', windowId)
    .eq('module', 'leave')
    .maybeSingle()

  if (!window) return { ok: false, message: 'That freeze window no longer exists.' }

  const { data: updated, error } = await supabase
    .from('freeze_windows')
    .update({ active: false, frozen_at: null, notes: cleanReason })
    .eq('id', window.id)
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return {
      ok: false,
      message: isAuthorityDenial(error)
        ? 'Only the CQST office or the Chairperson may clear a freeze.'
        : (error?.message ?? 'The freeze could not be cleared.'),
    }
  }

  await auditFreeze(session, 'leave.freeze.clear', window.id, {
    active: window.active,
    ends_at: window.ends_at,
    frozen_at: window.frozen_at,
  }, {
    active: false,
    reason: cleanReason,
  })

  revalidatePath('/leave')
  revalidatePath('/approvals')
  return { ok: true, id: window.id }
}
