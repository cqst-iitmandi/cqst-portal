'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { sha256Hex } from '@/lib/crypto'
import { canRaiseFor, canSubmitClaims } from '@/lib/access'
import type { RoleKey } from '@/lib/rbac'
import { claimRouteFor, isFinalStage, awaitingLabel } from '@/components/claims/routing'
import { canDecideClaim } from '@/components/claims/data'
import {
  canCorrectReturnedClaim,
  isAwaitingCorrection,
  proxyRaiserCannotDecide,
} from '@/components/claims/lifecycle'
import { canManageOrg, isAuthorityDenial } from '@/server/auth/authority'
import { getSession } from '@/server/auth/session'
import {
  profileRecipient,
  sendPortalEmail,
} from '@/server/email/notify'
import { claimDeciderRecipients } from '@/server/claims/deciders'
import type { ClaimStatus, TablesUpdate } from '@/types/database'

import { actionEmailOrg, actionSubjectTag } from './email-org'

/**
 * Bill submission and decisioning.
 *
 * The browser posts one FormData containing the header fields, a JSON array of
 * line items, and one file per item under `receipt_<index>`. Everything is
 * re-validated here: the client's file type, size and amount are all untrusted.
 *
 * Uploads go to the private `receipts` bucket under the claimant's uid, so even
 * if a path were guessed, the storage policy denies another user's read.
 */

const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_ITEMS = 30
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const MIME_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
}

const itemSchema = z.object({
  description: z.string().trim().min(2).max(300),
  category: z
    .enum(['travel', 'accommodation', 'registration', 'food', 'local_transport', 'materials', 'other'])
    .default('other'),
  amount: z.coerce.number().positive().max(500_000),
})

const headerSchema = z
  .object({
    title: z.string().trim().min(3).max(200),
    purpose: z.string().trim().max(2000).optional(),
    incurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date'),
    kind: z.enum(['bill', 'contingency']).default('bill'),
    scheme: z.string().trim().max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'contingency' && (value.scheme?.length ?? 0) < 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['scheme'],
        message: 'Name the contingency scheme this claim is charged to.',
      })
    }
  })

/**
 * Contingency claims are funded from a scheme, so they are limited to the
 * research/ faculty roles that hold one. M.Tech scholars keep the ordinary bill
 * flow. `postdoc` is included conditionally by the role list because the role
 * exists in this deployment (`rbac.ts`).
 */
const CONTINGENCY_CLAIMANT_ROLES: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'postdoc',
  'project_staff',
  'prof',
]

function isLiveGrant(expiresAt: string | null): boolean {
  if (expiresAt === null) return true
  const ms = Date.parse(expiresAt)
  return Number.isFinite(ms) && ms > Date.now()
}

const CLAIM_WINDOW_CLOSED_MESSAGE =
  'The yearly claim window is closed for this person. A new contingency claim can be submitted once the CQST office opens the window.'

const CLAIM_FROZEN_MESSAGE =
  'Claims are frozen for this person. The CQST office must clear the freeze before a claim can be submitted, corrected or decided.'

/**
 * A freeze stops every write, including a decision (0046/0055). The yearly
 * window only stops *new* submissions: a claim already in the record must still
 * be decided after `closes_on`, otherwise a claim filed a day before the
 * deadline is stranded mid-chain (audit H3).
 */
async function claimFrozen(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
): Promise<boolean> {
  const frozen = await supabase.rpc('is_frozen', { p_module: 'claims', p_user: userId })
  return frozen.data === true
}

/**
 * Submission gate for a new claim. Postgres is the authority for both the
 * freeze and the yearly cycle; the action asks for the same answer so the user
 * gets a sentence instead of an RLS failure.
 *
 * The yearly window only governs contingency claims. A bill is blocked only by
 * an explicit `claims` freeze.
 */
async function claimSubmissionClosed(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  kind: 'bill' | 'contingency',
): Promise<boolean> {
  if (await claimFrozen(supabase, userId)) return true
  if (kind !== 'contingency') return false
  const open = await supabase.rpc('claim_window_open', { p_user: userId })
  return open.data === false
}

export type ClaimResult =
  | { ok: true; id: string; ref: string }
  | { ok: false; message: string }

export type ClaimDecision = 'approve' | 'reject' | 'return'

export type ClaimDecisionResult =
  | { ok: true; status: ClaimStatus }
  | { ok: false; message: string }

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

