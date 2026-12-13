/**
 * Hall booking domain logic.
 *
 * The centre has one common hall and one seminar room. Bookings are a
 * scheduling problem: the only promise that matters is that two groups never
 * arrive to find the room taken.
 *
 * The database enforces this with an exclusion constraint over
 * `(room_id, tstzrange(starts_at, ends_at))`. This module gives the same answer
 * in the UI before submission, including the turnaround buffer, so a clash is
 * a helpful message rather than a failed write.
 */

export interface BookingWindow {
  id: string
  roomId: string
  /** ISO 8601 instant, e.g. 2026-12-18T10:00:00+05:30 */
  startsAt: string
  endsAt: string
  status: BookingStatus
  purpose?: string
  reference?: string
}

export const BOOKING_STATUSES = [
  'requested',
  'confirmed',
  'rejected',
  'cancelled',
  'completed',
] as const

export type BookingStatus = (typeof BOOKING_STATUSES)[number]

/**
 * These occupy the room. A rejected or cancelled booking frees it immediately,
 * and so does a completed one: completion is only allowed after the window has
 * passed (0063), and `hall_no_overlap` excludes `completed` (0010). Keeping the
 * two in step means the pre-flight refuses exactly what the constraint refuses.
 */
export const OCCUPYING_STATUSES: ReadonlySet<BookingStatus> = new Set([
  'requested',
  'confirmed',
])

/** Default turnaround between two bookings in the same room. */
export const DEFAULT_BUFFER_MINUTES = 15

export interface RoomConfig {
  id: string
  name: string
  capacity: number
  bufferMinutes: number
}

export type ConflictKind = 'overlap' | 'buffer' | 'outside_hours' | 'invalid_window'

export interface BookingConflict {
  kind: ConflictKind
  message: string
  conflicting?: BookingWindow
}

export type BookingCheck =
  | { ok: true; durationMinutes: number }
  | { ok: false; conflict: BookingConflict }

const DAY_START_MINUTES = 8 * 60
const DAY_END_MINUTES = 21 * 60

