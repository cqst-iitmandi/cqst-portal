import { describe, expect, it } from 'vitest'

import { defaultExportRange, monthStartFor, nextDefaultRange } from '@/lib/export-range'
import { istTodayKey } from '@/lib/datetime'

/**
 * The custom export form's default range (audit 08 §3, §31).
 *
 * `toISOString().slice(0, 10)` is the UTC day: between 00:00 and 05:30 IST that
 * still names yesterday, so the default range ended a day early. The range is
 * now built from the IST day, and it follows the clock when a session crosses
 * midnight — without overwriting a range the person chose.
 */

describe('istTodayKey', () => {
  it('names the IST day, not the UTC day, just after midnight IST', () => {
    // 00:30 IST on 19 December is still 18 December in UTC.
    expect(istTodayKey(new Date('2026-12-18T19:00:00.000Z'))).toBe('2026-12-19')
  })

  it('names the same day at both ends of the IST working day', () => {
    expect(istTodayKey(new Date('2026-12-18T00:00:00.000Z'))).toBe('2026-12-18') // 05:30 IST
    expect(istTodayKey(new Date('2026-12-18T18:29:00.000Z'))).toBe('2026-12-18') // 23:59 IST
  })
})

describe('monthStartFor', () => {
  it('returns the first of the month', () => {
    expect(monthStartFor('2026-12-18')).toBe('2026-12-01')
    expect(monthStartFor('2026-12-01')).toBe('2026-12-01')
    expect(monthStartFor('2027-01-31')).toBe('2027-01-01')
  })

  it('returns an empty value for a malformed day', () => {
    expect(monthStartFor('')).toBe('')
    expect(monthStartFor('2026-12')).toBe('')
    expect(monthStartFor('18/12/2026')).toBe('')
  })
})

describe('defaultExportRange', () => {
  it('covers month-to-date, ending today', () => {
    expect(defaultExportRange('2026-12-18')).toEqual({
      from: '2026-12-01',
      to: '2026-12-18',
    })
  })

  it('is empty rather than wrong when the day is unusable', () => {
    expect(defaultExportRange('')).toEqual({ from: '', to: '' })
  })
})

describe('nextDefaultRange', () => {
  it('moves the defaults when the IST day changes and nothing was edited', () => {
    const previous = defaultExportRange('2026-12-18')
    expect(nextDefaultRange(previous, '2026-12-18', '2026-12-19')).toEqual({
      from: '2026-12-01',
      to: '2026-12-19',
    })
  })

  it('rolls the month start over on the 1st', () => {
    const previous = defaultExportRange('2026-12-31')
    expect(nextDefaultRange(previous, '2026-12-31', '2027-01-01')).toEqual({
      from: '2027-01-01',
      to: '2027-01-01',
    })
  })

  it('keeps a range the person has chosen', () => {
    const chosen = { from: '2026-11-01', to: '2026-11-30' }
    expect(nextDefaultRange(chosen, '2026-12-18', '2026-12-19')).toEqual(chosen)
  })

  it('keeps a half-edited range', () => {
    const edited = { from: '2026-12-01', to: '2026-12-10' }
    expect(nextDefaultRange(edited, '2026-12-18', '2026-12-19')).toEqual(edited)
  })

  it('does nothing when the day has not moved', () => {
    const previous = defaultExportRange('2026-12-18')
    expect(nextDefaultRange(previous, '2026-12-18', '2026-12-18')).toEqual(previous)
  })
})
