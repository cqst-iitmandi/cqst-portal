/**
 * Calendar formatting.
 *
 * Every rendering path pins `Asia/Kolkata`: the server may run in UTC in
 * production and on a laptop in IST, and a day group must not move between the
 * two. India has no daylight saving, which is what makes the fixed offset in
 * the event action exact.
 */

const IST = 'Asia/Kolkata'

function partsOf(
  formatter: Intl.DateTimeFormat,
  iso: string,
): Record<string, string> | null {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null

  const parts: Record<string, string> = {}
  for (const part of formatter.formatToParts(date)) parts[part.type] = part.value
  return parts
}

const DAY_KEY = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const DAY_CELL = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})

const LONG_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

const TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** `2026-12-10` for grouping. Not safe as a sort key across zones, only a bucket. */
export function dayKey(iso: string): string {
  const parts = partsOf(DAY_KEY, iso)
  if (!parts) return iso
  return `${parts['year'] ?? ''}-${parts['month'] ?? ''}-${parts['day'] ?? ''}`
}

export interface DayCell {
  weekday: string
  day: string
  month: string
}

/** The stacked date in the agenda gutter: `Thu` / `10` / `Dec`. */
export function dayCell(iso: string): DayCell {
  const parts = partsOf(DAY_CELL, iso)
  if (!parts) return { weekday: '', day: '—', month: '' }
  return {
    weekday: parts['weekday'] ?? '',
    day: parts['day'] ?? '',
    month: parts['month'] ?? '',
  }
}

/** `Thursday, 10 December 2026` — the detail page's long form. */
export function longDate(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : LONG_DATE.format(date)
}

/** `11:00` in 24-hour IST. */
export function timeLabel(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : TIME.format(date)
}

/**
 * `11:00 – 12:30`. A span that crosses midnight keeps only the start time in
 * the row; the detail page prints both dates.
 */
export function timeRange(
  startsAt: string,
  endsAt: string | null,
  allDay: boolean,
): string {
  if (allDay) return 'All day'
  const start = timeLabel(startsAt)
  if (!endsAt) return start
  if (dayKey(endsAt) !== dayKey(startsAt)) return start
  return `${start} – ${timeLabel(endsAt)}`
}

/** The detail page's "When" line: one date with a time, or a date span. */
export function whenLabel(
  startsAt: string,
  endsAt: string | null,
  allDay: boolean,
): string {
  if (!endsAt) {
    return allDay ? longDate(startsAt) : `${longDate(startsAt)} · ${timeLabel(startsAt)}`
  }

  if (dayKey(endsAt) === dayKey(startsAt)) {
    return allDay
      ? longDate(startsAt)
      : `${longDate(startsAt)} · ${timeRange(startsAt, endsAt, false)}`
  }

  return `${longDate(startsAt)} – ${longDate(endsAt)}`
}
