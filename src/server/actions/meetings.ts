'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { evaluateSlot } from '@/components/bookings/policy'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { getSession } from '@/server/auth/session'
import {
  profileRecipient,
  profileRecipients,
  sendPortalEmail,
} from '@/server/email/notify'
import type { BookingWindow } from '@/server/services/booking-policy'

/**
 * Meetings: called by academic staff, answered by invitees.
 *
 * RLS already restricts `meetings_insert` to prof/chair/office/super_admin and
 * `meeting_invitees_respond` to the invitee's own row. The checks below repeat
 * that so a blocked action fails with a sentence instead of a silent zero-row
 * update.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CALLERS = ['prof', 'chair', 'office', 'super_admin'] as const
/** Mirrors `meetings_update`: manages any meeting, not just their own. */
const MANAGERS = ['office', 'chair', 'super_admin'] as const
const MAX_DURATION_MS = 12 * 60 * 60 * 1000
const START_GRACE_MS = 5 * 60 * 1000
const EXISTING_WINDOW_MS = 3 * 60 * 60 * 1000
const MAX_INVITEES = 200

export type MeetingActionResult =
  { ok: true; id: string } | { ok: false; message: string }

export type ActionResult = { ok: true } | { ok: false; message: string }

export type MeetingResponseChoice = 'accepted' | 'declined' | 'tentative'

const instant = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a valid date and time.')

const createSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Give the meeting a title of at least 3 characters.')
    .max(200, 'Keep the title under 200 characters.'),
  agenda: z
    .string()
    .trim()
    .max(4000, 'Keep the agenda under 4000 characters.')
    .optional(),
  startsAt: instant,
  endsAt: instant,
  roomId: z.string().regex(UUID, 'Choose a room from the list.').optional(),
  joinUrl: z.string().trim().max(500).optional(),
})

