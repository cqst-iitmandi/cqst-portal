import { describe, expect, it } from 'vitest'

import {
  needsActiveStudentAssignment,
  resolveStudentAccess,
  type CourseAssignmentWindow,
  type StudentAssignments,
} from '@/lib/access'
import { ROLE_KEYS, ROLES } from '@/lib/rbac'
import { buildLeaveRecordDocument, type LeaveRecordInput } from '@/server/reports/leave'

const TODAY = '2026-12-13'
const EMPTY: StudentAssignments = { mtp: [], internships: [] }

function window(
  startsOn: string,
  endsOn: string | null,
  status = 'active',
): CourseAssignmentWindow {
  return { status, startsOn, endsOn }
}

describe('course-based student access boundary (0049)', () => {
  it('does not gate a role that is not course-based', () => {
    expect(needsActiveStudentAssignment(['phd'])).toBe(false)
    expect(needsActiveStudentAssignment(['mtech'])).toBe(false)
    expect(needsActiveStudentAssignment(['project_staff'])).toBe(false)
    expect(needsActiveStudentAssignment(['office'])).toBe(false)
    // A staff role wins over a course role held at the same time.
    expect(needsActiveStudentAssignment(['office', 'btech'])).toBe(false)
    expect(needsActiveStudentAssignment([])).toBe(false)
  })

  it('gates btech, msc and intern', () => {
    expect(needsActiveStudentAssignment(['btech'])).toBe(true)
    expect(needsActiveStudentAssignment(['msc'])).toBe(true)
    expect(needsActiveStudentAssignment(['intern'])).toBe(true)
  })

  it('denies a B.Tech student with no MTP', () => {
    expect(
      resolveStudentAccess({ roles: ['btech'], hasAnyGrant: true }, EMPTY, TODAY),
    ).toBe(false)
  })

  it('allows a B.Tech student with an active MTP', () => {
    const assignments: StudentAssignments = {
      mtp: [window('2026-08-01', '2027-05-31')],
      internships: [],
    }
    expect(
      resolveStudentAccess({ roles: ['btech'], hasAnyGrant: true }, assignments, TODAY),
    ).toBe(true)
  })

  it('allows an M.Sc student with an internship', () => {
    const assignments: StudentAssignments = {
      mtp: [],
      internships: [window('2026-12-01', '2027-01-31')],
    }
    expect(
      resolveStudentAccess({ roles: ['msc'], hasAnyGrant: true }, assignments, TODAY),
    ).toBe(true)
  })

  it('denies an intern after the internship end date', () => {
    const assignments: StudentAssignments = {
      mtp: [],
      internships: [window('2026-11-01', '2026-12-12')],
    }
    expect(
      resolveStudentAccess({ roles: ['intern'], hasAnyGrant: true }, assignments, TODAY),
    ).toBe(false)
  })

  it('allows an external intern before the end date, inclusive of the last day', () => {
    const assignments: StudentAssignments = {
      mtp: [],
      internships: [window('2026-11-01', TODAY)],
    }
    expect(
      resolveStudentAccess({ roles: ['intern'], hasAnyGrant: true }, assignments, TODAY),
    ).toBe(true)
  })

  it('denies a cancelled assignment even inside its dates', () => {
    const assignments: StudentAssignments = {
      mtp: [window('2026-08-01', '2027-05-31', 'cancelled')],
      internships: [],
    }
    expect(
      resolveStudentAccess({ roles: ['btech'], hasAnyGrant: true }, assignments, TODAY),
    ).toBe(false)
  })

  it('denies a course role whose assignment has not started', () => {
    const assignments: StudentAssignments = {
      mtp: [window('2027-01-05', '2027-05-31')],
      internships: [],
    }
    expect(
      resolveStudentAccess({ roles: ['msc'], hasAnyGrant: true }, assignments, TODAY),
    ).toBe(false)
  })

  it('leaves a new account awaiting its first grant alone', () => {
    expect(
      resolveStudentAccess({ roles: [], hasAnyGrant: false }, EMPTY, TODAY),
    ).toBe(true)
  })

  it('denies a person whose only grant expired', () => {
    expect(
      resolveStudentAccess({ roles: [], hasAnyGrant: true }, EMPTY, TODAY),
    ).toBe(false)
  })
})

function leaveInput(overrides: Partial<LeaveRecordInput> = {}): LeaveRecordInput {
  return {
    record: {
      reference: 'CQST/LV/2026/0001',
      status: 'approved',
      academicYear: '2026-27',
      academicHalf: 'H1',
      attempt: 1,
      leaveType: 'Medical Leave',
      startsOn: '2026-12-01',
      endsOn: '2026-12-05',
      totalDays: 5,
      halfDayStart: false,
      halfDayEnd: false,
      reason: 'Medical treatment',
      destination: null,
      contactDuringLeave: null,
      leavingStation: false,
      taDutyHeld: false,
      taSupervisorName: null,
      taArrangement: null,
      apcDcNote: null,
      emergencyException: false,
      emergencyReason: null,
      priorSanctionAcknowledged: true,
      submittedAt: '2026-11-20 10:00',
      decidedAt: '2026-11-25 11:00',
      sanctioningAuthority: 'Chairperson, CQST',
      countsAgainstQuota: false,
    },
    applicant: {
      name: 'Test Scholar',
      rollNumber: 'S26001',
      programme: 'PhD Scholar',
      department: 'CQST',
      advisorName: 'Guide Name',
      fundingSource: 'Institute fellowship',
      joinedOn: '2024-08-01',
      email: 's26001@students.iitmandi.ac.in',
    },
    approvals: [],
    balance: {
      entitled: 30,
      used: 0,
      pending: 0,
      carryForward: 0,
      available: 30,
    },
    statusLabel: 'Approved',
    verifyUrl: 'https://portal.example/verify/x',
    orgCode: 'CQST',
    ...overrides,
  }
}

describe('external sanction block', () => {
  it('is printed only when the leave record is sanctioned by the Dean (Academics)', () => {
    const chair = buildLeaveRecordDocument(
      leaveInput({ sanctioningAuthorityKind: 'chair' }),
    )
    expect(chair.externalSanction).toBeUndefined()

    const dean = buildLeaveRecordDocument(
      leaveInput({
        sanctioningAuthorityKind: 'dean_academics',
        record: {
          ...leaveInput().record,
          sanctioningAuthority: 'Dean (Academics)',
        },
        // 0058: the Dean block prints only once the chair stage is recorded.
        approvals: [
          {
            stage: 1,
            decision: 'approve',
            approverName: 'Guide Name',
            decidedAt: '2026-11-24 10:00',
            signatureHash: 'aaaaaaaaaaaaaaaa',
          },
          {
            stage: 2,
            decision: 'approve',
            approverName: 'Chair Name',
            decidedAt: '2026-11-25 11:00',
            signatureHash: 'bbbbbbbbbbbbbbbb',
          },
        ],
      }),
    )
    expect(dean.externalSanction).toBeDefined()
    expect(dean.externalSanction?.title).toBe('Dean (Academics)')
    expect(dean.externalSanction?.note).toContain('Chair endorsement recorded')
  })

  it('creates no dean actor: there is no dean role key or role definition', () => {
    expect(ROLE_KEYS).not.toContain('dean')
    expect(Object.keys(ROLES)).not.toContain('dean')
    expect(Object.keys(ROLES)).not.toContain('dean_academics')
  })
})
