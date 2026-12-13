import { describe, expect, it } from 'vitest'

import {
  checkBooking,
  DEFAULT_BUFFER_MINUTES,
  requesterCancelVerdict,
  suggestAlternatives,
  type BookingWindow,
} from '@/server/services/booking-policy'

const HALL = 'common-hall'

/** `at(10, 30)` → 2026-12-18T10:30:00Z */
const at = (hour: number, minute = 0) =>
  `2026-12-18T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`

const booking = (
  id: string,
  startHour: number,
  endHour: number,
  overrides: Partial<BookingWindow> = {},
): BookingWindow => ({
  id,
  roomId: HALL,
  startsAt: at(startHour),
  endsAt: at(endHour),
  status: 'confirmed',
  ...overrides,
})

const existing = [
  booking('a', 10, 11, { purpose: 'Quantum Optics group' }),
  booking('b', 14, 16, { purpose: 'PhD defence' }),
  booking('cancelled', 12, 13, { status: 'cancelled' }),
]

const check = (sh: number, sm: number, eh: number, em: number) =>
  checkBooking({ roomId: HALL, startsAt: at(sh, sm), endsAt: at(eh, em) }, existing, {
    enforceHours: false,
  })

describe('checkBooking', () => {
  it('accepts a free slot', () => {
    expect(check(11, 30, 12, 0).ok).toBe(true)
  })
  it('rejects a direct overlap', () => {
    const result = check(10, 30, 11, 30)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.conflict.kind).toBe('overlap')
  })

  it('names the conflicting booking so the user knows who to talk to', () => {
    const result = check(10, 0, 11, 0)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.conflict.message).toContain('Quantum Optics group')
      expect(result.conflict.message).toContain('10:00–11:00')
    }
  })

  it('rejects a booking that starts inside the turnaround buffer', () => {
    const result = check(11, 0, 11, 6) // 6 minutes after the 10–11 booking
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.conflict.kind).toBe('buffer')
  })

  it('accepts a booking once the full buffer has elapsed', () => {
    expect(check(11, DEFAULT_BUFFER_MINUTES, 12, 0).ok).toBe(true)
  })

  it('ignores a cancelled booking', () => {
    expect(check(12, 0, 12, 30).ok).toBe(true)
  })

  it('ignores another room', () => {
    const result = checkBooking(
      {
        roomId: 'seminar-room',
        startsAt: at(10),
        endsAt: at(11),
      },
      existing,
      { enforceHours: false },
    )
    expect(result.ok).toBe(true)
  })

  it('rejects a window that ends before it starts', () => {
    const result = check(12, 0, 11, 0)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.conflict.kind).toBe('invalid_window')
  })

  it('rejects a malformed instant', () => {
    const result = checkBooking(
      { roomId: HALL, startsAt: 'not-a-date', endsAt: at(11) },
      existing,
    )
    expect(result.ok).toBe(false)
  })

  it('enforces opening hours when asked', () => {
    const result = checkBooking(
      { roomId: HALL, startsAt: at(6), endsAt: at(7) },
      [],
      { enforceHours: true },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.conflict.kind).toBe('outside_hours')
  })

  it('reports the duration for a valid slot', () => {
    const result = check(17, 0, 18, 30)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.durationMinutes).toBe(90)
  })
})

describe('suggestAlternatives', () => {
  it('offers free slots on the same day', () => {
    const suggestions = suggestAlternatives(
      { roomId: HALL, startsAt: at(10), endsAt: at(11) },
      existing,
      { limit: 4 },
    )
    expect(suggestions.length).toBeGreaterThan(0)
    for (const slot of suggestions) {
      const clash = checkBooking({ roomId: HALL, ...slot }, existing, {
        enforceHours: false,
      })
      expect(clash.ok).toBe(true)
    }
  })

  it('returns nothing for an invalid window', () => {
    expect(
      suggestAlternatives(
        { roomId: HALL, startsAt: at(11), endsAt: at(10) },
        existing,
      ),
    ).toEqual([])
  })
})


describe('requesterCancelVerdict', () => {
  const start = '2026-12-18T10:00:00.000Z'
  const twoHoursBefore = Date.parse(start) - 2 * 60 * 60 * 1000

  it('lets a requester withdraw a pending request at any time', () => {
    expect(requesterCancelVerdict({ status: 'requested', startsAt: start }, twoHoursBefore)).toEqual({
      ok: true,
    })
  })

  it('lets a requester release a confirmed booking before the lead time', () => {
    expect(
      requesterCancelVerdict({ status: 'confirmed', startsAt: start }, twoHoursBefore - 60_000),
    ).toEqual({ ok: true })
  })

  it('refuses a confirmed booking inside the lead time', () => {
    const verdict = requesterCancelVerdict(
      { status: 'confirmed', startsAt: start },
      twoHoursBefore + 60_000,
    )
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.message).toContain('up to 2 hours')
  })

  it('refuses a booking that is already closed', () => {
    expect(
      requesterCancelVerdict({ status: 'cancelled', startsAt: start }, twoHoursBefore).ok,
    ).toBe(false)
  })
})
