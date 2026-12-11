import { describe, expect, it } from 'vitest'

import { expandRecurrence, MAX_OCCURRENCES } from '@/components/bookings/recurrence'

/** `2026-01-31T10:00:00+05:30` → an ISO instant at 10:00 IST. */
const ist = (date: string, time = '10:00') => new Date(`${date}T${time}:00+05:30`).toISOString()

const expand = (
  rule: 'none' | 'daily' | 'weekly' | 'monthly',
  count: number,
  startsAt = ist('2026-12-18'),
  endsAt = ist('2026-12-18', '11:30'),
) => expandRecurrence({ startsAt, endsAt, rule, count })

describe('expandRecurrence', () => {
  it('returns a single occurrence for a one-time booking', () => {
    const occurrences = expand('none', 6)
    expect(occurrences).toHaveLength(1)
    expect(occurrences[0]?.startsAt).toBe(ist('2026-12-18'))
  })

  it('keeps the same duration on every daily occurrence', () => {
    const occurrences = expand('daily', 3)
    expect(occurrences).toHaveLength(3)
    for (const occurrence of occurrences) {
      expect(Date.parse(occurrence.endsAt) - Date.parse(occurrence.startsAt)).toBe(
        90 * 60_000,
      )
    }
  })

  it('steps daily occurrences by one day at the same IST wall clock', () => {
    const occurrences = expand('daily', 3)
    expect(occurrences.map((occurrence) => occurrence.startsAt)).toEqual([
      ist('2026-12-18'),
      ist('2026-12-19'),
      ist('2026-12-20'),
    ])
  })

  it('steps weekly occurrences by seven days', () => {
    const occurrences = expand('weekly', 3)
    expect(occurrences.map((occurrence) => occurrence.startsAt)).toEqual([
      ist('2026-12-18'),
      ist('2026-12-25'),
      ist('2027-01-01'),
    ])
  })

  it('steps monthly occurrences by calendar month, clamping short months', () => {
    const occurrences = expand(
      'monthly',
      4,
      ist('2026-01-31'),
      ist('2026-01-31', '12:00'),
    )

    expect(occurrences.map((occurrence) => occurrence.startsAt)).toEqual([
      ist('2026-01-31'),
      ist('2026-02-28'),
      ist('2026-03-31'),
      ist('2026-04-30'),
    ])
  })

  it('clamps a monthly series to 29 February in a leap year', () => {
    const occurrences = expand(
      'monthly',
      2,
      ist('2028-01-31'),
      ist('2028-01-31', '12:00'),
    )

    expect(occurrences[1]?.startsAt).toBe(ist('2028-02-29'))
  })

  it('clamps the requested count to the database limit and to at least one', () => {
    expect(expand('daily', 0)).toHaveLength(1)
    expect(expand('daily', 100)).toHaveLength(MAX_OCCURRENCES)
  })

  it('returns nothing for an unreadable or inverted window', () => {
    expect(expandRecurrence({
      startsAt: 'not-a-date',
      endsAt: ist('2026-12-18'),
      rule: 'daily',
      count: 2,
    })).toEqual([])

    expect(expand('daily', 2, ist('2026-12-18'), ist('2026-12-18', '09:00'))).toEqual([])
  })
})
