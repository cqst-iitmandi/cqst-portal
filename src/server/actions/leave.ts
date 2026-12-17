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
import { actionEmailOrg, actionSubjectTag } from './email-org'
import {
  academicYearFor,
  adjustSaturdayHoliday,
  leaveRequestSchema,
  sanctioningAuthorityFor,
  todayIST,
  validateLeaveRequest,
  type Balance,
  type LeaveTypeKey,
  type LeaveWindow,
} from '@/server/services/leave-policy'
import type { TablesInsert } from '@/types/database'

import {
  canDecideNow,
  isDepartmentScholar,
  leaveAuthorityRoute,
  readAllTypeUsage,
  readApplicantMeta,
  readBalance,
  readLiveWindows,
  readTypeUsage,
  type ApplicantProfileMeta,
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
]
/** Scholar/apprentice leave only: the portal does not process staff/faculty leave. */
const PORTAL_LEAVE_ROLES: readonly RoleKey[] = [
  ...SELF_LEAVE_ROLES,
  'btech',
  'msc',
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

function rpcMessage(error: unknown, fallback: string): string {
  const value = error as { message?: unknown } | null
  const message = typeof value?.message === 'string' ? value.message.trim() : ''
  return message.length > 0 ? message : fallback
}

function canRaiseForSession(session: SessionUser): boolean {
  return (
    canRaiseFor(session.roles) ||
    session.isOrgOffice ||
    session.isSuperAdmin
  )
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

/** Whoever now holds stage 1, derived from the applicant's chain (P2-8). */
async function stageOneRecipients(
  applicantId: string,
  meta: ApplicantProfileMeta,
): Promise<Awaited<ReturnType<typeof leaveStageRecipients>>> {
  const route = leaveAuthorityRoute(meta.roles)
  if (route === 'project_lead') {
    const lead = meta.projectLeadId ? await profileRecipient(meta.projectLeadId) : null
    return lead ? [lead] : []
  }
  if (route === 'faculty') return officeRecipients()
  return leaveStageRecipients(1, applicantId)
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

  if (parsed.data !== session.id && !canRaiseForSession(session)) {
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
    hasActiveProjectLead: meta.hasActiveProjectLead,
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
    if (!canRaiseForSession(session)) {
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
    const chairSeat = session.isOrgChair || hasRole(session.roles, 'chair')
    const selfAllowed = hasAnyRole(session.roles, SELF_LEAVE_ROLES)
    if (chairSeat || !selfAllowed) {
      return {
        ok: false,
        message: chairSeat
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
  if (!hasAnyRole(applicantMeta.roles, PORTAL_LEAVE_ROLES)) {
    return {
      ok: false,
      message:
        'Portal leave is limited to scholar and apprentice leave requests. Faculty and staff leave is handled by the CQST office outside the portal.',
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
    taSupervisorId: optionalText(formData.get('taSupervisorId')),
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

  // Saturday is a centre holiday: move a Saturday endpoint back to Friday.
  const saturdayAdjusted = adjustSaturdayHoliday(
    parsed.data.startsOn,
    parsed.data.endsOn,
  )
  parsed.data.startsOn = saturdayAdjusted.startsOn
  parsed.data.endsOn = saturdayAdjusted.endsOn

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

  const sanctioningAuthority = applicantMeta.roles.includes('chair')
    ? 'dean_academics'
    : sanctioningAuthorityFor(parsed.data.leaveType)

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
    ta_supervisor_id: parsed.data.taDutyHeld
      ? (parsed.data.taSupervisorId ?? null)
      : null,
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
    .select('id, ref, org_id')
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

  // Submission is a database RPC: it validates the ordinance (notice, caps,
  // documents, clubbing, stretch, tenure, quota), then moves the row and writes
  // the audit row and integrity seal in one transaction (P1-1, P1-6).
  const { data: submitted, error: advanceError } = await supabase.rpc('submit_leave', {
    p_request: draft.id,
  })

  if (advanceError || !submitted) {
    await discardDraft(draft.id, storagePath)
    return {
      ok: false,
      message: rpcMessage(
        advanceError,
        'The request could not be submitted. Nothing was recorded.',
      ),
    }
  }

  revalidatePath('/leave')
  revalidatePath('/approvals')

  // Best-effort email to the applicant and to whoever now holds stage 1.
  try {
    const applicant = await profileRecipient(applicantId)
    const refLabel = draft.ref ?? draft.id
    const tail = refTail(draft.ref, draft.id)
    // The message is about this request, so it carries the request's org, not
    // whatever org the caller happens to be acting in.
    const mail = await actionEmailOrg({ orgId: draft.org_id ?? session.orgId })
    const subjectTag = actionSubjectTag(mail.org, refLabel)

    if (applicant) {
      await sendPortalEmail({
        to: [{ email: applicant.email, name: applicant.name }],
        subject: `${subjectTag} Leave request submitted`,
        eyebrow: 'Leave request',
        reference: refLabel,
        paragraphs: [
          `Your leave request for ${parsed.data.startsOn} to ${parsed.data.endsOn} has been submitted for review.`,
          ...(isProxy ? [`This request was raised on your behalf by ${mail.officeLabel}.`] : []),
        ],
        action: { label: 'View request', path: `/leave/${tail}` },
        orgId: mail.orgId,
        template: 'leave-submitted',
        entityType: 'leave_request',
        entityId: draft.id,
      })
    }

    const approvers = await stageOneRecipients(applicantId, applicantMeta)
    await sendPortalEmail({
      to: approvers
        .filter((recipient) => recipient.id !== session.id)
        .map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
      subject: `${subjectTag} Leave request awaiting your recommendation`,
      eyebrow: 'Leave approval',
      reference: refLabel,
      paragraphs: [
        `${applicant?.name ?? `A ${mail.memberLabel}`} submitted a leave request for ${parsed.data.startsOn} to ${parsed.data.endsOn}.`,
        'It is waiting for a decision in the approvals queue.',
      ],
      action: { label: 'Open approvals', path: '/approvals' },
      orgId: mail.orgId,
      template: 'leave-approval',
      entityType: 'leave_request',
      entityId: draft.id,
    })

    // The named TA supervisor/incharge is told, but their concurrence is not a
    // decision stage (REQUIREMENTS §6). The request stays where it is.
    const taSupervisor =
      parsed.data.taDutyHeld && parsed.data.taSupervisorId
        ? await profileRecipient(parsed.data.taSupervisorId)
        : null

    if (taSupervisor && taSupervisor.id !== session.id) {
      await sendPortalEmail({
        to: [{ email: taSupervisor.email, name: taSupervisor.name }],
        subject: `${subjectTag} TA concurrence requested`,
        eyebrow: 'TA concurrence',
        reference: refLabel,
        paragraphs: [
          `${applicant?.name ?? `A ${mail.memberLabel}`} holds a TA duty during the leave requested for ${parsed.data.startsOn} to ${parsed.data.endsOn}.`,
          'Open the record to record concurrence or an objection. This does not replace the guide/PI or Chairperson decision.',
        ],
        action: { label: 'Open request', path: `/leave/${tail}` },
        orgId: mail.orgId,
        template: 'leave-approval',
        entityType: 'leave_request',
        entityId: draft.id,
      })
    }
  } catch {
    // Email notification is best-effort.
  }

  return { ok: true, id: draft.id, ref: draft.ref ?? draft.id }
}

/**
 * Correct a returned request and send it back for review.
 *
 * The applicant (or the office that raised a proxy request) owns this
 * transition. The RPC re-validates, bumps the attempt so the fresh stage-1
 * decision cannot collide with the row that recorded the return, and writes the
 * audit row.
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

  const resubmitAdjusted = adjustSaturdayHoliday(
    parsed.data.startsOn,
    parsed.data.endsOn,
  )
  parsed.data.startsOn = resubmitAdjusted.startsOn
  parsed.data.endsOn = resubmitAdjusted.endsOn

  const supabase = await createClient()

  const { data: request } = await supabase
    .from('leave_requests')
    .select(
      'id, ref, org_id, applicant_id, raised_by, on_behalf_of, status, attempt, leave_type, total_days, academic_year, emergency_exception, emergency_reason',
    )
    .eq('id', requestId)
    .maybeSingle()

  if (!request) {
    return { ok: false, message: 'That request no longer exists.' }
  }

  const proxyRow =
    request.raised_by !== null &&
    request.on_behalf_of !== null &&
    request.raised_by !== request.on_behalf_of
  const isProxyOffice = proxyRow && canActAsOrgOffice(session)

  if (request.applicant_id !== session.id && !isProxyOffice) {
    return {
      ok: false,
      message: 'Only the applicant or the CQST office can correct and resubmit this request.',
    }
  }

  if (proxyRow && !isProxyOffice) {
    return {
      ok: false,
      message:
        'This request was raised by the CQST office. Ask the office to correct it.',
    }
  }

  const applicantId = request.applicant_id

  // Captured before the `returned` gate narrows the type: the release below is
  // decided from the status the row held when it was read.
  const previousStatus: string = request.status

  if (request.status !== 'returned') {
    return {
      ok: false,
      message: 'Only a returned request can be corrected and resubmitted.',
    }
  }

  const applicantMeta = await readApplicantMeta(applicantId)
  if (applicantMeta.status !== 'active') {
    return {
      ok: false,
      message: 'The applicant account is not active and cannot resubmit leave.',
    }
  }

  if (await isLeaveFrozen(supabase, applicantId)) {
    return { ok: false, message: LEAVE_FROZEN_MESSAGE }
  }

  const academicYear = academicYearOf(parsed.data.startsOn)

  const readResult = await (async () => {
    try {
      return await Promise.all([
        contextFor(applicantId, academicYear, request.id),
        readTypeUsage(supabase, applicantId, request.leave_type, academicYear),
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

  // The RPC re-validates against the database, bumps the attempt and writes the
  // audit row. The office proxy correction is authorised there too (P1-4).
  const { data: resubmitted, error } = await supabase.rpc('submit_leave', {
    p_request: request.id,
    p_starts_on: parsed.data.startsOn,
    p_ends_on: parsed.data.endsOn,
    p_reason: parsed.data.reason,
  })

  if (error || !resubmitted) {
    return {
      ok: false,
      message: rpcMessage(
        error,
        'The request could not be resubmitted. Nothing was recorded.',
      ),
    }
  }

  const refLabel = request.ref ?? request.id
  const tail = refTail(request.ref, request.id)

  revalidatePath('/leave')
  revalidatePath(`/leave/${tail}`)
  revalidatePath('/approvals')

  // Best-effort confirmation to the applicant, and the stage-1 approver's queue.
  try {
    const applicant = await profileRecipient(applicantId)
    const mail = await actionEmailOrg({ orgId: request.org_id ?? session.orgId })
    const subjectTag = actionSubjectTag(mail.org, refLabel)

    if (applicant) {
      await sendPortalEmail({
        to: [{ email: applicant.email, name: applicant.name }],
        subject: `${subjectTag} Leave request resubmitted`,
        eyebrow: 'Leave request',
        reference: refLabel,
        paragraphs: [
          `Your corrected leave request for ${parsed.data.startsOn} to ${parsed.data.endsOn} has been resubmitted for review.`,
        ],
        action: { label: 'View request', path: `/leave/${tail}` },
        orgId: mail.orgId,
        template: 'leave-resubmitted',
        entityType: 'leave_request',
        entityId: request.id,
      })
    }

    const approvers = await stageOneRecipients(applicantId, applicantMeta)
    await sendPortalEmail({
      to: approvers
        .filter((recipient) => recipient.id !== session.id)
        .map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
      subject: `${subjectTag} Leave request awaiting your recommendation`,
      eyebrow: 'Leave approval',
      reference: refLabel,
      paragraphs: [
        `${applicant?.name ?? `A ${mail.memberLabel}`} corrected and resubmitted a leave request for ${parsed.data.startsOn} to ${parsed.data.endsOn}.`,
        'It is waiting for a decision in the approvals queue.',
      ],
      action: { label: 'Open approvals', path: '/approvals' },
      orgId: mail.orgId,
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
    .select('id, ref, org_id, applicant_id, status, current_stage, attempt, emergency_exception')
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
  const applicantMeta = await readApplicantMeta(request.applicant_id)
  const authorityRoute = leaveAuthorityRoute(applicantMeta.roles)
  const singleStage = authorityRoute === 'project_lead'
  const applicantIsChair = applicantMeta.roles.includes('chair')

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

  // One database path: authority, freeze, evidence row, audit row and stage
  // advance happen in the same transaction (P1-1, P1-5, P1-6). The action is a
  // session/format wrapper.
  const { data: decided, error: decideError } = await supabase.rpc('decide_leave', {
    p_request: request.id,
    p_decision: input.decision,
    p_comments: input.comments,
    p_source: 'portal',
  })

  if (decideError || !decided) {
    return {
      ok: false,
      message: rpcMessage(decideError, 'The decision could not be recorded. Reload and try again.'),
    }
  }

  const decidedResult = decided as { status?: unknown }
  const decidedStatus =
    typeof decidedResult.status === 'string' ? decidedResult.status : request.status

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
    const mail = await actionEmailOrg({ orgId: request.org_id ?? session.orgId })
    const subjectTag = actionSubjectTag(mail.org, refLabel)
    const verb =
      input.decision === 'approve'
        ? decidedStatus === 'approved'
          ? 'approved'
          : applicantIsChair
            ? 'verified by the office; institute sanction pending'
            : 'recommended to the Chairperson'
        : input.decision === 'return'
          ? 'returned for revision'
          : 'rejected'

    if (applicant) {
      await sendPortalEmail({
        to: [{ email: applicant.email, name: applicant.name }],
        subject: `${subjectTag} Leave request ${verb}`,
        eyebrow: 'Leave decision',
        reference: refLabel,
        paragraphs: [
          `Your leave request has been ${verb}.`,
          ...(input.comments ? [`Approver comments: ${input.comments}`] : []),
        ],
        action: { label: 'View request', path: `/leave/${tail}` },
        orgId: mail.orgId,
        template: 'leave-decision',
        entityType: 'leave_request',
        entityId: request.id,
      })
    }

    if (input.decision === 'approve' && decidedStatus !== 'approved') {
      const chairs = applicantIsChair
        ? await officeRecipients()
        : await leaveStageRecipients(2, request.applicant_id)
      // The office is notified once the guide approves a scholar request (and
      // on time-based/emergency requests), never on the student's initial raise.
      const guideApprovedScholar =
        authorityRoute === 'guide_chair' && request.current_stage === 1
      const extra =
        request.emergency_exception || guideApprovedScholar ? await officeRecipients() : []
      await sendPortalEmail({
        to: [...chairs, ...extra]
          .filter((recipient) => recipient.id !== session.id)
          .map((recipient) => ({
            email: recipient.email,
            name: recipient.name,
          })),
        subject: applicantIsChair
          ? `${subjectTag} Chairperson's leave — institute sanction to record`
          : `${subjectTag} Leave request awaiting the Chairperson's decision`,
        eyebrow: 'Leave approval',
        reference: refLabel,
        paragraphs: [
          applicantIsChair
            ? `${applicant?.name ?? 'The Chairperson'}'s own leave was verified by the office. The chair cannot sanction their own leave; record the out-of-scope institute sanction and print the Dean (Academics) block.`
            : `${applicant?.name ?? `A ${mail.memberLabel}`}'s leave request was recommended by the first-stage approver.`,
          applicantIsChair
            ? 'The request is waiting in the approvals queue.'
            : 'It is waiting for the final decision in the approvals queue.',
        ],
        action: { label: 'Open approvals', path: '/approvals' },
        orgId: mail.orgId,
        template: 'leave-approval',
        entityType: 'leave_request',
        entityId: request.id,
      })
    }

    await notifyUsersPush([request.applicant_id], {
      title: `Leave ${refLabel} ${verb}`,
      body: input.comments || `Status: ${decidedStatus}`,
      url: `/leave/${tail}`,
    })
  } catch {
    // Notification is best-effort.
  }

  return { ok: true, status: decidedStatus }
}

/**
 * TA supervisor / incharge concurrence. It is recorded against the request but
 * is not a decision stage: it never moves the status and never replaces the
 * guide/PI or chair authority (REQUIREMENTS §6).
 */
export async function recordLeaveConcurrenceAction(
  requestId: string,
  decision: 'concur' | 'object',
  comments: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }
  if (!UUID.test(requestId)) return { ok: false, message: 'Unknown request.' }

  const clean = comments.trim().slice(0, 2000)
  if (decision === 'object' && clean.length < 5) {
    return { ok: false, message: 'Say what needs to change before concurrence.' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('record_leave_concurrence', {
    p_request: requestId,
    p_kind: 'ta_supervisor',
    p_decision: decision,
    p_comments: clean,
  })

  if (error || !data) {
    return {
      ok: false,
      message: rpcMessage(error, 'The concurrence could not be recorded.'),
    }
  }

  revalidatePath('/leave')
  revalidatePath('/approvals')
  return { ok: true }
}

/**
 * Withdraw a request the applicant still owns.
 */
export async function adjustLeaveEndAction(
  requestId: string,
  actualEndsOn: string,
  note: string,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: inactiveStatusMessage(session.status) }
  }
  if (!canActAsOrgOffice(session)) {
    return { ok: false, message: 'Only the CQST office may adjust an approved leave.' }
  }
  if (!UUID.test(requestId) || !ISO_DATE.test(actualEndsOn)) {
    return { ok: false, message: 'Choose a valid early-return date.' }
  }

  const supabase = await createClient()
  const { data: request } = await supabase
    .from('leave_requests')
    .select('id, status, starts_on, ends_on, applicant_id, org_id')
    .eq('id', requestId)
    .maybeSingle()

  if (!request) return { ok: false, message: 'That leave request could not be found.' }
  if (!session.isSuperAdmin && request.org_id && request.org_id !== session.orgId) {
    return { ok: false, message: 'That leave request belongs to another organisation.' }
  }
  if (requiresMfaStepUp(session)) {
    return {
      ok: false,
      message: 'Confirm your second factor before shortening an approved leave.',
    }
  }
  if (!['approved', 'active', 'completed'].includes(request.status)) {
    return { ok: false, message: 'Only an approved or active leave can be shortened.' }
  }
  if (actualEndsOn < request.starts_on || actualEndsOn > request.ends_on) {
    return {
      ok: false,
      message: `The early-return date must be between ${request.starts_on} and ${request.ends_on}.`,
    }
  }

  // The database trigger recomputes total_days from the two dates and the
  // balance trigger returns the unused days to the applicant. The office check
  // above is the authority; use the service client so the narrow approved /
  // active update policy does not turn a real credit into a silent no-op.
  const admin = createAdminClient()
  const { data: updated, error } = await admin
    .from('leave_requests')
    .update({ ends_on: actualEndsOn })
    .eq('id', request.id)
    .select('id')
    .maybeSingle()

  if (error) return { ok: false, message: error.message }
  if (!updated) return { ok: false, message: 'The leave could not be updated.' }

  try {
    await admin.from('audit_log').insert({
      actor_id: session.id,
      actor_role: session.primaryRole,
      action: 'leave.adjust_end',
      entity_type: 'leave_request',
      entity_id: request.id,
      before: { ends_on: request.ends_on },
      after: { ends_on: actualEndsOn, note: note.trim() || null },
    })
  } catch {
    // The leave update is the authority; audit is best-effort.
  }

  revalidatePath('/leave')
  revalidatePath(`/leave/${request.id}`)
  return {
    ok: true,
    message: `Leave shortened to ${actualEndsOn}. Unused days were returned to the balance.`,
  }
}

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
    .select('id, ref, org_id, applicant_id, status, starts_on, ends_on')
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

  const { data: withdrawn, error } = await supabase.rpc('withdraw_leave', {
    p_request: request.id,
    p_reason: parsed.data.reason,
  })

  if (error || !withdrawn) {
    return {
      ok: false,
      message: rpcMessage(error, 'The request could not be withdrawn.'),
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
      const meta = await readApplicantMeta(request.applicant_id)
      const approvers = await stageOneRecipients(request.applicant_id, meta)
      const mail = await actionEmailOrg({ orgId: request.org_id ?? session.orgId })
      await sendPortalEmail({
        to: approvers.map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
        subject: `${actionSubjectTag(mail.org, refLabel)} Leave request withdrawn`,
        eyebrow: 'Leave request',
        reference: refLabel,
        paragraphs: [
          `${applicant?.name ?? 'The applicant'} withdrew the leave request for ${request.starts_on} to ${request.ends_on}.`,
          'No decision is needed from you.',
        ],
        action: { label: 'Open approvals', path: '/approvals' },
        orgId: mail.orgId,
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
      'id, ref, org_id, applicant_id, status, starts_on, ends_on, leave_type, total_days, office_exempt_weekends',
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

  const adjustedTotalBefore = Number(req.total_days) - bridge.exemptDays
  if (adjustedTotalBefore < 0.5) {
    return {
      ok: false,
      message: 'The exemption covers the whole request; at least half a day must remain chargeable.',
    }
  }

  const { data: exempted, error } = await supabase.rpc('apply_leave_exemption', {
    p_request: req.id,
    p_exempt_days: bridge.exemptDays,
  })

  if (error || !exempted) {
    return {
      ok: false,
      message: rpcMessage(
        error,
        isAuthorityDenial(error)
          ? 'Only the office or chair can grant weekend/holiday exemptions.'
          : 'The request changed while the exemption was being applied. Reload and retry.',
      ),
    }
  }

  const exemptResult = exempted as { total_days?: unknown }
  const adjustedTotal =
    typeof exemptResult.total_days === 'number'
      ? exemptResult.total_days
      : adjustedTotalBefore

  const tail = refTail(req.ref, req.id)
  revalidatePath('/leave')
  revalidatePath(`/leave/${tail}`)
  revalidatePath('/approvals')

  try {
    const applicant = await profileRecipient(req.applicant_id)
    const refLabel = req.ref ?? req.id
    const mail = await actionEmailOrg({ orgId: req.org_id ?? session.orgId })
    await sendPortalEmail({
      to: applicant ? [{ email: applicant.email, name: applicant.name }] : [],
      subject: `${actionSubjectTag(mail.org, refLabel)} Weekend/holiday exemption applied`,
      eyebrow: 'Leave request',
      reference: refLabel,
      paragraphs: [
        `The office accepted the weekend/holiday bridge exemption on your leave request for ${req.starts_on} to ${req.ends_on}.`,
        `${bridge.exemptDays} day(s) were exempted, so the request now counts as ${adjustedTotal} day(s).`,
      ],
      action: { label: 'View request', path: `/leave/${tail}` },
      orgId: mail.orgId,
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

/**
 * A date-only freeze is an IST day, not 00:00 UTC. `20 Dec` as an end date must
 * lift at 23:59:59 IST on the 20th (P2-7).
 */
function istBoundary(value: string, edge: 'start' | 'end'): string {
  const trimmed = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return edge === 'start'
      ? `${trimmed}T00:00:00+05:30`
      : `${trimmed}T23:59:59+05:30`
  }
  if (FREEZE_TIMESTAMP.test(trimmed)) {
    const normal = trimmed.replace(' ', 'T')
    const withSeconds = normal.length === 16 ? `${normal}:00` : normal
    return `${withSeconds}+05:30`
  }
  const parsed = new Date(trimmed)
  return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString()
}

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
      starts_at: parsed.data.startsAt ? istBoundary(parsed.data.startsAt, 'start') : now,
      ends_at: istBoundary(parsed.data.endsAt, 'end'),
      grace_until: parsed.data.graceUntil
        ? istBoundary(parsed.data.graceUntil, 'end')
        : null,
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
    .update({ active: false, frozen_at: null })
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
