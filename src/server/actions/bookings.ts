'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { bookingDay, bookingTimeRange } from '@/components/bookings/format'
import { HALL_UTC_OFFSET_MINUTES } from '@/components/bookings/policy'
import { expandRecurrence } from '@/components/bookings/recurrence'
import { escapeHtml } from '@/lib/escape-html'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, type RoleKey } from '@/lib/rbac'
import { getSession } from '@/server/auth/session'
import {
  bookingApproverRecipients,
  officeRecipients,
  profileRecipient,
  sendPortalEmail,
} from '@/server/email/notify'
import {
  checkBooking,
  type BookingWindow,
} from '@/server/services/booking-policy'

/**
 * Hall booking mutations.
 *
 * The pre-flight check in the browser is a courtesy. This file repeats every
 * check against live data, and Postgres still holds the final word through the
 * `hall_no_overlap` exclusion constraint (SQLSTATE 23P01).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Only the office side of the hall may confirm on creation. A professor books
 * like any other member and the office (or the member's guide, for a scholar)
 * approves; otherwise a professor could self-confirm and skip the approval the
 * permission matrix requires.
 */
const AUTO_CONFIRM: readonly RoleKey[] = ['chair', 'office', 'super_admin']
const DECIDERS: readonly RoleKey[] = ['office', 'chair', 'super_admin']
/** Roles that can be an advisee's guide and therefore confirm a request. */
const ADVISORY: readonly RoleKey[] = ['prof', 'chair', 'super_admin']

const MAX_DURATION_MS = 12 * 60 * 60 * 1000
const START_GRACE_MS = 5 * 60 * 1000
const EXISTING_WINDOW_MS = 3 * 60 * 60 * 1000

export type BookingDecision = 'confirmed' | 'rejected'

export type CreateBookingResult =
  { ok: true; id: string; ref: string | null } | { ok: false; message: string }

export type BookingActionResult = { ok: true } | { ok: false; message: string }

const instant = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a valid date and time.')

const createSchema = z.object({
  roomId: z.string().regex(UUID, 'Choose a room.'),
  title: z
    .string()
    .trim()
    .min(3, 'Give the booking a title of at least 3 characters.')
    .max(200, 'Keep the title under 200 characters.'),
  purpose: z
    .string()
    .trim()
    .max(2000, 'Keep the purpose under 2000 characters.')
    .optional(),
  startsAt: instant,
  endsAt: instant,
  recurrenceRule: z.enum(['none', 'daily', 'weekly', 'monthly']).default('none'),
  recurrenceCount: z.coerce.number().int().min(1).max(26).default(1),
})

function isStaff(roles: readonly string[]): boolean {
  return hasAnyRole(roles, DECIDERS)
}

function invalidId(id: string): boolean {
  return !UUID.test(id)
}

