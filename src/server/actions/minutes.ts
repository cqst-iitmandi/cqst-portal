'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const submitMinutesSchema = z
  .object({
    meetingId: z.string().regex(UUID).optional(),
    eventId: z.string().regex(UUID).optional(),
    summary: z.string().trim().min(10, 'Write at least 10 characters for the minutes.').max(10000),
    decisions: z.string().trim().max(4000).optional(),
    actionItems: z.string().trim().max(4000).optional(),
  })
  .refine((v) => Boolean(v.meetingId) !== Boolean(v.eventId), {
    message: 'Minutes must belong to either a meeting or an event.',
  })

const decideMinutesSchema = z.object({
  minutesId: z.string().regex(UUID),
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(1000).optional(),
})

export async function submitMinutesAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = submitMinutesSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid minutes.' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('meeting_minutes')
    .insert({
      meeting_id: parsed.data.meetingId ?? null,
      event_id: parsed.data.eventId ?? null,
      submitted_by: session.id,
      summary: parsed.data.summary,
      decisions: parsed.data.decisions ?? null,
      action_items: parsed.data.actionItems ?? null,
      status: 'pending_approval',
    })
    .select('id')
    .single()

  if (error || !data) {
    return {
      ok: false,
      message: error?.message ?? 'Only invited participants or staff can submit minutes.',
    }
  }

  if (parsed.data.meetingId) revalidatePath(`/meetings/${parsed.data.meetingId}`)
  if (parsed.data.eventId) revalidatePath('/calendar')
  return { ok: true, id: data.id }
}

export async function decideMinutesAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = decideMinutesSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid decision.' }
  }

  const admin = createAdminClient()
  const { data: mom } = await admin
    .from('meeting_minutes')
    .select('id, meeting_id, event_id')
    .eq('id', parsed.data.minutesId)
    .maybeSingle()

  if (!mom) {
    return { ok: false, message: 'Minutes entry not found.' }
  }

  let isConductor = hasAnyRole(session.roles, ['chair', 'super_admin'])

  if (!isConductor && mom.meeting_id) {
    const { data: meeting } = await admin
      .from('meetings')
      .select('called_by')
      .eq('id', mom.meeting_id)
      .maybeSingle()
    if (meeting?.called_by === session.id) isConductor = true
  }

  if (!isConductor && mom.event_id) {
    const { data: event } = await admin
      .from('events')
      .select('created_by')
      .eq('id', mom.event_id)
      .maybeSingle()
    if (event?.created_by === session.id) isConductor = true
  }

  if (!isConductor) {
    return {
      ok: false,
      message: 'Only the professor/organizer who conducted this session can approve its minutes.',
    }
  }

  const { error } = await admin
    .from('meeting_minutes')
    .update({
      status: parsed.data.decision,
      approved_by: session.id,
      approved_at: new Date().toISOString(),
      approval_note: parsed.data.note ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', mom.id)

  if (error) return { ok: false, message: error.message }

  if (mom.meeting_id) revalidatePath(`/meetings/${mom.meeting_id}`)
  if (mom.event_id) revalidatePath('/calendar')
  return { ok: true }
}
