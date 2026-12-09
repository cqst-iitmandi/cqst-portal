'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { canRaiseFor } from '@/lib/access'
import { sha256Hex } from '@/lib/crypto'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  leaveRequestSchema,
  validateLeaveRequest,
  type Balance,
  type LeaveWindow,
} from '@/server/services/leave-policy'
import type { TablesInsert, TablesUpdate } from '@/types/database'

import {
  academicYearFor,
  canDecideNow,
  readBalance,
  readLiveWindows,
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
 * Every action re-derives identity from the session and re-validates its input:
 * a `userId`, a `ref`, a day count or a status arriving from the browser is
 * never trusted. Postgres remains the authority — the RLS policies, the day
 * trigger and the balance trigger all run underneath this code.
 */

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

const MIME_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const decisionSchema = z.object({
  requestId: z.string().regex(UUID, 'Unknown request.'),
  decision: z.enum(['approve', 'return', 'reject']),
  comments: z.string().trim().max(2000).default(''),
})

const cancelSchema = z.object({
  requestId: z.string().regex(UUID, 'Unknown request.'),
  reason: z.string().trim().min(5, 'Say why you are withdrawing the request.').max(500),
})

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
  return academicYearFor(Number.isNaN(parsed.getTime()) ? new Date() : parsed)
}

function refTail(ref: string | null, id: string): string {
  return ref?.split('/').pop() ?? id
}

/**
 * Remove a draft and anything written beside it.
 *
 * `leave_requests` has no DELETE policy for the authenticated role, so cleanup
 * after a failed submission uses the service-role client. The window is a few
 * statements inside the same action that created the row.
 */
async function discardDraft(draftId: string, storagePath: string | null) {
  try {
    const admin = createAdminClient()
    if (storagePath) {
      await admin.storage.from('documents').remove([storagePath])
    }
    await admin.from('leave_requests').delete().eq('id', draftId)
  } catch {
    // Nothing better to do: the caller already has the failure message, and the
    // row remains visible to the office as a draft rather than vanishing.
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
 * is a read, but it lives here because it shares the same authorisation rule as
 * submission: yourself, or someone the office may raise for.
 */
export async function previewLeaveContext(
  applicantId: string,
  startsOn?: string,
): Promise<PreviewLeaveResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status === 'blocked') {
    return { ok: false, message: 'This account is blocked. Contact the CQST office.' }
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

  const context = await contextFor(parsed.data, year)
  return { ok: true, ...context }
}

/**
 * Create and submit a request in one go.
 *
 * The insert policy only permits a draft, and the balance trigger only counts
 * non-draft statuses, so the row is created as a draft and then advanced in the
 * same action. A failure at any point after the insert removes the draft again.
 */
export async function submitLeaveRequest(formData: FormData): Promise<SubmitLeaveResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status === 'blocked') {
    return { ok: false, message: 'This account is blocked. Contact the CQST office.' }
  }

  /*
   * Proxy entry. Only the office (or the super admin as controller) may raise a
   * request for someone else, and it must carry a reason. A professor raises
   * only their own leave.
   */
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
  }

  const applicantId = isProxy ? onBehalfRaw : session.id

  const parsed = leaveRequestSchema.safeParse({
    leaveType: formData.get('leaveType'),
    startsOn: formData.get('startsOn'),
    endsOn: formData.get('endsOn'),
    halfDayStart: formData.get('halfDayStart') === 'true',
    halfDayEnd: formData.get('halfDayEnd') === 'true',
    reason: formData.get('reason'),
    destination: optionalText(formData.get('destination')),
    contactDuringLeave: optionalText(formData.get('contactDuringLeave')),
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
  const { balance, existing } = await contextFor(applicantId, academicYear)

  const validation = validateLeaveRequest(parsed.data, {
    balance,
    existing,
    hasDocument: file !== null,
  })

  if (!validation.ok) {
    return {
      ok: false,
      message: validation.issues.map((issue) => issue.message).join(' '),
    }
  }

  const supabase = await createClient()

  const draftPayload = {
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
    // Not in LeaveRequestRow yet (migration 0009); NOT NULL in the database and
    // required by the insert policy, so every request carries them.
    raised_by: session.id,
    on_behalf_of: applicantId,
    raised_by_note: isProxy ? note : null,
  } as unknown as TablesInsert<'leave_requests'>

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
    // The storage policy keys on the first path segment being the uploader, so
    // the path starts with the session uid even for a proxy request.
    const path = `${session.id}/${draft.id}/${randomUUID()}.${extension}`

    const { error: uploadError } = await supabase.storage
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

  /*
   * A self-raised request moves through the applicant's own update policy. A
   * proxy request cannot: `leave_requests_update_own` is pinned to
   * `applicant_id = auth.uid()`, and the decision policy needs an approver turn
   * that a fresh draft does not have. This is the one write with no policy path,
   * so it uses the service-role client after the insert policy has already
   * fixed the owner.
   */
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
 *
 * The approval row is written first, because it is the evidence; the request row
 * is only moved once that succeeds. If the move fails, the evidence row is
 * removed again so the trail never claims a decision that did not take effect.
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
  if (session.status === 'blocked') {
    return { ok: false, message: 'This account is blocked. Contact the CQST office.' }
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
      // Insert-only table: removing our own row is the only way back, and the
      // authenticated role has no DELETE grant, so this needs the service role.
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

  return { ok: true, status: updated.status }
}

/**
 * Withdraw a request the applicant still owns.
 *
 * The database only lets an applicant move a draft, a returned request or one
 * sitting with the advisor, so a request already with the Chairperson cannot be
 * withdrawn from the portal — the applicant must speak to the office.
 */
export async function cancelLeave(
  requestId: string,
  reason: string,
): Promise<CancelLeaveResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status === 'blocked') {
    return { ok: false, message: 'This account is blocked. Contact the CQST office.' }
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

  // Identity comes from the row, not the request body.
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
  revalidatePath('/approvals')

  return { ok: true }
}