export async function createClaimAction(formData: FormData): Promise<ClaimResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can submit bills.' }
  }

  const supabase = await createClient()
  const admin = createAdminClient()

  /*
   * Proxy entry. Only the office (or the super admin as controller) may raise a
   * bill for someone else, and it must carry a reason. Office and super admin
   * cannot submit self-claims unless they also hold a claimant role.
   */
  const onBehalfOfRaw = String(formData.get('onBehalfOf') ?? '').trim()
  const note = String(formData.get('raisedByNote') ?? '').trim()
  const isProxy = onBehalfOfRaw.length > 0 && onBehalfOfRaw !== session.id
  let claimantRoles: readonly RoleKey[] = session.roles

  if (isProxy) {
    if (!canRaiseFor(session.roles)) {
      return { ok: false, message: 'You cannot raise a bill for another person.' }
    }
    if (!UUID.test(onBehalfOfRaw)) {
      return { ok: false, message: 'Select a valid member for this claim.' }
    }
    if (note.length < 5) {
      return {
        ok: false,
        message: 'Say why you are raising this bill on their behalf.',
      }
    }

    const [{ data: target }, { data: targetRoleRows }] = await Promise.all([
      admin
        .from('profiles')
        .select('id, status')
        .eq('id', onBehalfOfRaw)
        .maybeSingle(),
      admin
        .from('user_roles')
        .select('role_key, expires_at')
        .eq('user_id', onBehalfOfRaw),
    ])

    if (!target || target.status !== 'active') {
      return { ok: false, message: 'The selected claimant must be an active member.' }
    }

    claimantRoles = (targetRoleRows ?? [])
      .filter((row) => isLiveGrant(row.expires_at))
      .map((row) => row.role_key)
  } else {
    if (!canSubmitClaims(session.roles)) {
      return {
        ok: false,
        message: canRaiseFor(session.roles)
          ? 'Select the member this bill is raised for; your role submits proxy claims only.'
          : 'Your role cannot submit reimbursement claims.',
      }
    }
  }

  const claimantId = isProxy ? onBehalfOfRaw : session.id

  const header = headerSchema.safeParse({
    title: formData.get('title'),
    purpose: formData.get('purpose') ?? undefined,
    incurredOn: formData.get('incurredOn'),
    kind: formData.get('kind') ?? 'bill',
    scheme: formData.get('scheme') ?? undefined,
  })

  if (!header.success) {
    return { ok: false, message: header.error.issues[0]?.message ?? 'Check the form.' }
  }

  if (await claimSubmissionClosed(supabase, claimantId, header.data.kind)) {
    return { ok: false, message: CLAIM_WINDOW_CLOSED_MESSAGE }
  }

  if (
    header.data.kind === 'contingency' &&
    !claimantRoles.some((role) => CONTINGENCY_CLAIMANT_ROLES.includes(role))
  ) {
    return {
      ok: false,
      message:
        'Contingency claims are available to PhD scholars, project staff and faculty.',
    }
  }

  let rawItems: unknown
  try {
    rawItems = JSON.parse(String(formData.get('items') ?? '[]'))
  } catch {
    return { ok: false, message: 'The line items could not be read.' }
  }

  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, message: 'Add at least one bill.' }
  }

  if (rawItems.length > MAX_ITEMS) {
    return { ok: false, message: `A claim can hold at most ${MAX_ITEMS} bills.` }
  }

  const items: Array<z.infer<typeof itemSchema>> = []

  for (const [index, candidate] of rawItems.entries()) {
    const parsed = itemSchema.safeParse(candidate)
    if (!parsed.success) {
      return {
        ok: false,
        message: `Bill ${index + 1}: ${parsed.error.issues[0]?.message ?? 'invalid entry'}`,
      }
    }

    const file = formData.get(`receipt_${index}`)
    if (!(file instanceof File) || file.size === 0) {
      return { ok: false, message: `Bill ${index + 1} needs a receipt.` }
    }
    if (file.size > MAX_FILE_BYTES) {
      return { ok: false, message: `Bill ${index + 1}: the receipt is over 10 MB.` }
    }

    items.push(parsed.data)
  }

  // A relationship claim must have a decider before it is written. A
  // `project_staff` member with no active project, or a scholar with no primary
  // guide, used to produce a claim the office was mailed about and nobody could
  // move (audit M7). Fail closed with a sentence instead.
  const route = claimRouteFor(header.data.kind, claimantRoles)
  if (route === 'guide' || route === 'guide_chair') {
    const deciders = await claimDeciderRecipients(route, 1, claimantId)
    if (deciders.length === 0) {
      return {
        ok: false,
        message:
          route === 'guide'
            ? 'No project PI is recorded for this member, so the claim could not be decided. Ask the office to update the project record first.'
            : 'No primary guide is recorded for this member, so the claim could not be decided. Ask the office to record the guide first.',
      }
    }
  }

  const { data: claim, error: claimError } = await supabase
    .from('claims')
    .insert({
      claimant_id: claimantId,
      raised_by: session.id,
      on_behalf_of: claimantId,
      raised_by_note: isProxy ? note : null,
      title: header.data.title,
      purpose: header.data.purpose ?? null,
      incurred_on: header.data.incurredOn,
      kind: header.data.kind,
      scheme:
        header.data.kind === 'contingency' ? (header.data.scheme ?? null) : null,
      // Routing (migration 0022) is derived from the claimant's primary role, not
      // the raiser's, so a proxy claim follows the person it belongs to.
      route,
      stage: 1,
      status: 'submitted',
      submitted_at: new Date().toISOString(),
    })
    .select('id, ref, org_id')
    .single()

  if (claimError || !claim) {
    return { ok: false, message: claimError?.message ?? 'Could not create the claim.' }
  }

  const uploaded: string[] = []
  const storageClient = isProxy ? admin : supabase

  try {
    for (const [index, item] of items.entries()) {
      const file = formData.get(`receipt_${index}`) as File
      const buffer = Buffer.from(await file.arrayBuffer())
      const mime = sniffMime(buffer)

      if (!mime) {
        throw new Error(`Bill ${index + 1}: the receipt must be a JPEG, PNG or PDF.`)
      }

      const extension = MIME_EXTENSION[mime]
      const path = `${claimantId}/${claim.id}/${randomUUID()}.${extension}`

      const { error: uploadError } = await storageClient.storage
        .from('receipts')
        .upload(path, buffer, { contentType: mime, upsert: false })

      if (uploadError) {
        throw new Error(`Bill ${index + 1}: upload failed.`)
      }

      uploaded.push(path)

      const { error: itemError } = await supabase.from('claim_items').insert({
        claim_id: claim.id,
        description: item.description,
        category: item.category,
        amount: item.amount,
        receipt_path: path,
        receipt_mime: mime,
        receipt_size: buffer.byteLength,
        receipt_sha256: sha256Hex(buffer),
      })

      if (itemError) throw new Error(`Bill ${index + 1}: could not be saved.`)
    }
  } catch (error) {
    // Leave nothing half-written: remove the claim (items cascade) and the files.
    // `claims_delete_own_draft` only deletes draft rows, so rollback uses admin.
    await admin.from('claims').delete().eq('id', claim.id)
    if (uploaded.length > 0) {
      await storageClient.storage.from('receipts').remove(uploaded)
    }
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'The claim could not be saved.',
    }
  }

  revalidatePath('/claims')
  revalidatePath('/approvals')

  // The claimant hears that it landed, and stage 1's approver hears it is theirs.
  try {
    const claimant = await profileRecipient(claimantId)
    const refLabel = claim.ref ?? claim.id
    const mail = await actionEmailOrg({ orgId: claim.org_id ?? session.orgId })
    const subjectTag = actionSubjectTag(mail.org, refLabel)
    const approvers = await claimDeciderRecipients(
      claimRouteFor(header.data.kind, claimantRoles),
      1,
      claimantId,
    )

    await sendPortalEmail({
      to: claimant ? [{ email: claimant.email, name: claimant.name }] : [],
      subject: `${subjectTag} Reimbursement claim submitted`,
      eyebrow: 'Claim submitted',
      reference: refLabel,
      paragraphs: [
        `Your claim "${header.data.title}" was submitted for review.`,
        ...(isProxy ? [`This claim was raised on your behalf by ${mail.officeLabel}.`] : []),
      ],
      action: { label: 'View claim', path: '/claims' },
      orgId: mail.orgId,
      template: 'claim-submitted',
      entityType: 'claim',
      entityId: claim.id,
    })

    await sendPortalEmail({
      to: approvers
        .filter((recipient) => recipient.id !== session.id)
        .map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
      subject: `${subjectTag} Claim awaiting your decision`,
      eyebrow: 'Claim approval',
      reference: refLabel,
      paragraphs: [
        `${claimant?.name ?? `A ${mail.memberLabel}`} submitted the claim "${header.data.title}".`,
        'It is waiting for a decision in the approvals queue.',
      ],
      action: { label: 'Open approvals', path: '/approvals' },
      orgId: mail.orgId,
      template: 'claim-approval',
      entityType: 'claim',
      entityId: claim.id,
    })
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true, id: claim.id, ref: claim.ref ?? claim.id }
}

