/**
 * The two things a centre calendar holds.
 *
 * Events and meetings live in separate tables with different permissions, so
 * the page normalises both into one list before rendering. The `kind`
 * discriminant is what gives meetings their gold treatment and their own tag;
 * nothing else in the grid needs to know which table a row came from.
 */

export interface CalendarItemBase {
  id: string
  title: string
  startsAt: string
  /** Events may have no end; meetings always do. */
  endsAt: string | null
  /** Detail route: `/calendar/[slug]` or `/meetings/[id]`. */
  href: string
}

export interface CalendarEventItem extends CalendarItemBase {
  kind: 'event'
  eventKind: string
  location: string | null
  allDay: boolean
  status: string
}

export interface CalendarMeetingItem extends CalendarItemBase {
  kind: 'meeting'
  place: string | null
  joinUrl: string | null
}

export type CalendarItem = CalendarEventItem | CalendarMeetingItem

export function itemEndsAt(item: CalendarItem): string {
  return item.endsAt ?? item.startsAt
}

export function itemDurationMinutes(item: CalendarItem): number {
  const start = Date.parse(item.startsAt)
  const end = Date.parse(itemEndsAt(item))
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 30
  return Math.round((end - start) / 60_000)
}

/** A one-line place or audience note for agenda rows. */
export function itemPlace(item: CalendarItem): string | null {
  if (item.kind === 'event') return item.location
  return item.place
}
