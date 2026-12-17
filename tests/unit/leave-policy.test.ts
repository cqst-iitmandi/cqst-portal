import { describe, expect, it } from 'vitest'

import {
  ANNUAL_QUOTA_DAYS,
  adjustSaturdayHoliday,
  academicHalfFor,
  academicYearFor,
  approvalChainFor,
  availableDays,
  canTransition,
  checkAdvanceNotice,
  checkClubbing,
  checkContinuousStretch,
  checkQuota,
  computeBridgeExemption,
  computeTotalDays,
  findOverlap,
  isFinal,
  LEAVE_TYPES,
  leaveRequestSchema,
  leaveTypesForRoles,
  type LeaveWindow,
  proratedEntitlement,
  sanctioningAuthorityFor,
  validateLeaveRequest,
} from '@/server/services/leave-policy'

const window = (
  id: string,
  startsOn: string,
  endsOn: string,
  status: LeaveWindow['status'] = 'approved',
  extra: Partial<LeaveWindow> = {},
): LeaveWindow => ({
  id,
  startsOn,
  endsOn,
  status,
  reference: `CQST/LV/2026/000${id}`,
  ...extra,
})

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

describe('academic calendar (IIT Mandi Clause 3: 1 August – 31 July)', () => {
  it('switches academic year on August 1 rather than July 1', () => {
    expect(academicYearFor(new Date('2026-07-31T00:00:00Z'))).toBe('2025-26')
    expect(academicYearFor(new Date('2026-08-01T00:00:00Z'))).toBe('2026-27')
    expect(academicYearFor(new Date('2027-01-31T00:00:00Z'))).toBe('2026-27')
    expect(academicYearFor(new Date('2027-07-31T00:00:00Z'))).toBe('2026-27')
  })

  it('splits the academic year into H1 (Aug–Jan) and H2 (Feb–Jul)', () => {
    expect(academicHalfFor('2026-08-01')).toBe(1)
    expect(academicHalfFor('2026-12-15')).toBe(1)
    expect(academicHalfFor('2027-01-31')).toBe(1)
    expect(academicHalfFor('2027-02-01')).toBe(2)
    expect(academicHalfFor('2027-07-31')).toBe(2)
  })

  it('computes pro-rata entitlement across null, prior, mid-AY and post-AY dates', () => {
    expect(proratedEntitlement(null, '2026-27')).toBe(30)
    expect(proratedEntitlement('2025-09-01', '2026-27')).toBe(30)
    expect(proratedEntitlement('2026-08-01', '2026-27')).toBe(30)
    expect(proratedEntitlement('2027-08-05', '2026-27')).toBe(0)

    const midYear = proratedEntitlement('2027-02-01', '2026-27')
    expect(midYear).toBeGreaterThanOrEqual(14)
    expect(midYear).toBeLessThanOrEqual(16)
    expect((midYear * 2) % 1).toBe(0)
  })
})

