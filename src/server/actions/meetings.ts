'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { evaluateSlot } from '@/components/bookings/policy'
import { bookingDay, bookingTimeRange } from '@/components/bookings/format'
import {
  hasMaterialMeetingChange,
  meetingChangeKinds,
  type MeetingSnapshot,
} from '@/components/meetings/changes'
import { env } from '@/lib/env'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { canManageOrg, canManageOrgId } from '@/lib/authority'
import { getSession } from '@/server/auth/session'
import {
  profileRecipient,
  profileRecipients,
  sendPortalEmail,
} from '@/server/email/notify'
import type { BookingWindow } from '@/server/services/booking-policy'

import { actionEmailOrg, actionSubjectTag } from './email-org'

/**
 * Meetings: called by academic staff, answered by invitees.
 *
 * The meeting, its optional hall hold and its invitee list are written by one
 * security-definer function (`app.create_meeting`, 0059), so a crash can never
 * leave a hold with no meeting. The hold follows the same authority as a
 * booking: the office, chair and super admin hold the room directly, while a
 * professor's hold is `requested` until the office confirms it.
 *
 * RLS still restricts `meetings_insert` to prof/chair/office/super_admin and
 * `meeting_invitees_respond` to the invitee's own row. The checks below repeat
 * that so a blocked action fails with a sentence instead of a silent zero-row
 * update.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CALLERS = ['prof', 'chair', 'office', 'super_admin'] as const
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

const updateSchema = createSchema.extend({
  meetingId: z.string().regex(UUID, 'That meeting could not be found.'),
})

type ServerSupabase = Awaited<ReturnType<typeof createClient>>

interface RoomCheckOk {
  ok: true
  room: { id: string; name: string; buffer_minutes: number }
}

/**
 * The same live conflict read the booking action uses, through the directory
 * view, so the pre-flight answer and the insert/update error agree. The
 * exclusion constraint still holds the final word.
 *
 * `ignoreBookingId` is the meeting's own hold: rescheduling meeting M from
 * 10:00 to 10:30 in the same room must not be reported as a clash with M.
 */