function isCaller(roles: readonly string[]): boolean {
  return hasAnyRole(roles, CALLERS)
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export async function createMeeting(formData: FormData): Promise<MeetingActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can call a meeting.' }
  }
  if (!isCaller(session.roles)) {
    return {
      ok: false,
      message: 'Only faculty and staff can call a meeting.',
    }
  }

  const roomRaw = String(formData.get('roomId') ?? '').trim()
  const joinRaw = String(formData.get('joinUrl') ?? '').trim()

  const parsed = createSchema.safeParse({
    title: String(formData.get('title') ?? ''),
    agenda: String(formData.get('agenda') ?? '').trim() || undefined,
    startsAt: String(formData.get('startsAt') ?? ''),
    endsAt: String(formData.get('endsAt') ?? ''),
    roomId: roomRaw || undefined,
    joinUrl: joinRaw || undefined,
  })

  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? 'Check the form.',
    }
  }

  const start = Date.parse(parsed.data.startsAt)
  const end = Date.parse(parsed.data.endsAt)

  if (end <= start) {
    return { ok: false, message: 'The end time must be after the start time.' }
  }
  if (start < Date.now() - START_GRACE_MS) {
    return { ok: false, message: 'Choose a start time in the future.' }
  }
  if (end - start > MAX_DURATION_MS) {
    return {
      ok: false,
      message: 'A single meeting may run for at most 12 hours.',
    }
  }

  if (parsed.data.joinUrl && !isHttpUrl(parsed.data.joinUrl)) {
    return {
      ok: false,
      message: 'The join link must start with http:// or https://.',
    }
  }

  const rawInvitees = formData
    .getAll('invitee')
    .map((value) => String(value).trim())
    .filter((value) => value.length > 0)

  const inviteeIds = [...new Set(rawInvitees)]

  if (inviteeIds.length > MAX_INVITEES) {
    return {
      ok: false,
      message: `Invite at most ${MAX_INVITEES} people.`,
    }
  }

  if (inviteeIds.some((id) => !UUID.test(id))) {
    return { ok: false, message: 'One of the invitees could not be recognised.' }
  }

  // The caller organises; the caller is not also an invitee.
  const guestIds = inviteeIds.filter((id) => id !== session.id)

  const supabase = await createClient()

  if (guestIds.length > 0) {
    const { data: people, error } = await supabase
      .from('directory')
      .select('id')
      .in('id', guestIds)

    if (error) {
      console.error('createMeeting invitee lookup failed', error.message)
      return { ok: false, message: 'The invitee list could not be checked.' }
    }

    if ((people ?? []).length !== guestIds.length) {
      return {
        ok: false,
        message: 'One or more invitees are no longer active members.',
      }
    }
  }

  let roomBookingId: string | null = null
  let roomName: string | null = null

  if (parsed.data.roomId) {
    const { data: room } = await supabase
      .from('rooms')
      .select('id, name, buffer_minutes, active')
      .eq('id', parsed.data.roomId)
      .maybeSingle()

    if (!room || !room.active) {
      return { ok: false, message: 'That room is not available.' }
    }

    roomName = room.name

    const horizonStart = new Date(start - EXISTING_WINDOW_MS).toISOString()
    const horizonEnd = new Date(end + EXISTING_WINDOW_MS).toISOString()

    const [{ data: bookings }, { data: blocks }] = await Promise.all([
      supabase
        .from('hall_bookings')
        .select('id, room_id, starts_at, ends_at, status, title, ref')
        .eq('room_id', room.id)
        .in('status', ['requested', 'confirmed', 'completed'])
        .lt('starts_at', horizonEnd)
        .gt('ends_at', horizonStart),
      supabase
        .from('room_blocks')
        .select('id, room_id, starts_at, ends_at, reason')
        .eq('room_id', room.id)
        .lt('starts_at', horizonEnd)
        .gt('ends_at', horizonStart),
    ])

    const existing: BookingWindow[] = [
      ...(bookings ?? []).map((row) => ({
        id: row.id,
        roomId: row.room_id,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        status: row.status,
        purpose: row.title,
        reference: row.ref ?? undefined,
      })),
      ...(blocks ?? []).map((block) => ({
        id: `block-${block.id}`,
        roomId: block.room_id,
        startsAt: block.starts_at,
        endsAt: block.ends_at,
        status: 'confirmed' as const,
        purpose: `Room blocked — ${block.reason}`,
      })),
    ]

    const verdict = evaluateSlot(
      { roomId: room.id, startsAt: parsed.data.startsAt, endsAt: parsed.data.endsAt },
      existing,
      room.buffer_minutes,
    )

    if (!verdict.ok) {
      return {
        ok: false,
        message: `${verdict.message ?? 'That room is taken.'} Pick another time or hold the meeting online.`,
      }
    }

    const decidedAt = new Date().toISOString()

    // Every caller of a meeting is academic staff or the office, so the room
    // hold follows the hall policy: staff bookings are confirmed on creation.
    let { data: booking, error: bookingError } = await supabase
      .from('hall_bookings')
      .insert({
        room_id: room.id,
        requested_by: session.id,
        title: parsed.data.title,
        purpose: 'Meeting',
        starts_at: new Date(start).toISOString(),
        ends_at: new Date(end).toISOString(),
        status: 'confirmed',
        decided_by: session.id,
        decided_at: decidedAt,
      })
      .select('id')
      .single()

    // Pre-migration fallback: if the insert policy still insists on
    // `status = 'requested'`, keep the meeting bookable as a request.
    if (bookingError?.code === '42501') {
      const retry = await supabase
        .from('hall_bookings')
        .insert({
          room_id: room.id,
          requested_by: session.id,
          title: parsed.data.title,
          purpose: 'Meeting',
          starts_at: new Date(start).toISOString(),
          ends_at: new Date(end).toISOString(),
          status: 'requested',
        })
        .select('id')
        .single()
      booking = retry.data
      bookingError = retry.error
    }

    if (bookingError || !booking) {
      if (bookingError?.code === '23P01') {
        return {
          ok: false,
          message: 'That room was booked or blocked for the selected window. Pick another time.',
        }
      }
      if (bookingError?.code === '42501') {
        return {
          ok: false,
          message:
            'The room could not be held for this meeting. Pick another time or hold it online.',
        }
      }
      console.error('createMeeting room booking failed', bookingError?.message)
      return { ok: false, message: 'The room booking for this meeting could not be saved.' }
    }

    roomBookingId = booking.id
  }

  const { data: meeting, error } = await supabase
    .from('meetings')
    .insert({
      title: parsed.data.title,
      agenda: parsed.data.agenda ?? null,
      room_id: parsed.data.roomId ?? null,
      join_url: parsed.data.joinUrl ?? null,
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(end).toISOString(),
      status: 'scheduled',
      called_by: session.id,
      room_booking_id: roomBookingId,
    })
    .select('id, ref')
    .single()

  if (error || !meeting) {
    if (roomBookingId) {
      await supabase
        .from('hall_bookings')
        .update({ status: 'cancelled' })
        .eq('id', roomBookingId)
    }
    if (error?.code === '42501') {
      return { ok: false, message: 'You are not permitted to call a meeting.' }
    }
    console.error('createMeeting failed', error?.message)
    return { ok: false, message: 'The meeting could not be saved. Try again.' }
  }

  if (guestIds.length > 0) {
    const { error: inviteError } = await supabase
      .from('meeting_invitees')
      .insert(guestIds.map((userId) => ({ meeting_id: meeting.id, user_id: userId })))

    if (inviteError) {
      // Do not leave a meeting with a half-written guest list. RLS has no delete
      // policy on meetings, but the caller may cancel their own row.
      console.error('createMeeting invitees failed', inviteError.message)
      await supabase.from('meetings').update({ status: 'cancelled' }).eq('id', meeting.id)
      if (roomBookingId) {
        await supabase
          .from('hall_bookings')
          .update({ status: 'cancelled' })
          .eq('id', roomBookingId)
      }
      return {
        ok: false,
        message: 'The invitees could not be saved. The meeting was withdrawn.',
      }
    }
  }

  if (roomBookingId) revalidatePath('/bookings')
  revalidatePath('/meetings')
  revalidatePath('/calendar')

  // Invitees hear about the meeting once it and its guest list exist.
  try {
    const invitees = await profileRecipients(guestIds)
    const caller = await profileRecipient(session.id)
    const meetingRef = meeting.ref ?? null
    const when = new Date(start).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    })
    const where = roomName
      ? `Room: ${roomName}`
      : parsed.data.joinUrl
        ? 'The meeting is online; the join link is on the meeting page.'
        : null

    await sendPortalEmail({
      to: invitees.map((recipient) => ({
        email: recipient.email,
        name: recipient.name,
      })),
      subject: meetingRef
        ? `[CQST/${meetingRef}] Meeting invitation`
        : '[CQST] Meeting invitation',
      eyebrow: 'Meeting invitation',
      reference: meetingRef,
      paragraphs: [
        `${caller?.name ?? 'A CQST member'} called "${parsed.data.title}" for ${when} IST.`,
        ...(where ? [where] : []),
        ...(parsed.data.agenda ? [`Agenda: ${parsed.data.agenda}`] : []),
        'Open the meeting page to accept, decline or mark tentative.',
      ],
      action: { label: 'Open meeting', path: `/meetings/${meeting.id}` },
      template: 'meeting-invitation',
      entityType: 'meeting',
      entityId: meeting.id,
    })
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true, id: meeting.id }
}

