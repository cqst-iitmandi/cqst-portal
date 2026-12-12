import { CALENDAR_COPY } from './copy'
import { addDays, dayLabelShort, istDateKey, istTime } from './format'
import type { CalendarItem } from './types'

/**
 * Pure day-bucket helpers shared by the month grid, the week grid and the
 * agenda. A multi-day holiday must appear on every day it covers, while a
 * timed task belongs to the one IST day it falls on, so the bucketing lives in
 * one place instead of three slightly different loops.
 */

/** All-day entries lead their day; then chronological, then alphabetical. */
export function compareCalendarItems(a: CalendarItem, b: CalendarItem): number {
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1
  const byStart = Date.parse(a.startsAt) - Date.parse(b.startsAt)
  if (byStart !== 0) return byStart
  const byTitle = a.title.localeCompare(b.title)
  return byTitle !== 0 ? byTitle : a.id.localeCompare(b.id)
}

export function sortCalendarItems(
  items: ReadonlyArray<CalendarItem>,
): CalendarItem[] {
  return [...items].sort(compareCalendarItems)
}

/**
 * Every IST day an item occupies. Timed and all-day single-day items occupy
 * one day; an all-day item with `endsOnKey` occupies the inclusive range.
 * The cap keeps a malformed date range from generating unbounded cells; a real
 * holiday is never a third of a year.
 */
export function expandItemDays(item: CalendarItem): string[] {
  const start = istDateKey(item.startsAt)
  const end = item.endsOnKey

  if (!end || end <= start) return [start]

  const days: string[] = []
  let cursor = start
  for (let index = 0; index < 120 && cursor <= end; index += 1) {
    days.push(cursor)
    cursor = addDays(cursor, 1)
  }
  return days
}

/** IST day buckets for the month grid. */
export function groupItemsByDay(
  items: ReadonlyArray<CalendarItem>,
): Map<string, CalendarItem[]> {
  const groups = new Map<string, CalendarItem[]>()

  for (const item of items) {
    for (const key of expandItemDays(item)) {
      const bucket = groups.get(key)
      if (bucket) bucket.push(item)
      else groups.set(key, [item])
    }
  }

  for (const bucket of groups.values()) bucket.sort(compareCalendarItems)

  return groups
}

/** Items present on one day, ordered. Used by the week header's all-day row. */
export function itemsOnDay(
  items: ReadonlyArray<CalendarItem>,
  dayKey: string,
): CalendarItem[] {
  return items
    .filter((item) => expandItemDays(item).includes(dayKey))
    .sort(compareCalendarItems)
}

export interface CalendarDayGroup {
  key: string
  items: CalendarItem[]
}

/**
 * Agenda groups. A multi-day item is listed once, on its first day, with the
 * date range in its time column — repeating a two-week holiday on every row
 * would bury the days that have real work. An item that began before the
 * window is filed under the window's first day, so the agenda never opens on a
 * date the viewer did not ask for.
 */
export function groupByStartDay(
  items: ReadonlyArray<CalendarItem>,
  fromKey?: string,
): CalendarDayGroup[] {
  const groups: CalendarDayGroup[] = []

  for (const item of sortCalendarItems(items)) {
    const startKey = istDateKey(item.startsAt)
    const key = fromKey && startKey < fromKey ? fromKey : startKey
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(item)
    else groups.push({ key, items: [item] })
  }

  return groups
}

/** `18 – 22 Dec` for a range, `All day` for one day, `09:30` when timed. */
export function itemWhenLabel(item: CalendarItem): string {
  if (!item.allDay) return istTime(item.startsAt)

  const startKey = istDateKey(item.startsAt)
  const endKey = item.endsOnKey
  if (endKey && endKey > startKey) {
    return `${dayLabelShort(startKey)} – ${dayLabelShort(endKey)}`
  }
  return CALENDAR_COPY.allDay
}