const decideSchema = z.object({
  claimId: z.string().regex(UUID, 'Choose a valid claim.'),
  decision: z.enum(['approve', 'reject', 'return']),
  comments: z.string().trim().max(2000).default(''),
})

/**
 * Record the signed-in approver's decision at the claim's current stage
 * (migration 0022).
 *
 * The stage and the approver are never taken from the request: the claim is read
 * back, the caller must be the office, the claimant's accepted guide or the
 * chair for that stage, and the update is guarded on the same stage it read so a
 * stale page cannot decide twice.
 */
export async function decideClaim(
  claimId: string,
  decision: ClaimDecision,
  comments: string,
): Promise<ClaimDecisionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }
  if (session.mfaRequired && session.aal !== 'aal2') {
    return {
      ok: false,
      message: 'Complete two-factor authentication (AAL2) before deciding claims.',
    }
  }

  const parsed = decideSchema.safeParse({ claimId, decision, comments })
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the decision.' }
  }

  const input = parsed.data

  if (input.decision !== 'approve' && input.comments.length < 5) {
    return {
      ok: false,
      message: 'Give a short reason so the claimant knows what to correct.',
    }
  }

  const supabase = await createClient()

  const { data: claim } = await supabase
    .from('claims')
    .select(
      'id, ref, title, claimant_id, raised_by, org_id, status, stage, route, kind, returned_at, resubmitted_at',
    )
    .eq('id', input.claimId)
    .maybeSingle()

  if (!claim) {
    return { ok: false, message: 'That claim could not be found.' }
  }
  if (claim.claimant_id === session.id) {
    return { ok: false, message: 'You cannot decide your own claim.' }
  }

  if (
    proxyRaiserCannotDecide(session.id, {
      route: claim.route,
      stage: claim.stage,
      claimantId: claim.claimant_id,
      raisedBy: claim.raised_by,
    })
  ) {
    return {
      ok: false,
      message:
        'You raised this claim on the claimant’s behalf, so its guide stage must be decided by the guide or project PI.',
    }
  }

  if (await claimFrozen(supabase, claim.claimant_id)) {
    return { ok: false, message: CLAIM_FROZEN_MESSAGE }
  }

  if (claim.status !== 'submitted' && claim.status !== 'under_review') {
    return { ok: false, message: 'This claim is no longer awaiting a decision.' }
  }
  if (
    claim.returned_at &&
    (!claim.resubmitted_at ||
      Date.parse(claim.resubmitted_at) < Date.parse(claim.returned_at))
  ) {
    return {
      ok: false,
      message: 'The claim was returned for correction and has not been resubmitted yet.',
    }
  }

  const stage = claim.stage
  const allowed = await canDecideClaim(supabase, session, {
    route: claim.route,
    stage,
    claimantId: claim.claimant_id,
    raisedBy: claim.raised_by,
    orgId: claim.org_id,
  })

  if (!allowed) {
    return {
      ok: false,
      message: `This claim is with ${awaitingLabel(claim.route, stage)}, not with you.`,
    }
  }

  const decidedAt = new Date().toISOString()
  const note = input.comments.length > 0 ? input.comments : null

  const { data: approval, error: approvalError } = await supabase
    .from('claim_approvals')
    .insert({
      claim_id: claim.id,
      stage,
      approver_id: session.id,
      decision: input.decision,
      comments: note,
      decided_at: decidedAt,
    })
    .select('id')
    .single()

  if (approvalError || !approval) {
    return {
      ok: false,
      message:
        approvalError?.code === '23505'
          ? 'A decision has already been recorded at this stage. Reload the claim.'
          : (approvalError?.message ?? 'The decision could not be recorded.'),
    }
  }

  let advance: TablesUpdate<'claims'>

  if (input.decision === 'approve') {
    advance = isFinalStage(claim.route, stage)
      ? {
          status: 'approved',
          decided_by: session.id,
          decided_at: decidedAt,
          decision_note: note,
        }
      : { status: 'under_review', stage: stage + 1 }
  } else if (input.decision === 'return') {
    // The claimant must correct and explicitly resubmit. Resetting to stage 1
    // puts the claim back at the start of the chain; `returned_at` blocks any
    // reviewer until `resubmitClaimAction` records the resubmission.
    advance = {
      status: 'submitted',
      stage: 1,
      returned_at: decidedAt,
      resubmitted_at: null,
      decision_note: note,
    }
  } else {
    advance = {
      status: 'rejected',
      decided_by: session.id,
      decided_at: decidedAt,
      decision_note: note,
    }
  }

  const { data: updated, error: updateError } = await supabase
    .from('claims')
    .update(advance)
    .eq('id', claim.id)
    .eq('stage', stage)
    .in('status', ['submitted', 'under_review'])
    .select('id, status')
    .maybeSingle()

  if (updateError || !updated) {
    // The trail row must not survive a claim that did not move.
    try {
      const admin = createAdminClient()
      await admin.from('claim_approvals').delete().eq('id', approval.id)
    } catch {
      // The message below is still accurate: the claim did not move.
    }

    return {
      ok: false,
      message:
        updateError?.message ?? 'The claim could not be moved. Reload and try again.',
    }
  }

  revalidatePath('/claims')
  revalidatePath(`/claims/${claim.id}`)
  revalidatePath('/approvals')

  // The claimant hears every outcome; an approval that is not final moves it on.
  try {
    const claimant = await profileRecipient(claim.claimant_id)
    const refLabel = claim.ref ?? claim.id
    const mail = await actionEmailOrg({ orgId: claim.org_id ?? session.orgId })
    const subjectTag = actionSubjectTag(mail.org, refLabel)
    const verb =
      input.decision === 'approve'
        ? updated.status === 'approved'
          ? 'approved'
          : 'recommended to the next approver'
        : input.decision === 'return'
          ? 'returned for correction'
          : 'rejected'

    await sendPortalEmail({
      to: claimant ? [{ email: claimant.email, name: claimant.name }] : [],
      subject: `${subjectTag} Claim ${verb}`,
      eyebrow: 'Claim decision',
      reference: refLabel,
      paragraphs: [
        `Your claim "${claim.title}" has been ${verb}.`,
        ...(input.comments ? [`Approver comments: ${input.comments}`] : []),
      ],
      action: { label: 'View claim', path: `/claims/${claim.id}` },
      orgId: mail.orgId,
      template: 'claim-decision',
      entityType: 'claim',
      entityId: claim.id,
    })

    if (input.decision === 'approve' && updated.status !== 'approved') {
      const nextApprovers = await claimDeciderRecipients(
        claim.route,
        stage + 1,
        claim.claimant_id,
      )
      await sendPortalEmail({
        to: nextApprovers
          .filter((recipient) => recipient.id !== session.id)
          .map((recipient) => ({
            email: recipient.email,
            name: recipient.name,
          })),
        subject: `${subjectTag} Claim awaiting your decision`,
        eyebrow: 'Claim approval',
        reference: refLabel,
        paragraphs: [
          `${claimant?.name ?? `A ${mail.memberLabel}`}'s claim "${claim.title}" was recommended by the previous approver.`,
          'It is waiting for the next decision in the approvals queue.',
        ],
        action: { label: 'Open approvals', path: '/approvals' },
        orgId: mail.orgId,
        template: 'claim-approval',
        entityType: 'claim',
        entityId: claim.id,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true, status: updated.status }
}

/**
 * Correction and resubmission of a returned claim (0055).
 *
 * The claimant — or the office that raised a proxy claim — may replace the line
 * items and receipts in place, then resubmit. The replacement is ordered so a
 * failure never leaves a half-written claim:
 *
 *   1. validate the payload against the current rows;
 *   2. upload every new receipt to a fresh path;
 *   3. insert the replacement rows (the originals are still intact);
 *   4. only then delete the originals, and remove only the receipt objects that
 *      are no longer referenced.
 *
 * A failure in step 3 deletes what was inserted and removes the uploaded files,
 * leaving the claim exactly as the reviewer returned it. `claims.attempt` is
 * bumped only after the items are settled, and the marker is part of the
 * resubmission notification's event key so the decider is told about round 2,
 * 3, … instead of the bell swallowing it as a duplicate (audit H2).
 */
export type ClaimResubmitResult =
  | { ok: true; attempt: number }
  | { ok: false; message: string }

interface CorrectionEntry {
  id: string | null
  description: string
  category: string
  amount: number
  file: File | null
}

interface ExistingItem {
  id: string
  receipt_path: string | null
  receipt_mime: string | null
  receipt_size: number | null
  receipt_sha256: string | null
}

const correctionEntrySchema = z.object({
  id: z.string().regex(UUID).nullish(),
  description: z.string().trim().min(2).max(300),
  category: z
    .enum(['travel', 'accommodation', 'registration', 'food', 'local_transport', 'materials', 'other'])
    .default('other'),
  amount: z.coerce.number().positive().max(500_000),
})

function readCorrectionEntries(
  formData: FormData,
): { ok: true; entries: CorrectionEntry[] } | { ok: false; message: string } {
  let rawItems: unknown
  try {
    rawItems = JSON.parse(String(formData.get('items') ?? '[]'))
  } catch {
    return { ok: false, message: 'The line items could not be read.' }
  }

  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, message: 'Keep at least one bill on the claim.' }
  }
  if (rawItems.length > MAX_ITEMS) {
    return { ok: false, message: `A claim can hold at most ${MAX_ITEMS} bills.` }
  }

  const entries: CorrectionEntry[] = []
  const seen = new Set<string>()

  for (const [index, candidate] of rawItems.entries()) {
    const parsed = correctionEntrySchema.safeParse(candidate)
    if (!parsed.success) {
      return {
        ok: false,
        message: `Bill ${index + 1}: ${parsed.error.issues[0]?.message ?? 'invalid entry'}`,
      }
    }

    const id = parsed.data.id ?? null
    if (id) {
      if (seen.has(id)) {
        return { ok: false, message: `Bill ${index + 1} is listed twice.` }
      }
      seen.add(id)
    }

    const rawFile = formData.get(`receipt_${index}`)
    const file = rawFile instanceof File && rawFile.size > 0 ? rawFile : null
    if (file && file.size > MAX_FILE_BYTES) {
      return { ok: false, message: `Bill ${index + 1}: the receipt is over 10 MB.` }
    }

    entries.push({ ...parsed.data, id, file })
  }

  return { ok: true, entries }
}