export async function respondToMeeting(
  meetingId: string,
  response: MeetingResponseChoice,
): Promise<ActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can RSVP to meetings.' }
  }
  if (!UUID.test(meetingId)) {
    return { ok: false, message: 'That meeting could not be found.' }
  }
  if (response !== 'accepted' && response !== 'tentative' && response !== 'declined') {
    return { ok: false, message: 'Choose accept, tentative or decline.' }
  }

  const supabase = await createClient()

  const { data: meeting } = await supabase
    .from('meetings')
    .select('id, status')
    .eq('id', meetingId)
    .maybeSingle()

  if (!meeting) {
    return { ok: false, message: 'That meeting could not be found.' }
  }
  if (meeting.status === 'cancelled') {
    return { ok: false, message: 'This meeting has been cancelled.' }
  }
  if (meeting.status === 'completed') {
    return { ok: false, message: 'This meeting has already taken place.' }
  }

  const { data, error } = await supabase
    .from('meeting_invitees')
    .update({ response, responded_at: new Date().toISOString() })
    .eq('meeting_id', meetingId)
    .eq('user_id', session.id)
    .select('id')

  if (error) {
    console.error('respondToMeeting failed', error.message)
    return { ok: false, message: 'Your reply could not be saved. Try again.' }
  }

  if (!data || data.length === 0) {
    return { ok: false, message: 'You are not on the invitee list.' }
  }

  revalidatePath('/meetings')
  revalidatePath(`/meetings/${meetingId}`)
  revalidatePath('/calendar')
  return { ok: true }
}

