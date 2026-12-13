/**
 * The portal's single IST (Asia/Kolkata) date-time layer.
 *
 * The centre is in Kamand and India has no daylight saving, so a fixed +05:30
 * offset is exact. Every wall-clock label and every `datetime-local` value in
 * the application is read and rendered in IST, never in the server's or the
 * browser's zone: the production host runs in UTC, and a bare `new Date(...)`
 * on a zone-less form value silently shifts it by 5 h 30 min (audit 08 §3/§4).
 *
 * Conventions:
 *   - `parseInstant` / `parseIstLocalInput` return an ISO UTC instant string.
 *   - `format*` helpers render an instant (or a `YYYY-MM-DD` date) in IST.
 *   - `*DateKey` helpers return `YYYY-MM-DD` in IST, for day bucketing.
 *   - `istNow()` is only a named alias for the current instant; it does not
 *     change the zone of anything downstream.
 *
 * Pure functions only, so this module is safe in Server Components, route
 * handlers, Server Actions and Client Components.
 */

export const IST_TIME_ZONE = 'Asia/Kolkata'
export const IST_UTC_OFFSET = '+05:30'

type DateInput = string | Date | null | undefined

function parseInstant(value: DateInput): Date | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  const trimmed = value.trim()
  if (!trimmed) return null
  const ms = Date.parse(trimmed)
  return Number.isNaN(ms) ? null : new Date(ms)
}

const TIME_IST = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: IST_TIME_ZONE,
})

const HOUR_IST = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  hourCycle: 'h23',
  timeZone: IST_TIME_ZONE,
})

const DAY_MONTH_IST = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: IST_TIME_ZONE,
})

const DAY_LONG_IST = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: IST_TIME_ZONE,
})

const LONG_DATE_IST = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: IST_TIME_ZONE,
})

const DATE_STAMP_IST = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: IST_TIME_ZONE,
})

const DATE_TIME_STAMP_IST = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: IST_TIME_ZONE,
})

const DATE_KEY_IST = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: IST_TIME_ZONE,
})

const DATE_TIME_PARTS_IST = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: IST_TIME_ZONE,
})

/** The current instant. Named so call sites read as timezone-aware. */
export function istNow(): Date {
  return new Date()
}

/** `2026-12-18`, the IST calendar day of an instant or date key. */
export function istDateKey(value: DateInput): string {
  const date = parseInstant(value)
  return date ? DATE_KEY_IST.format(date) : typeof value === 'string' ? value : ''
}

/** `2026-12-18` for today in IST. */
export function istTodayKey(now: Date = istNow()): string {
  return istDateKey(now)
}

/** `09:30` in IST, or the raw value when it cannot be parsed. */
export function istTime(value: DateInput): string {
  const date = parseInstant(value)
  return date ? TIME_IST.format(date) : typeof value === 'string' ? value : ''
}

/** `9` for 09:xx IST; used for greetings and day buckets. */
export function istHour(value: DateInput = istNow()): number {
  const date = parseInstant(value)
  if (!date) return 0
  return Number(HOUR_IST.format(date))
}

/** `18 Dec`. */
export function istDayShort(value: DateInput): string {
  const date = parseInstant(value)
  return date ? DAY_MONTH_IST.format(date) : typeof value === 'string' ? value : ''
}

/** `{ day: '18', month: 'Dec' }` for a two-line date chip. */
export function istDayMonth(value: DateInput): { day: string; month: string } {
  const date = parseInstant(value)
  if (!date) return { day: '', month: '' }
  const parts = DAY_MONTH_IST.formatToParts(date)
  return {
    day: parts.find((part) => part.type === 'day')?.value ?? '',
    month: parts.find((part) => part.type === 'month')?.value ?? '',
  }
}

/** `Thursday, 18 December`. */
export function istDayLong(value: DateInput): string {
  const date = parseInstant(value)
  return date ? DAY_LONG_IST.format(date) : typeof value === 'string' ? value : ''
}

/** `Thursday, 18 December 2026`. */
export function istLongDate(value: DateInput = istNow()): string {
  const date = parseInstant(value)
  return date ? LONG_DATE_IST.format(date) : ''
}

/** `18 Dec 2026`. */
export function istDate(value: DateInput): string {
  const date = parseInstant(value)
  return date ? DATE_STAMP_IST.format(date) : typeof value === 'string' ? value : ''
}

/** `18 Dec 2026, 09:30`. */
export function istStamp(value: DateInput): string {
  const date = parseInstant(value)
  return date ? DATE_TIME_STAMP_IST.format(date) : typeof value === 'string' ? value : ''
}

const LOCAL_INPUT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/
const WITH_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i

/**
 * A `datetime-local` value read as IST -> ISO UTC instant, or `null`.
 *
 * `2026-12-18T09:00` becomes `2026-12-18T03:30:00.000Z`. Values that already
 * carry an offset (`Z`, `+05:30`) are honoured as-is so callers that pass an
 * instant do not get a second conversion.
 */
export function parseIstLocalInput(value: DateInput): string | null {
  if (value === null || value === undefined) return null
  const raw = value instanceof Date ? value.toISOString() : value.trim()
  if (!raw) return null

  if (WITH_ZONE.test(raw)) {
    const ms = Date.parse(raw)
    return Number.isNaN(ms) ? null : new Date(ms).toISOString()
  }

  if (!LOCAL_INPUT.test(raw)) return null
  const withSeconds = raw.length === 16 ? `${raw}:00` : raw
  const ms = Date.parse(`${withSeconds}${IST_UTC_OFFSET}`)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

/**
 * An ISO instant -> the value a `datetime-local` control expects, in IST.
 *
 * The control has no zone of its own, so this is deliberately the centre's
 * wall clock: a member travelling abroad still edits the time on the notice.
 */
export function toIstLocalInput(value: DateInput): string {
  const date = parseInstant(value)
  if (!date) return ''
  const parts = DATE_TIME_PARTS_IST.formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}
