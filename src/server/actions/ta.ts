'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createAdminClient, createClient } from '@/lib/supabase/server'
import { canManageOrg } from '@/server/auth/authority'
import { getSession, type SessionUser } from '@/server/auth/session'

/**
 * TA incharge and TA duty sign-off.
 *
 * Migration 0044 already supplies the tables, the policies and the incharge
 * guard trigger:
 *   - office/chair allocate duties (`app.can_manage_ta()`), status `proposed`;
 *   - the live incharge approves or cancels their own proposed duty
 *     (`app.is_ta_incharge()` and `ta_duties_incharge_update`);
 *   - the incharge may change only the sign-off fields.
 *
 * These actions are the app layer for those rules. Postgres remains the
 * authority: every check below is repeated by the database, and every write is
 * audited. No page is built here.
 *
 * Authority is seat-aware (0052): `app.can_manage_ta()` and the action gate both
 * accept a live office/chair seat in the active org, not only the legacy global
 * role, so a future org office/chair who holds just the seat is not blocked.
 *
 * Scope note: the TA incharge signs the *duty record*. They are not an
 * additional stage in a leave or claim chain, and cannot override the guide or
 * the chair. A TA supervisor named on a leave request stays a recorded
 * recommendation, not an approver.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export type TaActionResult = { ok: true; id: string } | { ok: false; message: string }
export type TaDecision = 'approve' | 'cancel'

type DbClient = Awaited<ReturnType<typeof createClient>>

/**
 * The database's own answer, not the session's. 0052 makes this helper accept a
 * live office/chair seat in the active org, so a seat-only officer passes here
 * exactly as RLS will let them write. A stale seat, or a database without 0052,
 * still returns false and the action stops with a clear message instead of an
 * RLS error.
 */
async function canManageTa(supabase: DbClient): Promise<boolean> {
  const { data, error } = await supabase.rpc('can_manage_ta')
  return !error && data === true
}

/**
 * Two gates, one message: the session's office/chair flags first (fast, and it
 * explains the denial), then the database helper (the authority). Returns the
 * denial message, or `null` when the caller may proceed.
 */
async function taManagerDenial(
  session: SessionUser,
  supabase: DbClient,
  denial: string,
): Promise<string | null> {
  if (!canManageOrg(session)) return denial
  if (!(await canManageTa(supabase))) return denial
  return null
}

async function isLiveTaIncharge(supabase: DbClient, userId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_ta_incharge', { p_user: userId })
  return !error && data === true
}

async function auditTa(
  session: SessionUser,
  action: string,
  entityType: 'ta_incharge_assignment' | 'ta_duty',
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
      entity_type: entityType,
      entity_id: entityId,
      before,
      after,
    })
  } catch (error) {
    console.error(`${action} audit write failed:`, error)
  }
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** Today in IST, matching the rest of the portal's date handling. */
function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

const inchargeSchema = z.object({
  holderId: z.string().regex(UUID, 'Choose the professor who will be incharge.'),
  startsOn: z.string().trim().regex(ISO_DATE, 'Use YYYY-MM-DD.').optional(),
  notes: z.string().trim().max(500).default(''),
})

/**
 * Office/chair: hand the TA incharge seat to a holder. Closes the current
 * open-ended assignment the day before the new one starts, so the one-live
 * index and the `is_ta_incharge` date check agree.
 */
