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
 * ISO instant -> the value a `datetime-local` control expects, in IST.
 *
 * The control has no time-zone of its own, so the value is deliberately the
 * centre's wall clock rather than the browser's. A guest joining from another
 * zone still sees and enters the time printed on the notice.
 */
export function toDateTimeLocalValue(iso: string): string {
  const date = parse(iso)
  if (!date) return ''
  const parts = IST_DATE_TIME.formatToParts(date)
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

const LOCAL_INPUT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

/** `datetime-local` value (read as IST) -> ISO instant, or null when incomplete. */
export function isoFromLocalInput(value: string): string | null {
  if (!value) return null

  const normalised = value.length === 16 ? `${value}:00` : value
  const ms = LOCAL_INPUT.test(value)
    ? Date.parse(`${value}:00+05:30`)
    : Date.parse(normalised)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

// -----------------------------------------------------------------------------
//  IST day arithmetic for the room × day grid
// -----------------------------------------------------------------------------

const IST_OFFSET_MS = 330 * 60_000
const DAY_MS = 86_400_000

const IST_DATE_KEY = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Kolkata',
})

const IST_DATE_TIME = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Kolkata',
})

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function keyFromMs(ms: number): string {
  const shifted = new Date(ms + IST_OFFSET_MS)
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
}

/** `2026-12-18` for an instant, in IST. */
export function istDateKey(iso: string): string {
  const date = parse(iso)
  return date ? IST_DATE_KEY.format(date) : iso
}

/** Milliseconds at IST midnight for a `YYYY-MM-DD` key. */
export function istDateKeyMs(key: string): number {
  return Date.parse(`${key}T00:00:00+05:30`)
}

/** `Thursday, 18 December` for a date key. */
export function bookingDayFromKey(key: string): string {
  return bookingDay(`${key}T00:00:00+05:30`)
}

/** `Thu, 18 Dec` for a date key. */
export function bookingDayShortFromKey(key: string): string {
  return bookingDayShort(`${key}T00:00:00+05:30`)
}

export function addIstDays(key: string, days: number): string {
  return keyFromMs(istDateKeyMs(key) + days * DAY_MS)
}

export function todayIstKey(): string {
  return keyFromMs(Date.now())
}

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function normaliseIstDateKey(value: string | undefined): string | null {
  if (!value || !DATE_KEY_PATTERN.test(value)) return null
  const ms = istDateKeyMs(value)
  if (Number.isNaN(ms)) return null
  return keyFromMs(ms) === value ? value : null
}

/** Minutes after IST midnight, 0–1439. */
export function istMinutesOfDay(iso: string): number {
  const date = parse(iso)
  if (!date) return 0
  const parts = IST_DATE_TIME.formatToParts(date)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0)
  return hour * 60 + minute
}

/** The ISO instant for `minutes` after IST midnight on `key`. */
export function istInstant(key: string, minutes: number): string {
  return new Date(istDateKeyMs(key) + minutes * 60_000).toISOString()
}

