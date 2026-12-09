import { describe, expect, it } from 'vitest'

import {
  ANNUAL_QUOTA_DAYS,
  approvalChainFor,
  availableDays,
  canTransition,
  checkQuota,
  computeTotalDays,
  findOverlap,
  isFinal,
  type LeaveWindow,
  validateLeaveRequest,
} from '@/server/services/leave-policy'

const window = (
  id: string,
  startsOn: string,
  endsOn: string,
  status: LeaveWindow['status'] = 'approved',
): LeaveWindow => ({ id, startsOn, endsOn, status, reference: `CQST/LV/2026/000${id}` })

const balance = (used: number, pending = 0, entitled = ANNUAL_QUOTA_DAYS) => ({
  entitled,
  used,
  pending,
  carryForward: 0,
})

describe('computeTotalDays', () => {
  it('counts a single day as one', () => {
    expect(computeTotalDays({ startsOn: '2026-12-18', endsOn: '2026-12-18' })).toEqual({
      ok: true,
      days: 1,
    })
  })

  it('is inclusive of both endpoints', () => {
    expect(computeTotalDays({ startsOn: '2026-12-18', endsOn: '2026-12-20' })).toEqual({
      ok: true,
      days: 3,
    })
  })

  it('subtracts a half day at the start', () => {
    expect(
      computeTotalDays({
        startsOn: '2026-12-18',
        endsOn: '2026-12-20',
        halfDayStart: true,
      }),
    ).toEqual({ ok: true, days: 2.5 })
  })

  it('subtracts a half day at the end', () => {
    expect(
      computeTotalDays({
        startsOn: '2026-12-18',
        endsOn: '2026-12-20',
        halfDayEnd: true,
      }),
    ).toEqual({ ok: true, days: 2.5 })
  })

  it('treats a single half day as 0.5', () => {
    expect(
      computeTotalDays({
        startsOn: '2026-12-18',
        endsOn: '2026-12-18',
        halfDayStart: true,
      }),
    ).toEqual({ ok: true, days: 0.5 })
  })

  it('refuses both halves of one day, which is a full day', () => {
    const result = computeTotalDays({
      startsOn: '2026-12-18',
      endsOn: '2026-12-18',
      halfDayStart: true,
      halfDayEnd: true,
    })
    expect(result.ok).toBe(false)
  })

  it('refuses a reversed range', () => {
    const result = computeTotalDays({ startsOn: '2026-12-20', endsOn: '2026-12-18' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('reversed_range')
  })

  it('refuses an impossible date', () => {
    const result = computeTotalDays({ startsOn: '2026-02-30', endsOn: '2026-03-02' })
    expect(result.ok).toBe(false)
  })

  it('refuses a malformed date', () => {
    const result = computeTotalDays({ startsOn: '18-12-2026', endsOn: '2026-12-20' })
    expect(result.ok).toBe(false)
  })
})

describe('availableDays', () => {
  it('subtracts used and pending from the entitlement', () => {
    expect(availableDays(balance(12, 4))).toBe(14)
  })

  it('never counts carry-forward as used', () => {
    expect(availableDays({ entitled: 30, used: 30, pending: 0, carryForward: 5 })).toBe(5)
  })
})

describe('checkQuota', () => {
  it('allows a request inside the quota', () => {
    expect(checkQuota(balance(12, 4), 5).ok).toBe(true)
  })

  it('counts pending requests against the quota', () => {
    // 12 + 4 + 15 = 31 > 30, even though used + requested = 27.
    const result = checkQuota(balance(12, 4), 15)
    expect(result.ok).toBe(false)
  })

  it('states the arithmetic rather than saying "insufficient balance"', () => {
    const result = checkQuota(balance(28, 3), 5)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain('28 d used')
      expect(result.message).toContain('3 d pending')
      expect(result.message).toContain('5 d requested')
      expect(result.message).toContain('36 d')
      expect(result.message).toContain('30 d annual quota')
    }
  })

  it('honours carry-forward', () => {
    expect(
      checkQuota({ entitled: 30, used: 28, pending: 0, carryForward: 5 }, 5).ok,
    ).toBe(true)
  })

  it('allows exactly the remaining balance', () => {
    expect(checkQuota(balance(28, 0), 2).ok).toBe(true)
  })
})

describe('findOverlap', () => {
  const existing = [
    window('1', '2026-12-18', '2026-12-20', 'approved'),
    window('2', '2027-01-05', '2027-01-09', 'chair_review'),
    window('3', '2026-11-01', '2026-11-02', 'cancelled'),
  ]

  it('detects a direct overlap', () => {
    const hit = findOverlap(existing, { startsOn: '2026-12-19', endsOn: '2026-12-21' })
    expect(hit?.window.id).toBe('1')
  })

  it('detects containment', () => {
    expect(
      findOverlap(existing, { startsOn: '2026-12-18', endsOn: '2026-12-18' })?.window.id,
    ).toBe('1')
  })

  it('detects a pending request, not only approved ones', () => {
    expect(
      findOverlap(existing, { startsOn: '2027-01-06', endsOn: '2027-01-06' })?.window.id,
    ).toBe('2')
  })

  it('allows adjacent dates', () => {
    expect(findOverlap(existing, { startsOn: '2026-12-21', endsOn: '2026-12-22' })).toBeNull()
  })

  it('ignores a cancelled request', () => {
    expect(findOverlap(existing, { startsOn: '2026-11-01', endsOn: '2026-11-01' })).toBeNull()
  })

  it('ignores the request being edited', () => {
    expect(
      findOverlap(existing, {
        startsOn: '2026-12-18',
        endsOn: '2026-12-20',
        ignoreId: '1',
      }),
    ).toBeNull()
  })

  it('names the conflicting range in the message', () => {
    const hit = findOverlap(existing, { startsOn: '2026-12-19', endsOn: '2026-12-19' })
    expect(hit?.message).toMatch(/18 Dec to 20 Dec/)
  })
})

describe('validateLeaveRequest', () => {
  const base = {
    balance: balance(10, 0),
    existing: [] as LeaveWindow[],
    hasDocument: false,
  }

  it('accepts a valid casual request', () => {
    const result = validateLeaveRequest(
      { leaveType: 'casual', startsOn: '2026-12-18', endsOn: '2026-12-19' },
      base,
    )
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.days).toBe(2)
  })

  it('rejects a request above the per-instance cap', () => {
    const result = validateLeaveRequest(
      { leaveType: 'casual', startsOn: '2026-12-18', endsOn: '2026-12-22' },
      base,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((i) => i.code === 'over_instance_limit')).toBe(true)
    }
  })

  it('requires a certificate for medical leave over two days', () => {
    const result = validateLeaveRequest(
      { leaveType: 'medical', startsOn: '2026-12-18', endsOn: '2026-12-21' },
      base,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((i) => i.code === 'document_required')).toBe(true)
    }
  })

  it('does not require a certificate for two days of medical leave', () => {
    const result = validateLeaveRequest(
      { leaveType: 'medical', startsOn: '2026-12-18', endsOn: '2026-12-19' },
      base,
    )
    expect(result.ok).toBe(true)
  })

  it('rejects a half day that spans more than one date', () => {
    const result = validateLeaveRequest(
      {
        leaveType: 'half_day',
        startsOn: '2026-12-18',
        endsOn: '2026-12-19',
        halfDayStart: true,
      },
      base,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((i) => i.code === 'half_day_shape')).toBe(true)
    }
  })

  it('reports overlap and quota together', () => {
    const result = validateLeaveRequest(
      { leaveType: 'vacation', startsOn: '2026-12-19', endsOn: '2026-12-20' },
      {
        balance: balance(29, 0),
        existing: [window('9', '2026-12-18', '2026-12-20')],
        hasDocument: false,
      },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      const codes = result.issues.map((i) => i.code)
      expect(codes).toContain('overlap')
      expect(codes).toContain('exceeds_quota')
    }
  })

  it('enforces a per-type sub-cap when the caller supplies usage', () => {
    const result = validateLeaveRequest(
      { leaveType: 'casual', startsOn: '2026-12-18', endsOn: '2026-12-19' },
      { ...base, typeUsedDays: 11 },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((i) => i.code === 'over_sub_cap')).toBe(true)
    }
  })
})