export async function resubmitClaimAction(
  claimId: string,
  formData?: FormData,
): Promise<ClaimResubmitResult> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }
  if (!UUID.test(claimId)) {
    return { ok: false, message: 'That claim could not be found.' }
  }

  const supabase = await createClient()
  const { data: claim } = await supabase
    .from('claims')
    .select(
      'id, org_id, claimant_id, raised_by, status, stage, route, kind, returned_at, resubmitted_at, attempt, ref, title',
    )
    .eq('id', claimId)
    .maybeSingle()

  if (!claim) {
    return { ok: false, message: 'That claim could not be found.' }
  }

  const lifecycleClaim = {
    status: claim.status,
    route: claim.route,
    stage: claim.stage,
    claimantId: claim.claimant_id,
    raisedBy: claim.raised_by,
    returnedAt: claim.returned_at,
    resubmittedAt: claim.resubmitted_at,
    attempt: claim.attempt,
  }

  if (!canCorrectReturnedClaim(session, lifecycleClaim)) {
    return {
      ok: false,
      message: 'Only the claimant or the office that raised this claim can correct it.',
    }
  }
  if (!isAwaitingCorrection(lifecycleClaim)) {
    return { ok: false, message: 'Only a returned claim can be corrected and resubmitted.' }
  }
  if (await claimFrozen(supabase, claim.claimant_id)) {
    return { ok: false, message: CLAIM_FROZEN_MESSAGE }
  }

  const actorIsClaimant = claim.claimant_id === session.id
  const storage = actorIsClaimant ? supabase : createAdminClient()
  const admin = createAdminClient()

  const { data: currentRows } = await supabase
    .from('claim_items')
    .select('id, receipt_path, receipt_mime, receipt_size, receipt_sha256')
    .eq('claim_id', claim.id)

  const current = new Map<string, ExistingItem>(
    (currentRows ?? []).map((row) => [row.id, row as ExistingItem]),
  )

  const uploaded: string[] = []
  const insertedIds: string[] = []
  let replacedPaths: string[] = []

  if (formData) {
    const read = readCorrectionEntries(formData)
    if (!read.ok) return read

    for (const entry of read.entries) {
      if (entry.id && !current.has(entry.id)) {
        return { ok: false, message: 'A bill on this claim no longer exists. Reload it.' }
      }
      if (!entry.id && !entry.file) {
        return { ok: false, message: 'Every new bill needs a receipt.' }
      }
    }

    const prepared: Array<{
      entry: CorrectionEntry
      path: string
      mime: string
      size: number
      sha: string
    }> = []

    try {
      for (const entry of read.entries) {
        const existing = entry.id ? current.get(entry.id) : null

        if (!entry.file) {
          if (!existing?.receipt_path || !existing.receipt_mime) {
            throw new Error('A bill on this claim has no receipt. Attach one before resubmitting.')
          }
          prepared.push({
            entry,
            path: existing.receipt_path,
            mime: existing.receipt_mime,
            size: existing.receipt_size ?? 0,
            sha: existing.receipt_sha256 ?? '',
          })
          continue
        }

        const buffer = Buffer.from(await entry.file.arrayBuffer())
        const mime = sniffMime(buffer)
        if (!mime) {
          throw new Error('A receipt must be a JPEG, PNG or PDF.')
        }

        const path = `${claim.claimant_id}/${claim.id}/${randomUUID()}.${MIME_EXTENSION[mime]}`
        const { error: uploadError } = await storage.storage
          .from('receipts')
          .upload(path, buffer, { contentType: mime, upsert: false })
        if (uploadError) throw new Error('A receipt could not be uploaded. Try again.')
        uploaded.push(path)

        prepared.push({ entry, path, mime, size: buffer.byteLength, sha: sha256Hex(buffer) })
      }

      // Step 3: insert replacements while the originals still exist.
      for (const row of prepared) {
        const { data: created, error: itemError } = await supabase
          .from('claim_items')
          .insert({
            claim_id: claim.id,
            description: row.entry.description,
            category: row.entry.category,
            amount: row.entry.amount,
            receipt_path: row.path,
            receipt_mime: row.mime,
            receipt_size: row.size,
            receipt_sha256: row.sha,
          })
          .select('id')
          .single()

        if (itemError || !created) {
          throw new Error('A corrected bill could not be saved.')
        }
        insertedIds.push(created.id)
      }

      // Step 4: drop the originals only once every replacement is in place.
      const oldIds = [...current.keys()]
      if (oldIds.length > 0) {
        const { error: deleteError } = await supabase
          .from('claim_items')
          .delete()
          .eq('claim_id', claim.id)
          .in('id', oldIds)

        if (deleteError) {
          throw new Error('The original bills could not be replaced. Try again.')
        }
      }

      // A retained receipt is still referenced by its replacement row; only the
      // objects nobody points at any more are removed.
      const reused = new Set(
        prepared
          .filter((row) => row.entry.id !== null && row.entry.file === null)
          .map((row) => row.path),
      )
      replacedPaths = (currentRows ?? [])
        .map((row) => row.receipt_path)
        .filter(
          (path): path is string =>
            typeof path === 'string' && path.length > 0 && !reused.has(path),
        )
    } catch (error) {
      // Leave the claim as the reviewer returned it.
      if (insertedIds.length > 0) {
        await admin.from('claim_items').delete().in('id', insertedIds)
      }
      if (uploaded.length > 0) {
        await storage.storage.from('receipts').remove(uploaded)
      }
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'The corrections could not be saved.',
      }
    }
  }

  const now = new Date().toISOString()
  const nextAttempt = (claim.attempt ?? 1) + 1

  const { data: updated, error } = await supabase
    .from('claims')
    .update({ resubmitted_at: now, attempt: nextAttempt, updated_at: now })
    .eq('id', claim.id)
    .eq('status', 'submitted')
    .eq('attempt', claim.attempt ?? 1)
    .select('id')

  if (error || !updated || updated.length === 0) {
    // The replacement rows are already committed if `formData` was supplied;
    // their receipts must stay, or the claim would point at deleted objects.
    return {
      ok: false,
      message: 'The corrections were saved but the resubmission did not record. Press resubmit again.',
    }
  }

  if (replacedPaths.length > 0) {
    try {
      await storage.storage.from('receipts').remove(replacedPaths)
    } catch {
      // An orphan object is harmless; the claim no longer references it.
    }
  }

  try {
    await admin.from('audit_log').insert({
      actor_id: session.id,
      actor_role: session.primaryRole,
      action: 'claim.resubmit',
      entity_type: 'claim',
      entity_id: claim.id,
      before: { resubmitted_at: claim.resubmitted_at, attempt: claim.attempt },
      after: { resubmitted_at: now, attempt: nextAttempt },
    })
  } catch {
    // The resubmission itself succeeded; audit failure is logged elsewhere.
  }

  // The correct decider hears that a corrected claim is waiting. The event key
  // carries the attempt so the same claim's second correction is not folded
  // into the first by the five-minute coalescer (audit H2).
  try {
    const recipients = await claimDeciderRecipients(claim.route, 1, claim.claimant_id)
    const claimant = await profileRecipient(claim.claimant_id)
    const refLabel = claim.ref ?? claim.id
    const mail = await actionEmailOrg({ orgId: claim.org_id ?? session.orgId })

    await sendPortalEmail({
      to: recipients
        .filter(
          (recipient) =>
            recipient.id !== session.id && recipient.id !== claim.claimant_id,
        )
        .map((recipient) => ({ email: recipient.email, name: recipient.name })),
      subject: `${actionSubjectTag(mail.org, refLabel)} Corrected claim, attempt ${nextAttempt}, awaiting your decision`,
      eyebrow: 'Claim resubmitted',
      reference: refLabel,
      paragraphs: [
        `${claimant?.name ?? `A ${mail.memberLabel}`} corrected and resubmitted the claim "${claim.title}".`,
        `This is attempt ${nextAttempt} after the claim was returned for correction.`,
        'It is waiting for a fresh decision.',
      ],
      action: { label: 'Open the claim', path: `/claims/${claim.id}` },
      orgId: mail.orgId,
      template: 'claim-resubmitted',
      // The registry key is the submission workflow event; the template name
      // keeps the resubmission distinct in the mail ledger.
      eventKey: 'claim.submitted',
      entityType: 'claim',
      entityId: claim.id,
      // The attempt is part of the event identity, so correction 2 is a new
      // bell/email rather than a duplicate of correction 1.
      eventInstance: `attempt-${nextAttempt}`,
    })
  } catch {
    // Notifications are best-effort.
  }

  revalidatePath(`/claims/${claim.id}`)
  revalidatePath('/claims')
  revalidatePath('/approvals')
  return { ok: true, attempt: nextAttempt }
}

