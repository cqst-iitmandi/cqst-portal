import { describe, expect, it } from 'vitest'

import {
  cn,
  inclusiveDays,
  initialsOf,
  pluralise,
  referenceNumber,
  titleCase,
} from '@/lib/utils'

describe('cn', () => {
  it('returns an empty string when given nothing', () => {
    expect(cn()).toBe('')
  })

  it('joins plain class names', () => {
    expect(cn('px-2', 'py-1')).toBe('px-2 py-1')
  })

  it('lets the last conflicting Tailwind utility win', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4')
  })

  it('drops falsy and conditional entries from clsx', () => {
    const hidden = false
    expect(
      cn('text-ink', hidden && 'hidden', undefined, null, { 'font-bold': true }),
    ).toBe('text-ink font-bold')
  })

  it('accepts nested arrays', () => {
    expect(cn(['px-2', ['py-1']])).toBe('px-2 py-1')
  })
})

describe('referenceNumber', () => {
  it('formats the canonical leave plate', () => {
    expect(referenceNumber('LV', 2026, 42)).toBe('CQST/LV/2026/0042')
  })

  it('formats conference plates with the same shape', () => {
    expect(referenceNumber('CF', 2026, 17)).toBe('CQST/CF/2026/0017')
  })

  it('pads to a custom width', () => {
    expect(referenceNumber('REC', 2026, 42, 6)).toBe('CQST/REC/2026/000042')
  })

  it('pads serial zero rather than treating it as missing', () => {
    expect(referenceNumber('LV', 2026, 0)).toBe('CQST/LV/2026/0000')
  })

  it('does not truncate serials wider than the padding', () => {
    expect(referenceNumber('LV', 2026, 12345)).toBe('CQST/LV/2026/12345')
  })
})

describe('initialsOf', () => {
  it('takes the first letter of each word, uppercased', () => {
    expect(initialsOf('pavan varma')).toBe('PV')
  })

  it('stops at the default maximum of two', () => {
    expect(initialsOf('Dandu S N Venkata Pavan Raghavendra Varma')).toBe('DS')
  })

  it('honours an explicit maximum', () => {
    expect(initialsOf('Dandu S N Venkata Pavan', 3)).toBe('DSN')
  })

  it('trims repeated whitespace between words', () => {
    expect(initialsOf('  Ada   Lovelace  ')).toBe('AL')
  })

  it('handles a single-word name', () => {
    expect(initialsOf('Administrator')).toBe('A')
  })

  it('returns an empty string for blank input', () => {
    expect(initialsOf('   ')).toBe('')
    expect(initialsOf('')).toBe('')
  })
})

describe('inclusiveDays', () => {
  it('counts a single day as one', () => {
    expect(inclusiveDays('2026-01-01', '2026-01-01')).toBe(1)
  })

  it('counts both endpoints', () => {
    expect(inclusiveDays('2026-01-01', '2026-01-03')).toBe(3)
  })

  it('spans a year boundary', () => {
    expect(inclusiveDays('2026-12-31', '2027-01-01')).toBe(2)
  })

  it('includes the leap day', () => {
    expect(inclusiveDays('2028-02-27', '2028-03-01')).toBe(4)
  })

  it('returns zero for a reversed range', () => {
    expect(inclusiveDays('2026-01-03', '2026-01-01')).toBe(0)
  })

  it('returns zero for unparseable dates', () => {
    expect(inclusiveDays('not-a-date', '2026-01-01')).toBe(0)
    expect(inclusiveDays('2026-01-01', '')).toBe(0)
  })

  it('currently returns zero for half-day marker suffixes', () => {
    // Documented gap: utils.ts mentions optional half-day markers but the
    // implementation only accepts plain ISO dates. Half-day leave is a
    // policy/DB concern (0.5 day) and is not part of this helper yet.
    expect(inclusiveDays('2026-01-01:AM', '2026-01-01')).toBe(0)
  })
})

describe('pluralise', () => {
  it('keeps the singular for exactly one', () => {
    expect(pluralise(1, 'day')).toBe('1 day')
  })

  it('appends s by default', () => {
    expect(pluralise(0, 'day')).toBe('0 days')
    expect(pluralise(2, 'day')).toBe('2 days')
  })

  it('uses an explicit irregular plural', () => {
    expect(pluralise(2, 'entry', 'entries')).toBe('2 entries')
    expect(pluralise(1, 'entry', 'entries')).toBe('1 entry')
  })
})

describe('titleCase', () => {
  it('capitalises each word of a lowercase phrase', () => {
    expect(titleCase('casual leave')).toBe('Casual Leave')
  })

  it('treats underscores and hyphens as word separators', () => {
    expect(titleCase('LEAVE_request')).toBe('Leave Request')
    expect(titleCase('half-day')).toBe('Half Day')
  })

  it('normalises mixed case and repeated separators', () => {
    expect(titleCase('  research__VISIT  ')).toBe('Research Visit')
  })

  it('returns an empty string for empty input', () => {
    expect(titleCase('')).toBe('')
  })
})