async function checkRoomSlot(options: {
  supabase: ServerSupabase
  roomId: string
  startsAt: string
  endsAt: string
  ignoreBookingId?: string | null
}): Promise<RoomCheckOk | { ok: false; message: string }> {
  const start = Date.parse(options.startsAt)
  const end = Date.parse(options.endsAt)

  const { data: room } = await options.supabase
    .from('rooms')
    .select('id, name, buffer_minutes, active')
    .eq('id', options.roomId)
    .maybeSingle()

  if (!room || !room.active) {
    return { ok: false, message: 'That room is not available.' }
  }

  const horizonStart = new Date(start - EXISTING_WINDOW_MS).toISOString()
  const horizonEnd = new Date(end + EXISTING_WINDOW_MS).toISOString()

  const [{ data: bookings }, { data: blocks }] = await Promise.all([
    options.supabase
      .from('hall_booking_directory')
      .select('id, room_id, starts_at, ends_at, status, title, ref')
      .eq('room_id', room.id)
      .in('status', ['requested', 'confirmed'])
      .lt('starts_at', horizonEnd)
      .gt('ends_at', horizonStart),
    options.supabase
      .from('room_blocks')
      .select('id, room_id, starts_at, ends_at, reason')
      .eq('room_id', room.id)
      .lt('starts_at', horizonEnd)
      .gt('ends_at', horizonStart),
  ])

  const existing: BookingWindow[] = [
    ...(bookings ?? [])
      .filter((row) => row.id !== options.ignoreBookingId)
      .map((row) => ({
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
    { roomId: room.id, startsAt: options.startsAt, endsAt: options.endsAt },
    existing,
    room.buffer_minutes,
  )

  if (!verdict.ok) {
    return { ok: false, message: verdict.message ?? 'That room is taken.' }
  }

  return { ok: true, room }
}

function isCaller(session: {
  roles: readonly string[]
  isSuperAdmin: boolean
  isOrgOffice: boolean
  isOrgChair: boolean
}): boolean {
  return hasAnyRole(session.roles, CALLERS) || canManageOrg(session)
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

interface CreateMeetingPayload {
  id: string
  ref: string | null
  room_hold_status: 'requested' | 'confirmed' | null
}

/** Narrow the RPC's `jsonb` reply without trusting its shape. */
function readMeetingPayload(value: unknown): CreateMeetingPayload | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = record['id']
  if (typeof id !== 'string') return null

  const ref = record['ref']
  const hold = record['room_hold_status']
  return {
    id,
    ref: typeof ref === 'string' ? ref : null,
    room_hold_status:
      hold === 'requested' || hold === 'confirmed' ? hold : null,
  }
}

interface UpdateMeetingPayload extends CreateMeetingPayload {
  added: string[]
  removed: string[]
}

function readUuidList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string')
}

/** `app.update_meeting` also returns the invitee diff the mails are built from. */
function readUpdatePayload(value: unknown): UpdateMeetingPayload | null {
  const base = readMeetingPayload(value)
  if (!base) return null

  const record = value as Record<string, unknown>
  return {
    ...base,
    added: readUuidList(record['added']),
    removed: readUuidList(record['removed']),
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
  if (!isCaller(session)) {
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

  let roomName: string | null = null

  if (parsed.data.roomId) {
    const roomCheck = await checkRoomSlot({
      supabase,
      roomId: parsed.data.roomId,
      startsAt: parsed.data.startsAt,
      endsAt: parsed.data.endsAt,
    })

    if (!roomCheck.ok) {
      return {
        ok: false,
        message: `${roomCheck.message} Pick another time or hold the meeting online.`,
      }
    }

    roomName = roomCheck.room.name
  }

  // One transaction: hold, meeting and invitees.
  const { data, error } = await supabase.rpc('create_meeting', {
    p_title: parsed.data.title,
    p_agenda: parsed.data.agenda ?? null,
    p_starts_at: new Date(start).toISOString(),
    p_ends_at: new Date(end).toISOString(),
    p_room_id: parsed.data.roomId ?? null,
    p_join_url: parsed.data.joinUrl ?? null,
    p_invitees: guestIds,
  })

  if (error) {
    if (error.code === '23P01') {
      return {
        ok: false,
        message:
          'That room was booked or blocked for the selected window. Pick another time.',
      }
    }
    if (error.code === '42501' || error.code === '28000') {
      return {
        ok: false,
        message:
          'The room could not be held for this meeting. Pick another time or hold it online.',
      }
    }
    if (error.code === '22023') {
      return { ok: false, message: error.message }
    }
    console.error('createMeeting failed', error.message)
    return { ok: false, message: 'The meeting could not be saved. Try again.' }
  }

  const meeting = readMeetingPayload(data)
  if (!meeting) {
    console.error('createMeeting returned an unexpected payload')
    return { ok: false, message: 'The meeting could not be saved. Try again.' }
  }

  revalidatePath('/bookings')
  revalidatePath('/meetings')
  revalidatePath('/calendar')

  // Invitees hear about the meeting once it and its guest list exist. The room
  // is only described as booked when the hold really is confirmed; otherwise
  // the mail says the room is still a request, which is the truth for a
  // professor's meeting.
  try {
    const invitees = await profileRecipients(guestIds)
    const caller = await profileRecipient(session.id)
    const when = new Date(start).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    })
    const holdConfirmed = meeting.room_hold_status === 'confirmed'
    const where = roomName
      ? holdConfirmed
        ? `Room: ${roomName} (held for this meeting)`
        : `Room requested: ${roomName}. The office confirms the room separately.`
      : parsed.data.joinUrl
        ? 'The meeting is online; the join link is on the meeting page.'
        : null
    // The meeting was created in the caller's active org (`app.create_meeting`
    // lets the column default resolve), so that org is the record's org.
    const mail = await actionEmailOrg({ orgId: session.orgId })

    const { data: inviteeTokens } = await supabase
      .from('meeting_invitees')
      .select('user_id, qr_token')
      .eq('meeting_id', meeting.id)
    const tokenByUser = new Map(
      (inviteeTokens ?? []).map((row) => [row.user_id, row.qr_token] as const),
    )

    for (const recipient of invitees) {
      const token = tokenByUser.get(recipient.id)
      const checkinPath = token
        ? `/api/checkin?type=meeting&token=${encodeURIComponent(token)}`
        : null
      const checkinUrl = checkinPath ? `${env.appUrl}${checkinPath}` : null
      const qrUrl = token
        ? `${env.appUrl}/api/checkin?type=meeting&token=${encodeURIComponent(token)}&image=png`
        : null
      const extraHtml = qrUrl
        ? `<p style="margin:16px 0 6px;font-weight:600">Your attendance QR</p><p style="margin:0 0 8px"><img src="${qrUrl}" alt="Meeting attendance QR code" width="220" height="220" /></p><p style="margin:0 0 12px;font-size:12px;color:#3E5670">Show this QR to the organiser or the assigned scanner during the meeting. Or open: <a href="${checkinUrl}">${checkinUrl}</a></p>`
        : ''

      await sendPortalEmail({
        to: [{ email: recipient.email, name: recipient.name }],
        subject: `${actionSubjectTag(mail.org, meeting.ref)} Meeting invitation`,
        eyebrow: 'Meeting invitation',
        reference: meeting.ref,
        paragraphs: [
          `${caller?.name ?? `A ${mail.memberLabel}`} called "${parsed.data.title}" for ${when} IST.`,
          ...(where ? [where] : []),
          ...(parsed.data.agenda ? [`Agenda: ${parsed.data.agenda}`] : []),
          'Open the meeting page to accept, decline or mark tentative.',
          ...(checkinUrl ? [`Attendance QR link: ${checkinUrl}`] : []),
        ],
        ...(extraHtml ? { extraHtml } : {}),
        action: { label: 'Open meeting', path: `/meetings/${meeting.id}` },
        orgId: mail.orgId,
        template: 'meeting-invitation',
        entityType: 'meeting',
        entityId: meeting.id,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true, id: meeting.id }
}

/**
 * Change a scheduled meeting in place: time, room, title, agenda, join link or
 * the guest list. Cancelling and recreating was the only option before 0063,
 * and it mailed everyone "cancelled" and threw away their RSVPs.
 *
 * The database does the whole edit in one transaction (`app.update_meeting`):
 * the meeting, its hall hold and the invitee diff. This action repeats the
 * authority and the room pre-check so a refusal is a sentence rather than a
 * silent rollback, then mails only what actually changed.
 */
export async function updateMeeting(
  formData: FormData,
): Promise<MeetingActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can change a meeting.' }
  }
  if (!isCaller(session)) {
    return {
      ok: false,
      message: 'Only faculty and staff can change a meeting.',
    }
  }

  const roomRaw = String(formData.get('roomId') ?? '').trim()
  const joinRaw = String(formData.get('joinUrl') ?? '').trim()

  const parsed = updateSchema.safeParse({
    meetingId: String(formData.get('meetingId') ?? ''),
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

  const guestIds = inviteeIds.filter((id) => id !== session.id)

  const supabase = await createClient()

  const { data: meeting } = await supabase
    .from('meetings')
    .select(
      'id, ref, title, agenda, starts_at, ends_at, room_id, join_url, status, called_by, room_booking_id, org_id',
    )
    .eq('id', parsed.data.meetingId)
    .maybeSingle()

  if (!meeting) {
    return { ok: false, message: 'That meeting could not be found.' }
  }
  if (
    meeting.called_by !== session.id &&
    !canManageOrgId(session, meeting.org_id)
  ) {
    return { ok: false, message: 'You cannot change this meeting.' }
  }
  if (meeting.status !== 'scheduled') {
    return { ok: false, message: 'Only a scheduled meeting can be changed.' }
  }

  // An in-progress meeting may be corrected (agenda, guest list) but not moved
  // into the past. A new start must still be ahead of the clock.
  if (start < Date.now() - START_GRACE_MS && start !== Date.parse(meeting.starts_at)) {
    return { ok: false, message: 'Choose a start time in the future.' }
  }

  if (guestIds.length > 0) {
    const { data: people, error } = await supabase
      .from('directory')
      .select('id')
      .in('id', guestIds)

    if (error) {
      console.error('updateMeeting invitee lookup failed', error.message)
      return { ok: false, message: 'The invitee list could not be checked.' }
    }

    if ((people ?? []).length !== guestIds.length) {
      return {
        ok: false,
        message: 'One or more invitees are no longer active members.',
      }
    }
  }

  let roomName: string | null = null

  if (parsed.data.roomId) {
    const roomCheck = await checkRoomSlot({
      supabase,
      roomId: parsed.data.roomId,
      startsAt: parsed.data.startsAt,
      endsAt: parsed.data.endsAt,
      ignoreBookingId: meeting.room_booking_id,
    })

    if (!roomCheck.ok) {
      return {
        ok: false,
        message: `${roomCheck.message} Pick another time or hold the meeting online.`,
      }
    }

    roomName = roomCheck.room.name
  }

  const { data, error } = await supabase.rpc('update_meeting', {
    p_meeting_id: meeting.id,
    p_title: parsed.data.title,
    p_agenda: parsed.data.agenda ?? null,
    p_starts_at: new Date(start).toISOString(),
    p_ends_at: new Date(end).toISOString(),
    p_room_id: parsed.data.roomId ?? null,
    p_join_url: parsed.data.joinUrl ?? null,
    p_invitees: guestIds,
  })

  if (error) {
    if (error.code === '23P01') {
      return {
        ok: false,
        message:
          'That room was booked or blocked for the selected window. Nothing was changed; pick another time.',
      }
    }
    if (error.code === '42501' || error.code === '28000') {
      return { ok: false, message: 'You cannot change this meeting.' }
    }
    if (error.code === '22023') {
      return { ok: false, message: error.message }
    }
    if (error.code === 'P0002') {
      return { ok: false, message: 'That meeting could not be found.' }
    }
    console.error('updateMeeting failed', error.message)
    return { ok: false, message: 'The meeting could not be saved. Try again.' }
  }

  const updated = readUpdatePayload(data)
  if (!updated) {
    console.error('updateMeeting returned an unexpected payload')
    return { ok: false, message: 'The meeting could not be saved. Try again.' }
  }

  revalidatePath('/bookings')
  revalidatePath('/meetings')
  revalidatePath(`/meetings/${updated.id}`)
  revalidatePath('/calendar')

  // Mail only the difference: the whole guest list for a moved meeting, the
  // newly added people with a fresh invitation, and the removed people so they
  // stop turning up. Best-effort, after the commit.
  try {
    const before: MeetingSnapshot = {
      title: meeting.title,
      agenda: meeting.agenda,
      startsAt: meeting.starts_at,
      endsAt: meeting.ends_at,
      roomId: meeting.room_id,
      joinUrl: meeting.join_url,
    }
    const after: MeetingSnapshot = {
      title: parsed.data.title,
      agenda: parsed.data.agenda ?? null,
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(end).toISOString(),
      roomId: parsed.data.roomId ?? null,
      joinUrl: parsed.data.joinUrl ?? null,
    }

    const changes = meetingChangeKinds(before, after)
    const when = `${bookingDay(after.startsAt)} · ${bookingTimeRange(after.startsAt, after.endsAt)} IST`
    const holdConfirmed = updated.room_hold_status === 'confirmed'
    const where = roomName
      ? holdConfirmed
        ? `Room: ${roomName} (held for this meeting)`
        : `Room requested: ${roomName}. The office confirms the room separately.`
      : after.joinUrl
        ? 'The meeting is online; the join link is on the meeting page.'
        : 'No room is set; the venue is to be confirmed.'

    const diffLines: string[] = []
    if (changes.includes('title')) diffLines.push(`New title: ${after.title}`)
    if (changes.includes('time')) diffLines.push(`When: ${when}`)
    if (changes.includes('room') || changes.includes('link')) diffLines.push(where)

    const subjectTag = updated.ref ?? meeting.ref
    const mail = await actionEmailOrg({ orgId: meeting.org_id ?? session.orgId })
    const subjectPrefix = actionSubjectTag(mail.org, subjectTag)

    const [currentInviteeRows, caller] = await Promise.all([
      supabase
        .from('meeting_invitees')
        .select('user_id, qr_token')
        .eq('meeting_id', updated.id),
      profileRecipient(session.id),
    ])
    const tokenByUser = new Map(
      (currentInviteeRows.data ?? []).map((row) => [row.user_id, row.qr_token] as const),
    )

    const addedSet = new Set(updated.added)

    const unchangedIds = [
      ...new Set(
        (currentInviteeRows.data ?? [])
          .map((row) => row.user_id)
          .filter((id) => !addedSet.has(id)),
      ),
    ]

    if (hasMaterialMeetingChange(changes) && diffLines.length > 0) {
      const updateRecipientIds = [
        ...unchangedIds,
        ...(meeting.called_by !== session.id ? [meeting.called_by] : []),
      ]
      const recipients = await profileRecipients(updateRecipientIds)

      await sendPortalEmail({
        to: recipients.map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
        subject: `${subjectPrefix} Meeting updated`,
        eyebrow: 'Meeting updated',
        reference: subjectTag,
        paragraphs: [
          `${caller?.name ?? 'The organiser'} changed "${after.title}".`,
          ...diffLines,
          'Your reply stands. If the new time does not suit you, open the meeting and answer again.',
        ],
        action: { label: 'Open meeting', path: `/meetings/${updated.id}` },
        orgId: mail.orgId,
        template: 'meeting-updated',
        // The notification policy owns the event keys; a meeting change is the
        // same immediate workflow class as an invitation, so it reuses that
        // envelope instead of inventing a policy key from this domain.
        eventKey: 'meeting.invite',
        entityType: 'meeting',
        entityId: updated.id,
      })
    }

    if (updated.added.length > 0) {
      const added = await profileRecipients(updated.added)
      for (const recipient of added) {
        const token = tokenByUser.get(recipient.id)
        const checkinUrl = token
          ? `${env.appUrl}/api/checkin?type=meeting&token=${encodeURIComponent(token)}`
          : null
        const qrUrl = token
          ? `${env.appUrl}/api/checkin?type=meeting&token=${encodeURIComponent(token)}&image=png`
          : null
        const extraHtml = qrUrl
          ? `<p style="margin:16px 0 6px;font-weight:600">Your attendance QR</p><p style="margin:0 0 8px"><img src="${qrUrl}" alt="Meeting attendance QR code" width="220" height="220" /></p><p style="margin:0 0 12px;font-size:12px;color:#3E5670">Show this QR to the organiser or the assigned scanner during the meeting. Or open: <a href="${checkinUrl}">${checkinUrl}</a></p>`
          : ''
        await sendPortalEmail({
          to: [{ email: recipient.email, name: recipient.name }],
          subject: `${subjectPrefix} Meeting invitation`,
          eyebrow: 'Meeting invitation',
          reference: subjectTag,
          paragraphs: [
            `${caller?.name ?? `A ${mail.memberLabel}`} added you to "${after.title}" for ${when} IST.`,
            where,
            ...(after.agenda ? [`Agenda: ${after.agenda}`] : []),
            'Open the meeting page to accept, decline or mark tentative.',
            ...(checkinUrl ? [`Attendance QR link: ${checkinUrl}`] : []),
          ],
          ...(extraHtml ? { extraHtml } : {}),
          action: { label: 'Open meeting', path: `/meetings/${updated.id}` },
          orgId: mail.orgId,
          template: 'meeting-invitation',
          eventKey: 'meeting.invite',
          entityType: 'meeting',
          entityId: updated.id,
        })
      }
    }

    if (updated.removed.length > 0) {
      const removed = await profileRecipients(updated.removed)
      await sendPortalEmail({
        to: removed.map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
        subject: `${subjectPrefix} Removed from the guest list`,
        eyebrow: 'Meeting updated',
        reference: subjectTag,
        paragraphs: [
          `You are no longer on the guest list for "${after.title}" on ${when} IST.`,
          `If that is unexpected, ask ${caller?.name ?? 'the organiser'} for a fresh invitation.`,
        ],
        action: { label: 'Open meetings', path: '/meetings' },
        orgId: mail.orgId,
        template: 'meeting-updated',
        eventKey: 'meeting.invite',
        entityType: 'meeting',
        entityId: updated.id,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true, id: updated.id }
}

/**
 * Close a meeting that has already ended. `completed` was declared by the
 * schema but never written, so past meetings stayed `scheduled` for ever and
 * the hall kept no record. The RPC closes the meeting and its hold together, and
 * refuses a future session.
 */
export async function completeMeeting(id: string): Promise<ActionResult> {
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
  const { error } = await supabase.rpc('complete_meeting', { p_meeting_id: id })

  if (error) {
    if (error.code === 'P0002') {
      return { ok: false, message: 'That meeting could not be found.' }
    }
    if (error.code === '42501') {
      return { ok: false, message: 'You cannot close this meeting.' }
    }
    if (error.code === '22023') {
      return { ok: false, message: error.message }
    }
    console.error('completeMeeting failed', error.message)
    return { ok: false, message: 'The meeting could not be closed. Try again.' }
  }

  revalidatePath('/meetings')
  revalidatePath(`/meetings/${id}`)
  revalidatePath('/bookings')
  revalidatePath('/calendar')
  return { ok: true }
}

const scannerSchema = z.object({
  meetingId: z.string().regex(UUID, 'That meeting could not be found.'),
  scannerId: z.string().trim().optional(),
})

/**
 * Assign (or clear) the member who scans attendance QR codes for a meeting.
 * The organiser chooses the scanner; the scanner can be any active member
 * (often an invitee/student who helps at the door).
 */
export async function assignMeetingScanner(
  input: unknown,
): Promise<ActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can assign a scanner.' }
  }
  const parsed = scannerSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the scanner.' }
  }
  const scannerId = parsed.data.scannerId ? parsed.data.scannerId : null
  if (scannerId && !UUID.test(scannerId)) {
    return { ok: false, message: 'Choose a valid scanner.' }
  }

  const admin = createAdminClient()
  const { data: meeting } = await admin
    .from('meetings')
    .select('id, called_by, org_id, status')
    .eq('id', parsed.data.meetingId)
    .maybeSingle()
  if (!meeting) return { ok: false, message: 'That meeting could not be found.' }

  const allowed =
    meeting.called_by === session.id || canManageOrgId(session, meeting.org_id)
  if (!allowed) {
    return { ok: false, message: 'Only the organiser or staff can assign a scanner.' }
  }
  if (meeting.status !== 'scheduled') {
    return { ok: false, message: 'A scanner can only be assigned to a scheduled meeting.' }
  }

  if (scannerId) {
    const { data: profile } = await admin
      .from('profiles')
      .select('id, status')
      .eq('id', scannerId)
      .maybeSingle()
    if (!profile || profile.status !== 'active') {
      return { ok: false, message: 'Choose an active member as the scanner.' }
    }
  }

  const { error } = await admin
    .from('meetings')
    .update({ scanner_id: scannerId })
    .eq('id', meeting.id)
  if (error) {
    console.error('assignMeetingScanner failed', error.message)
    return { ok: false, message: 'The scanner could not be saved. Try again.' }
  }

  revalidatePath(`/meetings/${meeting.id}`)
  revalidatePath('/meetings')
  return { ok: true }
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
    .select('id, ref, title, starts_at, ends_at, called_by, status, room_booking_id, org_id')
    .eq('id', id)
    .maybeSingle()

  if (!meeting) {
    return { ok: false, message: 'That meeting could not be found.' }
  }
  if (meeting.called_by !== session.id && !canManageOrgId(session, meeting.org_id)) {
    return { ok: false, message: 'You cannot cancel this meeting.' }
  }
  if (meeting.status !== 'scheduled') {
    return { ok: false, message: 'Only a scheduled meeting can be cancelled.' }
  }

  // The meeting and its hall hold are cancelled in one transaction, so the room
  // is released reliably. If the hold cannot be released the whole call rolls
  // back and the caller is told, rather than a cancelled meeting keeping the
  // hall blocked for ever.
  const { error } = await supabase.rpc('cancel_meeting', { p_meeting_id: id })

  if (error) {
    if (error.code === 'P0002') {
      return { ok: false, message: 'That meeting could not be found.' }
    }
    if (error.code === '42501') {
      return { ok: false, message: 'You cannot cancel this meeting.' }
    }
    if (error.code === '22023') {
      return { ok: false, message: 'Only a scheduled meeting can be cancelled.' }
    }
    console.error('cancelMeeting failed', error.message)
    return {
      ok: false,
      message:
        'The meeting and its room hold could not be cancelled together. Nothing was changed; try again.',
    }
  }

  revalidatePath('/meetings')
  revalidatePath(`/meetings/${id}`)
  revalidatePath('/bookings')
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
    const mail = await actionEmailOrg({ orgId: meeting.org_id ?? session.orgId })

    await sendPortalEmail({
      to: recipients.map((recipient) => ({
        email: recipient.email,
        name: recipient.name,
      })),
      subject: `${actionSubjectTag(mail.org, meeting.ref)} Meeting cancelled`,
      eyebrow: 'Meeting cancelled',
      reference: meeting.ref,
      paragraphs: [`"${meeting.title}" scheduled for ${when} IST has been cancelled.`],
      action: { label: 'Open meetings', path: '/meetings' },
      orgId: mail.orgId,
      template: 'meeting-cancelled',
      entityType: 'meeting',
      entityId: meeting.id,
    })
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true }
}