describe('approval chain', () => {
  it('routes a scholar through the advisor and then the chair', () => {
    const chain = approvalChainFor('scholar')
    expect(chain.map((stage) => stage.role)).toEqual(['advisor', 'chair'])
  })

  it('routes a professor through the office and then the chair', () => {
    const chain = approvalChainFor('faculty')
    expect(chain.map((stage) => stage.role)).toEqual(['office', 'chair'])
  })

  it('always ends at the chair', () => {
    expect(approvalChainFor('scholar').at(-1)?.role).toBe('chair')
    expect(approvalChainFor('faculty').at(-1)?.role).toBe('chair')
  })
})

describe('transitions', () => {  it('allows the documented forward path', () => {
    expect(canTransition('draft', 'submitted')).toBe(true)
    expect(canTransition('submitted', 'advisor_review')).toBe(true)
    expect(canTransition('advisor_review', 'chair_review')).toBe(true)
    expect(canTransition('chair_review', 'approved')).toBe(true)
    expect(canTransition('approved', 'active')).toBe(true)
    expect(canTransition('active', 'completed')).toBe(true)
  })

  it('refuses editing an approved request back into review', () => {
    expect(canTransition('approved', 'chair_review')).toBe(false)
  })

  it('treats rejected and withdrawn as terminal', () => {
    expect(isFinal('rejected')).toBe(true)
    expect(isFinal('cancelled')).toBe(true)
    expect(isFinal('approved')).toBe(false)
  })
})
