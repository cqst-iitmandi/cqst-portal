/**
 * What one calendar screen holds.
 *
 * Six tables answer different questions and carry different permissions, so
 * the page normalises all of them into one list before rendering. `source` is
 * the only thing the grids need to know: it picks the marker colour, the tag
 * and the legend entry. `private` marks an item the viewer alone may see, so a
 * personal task can never be described as centre-wide.
 */

export type CalendarSource =
  | 'event'
  | 'event-draft'
  | 'meeting'
  | 'booking'
  | 'hall-blocked'
  | 'holiday'
  | 'academic'
  | 'office'
  | 'group'
  | 'personal'

export interface CalendarItem {
  id: string
  source: CalendarSource
  title: string
  /** ISO instant. Date-only items sit at IST midnight. */
  startsAt: string
  /** Timed items only; `null` for an all-day item. */
  endsAt: string | null
  allDay: boolean
  /** Inclusive IST `YYYY-MM-DD` end for a multi-day all-day item. */
  endsOnKey: string | null
  /** Detail route: `/calendar/[slug]`, `/meetings/[id]`, `/tasks`, … */
  href: string
  /** Secondary line: venue, category or group. */
  detail: string | null
  /** True when only the viewer may see this entry. */
  private: boolean
}

export function itemEndsAt(item: CalendarItem): string {
  return item.endsAt ?? item.startsAt
}