// =============================================================================
//  OFFICE / CHAIR: YEARLY CLAIM CYCLE
// =============================================================================
// The window lives in `claim_cycles`; 0044 already grants the policies and 0046
// makes `app.claim_window_open` honour `frozen_at` and deny writes once the
// window/grace has closed. These actions are the audited way to set and freeze
// it. No UI is built here.

const CYCLE_DATE = /^\d{4}-\d{2}-\d{2}$/

const claimCycleSchema = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100),
    opensOn: z.string().trim().regex(CYCLE_DATE, 'Use YYYY-MM-DD.'),
    closesOn: z.string().trim().regex(CYCLE_DATE, 'Use YYYY-MM-DD.'),
    graceUntil: z.string().trim().regex(CYCLE_DATE).optional(),
    scopeType: z.enum(['org', 'individual', 'group']).default('org'),
    scopeId: z.string().regex(UUID).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.closesOn < value.opensOn) {
      ctx.addIssue({ code: 'custom', path: ['closesOn'], message: 'The window must close on or after it opens.' })
    }
    if (value.graceUntil && value.graceUntil < value.closesOn) {
      ctx.addIssue({ code: 'custom', path: ['graceUntil'], message: 'Grace cannot end before the window closes.' })
    }
    if (value.scopeType === 'org' && value.scopeId) {
      ctx.addIssue({ code: 'custom', path: ['scopeId'], message: 'An org-wide cycle carries no scope id.' })
    }
    if (value.scopeType !== 'org' && !value.scopeId) {
      ctx.addIssue({ code: 'custom', path: ['scopeId'], message: 'Choose the person or group this cycle applies to.' })
    }
  })

