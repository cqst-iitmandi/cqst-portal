import { describe, expect, it } from 'vitest'

import {
  istDate,
  istDateKey,
  istDayMonth,
  istDayShort,
  istHour,
  istLongDate,
  istStamp,
  istTime,
  parseIstLocalInput,
  toIstLocalInput,
} from '@/lib/datetime'

describe('parseIstLocalInput', () => {
  it('reads a datetime-local value as the centre wall clock', () => {
    expect(parseIstLocalInput('2026-12-18T09:00')).toBe('2026-12-18T03:30:00.000Z')
  })

  it('reads an evening value without rolling the UTC day', () => {
    // Audit 05 P1-1: 20:00 IST is 14:30Z, not 20:00Z.
    expect(parseIstLocalInput('2026-12-18T20:00')).toBe('2026-12-18T14:30:00.000Z')
  })

  it('accepts seconds and rejects incomplete values', () => {
    expect(parseIstLocalInput('2026-12-18T09:00:30')).toBe('2026-12-18T03:30:30.000Z')
    expect(parseIstLocalInput('2026-12-18')).toBeNull()
    expect(parseIstLocalInput('18/12/2026 09:00')).toBeNull()
    expect(parseIstLocalInput('not-a-date')).toBeNull()
    expect(parseIstLocalInput('')).toBeNull()
    expect(parseIstLocalInput(undefined)).toBeNull()
  })

  it('honours an instant that already carries an offset', () => {
    expect(parseIstLocalInput('2026-12-18T03:30:00.000Z')).toBe(
      '2026-12-18T03:30:00.000Z',
    )
    expect(parseIstLocalInput('2026-12-18T09:00:00+05:30')).toBe(
      '2026-12-18T03:30:00.000Z',
    )
  })
})

describe('IST formatting', () => {
  it('buckets a late-evening UTC instant into the next IST day', () => {
    const instant = '2026-12-18T18:45:00.000Z'
    expect(istDateKey(instant)).toBe('2026-12-19')
    expect(istTime(instant)).toBe('00:15')
    expect(istDayShort(instant)).toBe('19 Dec')
    expect(istDayMonth(instant)).toEqual({ day: '19', month: 'Dec' })
  })

  it('round-trips a stored due date as the wall clock that was entered', () => {
    const stored = parseIstLocalInput('2026-12-18T20:00')
    expect(stored).not.toBeNull()
    expect(istStamp(stored)).toBe('18 Dec 2026, 20:00')
    expect(toIstLocalInput(stored)).toBe('2026-12-18T20:00')
    expect(istDate(stored)).toBe('18 Dec 2026')
  })

  it('derives the greeting hour in IST, not from the host zone', () => {
    // 18:30Z is 00:00 IST; 20:30Z is 02:00 IST.
    expect(istHour('2026-12-13T18:30:00.000Z')).toBe(0)
    expect(istHour('2026-12-13T20:30:00.000Z')).toBe(2)
    expect(istHour('2026-12-13T13:00:00.000Z')).toBe(18)
  })

  it('renders the long header date in IST', () => {
    expect(istLongDate('2026-12-13T00:00:00.000Z')).toBe('Sunday, 13 December 2026')
  })

  it('returns the raw value when it cannot be parsed', () => {
    expect(istDate('not-a-date')).toBe('not-a-date')
    expect(toIstLocalInput('not-a-date')).toBe('')
  })
})