describe('sanctioningAuthorityFor (Clause 15)', () => {
  it('assigns Chairperson for personal, casual and vacation', () => {
    expect(sanctioningAuthorityFor('personal')).toBe('chair')
    expect(sanctioningAuthorityFor('casual')).toBe('chair')
    expect(sanctioningAuthorityFor('vacation')).toBe('chair')
  })

  it('assigns Dean (Academics) for medical, maternity, paternity, special, duty and research', () => {
    expect(sanctioningAuthorityFor('medical')).toBe('dean_academics')
    expect(sanctioningAuthorityFor('maternity')).toBe('dean_academics')
    expect(sanctioningAuthorityFor('paternity')).toBe('dean_academics')
    expect(sanctioningAuthorityFor('special')).toBe('dean_academics')
    expect(sanctioningAuthorityFor('duty')).toBe('dean_academics')
    expect(sanctioningAuthorityFor('research')).toBe('dean_academics')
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

describe('checkAdvanceNotice (Clause 1: 10-day rule)', () => {
  it('rejects planned leave applied fewer than 10 days before start', () => {
    const res = checkAdvanceNotice(
      { leaveType: 'personal', startsOn: '2026-12-10' },
      '2026-12-01',
    )
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('advance_notice')
  })

  it('accepts planned leave applied exactly 10 days in advance', () => {
    expect(
      checkAdvanceNotice({ leaveType: 'personal', startsOn: '2026-12-11' }, '2026-12-01').ok,
    ).toBe(true)
  })

  it('allows emergency exception with a reason of at least 10 characters', () => {
    const failShort = checkAdvanceNotice(
      { leaveType: 'personal', startsOn: '2026-12-03' },
      '2026-12-01',
      { emergencyException: true, emergencyReason: 'short' },
    )
    expect(failShort.ok).toBe(false)
    if (!failShort.ok) expect(failShort.code).toBe('emergency_reason_required')

    const pass = checkAdvanceNotice(
      { leaveType: 'personal', startsOn: '2026-12-03' },
      '2026-12-01',
      { emergencyException: true, emergencyReason: 'Urgent family hospitalisation' },
    )
    expect(pass.ok).toBe(true)
  })

  it('requires 0 days advance notice for medical, special and casual', () => {
    for (const leaveType of ['medical', 'special', 'casual'] as const) {
      expect(
        checkAdvanceNotice({ leaveType, startsOn: '2026-12-01' }, '2026-12-01').ok,
      ).toBe(true)
    }
  })
})

describe('checkContinuousStretch (Clause 4: 21-day Personal Leave stretch cap)', () => {
  it('blocks adjacent Personal Leave stretches exceeding 21 days in the same semester half', () => {
    const existing = [
      window('1', '2026-09-01', '2026-09-12', 'approved', {
        leaveType: 'personal',
        totalDays: 12,
      }),
    ]
    const fail = checkContinuousStretch(
      existing,
      {
        startsOn: '2026-09-13',
        endsOn: '2026-09-22',
        leaveType: 'personal',
        days: 10,
      },
      21,
    )
    expect(fail.ok).toBe(false)
    if (!fail.ok) expect(fail.code).toBe('over_stretch_cap')

    const pass = checkContinuousStretch(
      existing,
      {
        startsOn: '2026-09-13',
        endsOn: '2026-09-21',
        leaveType: 'personal',
        days: 9,
      },
      21,
    )
    expect(pass).toEqual({ ok: true, stretchDays: 21 })
  })

  it('allows non-adjacent Personal Leave windows in the same half if each stretch <= 21 d', () => {
    const existing = [
      window('1', '2026-09-01', '2026-09-15', 'approved', {
        leaveType: 'personal',
        totalDays: 15,
      }),
    ]
    const res = checkContinuousStretch(
      existing,
      {
        startsOn: '2026-09-17',
        endsOn: '2026-09-28',
        leaveType: 'personal',
        days: 12,
      },
      21,
    )
    expect(res).toEqual({ ok: true, stretchDays: 12 })
  })

  it('does not merge Personal Leave windows across the H1/H2 boundary (Jan 31 -> Feb 1)', () => {
    const existing = [
      window('1', '2027-01-20', '2027-01-31', 'approved', {
        leaveType: 'personal',
        totalDays: 12,
      }),
    ]
    const res = checkContinuousStretch(
      existing,
      {
        startsOn: '2027-02-01',
        endsOn: '2027-02-15',
        leaveType: 'personal',
        days: 15,
      },
      21,
    )
    expect(res).toEqual({ ok: true, stretchDays: 15 })
  })
})

describe('checkClubbing (Clauses 10–11)', () => {
  const existing = [
    window('1', '2026-10-12', '2026-10-16', 'approved', { leaveType: 'personal' }),
    window('2', '2026-11-01', '2026-11-02', 'cancelled', { leaveType: 'medical' }),
  ]

  it('rejects strictly adjacent requests of a different leave type (before or after)', () => {
    const after = checkClubbing(existing, {
      startsOn: '2026-10-17',
      endsOn: '2026-10-18',
      leaveType: 'medical',
    })
    expect(after.ok).toBe(false)
    if (!after.ok) expect(after.code).toBe('clubbing_prohibited')

    const before = checkClubbing(existing, {
      startsOn: '2026-10-10',
      endsOn: '2026-10-11',
      leaveType: 'duty',
    })
    expect(before.ok).toBe(false)
    if (!before.ok) expect(before.code).toBe('clubbing_prohibited')
  })

  it('allows different leave types separated by a weekend/holiday gap (Clause 10)', () => {
    const res = checkClubbing(existing, {
      startsOn: '2026-10-19',
      endsOn: '2026-10-20',
      leaveType: 'duty',
    })
    expect(res.ok).toBe(true)
  })

  it('allows adjacent windows of the same leave type and ignores cancelled windows', () => {
    expect(
      checkClubbing(existing, {
        startsOn: '2026-10-17',
        endsOn: '2026-10-18',
        leaveType: 'personal',
      }).ok,
    ).toBe(true)
    expect(
      checkClubbing(existing, {
        startsOn: '2026-11-03',
        endsOn: '2026-11-04',
        leaveType: 'personal',
      }).ok,
    ).toBe(true)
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

  it('always requires clinical documentation for medical leave (IIT Mandi Clause 5)', () => {
    const noDocOver2 = validateLeaveRequest(
      { leaveType: 'medical', startsOn: '2026-12-18', endsOn: '2026-12-21' },
      base,
    )
    expect(noDocOver2.ok).toBe(false)
    if (!noDocOver2.ok) {
      expect(noDocOver2.issues.some((i) => i.code === 'document_required')).toBe(true)
    }

    const noDocTwoDays = validateLeaveRequest(
      { leaveType: 'medical', startsOn: '2026-12-18', endsOn: '2026-12-19' },
      base,
    )
    expect(noDocTwoDays.ok).toBe(false)
    if (!noDocTwoDays.ok) {
      expect(noDocTwoDays.issues.some((i) => i.code === 'document_required')).toBe(true)
    }

    const withDoc = validateLeaveRequest(
      { leaveType: 'medical', startsOn: '2026-12-18', endsOn: '2026-12-19' },
      { ...base, hasDocument: true },
    )
    expect(withDoc.ok).toBe(true)
  })

  it('keeps non-quota types independent of the 30-day Personal Leave pool while enforcing sub-caps & once-per-tenure', () => {
    const exhaustedPersonal = balance(30, 0)

    for (const [leaveType, daysEnd] of [
      ['medical', '2026-12-22'],
      ['duty', '2026-12-22'],
      ['research', '2026-12-27'],
      ['maternity', '2027-03-15'],
      ['paternity', '2026-12-30'],
    ] as const) {
      const res = validateLeaveRequest(
        { leaveType, startsOn: '2026-12-18', endsOn: daysEnd },
        {
          balance: exhaustedPersonal,
          existing: [],
          hasDocument: true,
          priorLifetimeUses: 0,
        },
      )
      expect(res.ok).toBe(true)
    }

    const overMedSubCap = validateLeaveRequest(
      { leaveType: 'medical', startsOn: '2026-12-18', endsOn: '2026-12-23' },
      {
        balance: exhaustedPersonal,
        existing: [],
        hasDocument: true,
        typeUsedDays: 25,
      },
    )
    expect(overMedSubCap.ok).toBe(false)
    if (!overMedSubCap.ok) {
      expect(overMedSubCap.issues.some((i) => i.code === 'over_sub_cap')).toBe(true)
    }

    const secondMaternity = validateLeaveRequest(
      { leaveType: 'maternity', startsOn: '2026-12-18', endsOn: '2027-01-10' },
      {
        balance: exhaustedPersonal,
        existing: [],
        hasDocument: true,
        priorLifetimeUses: 1,
      },
    )
    expect(secondMaternity.ok).toBe(false)
    if (!secondMaternity.ok) {
      expect(secondMaternity.issues.some((i) => i.code === 'once_per_tenure')).toBe(true)
    }
  })

  it('enforces applicableRoles when applicantRoles is supplied', () => {
    const profPersonal = validateLeaveRequest(
      { leaveType: 'personal', startsOn: '2026-12-18', endsOn: '2026-12-20' },
      { ...base, applicantRoles: ['prof'] },
    )
    expect(profPersonal.ok).toBe(false)
    if (!profPersonal.ok) {
      expect(profPersonal.issues.some((i) => i.code === 'role_not_eligible')).toBe(true)
    }

    const mtechCasual = validateLeaveRequest(
      { leaveType: 'casual', startsOn: '2026-12-18', endsOn: '2026-12-19' },
      { ...base, applicantRoles: ['mtech'] },
    )
    expect(mtechCasual.ok).toBe(false)
    if (!mtechCasual.ok) {
      expect(mtechCasual.issues.some((i) => i.code === 'role_not_eligible')).toBe(true)
    }

    const mtechPersonal = validateLeaveRequest(
      { leaveType: 'personal', startsOn: '2026-12-18', endsOn: '2026-12-20' },
      { ...base, applicantRoles: ['mtech'] },
    )
    expect(mtechPersonal.ok).toBe(true)

    expect(leaveTypesForRoles(['phd']).map((t) => t.key)).toEqual([
      'personal',
      'medical',
      'duty',
      'research',
      'maternity',
      'paternity',
      'special',
    ])
    expect(leaveTypesForRoles(['prof']).map((t) => t.key)).toEqual([
      'casual',
      'medical',
      'duty',
      'vacation',
      'special',
    ])
  })

  it('skips 10-day advance notice when today is omitted and enforces it when today is supplied', () => {
    const noClock = validateLeaveRequest(
      { leaveType: 'personal', startsOn: '2026-12-03', endsOn: '2026-12-04' },
      { ...base, applicantRoles: ['phd'] },
    )
    expect(noClock.ok).toBe(true)

    const withClock = validateLeaveRequest(
      { leaveType: 'personal', startsOn: '2026-12-03', endsOn: '2026-12-04' },
      { ...base, applicantRoles: ['phd'], today: '2026-12-01' },
    )
    expect(withClock.ok).toBe(false)
    if (!withClock.ok) {
      expect(withClock.issues.some((i) => i.code === 'advance_notice')).toBe(true)
    }
  })

  it('no longer offers half-day leave to new requests', () => {
    expect(LEAVE_TYPES).not.toContain('half_day')
    expect(leaveTypesForRoles(['phd']).map((t) => t.key)).not.toContain('half_day')
    expect(leaveTypesForRoles(['prof']).map((t) => t.key)).not.toContain('half_day')
  })

  it('rejects a request with a half-day start mark', () => {
    const result = validateLeaveRequest(
      {
        leaveType: 'personal',
        startsOn: '2026-12-18',
        endsOn: '2026-12-20',
        halfDayStart: true,
      },
      { ...base, applicantRoles: ['phd'] },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      const issue = result.issues.find((i) => i.code === 'half_day_removed')
      expect(issue?.field).toBe('dates')
      expect(issue?.message).toBe(
        'Half-day leave is no longer offered. Choose a full day.',
      )
    }
  })

  it('rejects a request with a half-day end mark', () => {
    const result = validateLeaveRequest(
      {
        leaveType: 'personal',
        startsOn: '2026-12-18',
        endsOn: '2026-12-20',
        halfDayEnd: true,
      },
      { ...base, applicantRoles: ['phd'] },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((i) => i.code === 'half_day_removed')).toBe(true)
    }
  })

  it('still accepts a whole-day request with both flags explicitly false', () => {
    const result = validateLeaveRequest(
      {
        leaveType: 'personal',
        startsOn: '2026-12-18',
        endsOn: '2026-12-20',
        halfDayStart: false,
        halfDayEnd: false,
      },
      { ...base, applicantRoles: ['phd'] },
    )
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.days).toBe(3)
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
      { ...base, typeUsedDays: 7 },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((i) => i.code === 'over_sub_cap')).toBe(true)
    }
  })
})

describe('leaveRequestSchema conditional validation', () => {
  const validBase = {
    leaveType: 'personal' as const,
    startsOn: '2026-12-20',
    endsOn: '2026-12-22',
    reason: 'Attending a family event at home.',
    priorSanctionAcknowledged: true,
  }

  it('requires destination and contactDuringLeave when leavingStation is true', () => {
    const missing = leaveRequestSchema.safeParse({ ...validBase, leavingStation: true })
    expect(missing.success).toBe(false)
    if (!missing.success) {
      const paths = missing.error.issues.map((i) => i.path[0])
      expect(paths).toContain('destination')
      expect(paths).toContain('contactDuringLeave')
    }

    const ok = leaveRequestSchema.safeParse({
      ...validBase,
      leavingStation: true,
      destination: 'Jaipur',
      contactDuringLeave: '+91-9876543210',
    })
    expect(ok.success).toBe(true)
  })

  it('requires taSupervisorName and taArrangement when taDutyHeld is true', () => {
    const missing = leaveRequestSchema.safeParse({ ...validBase, taDutyHeld: true })
    expect(missing.success).toBe(false)
    if (!missing.success) {
      const paths = missing.error.issues.map((i) => i.path[0])
      expect(paths).toContain('taSupervisorName')
      expect(paths).toContain('taArrangement')
    }

    const ok = leaveRequestSchema.safeParse({
      ...validBase,
      taDutyHeld: true,
      taSupervisorName: 'Prof. A. Kumar',
      taArrangement: 'Covered by fellow TA during lab hours',
    })
    expect(ok.success).toBe(true)
  })

  it('requires emergencyReason >= 10 chars when emergencyException is true', () => {
    const missing = leaveRequestSchema.safeParse({
      ...validBase,
      emergencyException: true,
      emergencyReason: 'urgent',
    })
    expect(missing.success).toBe(false)

    const ok = leaveRequestSchema.safeParse({
      ...validBase,
      emergencyException: true,
      emergencyReason: 'Sudden medical emergency in family',
    })
    expect(ok.success).toBe(true)
  })

  it('requires priorSanctionAcknowledged to be true', () => {
    const res = leaveRequestSchema.safeParse({
      ...validBase,
      priorSanctionAcknowledged: false,
    })
    expect(res.success).toBe(false)
    if (!res.success) {
      expect(res.error.issues.map((i) => i.path[0])).toContain('priorSanctionAcknowledged')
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

describe('transitions', () => {
  it('allows the documented forward path', () => {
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

describe('Saturday holiday adjustment', () => {
  it('moves a Saturday start or end back one day to Friday with a message', () => {
    // 2026-12-19 is Saturday, 2026-12-18 is Friday.
    const end = adjustSaturdayHoliday('2026-12-14', '2026-12-19')
    expect(end.endsOn).toBe('2026-12-18')
    expect(end.adjustedEnd).toBe(true)
    expect(end.message).toMatch(/Saturday holiday/i)

    const start = adjustSaturdayHoliday('2026-12-19', '2026-12-21')
    expect(start.startsOn).toBe('2026-12-18')
    expect(start.adjustedStart).toBe(true)
  })

  it('leaves a non-Saturday range untouched', () => {
    const res = adjustSaturdayHoliday('2026-12-14', '2026-12-18')
    expect(res.startsOn).toBe('2026-12-14')
    expect(res.endsOn).toBe('2026-12-18')
    expect(res.message).toBeNull()
  })
})

describe('weekend & academic holiday bridge exemption', () => {
  it('detects Friday-to-Monday personal leave and counts Sat+Sun as exempt', () => {
    // 2026-12-11 is Friday, 2026-12-14 is Monday
    const res = computeBridgeExemption('2026-12-11', '2026-12-14', 'personal')
    expect(res.eligible).toBe(true)
    expect(res.isFriToMon).toBe(true)
    expect(res.weekendDays).toBe(2)
    expect(res.exemptDays).toBe(2)
  })

  it('also exempts academic calendar public holidays in the short bridge span', () => {
    const holidays = new Set(['2026-12-14'])
    const res = computeBridgeExemption('2026-12-11', '2026-12-14', 'personal', holidays)
    expect(res.eligible).toBe(true)
    expect(res.weekendDays).toBe(2)
    expect(res.holidayDays).toBe(1)
    expect(res.exemptDays).toBe(3)
  })

  it('does not apply to long leaves (>7 days) or non-bridge leave types', () => {
    expect(computeBridgeExemption('2026-12-01', '2026-12-15', 'personal').eligible).toBe(false)
    expect(computeBridgeExemption('2026-12-11', '2026-12-14', 'maternity').eligible).toBe(false)
  })
})