export async function cancelMeeting(id: string): Promise<ActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }
  if (!UUID.test(id)) {
    return { ok: false, message: 'That meeting could not be found.' }
  }

  const supabase = await createClient()

  const { data: meeting } = await supabase
    .from('meetings')
    .select('id, ref, title, starts_at, ends_at, called_by, status, room_booking_id')
    .eq('id', id)
    .maybeSingle()

  if (!meeting) {
    return { ok: false, message: 'That meeting could not be found.' }
  }
  if (meeting.called_by !== session.id && !hasAnyRole(session.roles, MANAGERS)) {
    return { ok: false, message: 'You cannot cancel this meeting.' }
  }
  if (meeting.status !== 'scheduled') {
    return { ok: false, message: 'Only a scheduled meeting can be cancelled.' }
  }

  const { data, error } = await supabase
    .from('meetings')
    .update({ status: 'cancelled' })
    .eq('id', id)
    .eq('status', 'scheduled')
    .select('id')

  if (error) {
    console.error('cancelMeeting failed', error.message)
    return { ok: false, message: 'The meeting could not be cancelled. Try again.' }
  }

  if (!data || data.length === 0) {
    return { ok: false, message: 'This meeting was already closed.' }
  }

  // The hall hold is a separate row. Leaving it confirmed blocks the room for
  // ever, so cancel it in the same action.
  if (meeting.room_booking_id) {
    const { error: bookingError } = await supabase
      .from('hall_bookings')
      .update({ status: 'cancelled' })
      .eq('id', meeting.room_booking_id)
      .in('status', ['requested', 'confirmed'])
    if (bookingError) {
      console.error('cancelMeeting booking release failed', bookingError.message)
    }
  }

  revalidatePath('/meetings')
  revalidatePath(`/meetings/${id}`)
  revalidatePath('/calendar')

  // Everyone on the guest list (and the caller, if someone else cancelled).
  try {
    const { data: inviteeRows } = await supabase
      .from('meeting_invitees')
      .select('user_id')
      .eq('meeting_id', meeting.id)

    const userIds = [...new Set((inviteeRows ?? []).map((row) => row.user_id))]
    if (meeting.called_by !== session.id) userIds.push(meeting.called_by)

    const recipients = await profileRecipients(userIds)
    const when = new Date(meeting.starts_at).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    })

    await sendPortalEmail({
      to: recipients.map((recipient) => ({
        email: recipient.email,
        name: recipient.name,
      })),
      subject: meeting.ref
        ? `[CQST/${meeting.ref}] Meeting cancelled`
        : '[CQST] Meeting cancelled',
      eyebrow: 'Meeting cancelled',
      reference: meeting.ref,
      paragraphs: [`"${meeting.title}" scheduled for ${when} IST has been cancelled.`],
      action: { label: 'Open meetings', path: '/meetings' },
      template: 'meeting-cancelled',
      entityType: 'meeting',
      entityId: meeting.id,
    })
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true }
}
