/**
 * Booking time formatting.
 *
 * The hall is in Kamand, so every wall-clock label is rendered in IST no matter
 * where the browser or server sits. Pure functions only: this module is shared
 * by Server Components and the client form.
 */

const TIME_IST = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Kolkata',
})

const DAY_LONG_IST = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'Asia/Kolkata',
})

const DAY_SHORT_IST = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Kolkata',
})

const DATE_KEY_IST = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Kolkata',
})

const STAMP_IST = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Kolkata',
})

function parse(iso: string): Date | null {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? null : new Date(ms)
}

/** `09:30` in IST, or the raw value when it cannot be parsed. */
export function bookingTime(iso: string): string {
  const date = parse(iso)
  return date ? TIME_IST.format(date) : iso
}

/** `Thursday, 18 December` in IST. */
export function bookingDay(iso: string): string {
  const date = parse(iso)
  return date ? DAY_LONG_IST.format(date) : iso
}

/** `Thu, 18 Dec` in IST. */
export function bookingDayShort(iso: string): string {
  const date = parse(iso)
  return date ? DAY_SHORT_IST.format(date) : iso
}

/** `2026-12-18`, used to group rows into days. */
export function bookingDateKey(iso: string): string {
  const date = parse(iso)
  return date ? DATE_KEY_IST.format(date) : iso
}

/** `18 Dec 2026, 09:30` in IST. */
export function bookingStamp(iso: string): string {
  const date = parse(iso)
  return date ? STAMP_IST.format(date) : iso
}

/** `09:30–11:00`. */
export function bookingTimeRange(startsAt: string, endsAt: string): string {
  return `${bookingTime(startsAt)}–${bookingTime(endsAt)}`
}

export function bookingDurationMinutes(startsAt: string, endsAt: string): number | null {
  const start = Date.parse(startsAt)
  const end = Date.parse(endsAt)
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null
  return Math.round((end - start) / 60_000)
}

/**
 * ISO instant -> the value a `datetime-local` control expects.
 *
 * The control reads and writes in the browser's own zone; `toISOString()`
 * converts back to an instant on the way out.
 */
export function toDateTimeLocalValue(iso: string): string {
  const date = parse(iso)
  if (!date) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  ].join('T')
}

/** `datetime-local` value -> ISO instant, or null when incomplete. */
export function isoFromLocalInput(value: string): string | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}
