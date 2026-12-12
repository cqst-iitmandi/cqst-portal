import { describe, expect, it } from 'vitest'

import {
  checkAdvanceNotice,
  sanctioningAuthorityFor,
  validateLeaveRequest,
  type Balance,
} from '@/server/services/leave-policy'

/**
 * Official leave rules after the case-study review.
 *
 *  - the 10-day Clause 1 notice applies only to the types that require it;
 *  - a request may never start before today;
 *  - an emergency exception can shorten the notice, never backdate the start;
 *  - the sanction for medical/maternity/paternity stays the Dean (Academics) as
 *    a printed external authority. CQST runs no dean stage.
 */

const balance: Balance = { entitled: 30, used: 0, pending: 0, carryForward: 0 }

const baseContext = {
  balance,
  existing: [],
  hasDocument: true,
  today: '2026-12-01',
}

describe('checkAdvanceNotice', () => {
  it('requires 10 days for a planned type', () => {
    const short = checkAdvanceNotice(
      { leaveType: 'personal', startsOn: '2026-12-09' },
      '2026-12-01',
    )
    expect(short.ok).toBe(false)
    if (!short.ok) expect(short.code).toBe('advance_notice')

    expect(
      checkAdvanceNotice({ leaveType: 'personal', startsOn: '2026-12-11' }, '2026-12-01').ok,
    ).toBe(true)
  })

  it('accepts a same-day start for a zero-notice type', () => {
    for (const leaveType of ['medical', 'special', 'casual'] as const) {
      expect(checkAdvanceNotice({ leaveType, startsOn: '2026-12-01' }, '2026-12-01').ok).toBe(
        true,
      )
    }
  })

  it('rejects a start date before today, even for a zero-notice type', () => {
    for (const leaveType of ['medical', 'special', 'casual', 'personal'] as const) {
      const result = checkAdvanceNotice({ leaveType, startsOn: '2026-11-30' }, '2026-12-01')
      expect(result.ok, leaveType).toBe(false)
      if (!result.ok) expect(result.code, leaveType).toBe('past_start')
    }
  })

  it('never lets an emergency exception backdate the start', () => {
    const result = checkAdvanceNotice(
      { leaveType: 'personal', startsOn: '2026-11-28' },
      '2026-12-01',
      { emergencyException: true, emergencyReason: 'Urgent family hospitalisation' },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('past_start')
  })

  it('still allows the emergency exception inside the notice window', () => {
    expect(
      checkAdvanceNotice(
        { leaveType: 'personal', startsOn: '2026-12-03' },
        '2026-12-01',
        { emergencyException: true, emergencyReason: 'Urgent family hospitalisation' },
      ).ok,
    ).toBe(true)
  })
})

describe('validateLeaveRequest — notice is part of the single gate', () => {
  it('reports the past start through the validator', () => {
    const result = validateLeaveRequest(
      {
        leaveType: 'medical',
        startsOn: '2026-11-20',
        endsOn: '2026-11-21',
        halfDayStart: false,
        halfDayEnd: false,
      },
      baseContext,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.code === 'past_start')).toBe(true)
    }
  })

  it('reports the 10-day rule through the validator', () => {
    const result = validateLeaveRequest(
      {
        leaveType: 'personal',
        startsOn: '2026-12-05',
        endsOn: '2026-12-06',
        halfDayStart: false,
        halfDayEnd: false,
      },
      baseContext,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.code === 'advance_notice')).toBe(true)
    }
  })
})

describe('sanctioning authority stays a printed external authority', () => {
  it('prints the Dean (Academics) for medical, maternity and paternity', () => {
    for (const leaveType of ['medical', 'maternity', 'paternity'] as const) {
      expect(sanctioningAuthorityFor(leaveType), leaveType).toBe('dean_academics')
    }
  })

  it('prints the Chair for the chair-sanctioned types', () => {
    expect(sanctioningAuthorityFor('personal')).toBe('chair')
    expect(sanctioningAuthorityFor('casual')).toBe('chair')
  })
})