export type ClaimCycleResult = { ok: true; id: string } | { ok: false; message: string }

async function auditClaimCycle(
  session: Awaited<ReturnType<typeof getSession>>,
  action: string,
  entityId: string,
  before: Record<string, string | number | boolean | null> | null,
  after: Record<string, string | number | boolean | null>,
) {
  if (!session) return
  try {
    const admin = createAdminClient()
    await admin.from('audit_log').insert({
      actor_id: session.id,
      actor_role: session.primaryRole,
      action,
      entity_type: 'claim_cycle',
      entity_id: entityId,
      before,
      after,
    })
  } catch (error) {
    console.error(`${action} audit write failed:`, error)
  }
}

export async function setClaimCycleAction(input: unknown): Promise<ClaimCycleResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can set a claim cycle.' }
  }
  if (!canManageOrg(session)) {
    return { ok: false, message: 'Only the CQST office or the Chairperson may set the claim cycle.' }
  }

  const parsed = claimCycleSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the cycle.' }
  }

  const supabase = await createClient()
  const scopeId = parsed.data.scopeType === 'org' ? null : (parsed.data.scopeId ?? null)

  let existingQuery = supabase
    .from('claim_cycles')
    .select('id')
    .eq('year', parsed.data.year)
    .eq('scope_type', parsed.data.scopeType)

  existingQuery = scopeId
    ? existingQuery.eq('scope_id', scopeId)
    : existingQuery.is('scope_id', null)

  const { data: existing } = await existingQuery.maybeSingle()

  const payload = {
    year: parsed.data.year,
    opens_on: parsed.data.opensOn,
    closes_on: parsed.data.closesOn,
    grace_until: parsed.data.graceUntil ?? null,
    scope_type: parsed.data.scopeType,
    scope_id: scopeId,
  }

  const { data, error } = existing
    ? await supabase
        .from('claim_cycles')
        .update(payload)
        .eq('id', existing.id)
        .select('id')
        .single()
    : await supabase
        .from('claim_cycles')
        .insert({ ...payload, created_by: session.id })
        .select('id')
        .single()

  if (error || !data) {
    return {
      ok: false,
      message: isAuthorityDenial(error)
        ? 'Only the CQST office or the Chairperson may set the claim cycle.'
        : (error?.message ?? 'The claim cycle could not be saved.'),
    }
  }

  await auditClaimCycle(session, existing ? 'claims.cycle.update' : 'claims.cycle.create', data.id, null, {
    year: parsed.data.year,
    scope_type: parsed.data.scopeType,
    opens_on: parsed.data.opensOn,
    closes_on: parsed.data.closesOn,
    grace_until: parsed.data.graceUntil ?? null,
  })

  revalidatePath('/claims')
  revalidatePath('/approvals')
  return { ok: true, id: data.id }
}