export async function createBooking(formData: FormData): Promise<CreateBookingResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Only active members can request hall bookings.' }
  }

  const parsed = createSchema.safeParse({
    roomId: String(formData.get('roomId') ?? ''),
    title: String(formData.get('title') ?? ''),
    purpose: String(formData.get('purpose') ?? '').trim() || undefined,
    startsAt: String(formData.get('startsAt') ?? ''),
    endsAt: String(formData.get('endsAt') ?? ''),
    recurrenceRule: String(formData.get('recurrenceRule') ?? 'none') || 'none',
    recurrenceCount: formData.get('recurrenceCount') ?? 1,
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
      message: 'A single booking may run for at most 12 hours.',
    }
  }

  const rule = parsed.data.recurrenceRule
  if (rule === 'none' && parsed.data.recurrenceCount > 1) {
    return {
      ok: false,
      message:
        'Choose a repeat pattern (daily, weekly or monthly), or set occurrences to 1.',
    }
  }

  // The whole series is expanded up front so every occurrence can be checked
  // against live data before anything is written.
  const occurrences = expandRecurrence({
    startsAt: parsed.data.startsAt,
    endsAt: parsed.data.endsAt,
    rule,
    count: parsed.data.recurrenceCount,
  })

  if (occurrences.length === 0) {
    return { ok: false, message: 'Choose a valid window for the booking.' }
  }

  const supabase = await createClient()

  const { data: room } = await supabase
    .from('rooms')
    .select('id, name, buffer_minutes, active')
    .eq('id', parsed.data.roomId)
    .maybeSingle()

  if (!room || !room.active) {
    return { ok: false, message: 'That room is not open for booking.' }
  }

  // A booking ending inside the turnaround buffer of this slot still matters, so
  // the fetch is widened by three hours on both sides before the policy check.
  // It spans the whole series, not just the first occurrence.
  const seriesStart = Date.parse(occurrences[0]?.startsAt ?? parsed.data.startsAt)
  const seriesEnd = Date.parse(
    occurrences[occurrences.length - 1]?.endsAt ?? parsed.data.endsAt,
  )
  const horizonStart = new Date(seriesStart - EXISTING_WINDOW_MS).toISOString()
  const horizonEnd = new Date(seriesEnd + EXISTING_WINDOW_MS).toISOString()

  const [{ data: bookings }, { data: blocks }] = await Promise.all([
    supabase
      .from('hall_booking_directory')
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

  if (occurrences.length > 1) {
    // Every occurrence is checked against the live bookings *and* the earlier
    // occurrences, so the whole series is known to fit before the write.
    const taken: BookingWindow[] = [...existing]

    for (let index = 0; index < occurrences.length; index += 1) {
      const occurrence = occurrences[index]
      if (!occurrence) continue

      const verdict = checkBooking(
        {
          roomId: room.id,
          startsAt: occurrence.startsAt,
          endsAt: occurrence.endsAt,
        },
        taken,
        {
          bufferMinutes: room.buffer_minutes,
          timeZoneOffsetMinutes: HALL_UTC_OFFSET_MINUTES,
        },
      )

      if (!verdict.ok) {
        return {
          ok: false,
          message:
            `Occurrence ${index + 1} of ${occurrences.length} ` +
            `(${bookingDay(occurrence.startsAt)} · ${bookingTimeRange(occurrence.startsAt, occurrence.endsAt)}) ` +
            `cannot be booked: ${verdict.conflict.message} Nothing has been booked.`,
        }
      }

      taken.push({
        id: `new-${index}`,
        roomId: room.id,
        startsAt: occurrence.startsAt,
        endsAt: occurrence.endsAt,
        status: 'confirmed',
      })
    }
  } else {
    const only = occurrences[0]
    if (!only) {
      return { ok: false, message: 'Choose a valid window for the booking.' }
    }

    const verdict = checkBooking(
      { roomId: room.id, startsAt: only.startsAt, endsAt: only.endsAt },
      existing,
      {
        bufferMinutes: room.buffer_minutes,
        timeZoneOffsetMinutes: HALL_UTC_OFFSET_MINUTES,
      },
    )

    if (!verdict.ok) {
      return {
        ok: false,
        message: `${verdict.conflict.message} Pick another time.`,
      }
    }
  }

  const autoConfirmed = hasAnyRole(session.roles, AUTO_CONFIRM)
  let confirmed = autoConfirmed
  const decidedAt = new Date().toISOString()
  // Generated here so the parent id is known before the single multi-row insert
  // that writes the series.
  const parentId = randomUUID()

  const buildRows = (status: 'requested' | 'confirmed') =>
    occurrences.map((occurrence, index) => ({
      id: index === 0 ? parentId : randomUUID(),
      room_id: room.id,
      requested_by: session.id,
      title: parsed.data.title,
      purpose: parsed.data.purpose ?? null,
      starts_at: occurrence.startsAt,
      ends_at: occurrence.endsAt,
      status,
      recurrence_rule: index === 0 ? rule : 'none',
      recurrence_count: index === 0 ? occurrences.length : 1,
      parent_booking_id: index === 0 ? null : parentId,
      decided_by: status === 'confirmed' ? session.id : null,
      decided_at: status === 'confirmed' ? decidedAt : null,
    }))

  // One INSERT statement for the whole series: Postgres applies it atomically,
  // so a clash on any occurrence rolls every row back. The old loop inserted
  // the parent first and silently ignored child conflicts.
  const insertSeries = (status: 'requested' | 'confirmed') =>
    supabase.from('hall_bookings').insert(buildRows(status)).select('id, ref')

  let { data: inserted, error } = await insertSeries(
    autoConfirmed ? 'confirmed' : 'requested',
  )

  // Until the insert policy admits staff auto-confirmation, a staff booking
  // still succeeds as a request rather than failing outright. The migration in
  // the hand-off note removes this branch from the happy path.
  if (autoConfirmed && error?.code === '42501') {
    const retry = await insertSeries('requested')
    inserted = retry.data
    error = retry.error
    confirmed = false
  }

  if (error) {
    if (error.code === '23P01') {
      return {
        ok: false,
        message:
          'Someone booked or blocked one of those slots while you were filling the form. Nothing was booked; choose another time.',
      }
    }
    if (error.code === '42501') {
      return {
        ok: false,
        message: 'You are not permitted to book this room.',
      }
    }
    console.error('createBooking failed', error.message)
    return { ok: false, message: 'The booking could not be saved. Try again.' }
  }

  const parent = inserted?.find((row) => row.id === parentId) ?? null

  revalidatePath('/bookings')
  revalidatePath('/calendar')

  // A staff booking is already authorised; a member's request needs an approver.
  try {
    const requester = await profileRecipient(session.id)
    const refLabel = parent?.ref ?? null
    const first = occurrences[0]
    const last = occurrences[occurrences.length - 1]
    const when = first
      ? `${bookingDay(first.startsAt)} · ${bookingTimeRange(first.startsAt, first.endsAt)} IST`
      : 'the selected window'
    const seriesNote =
      occurrences.length > 1 && first && last
        ? ` The series has ${occurrences.length} occurrences, from ${bookingDay(first.startsAt)} to ${bookingDay(last.startsAt)}.`
        : ''

    if (confirmed) {
      await sendPortalEmail({
        to: requester ? [{ email: requester.email, name: requester.name }] : [],
        subject: refLabel
          ? `[CQST/${refLabel}] Hall booking confirmed`
          : '[CQST] Hall booking confirmed',
        eyebrow: 'Hall booking',
        reference: refLabel,
        paragraphs: [
          `"${parsed.data.title}" in ${room.name} is confirmed for ${when}.${seriesNote}`,
        ],
        action: { label: 'View booking', path: '/bookings' },
        template: 'booking-confirmed',
        entityType: 'hall_booking',
        entityId: parent?.id ?? parentId,
      })
    } else {
      const approvers = await bookingApproverRecipients(session.id)
      await sendPortalEmail({
        to: approvers.map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
        subject: refLabel
          ? `[CQST/${refLabel}] Hall booking awaiting a decision`
          : '[CQST] Hall booking awaiting a decision',
        eyebrow: 'Hall booking',
        reference: refLabel,
        paragraphs: [
          `${requester?.name ?? 'A CQST member'} requested "${parsed.data.title}" in ${room.name} for ${when}.${seriesNote}`,
          'It is waiting for a decision in the bookings queue.',
        ],
        action: { label: 'Open bookings', path: '/bookings' },
        template: 'booking-requested',
        entityType: 'hall_booking',
        entityId: parent?.id ?? parentId,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true, id: parent?.id ?? parentId, ref: parent?.ref ?? null }
}

export async function decideBooking(
  id: string,
  decision: BookingDecision,
  note: string,
): Promise<BookingActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }
  if (session.mfaRequired && session.aal !== 'aal2') {
    return { ok: false, message: 'Complete two-factor authentication (AAL2) before deciding bookings.' }
  }
  if (invalidId(id)) {
    return { ok: false, message: 'That booking could not be found.' }
  }
  if (decision !== 'confirmed' && decision !== 'rejected') {
    return { ok: false, message: 'Choose confirm or reject.' }
  }

  const trimmed = note.trim()
  if (trimmed.length > 2000) {
    return { ok: false, message: 'Keep the note under 2000 characters.' }
  }
  if (decision === 'rejected' && trimmed.length < 5) {
    return {
      ok: false,
      message: 'Add a short note explaining why the booking is rejected.',
    }
  }

  const supabase = await createClient()

  const { data: booking } = await supabase
    .from('hall_bookings')
    .select('id, ref, title, starts_at, ends_at, requested_by, status, parent_booking_id')
    .eq('id', id)
    .maybeSingle()

  if (!booking) {
    return { ok: false, message: 'That booking could not be found.' }
  }
  if (booking.status !== 'requested') {
    return {
      ok: false,
      message: 'This booking is no longer awaiting a decision.',
    }
  }

  const staff = isStaff(session.roles)

  // The guide is the second approver for a scholar. `hall_bookings_update_advisor`
  // (0018) grants the same UPDATE, so this check mirrors the database rather
  // than replacing it.
  let advisesRequester = false
  if (!staff && hasAnyRole(session.roles, ADVISORY)) {
    const { data: assignment } = await supabase
      .from('advisor_assignments')
      .select('id')
      .eq('student_id', booking.requested_by)
      .eq('advisor_id', session.id)
      .eq('status', 'accepted')
      .is('effective_to', null)
      .maybeSingle()
    advisesRequester = assignment !== null
  }

  if (!staff && !advisesRequester) {
    return {
      ok: false,
      message:
        'Only the office, the chair or the requester’s guide can decide this booking.',
    }
  }

  // The status guard makes the race safe: whichever approver commits first wins,
  // and the second update matches zero rows and becomes moot. A recurring
  // series is one intent, so deciding any occurrence decides the whole series.
  const seriesId = booking.parent_booking_id ?? booking.id
  const { data, error } = await supabase
    .from('hall_bookings')
    .update({
      status: decision,
      decided_by: session.id,
      decided_at: new Date().toISOString(),
      decision_note: trimmed || null,
    })
    .or(`id.eq.${seriesId},parent_booking_id.eq.${seriesId}`)
    .eq('status', 'requested')
    .select('id')

  if (error) {
    if (error.code === '42501') {
      return {
        ok: false,
        message: 'Your role cannot decide this booking yet.',
      }
    }
    console.error('decideBooking failed', error.message)
    return { ok: false, message: 'The decision could not be saved. Try again.' }
  }

  if (!data || data.length === 0) {
    return {
      ok: false,
      message: 'This booking was already decided by someone else.',
    }
  }

  revalidatePath('/bookings')
  revalidatePath(`/bookings/${id}`)
  revalidatePath(`/bookings/${seriesId}`)
  revalidatePath('/calendar')

  try {
    const requester = await profileRecipient(booking.requested_by)
    const refLabel = booking.ref
    const when = `${bookingDay(booking.starts_at)} · ${bookingTimeRange(booking.starts_at, booking.ends_at)} IST`

    await sendPortalEmail({
      to: requester ? [{ email: requester.email, name: requester.name }] : [],
      subject: refLabel
        ? `[CQST/${refLabel}] Hall booking ${decision}`
        : `[CQST] Hall booking ${decision}`,
      eyebrow: 'Hall booking',
      reference: refLabel,
      paragraphs: [
        `"${booking.title}" for ${when} was ${decision}.`,
        ...(trimmed ? [`Decision note: ${trimmed}`] : []),
      ],
      action: { label: 'View booking', path: `/bookings/${seriesId}` },
      template: 'booking-decision',
      entityType: 'hall_booking',
      entityId: booking.id,
    })
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true }
}

export async function cancelBooking(id: string): Promise<BookingActionResult> {
  const session = await getSession()
  if (!session) {
    return { ok: false, message: 'Your session expired. Sign in again.' }
  }
  if (session.status !== 'active') {
    return { ok: false, message: 'Your account is not active.' }
  }
  if (session.mfaRequired && session.aal !== 'aal2') {
    return { ok: false, message: 'Complete two-factor authentication (AAL2) before deciding bookings.' }
  }
  if (invalidId(id)) {
    return { ok: false, message: 'That booking could not be found.' }
  }

  const supabase = await createClient()

  const { data: booking } = await supabase
    .from('hall_bookings')
    .select('id, ref, title, room_id, starts_at, ends_at, requested_by, status, parent_booking_id')
    .eq('id', id)
    .maybeSingle()

  if (!booking) {
    return { ok: false, message: 'That booking could not be found.' }
  }

  const staff = isStaff(session.roles)
  if (!staff && booking.requested_by !== session.id) {
    return {
      ok: false,
      message: 'Only the person who requested this booking or the office can cancel it.',
    }
  }
  if (staff) {
    if (booking.status !== 'requested' && booking.status !== 'confirmed') {
      return { ok: false, message: 'Only a requested or confirmed booking can be cancelled.' }
    }
  } else if (booking.status !== 'requested') {
    return { ok: false, message: 'Only a pending request can be cancelled.' }
  }

  const allowedStatuses: Array<'requested' | 'confirmed'> = staff
    ? ['requested', 'confirmed']
    : ['requested']

  // Cancelling one occurrence releases the whole series, matching the way a
  // series is created and decided as a single intent.
  const seriesId = booking.parent_booking_id ?? booking.id
  const { data, error } = await supabase
    .from('hall_bookings')
    .update({ status: 'cancelled' })
    .or(`id.eq.${seriesId},parent_booking_id.eq.${seriesId}`)
    .in('status', allowedStatuses)
    .select('id')

  if (error) {
    console.error('cancelBooking failed', error.message)
    return { ok: false, message: 'The booking could not be cancelled. Try again.' }
  }

  if (!data || data.length === 0) {
    return { ok: false, message: 'This booking was already decided.' }
  }

  revalidatePath('/bookings')
  revalidatePath(`/bookings/${id}`)
  revalidatePath(`/bookings/${seriesId}`)

  try {
    const refLabel = booking.ref
    const when = `${bookingDay(booking.starts_at)} · ${bookingTimeRange(booking.starts_at, booking.ends_at)} IST`

    if (booking.requested_by === session.id) {
      // The requester withdrew it; the office should release the slot.
      const office = await officeRecipients()
      await sendPortalEmail({
        to: office.map((recipient) => ({
          email: recipient.email,
          name: recipient.name,
        })),
        subject: refLabel
          ? `[CQST/${refLabel}] Hall booking withdrawn`
          : '[CQST] Hall booking withdrawn',
        eyebrow: 'Hall booking',
        reference: refLabel,
        paragraphs: [`"${booking.title}" for ${when} was withdrawn by the requester.`],
        action: { label: 'Open bookings', path: '/bookings' },
        template: 'booking-withdrawn',
        entityType: 'hall_booking',
        entityId: booking.id,
      })
    } else {
      const requester = await profileRecipient(booking.requested_by)
      await sendPortalEmail({
        to: requester ? [{ email: requester.email, name: requester.name }] : [],
        subject: refLabel
          ? `[CQST/${refLabel}] Hall booking cancelled`
          : '[CQST] Hall booking cancelled',
        eyebrow: 'Hall booking',
        reference: refLabel,
        paragraphs: [`"${booking.title}" for ${when} was cancelled by the office.`],
        action: { label: 'Open bookings', path: '/bookings' },
        template: 'booking-cancelled',
        entityType: 'hall_booking',
        entityId: booking.id,
      })
    }

    // A cancellation can restore room for the slots on either side of the
    // buffer. PLAN §4.4 asks for those bookers to hear about it.
    const bufferIso = (value: string, minutes: number) =>
      new Date(Date.parse(value) + minutes * 60_000).toISOString()

    const { data: adjacent } = await supabase
      .from('hall_booking_directory')
      .select('id, requested_by, title, starts_at, ends_at')
      .eq('room_id', booking.room_id)
      .neq('id', booking.id)
      .in('status', ['requested', 'confirmed'])
      .lt('starts_at', bufferIso(booking.ends_at, 120))
      .gt('ends_at', bufferIso(booking.starts_at, -120))

    const adjacentIds = [
      ...new Set(
        (adjacent ?? [])
          .map((row) => row.requested_by)
          .filter((userId) => userId && userId !== booking.requested_by),
      ),
    ]

    if (adjacentIds.length > 0) {
      const people = (await Promise.all(adjacentIds.map((userId) => profileRecipient(userId)))).filter(
        (person) => person !== null,
      )
      await sendPortalEmail({
        to: people.map((person) => ({ email: person.email, name: person.name })),
        subject: refLabel
          ? `[CQST/${refLabel}] A nearby hall booking was cancelled`
          : '[CQST] A nearby hall booking was cancelled',
        eyebrow: 'Hall booking',
        reference: refLabel,
        paragraphs: [
          `"${booking.title}" for ${when} was cancelled. The room may now be free for your adjacent booking.`,
        ],
        action: { label: 'Review your booking', path: '/bookings' },
        template: 'booking-adjacent-released',
        entityType: 'hall_booking',
        entityId: booking.id,
      })
    }
  } catch {
    // Notifications are best-effort.
  }

  return { ok: true }
}

const outsiderInviteSchema = z.object({
  bookingId: z.string().regex(UUID),
  guestName: z.string().trim().min(2).max(160),
  guestEmail: z.string().trim().toLowerCase().pipe(z.email()),
  inviteRole: z.enum(['outsider', 'viewer', 'speaker', 'dc']).default('outsider'),
})

/** Mirrors `booking_invites_insert` in 0025. */
const INVITE_ROLES: readonly RoleKey[] = ['office', 'chair', 'super_admin']

/** A subject never carries a newline into the mail headers. */
function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

export async function inviteOutsiderToBookingAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await getSession()
  if (!session || session.status !== 'active') {
    return { ok: false, message: 'Active session required.' }
  }

  const parsed = outsiderInviteSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid invite.' }
  }

  const supabase = await createClient()
  const { data: booking } = await supabase
    .from('hall_bookings')
    .select('id, ref, title, starts_at, ends_at, requested_by, status')
    .eq('id', parsed.data.bookingId)
    .maybeSingle()

  if (!booking) {
    return { ok: false, message: 'Booking not found.' }
  }

  // RLS enforces the same rule; checking here turns a silent insert failure
  // into an explanation. The office/chair/administrator set matches the policy.
  const isRequester = booking.requested_by === session.id
  if (!isRequester && !hasAnyRole(session.roles, INVITE_ROLES)) {
    return {
      ok: false,
      message: 'Only the person who requested this booking or the office can invite guests.',
    }
  }

  if (booking.status !== 'requested' && booking.status !== 'confirmed') {
    return {
      ok: false,
      message: 'Guests can only be invited to a pending or confirmed booking.',
    }
  }

  let invite: { id: string; qr_token: string } | null = null

  const { data: created, error } = await supabase
    .from('booking_invites')
    .insert({
      booking_id: booking.id,
      guest_name: parsed.data.guestName,
      guest_email: parsed.data.guestEmail,
      invite_role: parsed.data.inviteRole,
      invited_by: session.id,
    })
    .select('id, qr_token')
    .single()

  if (created) {
    invite = created
  } else if (error?.code === '23505') {
    // `unique (booking_id, guest_email)`: re-inviting the same guest reuses the
    // existing ticket instead of failing on a raw constraint error.
    const { data: existing } = await supabase
      .from('booking_invites')
      .select('id, qr_token')
      .eq('booking_id', booking.id)
      .eq('guest_email', parsed.data.guestEmail)
      .maybeSingle()

    if (existing) invite = existing
  }

  if (!invite) {
    if (error?.code === '42501') {
      return {
        ok: false,
        message: 'You are not permitted to invite guests to this booking.',
      }
    }
    console.error('inviteOutsiderToBookingAction failed', error?.message)
    return { ok: false, message: 'The invite could not be saved. Try again.' }
  }

  try {
    const QRCode = (await import('qrcode')).default
    const { googleCalendarUrl } = await import('@/lib/calendar-links')
    const { queueAndSendEmail } = await import('@/server/email/queue')
    const { env } = await import('@/lib/env')

    const gcal = googleCalendarUrl({
      title: booking.title,
      startsAt: booking.starts_at,
      endsAt: booking.ends_at,
      location: 'CQST, IIT Mandi',
    })
    const includeQr = parsed.data.inviteRole === 'outsider' || parsed.data.inviteRole === 'viewer'
    const checkinUrl = includeQr
      ? `${env.appUrl}/api/checkin?type=booking&token=${encodeURIComponent(invite.qr_token)}`
      : null
    const qrDataUrl = checkinUrl
      ? await QRCode.toDataURL(checkinUrl, { width: 220, margin: 1 })
      : null

    const guestName = escapeHtml(parsed.data.guestName)
    const title = escapeHtml(booking.title)
    const when = escapeHtml(
      `${bookingDay(booking.starts_at)} · ${bookingTimeRange(booking.starts_at, booking.ends_at)} IST`,
    )
    const gcalHref = escapeHtml(gcal)
    const checkinHref = checkinUrl ? escapeHtml(checkinUrl) : null

    await queueAndSendEmail({
      to: [{ email: parsed.data.guestEmail, name: parsed.data.guestName }],
      subject: booking.ref
        ? `[CQST/${booking.ref} Booking Invite] ${singleLine(booking.title)}`
        : `[CQST Booking Invite] ${singleLine(booking.title)}`,
      template: 'booking-invite',
      entityType: 'hall_booking',
      entityId: booking.id,
      text: `Hello ${parsed.data.guestName},\n\nYou are invited to ${booking.title}.\nWhen: ${bookingDay(booking.starts_at)} · ${bookingTimeRange(booking.starts_at, booking.ends_at)} IST\n${booking.ref ? `Reference: ${booking.ref}\n` : ''}Google Calendar: ${gcal}${checkinUrl ? `\nCheck-in ticket: ${checkinUrl}` : ''}\n\nOpen the CQST Portal: ${env.appUrl}/bookings/${booking.id}`,
      html: `<p>Hello ${guestName},</p><p>You are invited to <strong>${title}</strong>.</p><p>${when}</p>${booking.ref ? `<p>Reference: ${escapeHtml(booking.ref)}</p>` : ''}<p><a href="${gcalHref}">Block on Google Calendar</a></p>${checkinHref ? `<p><a href="${checkinHref}">Open your QR ticket</a></p>` : ''}${qrDataUrl ? `<p><img src="${qrDataUrl}" alt="QR Ticket" width="180" height="180" /></p>` : ''}<p><a href="${escapeHtml(`${env.appUrl}/bookings/${booking.id}`)}">Open in CQST Portal</a></p>`,
    })
  } catch {
    // Email is best-effort; the invite row and token already exist.
  }

  revalidatePath('/bookings')
  revalidatePath(`/bookings/${booking.id}`)
  return { ok: true }
}
