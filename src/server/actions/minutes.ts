'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { hasAnyRole } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  profileRecipient,
  sendPortalEmail,
} from '@/server/email/notify'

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

  // The conductor approves the minutes, so they are told a draft exists.
  try {
    const admin = createAdminClient()
    let reference: string | null = null
    let title = 'the session'
    let conductorId: string | null = null
    let path = '/meetings'

    if (parsed.data.meetingId) {
      const { data: meeting } = await admin
        .from('meetings')
        .select('ref, title, called_by')
        .eq('id', parsed.data.meetingId)
        .maybeSingle()
      if (meeting) {
        reference = meeting.ref
        title = meeting.title
        conductorId = meeting.called_by
        path = `/meetings/${parsed.data.meetingId}`
      }
    } else if (parsed.data.eventId) {
      const { data: event } = await admin
        .from('events')
        .select('slug, title, created_by')
        .eq('id', parsed.data.eventId)
        .maybeSingle()
      if (event) {
        reference = event.slug
        title = event.title
        conductorId = event.created_by
        path = `/calendar/${event.slug}`
      }
    }

    if (conductorId && conductorId !== session.id) {
      const conductor = await profileRecipient(conductorId)
      const submitter = await profileRecipient(session.id)
      await sendPortalEmail({
        to: conductor ? [{ email: conductor.email, name: conductor.name }] : [],
        subject: reference
          ? `[CQST/${reference}] Minutes awaiting approval`
          : '[CQST] Minutes awaiting approval',
        eyebrow: 'Minutes',
        reference,
        paragraphs: [
          `${submitter?.name ?? 'A participant'} submitted minutes for "${title}".`,
          'They are waiting for your approval.',
        ],
        action: { label: 'Review minutes', path },
        template: 'minutes-submitted',
        entityType: 'meeting_minutes',
        entityId: data.id,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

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
    .select('id, meeting_id, event_id, submitted_by, summary, status')
    .eq('id', parsed.data.minutesId)
    .maybeSingle()

  if (!mom) {
    return { ok: false, message: 'Minutes entry not found.' }
  }

  if (mom.status !== 'pending_approval') {
    return { ok: false, message: 'These minutes have already been decided.' }
  }

  if (mom.submitted_by === session.id) {
    return {
      ok: false,
      message: 'Minutes must be approved by someone other than the person who submitted them.',
    }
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

  const { data: decided, error } = await admin
    .from('meeting_minutes')
    .update({
      status: parsed.data.decision,
      approved_by: session.id,
      approved_at: new Date().toISOString(),
      approval_note: parsed.data.note ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', mom.id)
    .eq('status', 'pending_approval')
    .select('id')

  if (error) return { ok: false, message: error.message }
  if (!decided || decided.length === 0) {
    return { ok: false, message: 'These minutes were decided by someone else. Reload.' }
  }

  if (mom.meeting_id) revalidatePath(`/meetings/${mom.meeting_id}`)
  if (mom.event_id) revalidatePath('/calendar')

  // The submitter hears the conductor's decision.
  if (mom.submitted_by !== session.id) {
    try {
      let reference: string | null = null
      let path = '/meetings'

      if (mom.meeting_id) {
        const { data: meeting } = await admin
          .from('meetings')
          .select('ref')
          .eq('id', mom.meeting_id)
          .maybeSingle()
        reference = meeting?.ref ?? null
        path = `/meetings/${mom.meeting_id}`
      } else if (mom.event_id) {
        const { data: event } = await admin
          .from('events')
          .select('slug')
          .eq('id', mom.event_id)
          .maybeSingle()
        reference = event?.slug ?? null
        path = event?.slug ? `/calendar/${event.slug}` : '/calendar'
      }

      const submitter = await profileRecipient(mom.submitted_by)
      await sendPortalEmail({
        to: submitter ? [{ email: submitter.email, name: submitter.name }] : [],
        subject: reference
          ? `[CQST/${reference}] Minutes ${parsed.data.decision}`
          : `[CQST] Minutes ${parsed.data.decision}`,
        eyebrow: 'Minutes decision',
        reference,
        paragraphs: [
          `Your minutes were ${parsed.data.decision} by the session conductor.`,
          ...(parsed.data.note ? [`Note: ${parsed.data.note}`] : []),
        ],
        action: { label: 'View minutes', path },
        template: 'minutes-decision',
        entityType: 'meeting_minutes',
        entityId: mom.id,
      })
    } catch {
      // Notifications are best-effort.
    }
  }

  return { ok: true }
}
