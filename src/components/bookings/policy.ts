import {
  checkBooking,
  suggestAlternatives,
  type BookingConflict,
  type BookingWindow,
} from '@/server/services/booking-policy'

import { bookingTime } from './format'

/**
 * Shared by the booking form (browser) and `createBooking` (server).
 *
 * The pre-flight check and the authoritative check must give the same answer,
 * so both run this module. `booking-policy` itself stays the source of truth for
 * overlap, turnaround and office hours.
 */

/** The hall is in India; office hours are assessed on IST, not UTC. */
export const HALL_UTC_OFFSET_MINUTES = 330

export interface SlotSuggestion {
  startsAt: string
  endsAt: string
}

export interface SlotEvaluation {
  ok: boolean
  message: string | null
  suggestions: SlotSuggestion[]
}

function describeConflict(conflict: BookingConflict, bufferMinutes: number): string {
  const other = conflict.conflicting

  if (other && (conflict.kind === 'overlap' || conflict.kind === 'buffer')) {
    const label = other.purpose ?? other.reference ?? 'Another booking'
    const window = `${bookingTime(other.startsAt)}–${bookingTime(other.endsAt)}`

    if (conflict.kind === 'overlap') {
      return `“${label}” already has this room from ${window}.`
    }

    return `“${label}” sits next to that slot (${window}). Leave at least ${bufferMinutes} minutes for turnaround.`
  }

  return conflict.message
}

/**
 * Free windows of the same length on the same IST day, earliest first.
 *
 * `suggestAlternatives` steps in 30-minute increments but its office-hours test
 * assumes UTC, which hides the Indian morning. We scan the IST day ourselves and
 * keep `suggestAlternatives` only as a top-up, so a busy afternoon still offers
 * later options.
 */
export function suggestSlots(
  candidate: { roomId: string; startsAt: string; endsAt: string },
  existing: ReadonlyArray<BookingWindow>,
  bufferMinutes: number,
  limit = 4,
): SlotSuggestion[] {
  const start = Date.parse(candidate.startsAt)
  const end = Date.parse(candidate.endsAt)
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return []

  const duration = end - start
  const seen = new Set<number>()
  const suggestions: SlotSuggestion[] = []
  const now = Date.now()

  const istDay = new Date(start + HALL_UTC_OFFSET_MINUTES * 60_000)
  const istMidnight =
    Date.UTC(istDay.getUTCFullYear(), istDay.getUTCMonth(), istDay.getUTCDate()) -
    HALL_UTC_OFFSET_MINUTES * 60_000

  for (let step = 0; step < 48 && suggestions.length < limit; step += 1) {
    const slotStart = istMidnight + step * 30 * 60_000
    if (slotStart < now || seen.has(slotStart)) continue

    const verdict = checkBooking(
      {
        roomId: candidate.roomId,
        startsAt: new Date(slotStart).toISOString(),
        endsAt: new Date(slotStart + duration).toISOString(),
      },
      existing,
      { bufferMinutes, timeZoneOffsetMinutes: HALL_UTC_OFFSET_MINUTES },
    )

    if (!verdict.ok) continue

    seen.add(slotStart)
    suggestions.push({
      startsAt: new Date(slotStart).toISOString(),
      endsAt: new Date(slotStart + duration).toISOString(),
    })
  }

  if (suggestions.length < limit) {
    for (const slot of suggestAlternatives(candidate, existing, {
      bufferMinutes,
      limit: limit - suggestions.length,
    })) {
      const slotStart = Date.parse(slot.startsAt)
      if (Number.isNaN(slotStart) || seen.has(slotStart) || slotStart < now) {
        continue
      }

      // `suggestAlternatives` checks hours against UTC, so a late slot can be
      // outside the IST day. Re-check every top-up on the real clock.
      const verdict = checkBooking(
        {
          roomId: candidate.roomId,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
        },
        existing,
        { bufferMinutes, timeZoneOffsetMinutes: HALL_UTC_OFFSET_MINUTES },
      )
      if (!verdict.ok) continue

      seen.add(slotStart)
      suggestions.push(slot)
    }
  }

  return suggestions
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
    .slice(0, limit)
}

export function evaluateSlot(
  candidate: { roomId: string; startsAt: string; endsAt: string },
  existing: ReadonlyArray<BookingWindow>,
  bufferMinutes: number,
): SlotEvaluation {
  const result = checkBooking(candidate, existing, {
    bufferMinutes,
    timeZoneOffsetMinutes: HALL_UTC_OFFSET_MINUTES,
  })

  if (result.ok) {
    return { ok: true, message: null, suggestions: [] }
  }

  return {
    ok: false,
    message: describeConflict(result.conflict, bufferMinutes),
    suggestions: suggestSlots(candidate, existing, bufferMinutes),
  }
}