export async function assignTaInchargeAction(input: unknown): Promise<TaActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can assign a TA incharge.' }
  }

  const parsed = inchargeSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the assignment.' }
  }

  const supabase = await createClient()
  const denial = await taManagerDenial(
    session,
    supabase,
    'Only the CQST office or the Chairperson may assign a TA incharge.',
  )
  if (denial) return { ok: false, message: denial }

  const startsOn = parsed.data.startsOn ?? todayIso()
  if (parsed.data.holderId === session.id) {
    return { ok: false, message: 'Assign the TA incharge to another professor.' }
  }

  const admin = createAdminClient()
  const { data: holder } = await admin
    .from('profiles')
    .select('id, status')
    .eq('id', parsed.data.holderId)
    .maybeSingle()

  if (!holder || holder.status !== 'active') {
    return { ok: false, message: 'The TA incharge must be an active account.' }
  }

  // Close the live seat the day before the new one starts. Reject a start that
  // cannot be after the current seat began: `ends_on >= starts_on` is a
  // database check, and silently creating a negative tenure is worse.
  const { data: live } = await supabase
    .from('ta_incharge_assignments')
    .select('id, starts_on')
    .is('ends_on', null)
    .maybeSingle()

  if (live) {
    if (live.starts_on >= startsOn) {
      return {
        ok: false,
        message: 'The new TA incharge must start after the current seat began.',
      }
    }

    const { error: closeError } = await supabase
      .from('ta_incharge_assignments')
      .update({ ends_on: addDays(startsOn, -1) })
      .eq('id', live.id)

    if (closeError) {
      return { ok: false, message: closeError.message }
    }
  }

  const { data, error } = await supabase
    .from('ta_incharge_assignments')
    .insert({
      holder_id: parsed.data.holderId,
      starts_on: startsOn,
      created_by: session.id,
      notes: parsed.data.notes.length > 0 ? parsed.data.notes : null,
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'The incharge could not be assigned.' }
  }

  await auditTa(session, 'ta.incharge.assign', 'ta_incharge_assignment', data.id, null, {
    holder_id: parsed.data.holderId,
    starts_on: startsOn,
  })

  revalidatePath('/admin')
  revalidatePath('/ta')
  return { ok: true, id: data.id }
}

const dutySchema = z
  .object({
    scholarId: z.string().regex(UUID, 'Choose the scholar.'),
    guideId: z.string().regex(UUID).optional(),
    dutyType: z.enum(['semester', 'event']).default('semester'),
    title: z.string().trim().min(3, 'Name the duty.').max(200),
    startsOn: z.string().trim().regex(ISO_DATE, 'Use YYYY-MM-DD.'),
    endsOn: z.string().trim().regex(ISO_DATE, 'Use YYYY-MM-DD.'),
    hours: z.coerce.number().min(0).max(200),
    eventId: z.string().regex(UUID).optional(),
    notes: z.string().trim().max(500).default(''),
  })
  .superRefine((value, ctx) => {
    if (value.endsOn < value.startsOn) {
      ctx.addIssue({ code: 'custom', path: ['endsOn'], message: 'The duty must end on or after it starts.' })
    }
    if (value.dutyType === 'event' && !value.eventId) {
      ctx.addIssue({ code: 'custom', path: ['eventId'], message: 'An event duty needs its event.' })
    }
  })

/**
 * Office/chair: allocate a duty. It is created as `proposed` under the live
 * incharge assignment, which is the seat that may sign it off.
 */
export async function allocateTaDutyAction(input: unknown): Promise<TaActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can allocate a TA duty.' }
  }

  const parsed = dutySchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the duty.' }
  }

  const supabase = await createClient()
  const denial = await taManagerDenial(
    session,
    supabase,
    'Only the CQST office or the Chairperson may allocate TA duties.',
  )
  if (denial) return { ok: false, message: denial }

  const admin = createAdminClient()
  const [{ data: scholar }, { data: incharge }] = await Promise.all([
    admin.from('profiles').select('id, status').eq('id', parsed.data.scholarId).maybeSingle(),
    supabase
      .from('ta_incharge_assignments')
      .select('id')
      .lte('starts_on', todayIso())
      .or(`ends_on.is.null,ends_on.gte.${todayIso()}`)
      .order('starts_on', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])

  if (!scholar || scholar.status !== 'active') {
    return { ok: false, message: 'The scholar must be an active account.' }
  }
  if (!incharge) {
    return { ok: false, message: 'Assign a TA incharge before allocating duties.' }
  }

  const { data, error } = await supabase
    .from('ta_duties')
    .insert({
      scholar_id: parsed.data.scholarId,
      guide_id: parsed.data.guideId ?? null,
      incharge_id: incharge.id,
      duty_type: parsed.data.dutyType,
      title: parsed.data.title,
      event_id: parsed.data.dutyType === 'event' ? (parsed.data.eventId ?? null) : null,
      starts_on: parsed.data.startsOn,
      ends_on: parsed.data.endsOn,
      hours: parsed.data.hours,
      status: 'proposed',
      created_by: session.id,
      notes: parsed.data.notes.length > 0 ? parsed.data.notes : null,
    })
    .select('id')
    .single()

  if (error || !data) {
    return { ok: false, message: error?.message ?? 'The duty could not be allocated.' }
  }

  await auditTa(session, 'ta.duty.allocate', 'ta_duty', data.id, null, {
    scholar_id: parsed.data.scholarId,
    incharge_id: incharge.id,
    starts_on: parsed.data.startsOn,
    ends_on: parsed.data.endsOn,
    hours: parsed.data.hours,
  })

  revalidatePath('/admin')
  revalidatePath('/ta')
  return { ok: true, id: data.id }
}

