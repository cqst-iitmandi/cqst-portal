/**
 * Calendar arithmetic in IST.
 *
 * The centre is in Kamand, so a day bucket must not move with the viewer's
 * browser or with the server's time zone in production. India has no daylight
 * saving, which makes a fixed +05:30 offset exact and lets every grid cell be
 * computed from plain integer milliseconds.
 */

export const IST_OFFSET_MINUTES = 330
export const DAY_MS = 86_400_000

const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60_000
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** `2026-12-18` from an instant, in IST. */
export function istDateKey(iso: string): string {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? iso : keyFromMs(ms)
}

/** `09:30` from an instant, in IST. */
const TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function istTime(iso: string): string {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? iso : TIME.format(new Date(ms))
}

/** Minutes after IST midnight, 0–1439. */
export function istMinutes(iso: string): number {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return 0
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))

  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0)
  return hour * 60 + minute
}

/** Milliseconds at IST midnight for a `YYYY-MM-DD` key. */
export function dateKeyMs(key: string): number {
  return Date.parse(`${key}T00:00:00+05:30`)
}

/** A `YYYY-MM-DD` key for an instant already expressed in IST terms. */
function keyFromMs(ms: number): string {
  const shifted = new Date(ms + IST_OFFSET_MS)
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
}

export function addDays(key: string, days: number): string {
  return keyFromMs(dateKeyMs(key) + days * DAY_MS)
}

/** Monday-first, matching the academic week. */
export function startOfWeek(key: string): string {
  const weekday = new Date(dateKeyMs(key) + IST_OFFSET_MS).getUTCDay()
  return addDays(key, -((weekday + 6) % 7))
}

export function todayIst(): string {
  return keyFromMs(Date.now())
}

/** Validates a user-supplied `date` search param; `null` when unusable. */
export function normaliseDateKey(value: string | undefined): string | null {
  if (!value || !DATE_KEY.test(value)) return null
  const ms = dateKeyMs(value)
  if (Number.isNaN(ms)) return null
  return keyFromMs(ms) === value ? value : null
}

/** The ISO instant for `minutes` after IST midnight on `key`. */
export function istInstant(key: string, minutes: number): string {
  return new Date(dateKeyMs(key) + minutes * 60_000).toISOString()
}

export function istNowMinutes(): number {
  return istMinutes(new Date().toISOString())
}

export interface MonthDay {
  key: string
  day: number
  inMonth: boolean
  isToday: boolean
}

/** Six Monday-first weeks; five when the month fits, so rows never jump. */
export function monthGrid(anchorKey: string): MonthDay[][] {
  const [yearPart, monthPart] = anchorKey.split('-')
  const year = Number(yearPart)
  const month = Number(monthPart)
  if (!Number.isFinite(year) || !Number.isFinite(month)) return []

  const firstKey = keyFromMs(Date.UTC(year, month - 1, 1))
  const lastKey = keyFromMs(Date.UTC(year, month, 0))
  const gridStart = startOfWeek(firstKey)
  const gridEnd = addDays(startOfWeek(lastKey), 6)
  const today = todayIst()

  const weeks: MonthDay[][] = []
  let cursor = gridStart

  while (dateKeyMs(cursor) <= dateKeyMs(gridEnd)) {
    const week: MonthDay[] = []
    for (let index = 0; index < 7; index += 1) {
      const key = addDays(cursor, index)
      week.push({
        key,
        day: Number(key.slice(8, 10)),
        inMonth: key.slice(0, 7) === `${yearPart}-${monthPart}`,
        isToday: key === today,
      })
    }
    weeks.push(week)
    cursor = addDays(cursor, 7)
  }

  return weeks
}

const MONTH_LABEL = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  month: 'long',
  year: 'numeric',
})

const DAY_LONG = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})

const DAY_MEDIUM = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})

const WEEKDAY_SHORT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
})

export function monthLabel(key: string): string {
  return MONTH_LABEL.format(new Date(dateKeyMs(key)))
}

/** `Friday, 18 December`. */
export function dayLabel(key: string): string {
  return DAY_LONG.format(new Date(dateKeyMs(key)))
}

/** `Thu, 18 Dec`. */
export function dayLabelShort(key: string): string {
  return DAY_MEDIUM.format(new Date(dateKeyMs(key)))
}

export function weekdayShort(key: string): string {
  return WEEKDAY_SHORT.format(new Date(dateKeyMs(key)))
}

/** `8 – 14 December 2026`, widening when the week crosses a month. */
export function weekRangeLabel(weekStartKey: string): string {
  const endKey = addDays(weekStartKey, 6)
  const startMonth = monthLabel(weekStartKey)
  const endMonth = monthLabel(endKey)

  const startDay = Number(weekStartKey.slice(8, 10))
  const endDay = Number(endKey.slice(8, 10))

  if (startMonth === endMonth) {
    return `${startDay} – ${endDay} ${startMonth}`
  }

  const startShort = dayLabelShort(weekStartKey)
  const endShort = dayLabelShort(endKey)
  return `${startShort} ${weekStartKey.slice(0, 4)} – ${endShort} ${endKey.slice(0, 4)}`
}

export const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

/** Shared vertical scale for the week and room-day grids. */
export const HOUR_HEIGHT = 52
export const GRID_START_HOUR = 8
export const GRID_END_HOUR = 21
export const GRID_START_MINUTES = GRID_START_HOUR * 60
export const GRID_END_MINUTES = GRID_END_HOUR * 60
export const GRID_BODY_HEIGHT = ((GRID_END_MINUTES - GRID_START_MINUTES) / 60) * HOUR_HEIGHT

export function hourLabel(hour: number): string {
  return `${pad2(hour)}:00`
}

export function gridHours(): number[] {
  const hours: number[] = []
  for (let hour = GRID_START_HOUR; hour <= GRID_END_HOUR; hour += 1) hours.push(hour)
  return hours
}

export function minutesToPx(minutes: number): number {
  return ((minutes - GRID_START_MINUTES) / 60) * HOUR_HEIGHT
}

/** Minutes between two instants, for a block's minimum height. */
export function durationMinutes(startsAt: string, endsAt: string | null): number {
  const start = Date.parse(startsAt)
  const end = endsAt ? Date.parse(endsAt) : start + 30 * 60_000
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 30
  return Math.round((end - start) / 60_000)
}
