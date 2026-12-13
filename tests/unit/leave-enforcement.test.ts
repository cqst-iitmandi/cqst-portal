import { describe, expect, it } from 'vitest'

import { buildLeaveRecordDocument, type LeaveRecordInput } from '@/server/reports/leave'
import { approvalChainFor, leaveRequestSchema } from '@/server/services/leave-policy'

/**
 * 0058 leave enforcement, presentation side.
 *
 * The database owns the ordinance and the authority; these tests pin the two
 * places the audit found drifting: the printed record's chain (a single-stage
 * project decision must read "final", not "recommend") and the request schema
 * that resolves a named TA supervisor for concurrence.
 */

const balance = { entitled: 30, used: 0, pending: 0, carryForward: 0, available: 30 }

function input(overrides: Partial<LeaveRecordInput> = {}): LeaveRecordInput {
  return {
    record: {
      reference: 'CQST/LV/2026/0042',
      status: 'approved',
      academicYear: '2026-27',
      academicHalf: 'First Half (1 Aug – 31 Jan)',
      attempt: 1,
      leaveType: 'Personal Leave',
      startsOn: '10 Dec 2026',
      endsOn: '12 Dec 2026',
      totalDays: 3,
      halfDayStart: false,
      halfDayEnd: false,
      reason: 'Family function',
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
      submittedAt: '1 Dec 2026, 10:00',
      decidedAt: '5 Dec 2026, 11:00',
      sanctioningAuthority: 'Chairperson, CQST',
      countsAgainstQuota: true,
    },
    applicant: {
      name: 'A Scholar',
      rollNumber: 's26001',
      programme: 'PhD',
      department: 'CQST',
      advisorName: 'Guide Person',
      projectLeadName: 'PI Person',
      fundingSource: 'HTRA',
      joinedOn: '2024-08-01',
      email: 's26001@students.iitmandi.ac.in',
    },
    approvals: [
      {
        stage: 1,
        decision: 'approve',
        approverName: 'PI Person',
        decidedAt: '5 Dec 2026, 11:00',
        signatureHash: 'abcdef0123456789',
      },
    ],
    balance,
    statusLabel: 'Approved',
    verifyUrl: 'https://example.test/verify/token',
    orgCode: 'CQST',
    ...overrides,
  }
}

describe('project-member single-stage record', () => {
  it('prints the PI as the final decision and omits the chair row', () => {
    const doc = buildLeaveRecordDocument(
      input({
        chainKind: 'project_lead',
        applicantKind: 'project_staff',
        record: {
          ...input().record,
          sanctioningAuthority: 'Chairperson, CQST',
        },
      }),
    )

    expect(doc.formTitle).toBe('Leave Form for Project Staff')
    expect(doc.signatures.map((row) => row.title)).toContain(
      'Project PI — final decision',
    )
    expect(doc.signatures.map((row) => row.title)).not.toContain('Chairperson, CQST')
    expect(doc.officeUse.signatures.map((row) => row.title)).not.toContain(
      'Chairperson, CQST (sanction)',
    )
    expect(doc.meta.find((row) => row.label === 'Chain')?.value).toBe(
      'Project PI — final',
    )
  })

  it('prints office verification, not a thesis advisor, on the faculty route', () => {
    const doc = buildLeaveRecordDocument(
      input({
        chainKind: 'faculty',
        applicantKind: 'faculty',
        applicant: {
          ...input().applicant,
          advisorName: null,
        },
      }),
    )

    expect(doc.formTitle).toBe('Leave Form for Faculty and Staff')
    expect(doc.signatures.map((row) => row.title)).toContain('Office verification')
    expect(doc.signatures.map((row) => row.title)).not.toContain('Thesis Advisor')
  })
})

describe('Dean block and exemption print honestly', () => {
  it('does not claim a Dean sanction while the chair stage is pending', () => {
    const doc = buildLeaveRecordDocument(
      input({
        record: {
          ...input().record,
          status: 'chair_review',
          decidedAt: null,
          sanctioningAuthority: 'Dean (Academics) — endorsed',
        },
        sanctioningAuthorityKind: 'dean_academics',
        approvals: [
          {
            stage: 1,
            decision: 'approve',
            approverName: 'Guide Person',
            decidedAt: '4 Dec 2026, 09:00',
            signatureHash: '111111111111',
          },
        ],
      }),
    )

    expect(doc.externalSanction).toBeUndefined()
  })

  it('prints the Dean block once the chair stage is complete', () => {
    const doc = buildLeaveRecordDocument(
      input({
        sanctioningAuthorityKind: 'dean_academics',
        approvals: [
          {
            stage: 1,
            decision: 'approve',
            approverName: 'Guide Person',
            decidedAt: '4 Dec 2026, 09:00',
            signatureHash: '111111111111',
          },
          {
            stage: 2,
            decision: 'approve',
            approverName: 'Chair Person',
            decidedAt: '5 Dec 2026, 11:00',
            signatureHash: '222222222222',
          },
        ],
      }),
    )

    expect(doc.externalSanction?.title).toBe('Dean (Academics)')
  })

  it('shows the exempt days on the charged total', () => {
    const doc = buildLeaveRecordDocument(
      input({
        record: {
          ...input().record,
          exemptDays: 2,
        },
      }),
    )

    const leave = doc.sections.find((section) => section.title === 'Leave Applied For')
    expect(
      leave?.fields?.find((field) => field.label === 'Weekend / holiday exemption')
        ?.value,
    ).toContain('2 day(s)')
  })
})

describe('TA concurrence is recorded, not a stage', () => {
  it('prints the recorded concurrence beside the approval trail', () => {
    const doc = buildLeaveRecordDocument(
      input({
        record: {
          ...input().record,
          taDutyHeld: true,
          taSupervisorName: 'TA Supervisor',
        },
        taConcurrence: {
          personName: 'TA Supervisor',
          decision: 'concur',
          recordedAt: '2 Dec 2026, 09:30',
        },
      }),
    )

    const row = doc.signatures.find(
      (signature) => signature.title === 'Teaching Assistant Supervisor',
    )
    expect(row?.name).toBe('TA Supervisor')
    expect(row?.detail).toContain('CONCUR')
  })
})

describe('request schema and chain helpers', () => {
  it('accepts a resolved TA supervisor id and rejects a malformed one', () => {
    const base = {
      leaveType: 'personal' as const,
      startsOn: '2026-12-20',
      endsOn: '2026-12-21',
      reason: 'A family function out of station',
      taDutyHeld: true,
      taSupervisorId: '3f7c1a2e-1111-4222-8333-123456789abc',
      taSupervisorName: 'TA Supervisor',
      taArrangement: 'Colleague covers the tutorial',
      priorSanctionAcknowledged: true,
    }

    expect(leaveRequestSchema.safeParse(base).success).toBe(true)
    expect(
      leaveRequestSchema.safeParse({ ...base, taSupervisorId: 'not-a-uuid' }).success,
    ).toBe(false)
  })

  it('keeps the guide -> chair chain for scholars', () => {
    const chain = approvalChainFor('scholar')
    expect(chain.map((stage) => stage.role)).toEqual(['advisor', 'chair'])
  })
})
