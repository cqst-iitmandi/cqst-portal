/**
 * Expanding a recurring hall booking into concrete occurrences.
 *
 * The database stores one row per occurrence (`hall_bookings`), with the first
 * row acting as the parent (`parent_booking_id` is null) and every later row
 * pointing at it. `recurrence_rule` / `recurrence_count` on the parent describe
 * the series; child rows carry `none` / `1`.
 *
 * Pure functions only: the booking form previews a series with the same code
 * the server uses to decide what to insert, so the two cannot disagree.
 */

export const RECURRENCE_RULES = ['none', 'daily', 'weekly', 'monthly'] as const

export type RecurrenceRule = (typeof RECURRENCE_RULES)[number]

/** Mirrors the `hall_bookings.recurrence_count` check in 0025. */
export const MAX_OCCURRENCES = 26

const IST_OFFSET_MS = 330 * 60_000
const DAY_MS = 86_400_000

export interface BookingOccurrence {
  startsAt: string
  endsAt: string
}

export interface RecurrenceInput {
  /** ISO instant of the first occurrence. */
  startsAt: string
  /** ISO instant of the first occurrence's end. */
  endsAt: string
  rule: RecurrenceRule
  /** Requested number of occurrences, parent included. */
  count: number
}

interface IstParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  millisecond: number
}

/** Read an instant as IST wall-clock parts (IST has no daylight saving). */
function istParts(ms: number): IstParts {
  const shifted = new Date(ms + IST_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    millisecond: shifted.getUTCMilliseconds(),
  }
}

/**
 * Add calendar months in IST, keeping the wall-clock time and clamping the day
 * to the target month (31 Jan + 1 month is 28/29 Feb, not 2/3 March).
 *
 * A fixed 30-day step would silently drift the day of the month, which is what
 * a "monthly" series must not do.
 */
function addIstMonths(ms: number, months: number): number {
  const parts = istParts(ms)
  const monthIndex = parts.month + months
  const year = parts.year + Math.floor(monthIndex / 12)
  const month = ((monthIndex % 12) + 12) % 12
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const day = Math.min(parts.day, daysInMonth)

  return (
    Date.UTC(
      year,
      month,
      day,
      parts.hour,
      parts.minute,
      parts.second,
      parts.millisecond,
    ) - IST_OFFSET_MS
  )
}

/**
 * Concrete occurrences for a booking request, in order.
 *
 * Returns `[]` when the window is unreadable or inverted; the caller already
 * validates that, so an empty list means "do not write anything".
 * `count` is clamped to the database limit and ignored for `none`.
 */
export function expandRecurrence(input: RecurrenceInput): BookingOccurrence[] {
  const startMs = Date.parse(input.startsAt)
  const endMs = Date.parse(input.endsAt)

  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return []
  }

  const rule = input.rule
  const requested = Number.isFinite(input.count) ? Math.trunc(input.count) : 1
  const count =
    rule === 'none' ? 1 : Math.min(Math.max(requested, 1), MAX_OCCURRENCES)
  const duration = endMs - startMs

  const occurrences: BookingOccurrence[] = []
  for (let index = 0; index < count; index += 1) {
    let occurrenceStart: number
    if (rule === 'monthly') {
      occurrenceStart = addIstMonths(startMs, index)
    } else if (rule === 'daily') {
      occurrenceStart = startMs + index * DAY_MS
    } else if (rule === 'weekly') {
      occurrenceStart = startMs + index * 7 * DAY_MS
    } else {
      occurrenceStart = startMs
    }

    occurrences.push({
      startsAt: new Date(occurrenceStart).toISOString(),
      endsAt: new Date(occurrenceStart + duration).toISOString(),
    })
  }

  return occurrences
}