const decisionSchema = z.object({
  dutyId: z.string().regex(UUID, 'Unknown TA duty.'),
  decision: z.enum(['approve', 'cancel']),
  note: z.string().trim().max(500).default(''),
})

/**
 * The live TA incharge signs off (or cancels) a duty proposed to them.
 */
export async function decideTaDutyAction(input: unknown): Promise<TaActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can sign off a TA duty.' }
  }

  const parsed = decisionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the decision.' }
  }

  const supabase = await createClient()
  if (!(await isLiveTaIncharge(supabase, session.id))) {
    return { ok: false, message: 'Only the live TA incharge may sign off a TA duty.' }
  }

  const { data: duty } = await supabase
    .from('ta_duties')
    .select('id, scholar_id, status, incharge_id, approved_by')
    .eq('id', parsed.data.dutyId)
    .maybeSingle()

  if (!duty) return { ok: false, message: 'That TA duty could not be found.' }
  if (duty.status !== 'proposed') {
    return { ok: false, message: 'Only a proposed duty can be signed off.' }
  }

  const nextStatus = parsed.data.decision === 'approve' ? 'approved' : 'cancelled'

  const { data: updated, error } = await supabase
    .from('ta_duties')
    .update({
      status: nextStatus,
      approved_by: session.id,
      approved_at: new Date().toISOString(),
    })
    .eq('id', duty.id)
    .eq('status', 'proposed')
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return {
      ok: false,
      message:
        error?.message ??
        'That duty is not waiting on you, or it changed while you were looking.',
    }
  }

  await auditTa(
    session,
    parsed.data.decision === 'approve' ? 'ta.duty.approve' : 'ta.duty.cancel',
    'ta_duty',
    duty.id,
    { status: duty.status },
    {
      status: nextStatus,
      note: parsed.data.note.length > 0 ? parsed.data.note : null,
    },
  )

  revalidatePath('/ta')
  revalidatePath('/admin')
  return { ok: true, id: duty.id }
}

/** Office/chair: close an approved duty once it has been served. */
export async function completeTaDutyAction(dutyId: string): Promise<TaActionResult> {
  const session = await getSession()
  if (!session) return { ok: false, message: 'Your session expired. Sign in again.' }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only an active account can complete a TA duty.' }
  }
  if (!UUID.test(dutyId)) return { ok: false, message: 'Unknown TA duty.' }

  const supabase = await createClient()
  const denial = await taManagerDenial(
    session,
    supabase,
    'Only the CQST office or the Chairperson may complete a TA duty.',
  )
  if (denial) return { ok: false, message: denial }

  const { data: duty } = await supabase
    .from('ta_duties')
    .select('id, status, scholar_id')
    .eq('id', dutyId)
    .maybeSingle()

  if (!duty) return { ok: false, message: 'That TA duty could not be found.' }
  if (duty.status !== 'approved') {
    return { ok: false, message: 'Only an approved duty can be completed.' }
  }

  const { data: updated, error } = await supabase
    .from('ta_duties')
    .update({ status: 'completed' })
    .eq('id', duty.id)
    .eq('status', 'approved')
    .select('id')
    .maybeSingle()

  if (error || !updated) {
    return { ok: false, message: error?.message ?? 'The duty could not be completed.' }
  }

  await auditTa(session, 'ta.duty.complete', 'ta_duty', duty.id, { status: duty.status }, {
    status: 'completed',
  })

  revalidatePath('/ta')
  revalidatePath('/admin')
  return { ok: true, id: duty.id }
}
