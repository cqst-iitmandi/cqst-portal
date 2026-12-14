'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import {
  minutesRevisionMode,
  type MinutesRevisionStatus,
} from '@/components/meetings/minutes-policy'
import { hasAnyRole, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { getSession } from '@/server/auth/session'
import {
  chairRecipients,
  officeRecipients,
  profileRecipient,
  sendPortalEmail,
} from '@/server/email/notify'

import { actionEmailOrg, actionSubjectTag } from './email-org'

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

const reviseMinutesSchema = z.object({
  minutesId: z.string().regex(UUID),
  summary: z
    .string()
    .trim()
    .min(10, 'Write at least 10 characters for the minutes.')
    .max(10000),
  decisions: z.string().trim().max(4000).optional(),
  actionItems: z.string().trim().max(4000).optional(),
})

interface MinutesTarget {
  kind: 'meeting' | 'event'
  id: string
  reference: string | null
  title: string
  conductorId: string
  path: string
  /** Org of the meeting or event the minutes belong to. */
  orgId: string | null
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
      .select('id, ref, title, called_by, status, ends_at, org_id')
      .eq('id', input.meetingId)
      .maybeSingle()

    if (!meeting) return { error: 'That meeting could not be found.' }
    if (meeting.status === 'cancelled') {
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
      orgId: meeting.org_id,
    }
  }

  const { data: event } = await admin
    .from('events')
    .select('id, slug, title, created_by, status, ends_at, starts_at, org_id')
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
    orgId: event.org_id,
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

/**
 * Tell whoever can approve that a draft (or a corrected version) exists.
 *
 * The conductor approves; when the conductor is the submitter they cannot also
 * approve, so the chair and the office are asked instead. A zero-recipient
 * audience is logged loudly: a misconfigured seat set must be visible to
 * operations, not a silently unapprovable row.
 */
async function notifyMinutesApprovers(options: {
  target: MinutesTarget
  submitterId: string
  minutesId: string
  revision: boolean
}): Promise<void> {
  const { target, submitterId, minutesId, revision } = options
  const submitter = await profileRecipient(submitterId)
  const conductors =
    target.conductorId !== submitterId
      ? await profileRecipient(target.conductorId).then((person) =>
          person ? [person] : [],
        )
      : [...(await chairRecipients()), ...(await officeRecipients())]

  const recipients = [
    ...new Map(conductors.map((person) => [person.id, person])).values(),
  ].filter((person) => person.id !== submitterId)

  if (recipients.length === 0) {
    console.error(
      `minutes: no approver resolved for ${target.kind} ${target.id}`,
    )
    return
  }

  const action = revision ? 'revised the minutes for' : 'submitted minutes for'
  const mail = await actionEmailOrg({ orgId: target.orgId })

  await sendPortalEmail({
    to: recipients.map((person) => ({ email: person.email, name: person.name })),
    subject: `${actionSubjectTag(mail.org, target.reference)} Minutes awaiting approval`,
    eyebrow: 'Minutes',
    reference: target.reference,
    paragraphs: [
      `${submitter?.name ?? 'A participant'} ${action} "${target.title}".`,
      target.conductorId === submitterId
        ? `The session conductor ${revision ? 'revised' : 'wrote'} these minutes, so the chair or the office approves them.`
        : 'They are waiting for your approval.',
    ],
    action: { label: 'Review minutes', path: target.path },
    orgId: mail.orgId,
    template: 'minutes-submitted',
    entityType: 'meeting_minutes',
    entityId: minutesId,
  })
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
    await notifyMinutesApprovers({
      target,
      submitterId: session.id,
      minutesId: data.id,
      revision: false,
    })
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true, id: data.id }
}

/**
 * Correct minutes without deleting history.
 *
 * A pending draft is fixed in place (the 0025 policy allows the submitter to do
 * this, and two pending rows would compete for one approval). Anything already
 * decided, or corrected by someone other than its author, becomes a new version
 * linked to the row it replaces. The panel offers the same choice through
 * `minutesRevisionMode`, so the button always describes what will happen.
 */
export async function reviseMinutesAction(input: unknown): Promise<
  | { ok: true; id: string; version: number; mode: 'in-place' | 'new-version' }
  | { ok: false; message: string }
> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = reviseMinutesSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid minutes.' }
  }

  const admin = createAdminClient()
  const { data: current } = await admin
    .from('meeting_minutes')
    .select('id, meeting_id, event_id, submitted_by, status, version')
    .eq('id', parsed.data.minutesId)
    .maybeSingle()

  if (!current) {
    return { ok: false, message: 'Minutes entry not found.' }
  }

  const target = await loadTarget({
    meetingId: current.meeting_id ?? undefined,
    eventId: current.event_id ?? undefined,
  })

  if ('error' in target) {
    return { ok: false, message: target.error }
  }

  const canManage =
    hasAnyRole(session.roles, APPROVERS) || target.conductorId === session.id

  const mode = minutesRevisionMode(
    {
      status: current.status as MinutesRevisionStatus,
      submittedBy: current.submitted_by,
      canManage,
    },
    session.id,
  )

  if (mode === 'forbidden') {
    return {
      ok: false,
      message:
        'Only the person who submitted these minutes, the convener of the session, or the chair and office can correct them.',
    }
  }

  const supabase = await createClient()

  if (mode === 'in-place') {
    const { data, error } = await supabase
      .from('meeting_minutes')
      .update({
        summary: parsed.data.summary,
        decisions: parsed.data.decisions ?? null,
        action_items: parsed.data.actionItems ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', current.id)
      .eq('submitted_by', session.id)
      .eq('status', 'pending_approval')
      .select('id, version')

    if (error) {
      if (error.code === '42501') {
        return {
          ok: false,
          message:
            'These minutes are no longer awaiting approval, so a correction must be a new version.',
        }
      }
      console.error('reviseMinutesAction (in place) failed', error.message)
      return { ok: false, message: 'The correction could not be saved. Try again.' }
    }

    const saved = data?.[0]
    if (!saved) {
      return {
        ok: false,
        message: 'These minutes were decided by someone else. Reload and correct again.',
      }
    }

    if (current.meeting_id) revalidatePath(`/meetings/${current.meeting_id}`)
    if (current.event_id) revalidatePath('/calendar')

    return {
      ok: true,
      id: saved.id,
      version: saved.version,
      mode: 'in-place',
    }
  }

  const version = await nextVersion({
    meetingId: current.meeting_id ?? undefined,
    eventId: current.event_id ?? undefined,
  })

  const { data, error } = await supabase
    .from('meeting_minutes')
    .insert({
      meeting_id: current.meeting_id,
      event_id: current.event_id,
      submitted_by: session.id,
      summary: parsed.data.summary,
      decisions: parsed.data.decisions ?? null,
      action_items: parsed.data.actionItems ?? null,
      status: 'pending_approval',
      version,
      revises_id: current.id,
    })
    .select('id, version')
    .single()

  if (error || !data) {
    if (error?.code === '23505') {
      return {
        ok: false,
        message: 'Someone corrected these minutes at the same time. Reload and try again.',
      }
    }
    if (error?.code === '42501') {
      return {
        ok: false,
        message:
          'Only participants of that session, the convener, or the chair and office can correct its minutes.',
      }
    }
    console.error('reviseMinutesAction failed', error?.message)
    return { ok: false, message: 'The correction could not be saved. Try again.' }
  }

  if (current.meeting_id) revalidatePath(`/meetings/${current.meeting_id}`)
  if (current.event_id) revalidatePath('/calendar')

  try {
    await notifyMinutesApprovers({
      target,
      submitterId: session.id,
      minutesId: data.id,
      revision: true,
    })
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true, id: data.id, version: data.version, mode: 'new-version' }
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
      let orgId: string | null = null

      if (mom.meeting_id) {
        const { data: meeting } = await admin
          .from('meetings')
          .select('ref, org_id')
          .eq('id', mom.meeting_id)
          .maybeSingle()
        reference = meeting?.ref ?? null
        orgId = meeting?.org_id ?? null
        path = `/meetings/${mom.meeting_id}`
      } else if (mom.event_id) {
        const { data: event } = await admin
          .from('events')
          .select('slug, org_id')
          .eq('id', mom.event_id)
          .maybeSingle()
        reference = event?.slug ?? null
        orgId = event?.org_id ?? null
        path = event?.slug ? `/calendar/${event.slug}` : '/calendar'
      }

      const submitter = await profileRecipient(mom.submitted_by)
      const mail = await actionEmailOrg({ orgId })
      await sendPortalEmail({
        to: submitter ? [{ email: submitter.email, name: submitter.name }] : [],
        subject: `${actionSubjectTag(mail.org, reference)} Minutes ${parsed.data.decision}`,
        eyebrow: 'Minutes decision',
        reference,
        paragraphs: [
          `Your minutes were ${parsed.data.decision} by the session conductor.`,
          ...(note.length > 0 ? [`Note: ${note}`] : []),
        ],
        action: { label: 'View minutes', path },
        orgId: mail.orgId,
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
