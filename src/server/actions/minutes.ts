'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { hasAnyRole, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  chairRecipients,
  officeRecipients,
  profileRecipient,
  sendPortalEmail,
} from '@/server/email/notify'

/**
 * Minutes of meeting.
 *
 * Two rules decide who may do what, and both are repeated here so a blocked
 * action explains itself:
 *
 *   - Minutes describe a session that has happened. A cancelled meeting, a
 *     draft event or next month's meeting has nothing to minute yet (0059).
 *   - The person who conducted the session approves the minutes, but never
 *     their own submission. When the conductor wrote the minutes, the chair and
 *     the office are asked to approve them instead.
 *
 * `meeting_minutes` carries a version (0059): one row per session and version,
 * so a revision is a new version rather than a competing duplicate.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Roles that may approve minutes they did not submit. */
const APPROVERS: readonly RoleKey[] = ['chair', 'office', 'super_admin']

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

interface MinutesTarget {
  kind: 'meeting' | 'event'
  id: string
  reference: string | null
  title: string
  conductorId: string
  path: string
}

/** Loads the meeting or event the minutes belong to, with conductor details. */
async function loadTarget(input: {
  meetingId?: string
  eventId?: string
}): Promise<MinutesTarget | { error: string }> {
  const admin = createAdminClient()

  if (input.meetingId) {
    const { data: meeting } = await admin
      .from('meetings')
      .select('id, ref, title, called_by, status, ends_at')
      .eq('id', input.meetingId)
      .maybeSingle()

    if (!meeting) return { error: 'That meeting could not be found.' }
    if (meeting.status !== 'scheduled') {
      return {
        error:
          'Minutes can only be filed for a meeting that took place. A cancelled meeting has none.',
      }
    }
    if (Date.parse(meeting.ends_at) > Date.now()) {
      return {
        error: 'Minutes can be filed once the meeting has finished.',
      }
    }

    return {
      kind: 'meeting',
      id: meeting.id,
      reference: meeting.ref,
      title: meeting.title,
      conductorId: meeting.called_by,
      path: `/meetings/${meeting.id}`,
    }
  }

  const { data: event } = await admin
    .from('events')
    .select('id, slug, title, created_by, status, ends_at, starts_at')
    .eq('id', input.eventId ?? '')
    .maybeSingle()

  if (!event) return { error: 'That event could not be found.' }
  if (event.status !== 'published') {
    return {
      error: 'Minutes can only be filed for a published event that has taken place.',
    }
  }

  const endsAt = event.ends_at ?? event.starts_at
  if (Date.parse(endsAt) > Date.now()) {
    return { error: 'Minutes can be filed once the event has finished.' }
  }

  return {
    kind: 'event',
    id: event.id,
    reference: event.slug,
    title: event.title,
    conductorId: event.created_by,
    path: `/calendar/${event.slug}`,
  }
}

/** The next free version for a session; the unique index is the real guard. */
async function nextVersion(input: {
  meetingId?: string
  eventId?: string
}): Promise<number> {
  const admin = createAdminClient()
  const query = admin
    .from('meeting_minutes')
    .select('version')
    .order('version', { ascending: false })
    .limit(1)

  const { data } = input.meetingId
    ? await query.eq('meeting_id', input.meetingId)
    : await query.eq('event_id', input.eventId ?? '')

  const latest = data?.[0]?.version
  return typeof latest === 'number' ? latest + 1 : 1
}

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

  const target = await loadTarget({
    meetingId: parsed.data.meetingId,
    eventId: parsed.data.eventId,
  })

  if ('error' in target) {
    return { ok: false, message: target.error }
  }

  const version = await nextVersion({
    meetingId: parsed.data.meetingId,
    eventId: parsed.data.eventId,
  })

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
      version,
    })
    .select('id')
    .single()

  if (error || !data) {
    if (error?.code === '23505') {
      return {
        ok: false,
        message: 'Someone filed minutes for this session at the same time. Reload and try again.',
      }
    }
    if (error?.code === '42501') {
      return {
        ok: false,
        message:
          'Only participants of that session, or staff, can file its minutes — and only after it has taken place.',
      }
    }
    console.error('submitMinutesAction failed', error?.message)
    return {
      ok: false,
      message: 'The minutes could not be saved. Try again.',
    }
  }

  if (parsed.data.meetingId) revalidatePath(`/meetings/${parsed.data.meetingId}`)
  if (parsed.data.eventId) revalidatePath('/calendar')

  // The conductor approves, so they are told a draft exists. When the
  // conductor is the submitter they cannot also approve, so the chair and the
  // office are asked instead — otherwise the row would sit unapproved for ever.
  try {
    const submitter = await profileRecipient(session.id)
    const conductors =
      target.conductorId !== session.id
        ? await profileRecipient(target.conductorId).then((person) => (person ? [person] : []))
        : [
            ...(await chairRecipients()),
            ...(await officeRecipients()),
          ].filter((person) => person.id !== session.id)

    const recipients = [
      ...new Map(conductors.map((person) => [person.id, person])).values(),
    ].filter((person) => person.id !== session.id)

    if (recipients.length === 0) {
      // Fail loudly in the log: a misconfigured seat set must be visible to
      // operations, not a silently unapprovable row.
      console.error(
        `submitMinutesAction: no approver resolved for ${target.kind} ${target.id}`,
      )
    }

    if (recipients.length > 0) {
      await sendPortalEmail({
        to: recipients.map((person) => ({ email: person.email, name: person.name })),
        subject: target.reference
          ? `[CQST/${target.reference}] Minutes awaiting approval`
          : '[CQST] Minutes awaiting approval',
        eyebrow: 'Minutes',
        reference: target.reference,
        paragraphs: [
          `${submitter?.name ?? 'A participant'} submitted minutes for "${target.title}".`,
          target.conductorId === session.id
            ? 'The session conductor wrote these minutes, so the chair or the office approves them.'
            : 'They are waiting for your approval.',
        ],
        action: { label: 'Review minutes', path: target.path },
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

  const note = parsed.data.note?.trim() ?? ''
  if (parsed.data.decision === 'rejected' && note.length < 5) {
    return {
      ok: false,
      message: 'Add a short note explaining why the minutes are rejected.',
    }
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

  let canDecide = hasAnyRole(session.roles, APPROVERS)

  if (!canDecide && mom.meeting_id) {
    const { data: meeting } = await admin
      .from('meetings')
      .select('called_by')
      .eq('id', mom.meeting_id)
      .maybeSingle()
    if (meeting?.called_by === session.id) canDecide = true
  }

  if (!canDecide && mom.event_id) {
    const { data: event } = await admin
      .from('events')
      .select('created_by')
      .eq('id', mom.event_id)
      .maybeSingle()
    if (event?.created_by === session.id) canDecide = true
  }

  if (!canDecide) {
    return {
      ok: false,
      message:
        'Only the professor or organiser who conducted the session, the chair or the office can decide its minutes.',
    }
  }

  const { data: decided, error } = await admin
    .from('meeting_minutes')
    .update({
      status: parsed.data.decision,
      approved_by: session.id,
      approved_at: new Date().toISOString(),
      approval_note: note.length > 0 ? note : null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', mom.id)
    .eq('status', 'pending_approval')
    .select('id')

  if (error) {
    console.error('decideMinutesAction failed', error.message)
    return { ok: false, message: 'The decision could not be saved. Try again.' }
  }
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
          ...(note.length > 0 ? [`Note: ${note}`] : []),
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
