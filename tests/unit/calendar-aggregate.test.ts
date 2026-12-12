import { describe, expect, it } from 'vitest'

import {
  expandItemDays,
  groupByStartDay,
  groupItemsByDay,
  itemWhenLabel,
  sortCalendarItems,
} from '@/components/calendar/aggregate'
import { istDateKey } from '@/components/calendar/format'
import type { CalendarItem } from '@/components/calendar/types'

/** An ISO instant at a given IST wall-clock time. */
const ist = (date: string, time = '10:00'): string =>
  new Date(`${date}T${time}:00+05:30`).toISOString()

function item(overrides: Partial<CalendarItem> = {}): CalendarItem {
  return {
    id: 'a1',
    source: 'event',
    title: 'Talk',
    startsAt: ist('2026-12-18'),
    endsAt: ist('2026-12-18', '11:00'),
    allDay: false,
    endsOnKey: null,
    href: '/calendar/talk',
    detail: null,
    private: false,
    ...overrides,
  }
}

describe('expandItemDays', () => {
  it('puts a timed item on its one IST day', () => {
    expect(expandItemDays(item())).toEqual(['2026-12-18'])
  })

  it('puts a just-after-midnight instant on the IST day, not the UTC day', () => {
    // 00:30 IST on the 19th is still the 18th in UTC; the grid must use IST.
    const early = item({ startsAt: ist('2026-12-19', '00:30') })
    expect(expandItemDays(early)).toEqual(['2026-12-19'])
  })

  it('spreads a multi-day holiday across every inclusive day', () => {
    const holiday = item({
      source: 'holiday',
      allDay: true,
      endsAt: null,
      startsAt: ist('2026-12-18', '00:00'),
      endsOnKey: '2026-12-21',
    })

    expect(expandItemDays(holiday)).toEqual([
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
    ])
  })

  it('ignores a reversed range instead of looping', () => {
    const broken = item({ allDay: true, endsOnKey: '2026-12-01' })
    expect(expandItemDays(broken)).toEqual(['2026-12-18'])
  })
})

describe('groupItemsByDay', () => {
  it('buckets each day and leads with all-day entries', () => {
    const holiday = item({
      id: 'h1',
      source: 'holiday',
      title: 'Winter break',
      allDay: true,
      endsAt: null,
      startsAt: ist('2026-12-19', '00:00'),
      endsOnKey: '2026-12-20',
    })
    const talk = item({ id: 'e1', startsAt: ist('2026-12-19', '15:00') })
    const groups = groupItemsByDay([talk, holiday])

    expect(groups.get('2026-12-19')?.map((entry) => entry.id)).toEqual(['h1', 'e1'])
    expect(groups.get('2026-12-20')?.map((entry) => entry.id)).toEqual(['h1'])
    expect(groups.has('2026-12-18')).toBe(false)
  })
})

describe('sortCalendarItems', () => {
  it('orders all-day first, then by start, then by title', () => {
    const evening = item({ id: 'eve', startsAt: ist('2026-12-18', '18:00') })
    const morning = item({ id: 'morn', startsAt: ist('2026-12-18', '09:00') })
    const allDay = item({ id: 'day', allDay: true, startsAt: ist('2026-12-18', '00:00') })

    expect(sortCalendarItems([evening, allDay, morning]).map((e) => e.id)).toEqual([
      'day',
      'morn',
      'eve',
    ])
  })
})

describe('groupByStartDay', () => {
  it('lists a multi-day item once, on its first day', () => {
    const holiday = item({
      id: 'h1',
      source: 'holiday',
      title: 'Winter break',
      allDay: true,
      endsAt: null,
      startsAt: ist('2026-12-19', '00:00'),
      endsOnKey: '2026-12-21',
    })
    const talk = item({ id: 'e1', startsAt: ist('2026-12-20', '11:00') })
    const groups = groupByStartDay([holiday, talk])

    expect(groups.map((group) => group.key)).toEqual(['2026-12-19', '2026-12-20'])
    expect(groups[0]?.items.map((entry) => entry.id)).toEqual(['h1'])
    expect(groups[1]?.items.map((entry) => entry.id)).toEqual(['e1'])
  })

  it('files an item that began before the window under the window start', () => {
    const holiday = item({
      id: 'h1',
      source: 'holiday',
      allDay: true,
      endsAt: null,
      startsAt: ist('2026-12-01', '00:00'),
      endsOnKey: '2026-12-21',
    })
    const groups = groupByStartDay([holiday], '2026-12-13')

    expect(groups).toHaveLength(1)
    expect(groups[0]?.key).toBe('2026-12-13')
  })
})

describe('itemWhenLabel', () => {
  it('shows the clock time for a timed item', () => {
    expect(itemWhenLabel(item())).toBe('10:00')
  })

  it('shows "All day" for a single all-day item', () => {
    const holiday = item({
      allDay: true,
      startsAt: ist('2026-12-18', '00:00'),
      endsAt: null,
    })
    expect(itemWhenLabel(holiday)).toBe('All day')
  })

  it('shows the inclusive range for a multi-day item', () => {
    const holiday = item({
      allDay: true,
      startsAt: ist('2026-12-18', '00:00'),
      endsAt: null,
      endsOnKey: '2026-12-21',
    })
    const label = itemWhenLabel(holiday)

    expect(label).toContain('18 Dec')
    expect(label).toContain('21 Dec')
  })
})

describe('istDateKey', () => {
  it('reads a date-only instant as the IST day', () => {
    expect(istDateKey(ist('2026-12-18', '00:00'))).toBe('2026-12-18')
  })
})
