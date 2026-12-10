'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { evaluateSlot } from '@/components/bookings/policy'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, type RoleKey } from '@/lib/rbac'
import { getSession } from '@/server/auth/session'
import type { BookingWindow } from '@/server/services/booking-policy'

/**
 * Hall booking mutations.
 *
 * The pre-flight check in the browser is a courtesy. This file repeats every
 * check against live data, and Postgres still holds the final word through the
 * `hall_no_overlap` exclusion constraint (SQLSTATE 23P01).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A booking raised by these roles is already authorised: the office runs the
 * hall, a professor books for their own work. Scholars and project staff ask,
 * and the office or their guide answers.
 */
const AUTO_CONFIRM: readonly RoleKey[] = ['prof', 'chair', 'office', 'super_admin']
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
      message: `${verdict.message ?? 'That slot is taken.'} Pick another time.`,
    }
  }

  const autoConfirmed = hasAnyRole(session.roles, AUTO_CONFIRM)
  const decidedAt = new Date().toISOString()

  const insertBooking = (status: 'requested' | 'confirmed') =>
    supabase
      .from('hall_bookings')
      .insert({
        room_id: room.id,
        requested_by: session.id,
        title: parsed.data.title,
        purpose: parsed.data.purpose ?? null,
        starts_at: new Date(start).toISOString(),
        ends_at: new Date(end).toISOString(),
        status,
        ...(status === 'confirmed'
          ? { decided_by: session.id, decided_at: decidedAt }
          : {}),
      })
      .select('id, ref')
      .single()

  let { data: booking, error } = await insertBooking(
    autoConfirmed ? 'confirmed' : 'requested',
  )

  // Until the insert policy admits staff auto-confirmation, a staff booking
  // still succeeds as a request rather than failing outright. The migration in
  // the hand-off note removes this branch from the happy path.
  if (autoConfirmed && error?.code === '42501') {
    const retry = await insertBooking('requested')
    booking = retry.data
    error = retry.error
  }

  if (error || !booking) {
    if (error?.code === '23P01') {
      return {
        ok: false,
        message:
          'Someone booked or blocked that slot while you were filling the form. Choose another time.',
      }
    }
    if (error?.code === '42501') {
      return {
        ok: false,
        message: 'You are not permitted to book this room.',
      }
    }
    console.error('createBooking failed', error?.message)
    return { ok: false, message: 'The booking could not be saved. Try again.' }
  }

  revalidatePath('/bookings')
  revalidatePath('/calendar')
  return { ok: true, id: booking.id, ref: booking.ref }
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
    .select('id, requested_by, status')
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
  // and the second update matches zero rows and becomes moot.
  const { data, error } = await supabase
    .from('hall_bookings')
    .update({
      status: decision,
      decided_by: session.id,
      decided_at: new Date().toISOString(),
      decision_note: trimmed || null,
    })
    .eq('id', id)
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
  revalidatePath('/calendar')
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
  if (invalidId(id)) {
    return { ok: false, message: 'That booking could not be found.' }
  }

  const supabase = await createClient()

  const { data: booking } = await supabase
    .from('hall_bookings')
    .select('id, requested_by, status')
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

  const { data, error } = await supabase
    .from('hall_bookings')
    .update({ status: 'cancelled' })
    .eq('id', id)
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
  return { ok: true }
}