export async function freezeClaimCycleAction(
  cycleId: string,
  frozen: boolean,
  reason: string,
): Promise<ClaimCycleResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can change a claim cycle.' }
  }
  if (!canManageOrg(session)) {
    return { ok: false, message: 'Only the CQST office or the Chairperson may freeze a claim cycle.' }
  }
  if (!UUID.test(cycleId)) return { ok: false, message: 'Unknown claim cycle.' }

  const cleanReason = reason.trim()
  if (cleanReason.length < 5) {
    return { ok: false, message: 'Say why the cycle is changing (at least 5 characters).' }
  }

  const supabase = await createClient()
  const { data: cycle } = await supabase
    .from('claim_cycles')
    .select('id, year, frozen_at')
    .eq('id', cycleId)
    .maybeSingle()

  if (!cycle) return { ok: false, message: 'That claim cycle no longer exists.' }

  const now = new Date().toISOString()
  const { data: updated, error } = await supabase
    .from('claim_cycles')
    .update({ frozen_at: frozen ? now : null })
    .eq('id', cycle.id)
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return {
      ok: false,
      message: isAuthorityDenial(error)
        ? 'Only the CQST office or the Chairperson may freeze a claim cycle.'
        : (error?.message ?? 'The claim cycle could not be changed.'),
    }
  }

  await auditClaimCycle(session, frozen ? 'claims.cycle.freeze' : 'claims.cycle.reopen', cycle.id, {
    frozen_at: cycle.frozen_at,
  }, {
    frozen_at: frozen ? now : null,
    reason: cleanReason,
  })

  revalidatePath('/claims')
  revalidatePath('/approvals')
  return { ok: true, id: cycle.id }
}