function parseInstant(value: string): number | null {
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/**
 * Check a proposed window against the room's live bookings.
 *
 * `bufferMinutes` is applied symmetrically: a booking may not start within the
 * buffer after an earlier one ends, nor end within the buffer before a later
 * one starts. That is what keeps a 10:00–11:00 meeting from colliding with an
 * 11:00 handover.
 */
export function checkBooking(
  candidate: { roomId: string; startsAt: string; endsAt: string },
  existing: ReadonlyArray<BookingWindow>,
  options: {
    bufferMinutes?: number
    ignoreId?: string
    enforceHours?: boolean
    timeZoneOffsetMinutes?: number
  } = {},
): BookingCheck {
  const start = parseInstant(candidate.startsAt)
  const end = parseInstant(candidate.endsAt)

  if (start === null || end === null) {
    return {
      ok: false,
      conflict: { kind: 'invalid_window', message: 'Enter a valid start and end time.' },
    }
  }

  if (end <= start) {
    return {
      ok: false,
      conflict: {
        kind: 'invalid_window',
        message: 'The end time must be after the start time.',
      },
    }
  }

  const durationMinutes = Math.round((end - start) / 60_000)

  if (options.enforceHours !== false) {
    const offset = options.timeZoneOffsetMinutes ?? 0
    const localStart = new Date(start + offset * 60_000)
    const localEnd = new Date(end + offset * 60_000)
    const startMinutes = localStart.getUTCHours() * 60 + localStart.getUTCMinutes()
    const endMinutes =
      localEnd.getUTCHours() * 60 +
      localEnd.getUTCMinutes() +
      (localEnd.getUTCDate() !== localStart.getUTCDate() ? 24 * 60 : 0)

    if (startMinutes < DAY_START_MINUTES || endMinutes > DAY_END_MINUTES) {
      return {
        ok: false,
        conflict: {
          kind: 'outside_hours',
          message: 'The hall is available between 08:00 and 21:00.',
        },
      }
    }
  }

  const buffer = (options.bufferMinutes ?? DEFAULT_BUFFER_MINUTES) * 60_000

  for (const booking of existing) {
    if (options.ignoreId && booking.id === options.ignoreId) continue
    if (booking.roomId !== candidate.roomId) continue
    if (!OCCUPYING_STATUSES.has(booking.status)) continue

    const otherStart = parseInstant(booking.startsAt)
    const otherEnd = parseInstant(booking.endsAt)
    if (otherStart === null || otherEnd === null) continue

    // Direct overlap.
    if (start < otherEnd && otherStart < end) {
      return {
        ok: false,
        conflict: {
          kind: 'overlap',
          message: `${describe(booking)} already has this slot.`,
          conflicting: booking,
        },
      }
    }

    // Buffer: candidate starts inside the gap after the other ends, or ends
    // inside the gap before the other starts.
    const gapAfter = start >= otherEnd && start < otherEnd + buffer
    const gapBefore = end <= otherStart && end > otherStart - buffer

    if (gapAfter || gapBefore) {
      return {
        ok: false,
        conflict: {
          kind: 'buffer',
          message:
            `${describe(booking)} is adjacent. Leave at least ` +
            `${options.bufferMinutes ?? DEFAULT_BUFFER_MINUTES} minutes for turnaround.`,
          conflicting: booking,
        },
      }
    }
  }

  return { ok: true, durationMinutes }
}

/**
 * Suggests free windows of the same duration on the same day, in 30-minute
 * steps, so a clash can offer a real alternative instead of a dead end.
 */
export function suggestAlternatives(
  candidate: { roomId: string; startsAt: string; endsAt: string },
  existing: ReadonlyArray<BookingWindow>,
  options: { bufferMinutes?: number; limit?: number; maxSuggestions?: number } = {},
): Array<{ startsAt: string; endsAt: string }> {
  const start = parseInstant(candidate.startsAt)
  const end = parseInstant(candidate.endsAt)
  if (start === null || end === null || end <= start) return []

  const duration = end - start
  const limit = options.limit ?? 8
  const dayStart = new Date(start)
  dayStart.setUTCHours(0, 0, 0, 0)

  const suggestions: Array<{ startsAt: string; endsAt: string }> = []

  for (let step = 0; step < 48 && suggestions.length < limit; step += 1) {
    const slotStart = dayStart.getTime() + step * 30 * 60_000
    const slotEnd = slotStart + duration
    const check = checkBooking(
      {
        roomId: candidate.roomId,
        startsAt: new Date(slotStart).toISOString(),
        endsAt: new Date(slotEnd).toISOString(),
      },
      existing,
      { bufferMinutes: options.bufferMinutes, enforceHours: true },
    )
    if (check.ok) {
      suggestions.push({
        startsAt: new Date(slotStart).toISOString(),
        endsAt: new Date(slotEnd).toISOString(),
      })
    }
  }

  return suggestions
}

function describe(booking: BookingWindow) {
  const label = booking.purpose ?? booking.reference
  const start = new Date(booking.startsAt)
  const end = new Date(booking.endsAt)
  const time = (d: Date) =>
    `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`

  return label
    ? `“${label}” (${time(start)}–${time(end)})`
    : `Another booking (${time(start)}–${time(end)})`
}

// -----------------------------------------------------------------------------
//  Cancellation policy
// -----------------------------------------------------------------------------

/** Hours before a confirmed booking that its own requester may release it. */
export const REQUESTER_CANCEL_LEAD_MINUTES = 120

export type CancelVerdict = { ok: true } | { ok: false; message: string }

/**
 * Whether the person who raised a booking may cancel it.
 *
 * A pending request can always be withdrawn. A confirmed booking can be
 * released by its requester until the lead time before it starts; closer than
 * that the office cancels, so a room is not freed at short notice with nobody
 * watching the door. Staff bypass this helper entirely.
 */
export function requesterCancelVerdict(
  booking: { status: BookingStatus; startsAt: string },
  nowMs: number,
  leadMinutes: number = REQUESTER_CANCEL_LEAD_MINUTES,
): CancelVerdict {
  if (booking.status === 'requested') return { ok: true }

  if (booking.status !== 'confirmed') {
    return { ok: false, message: 'Only a pending or confirmed booking can be cancelled.' }
  }

  const start = parseInstant(booking.startsAt)
  if (start === null) {
    return { ok: false, message: 'That booking could not be read.' }
  }

  if (start - nowMs >= leadMinutes * 60_000) return { ok: true }

  const hours = Math.round((leadMinutes / 60) * 10) / 10
  return {
    ok: false,
    message: `A confirmed booking can be released up to ${hours} hours before it starts. Ask the office to cancel this one.`,
  }
}