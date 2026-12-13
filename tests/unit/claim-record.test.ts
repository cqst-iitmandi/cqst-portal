import { describe, expect, it } from 'vitest'

import {
  amountInWords,
  buildClaimRecordDocument,
  buildClaimSignatures,
  claimApprovalRole,
  type ClaimRecordApproval,
  type ClaimRecordInput,
} from '@/server/reports/claim'

/**
 * The printed claim record is the settlement artefact (audit H6).
 *
 * These cases pin three things the old builder got wrong: the guide line was
 * always blank, the office was pre-signed with "bills verified" even when it had
 * not acted, and an office decider was printed as the Chairperson.
 */

function approval(
  overrides: Partial<ClaimRecordApproval> = {},
): ClaimRecordApproval {
  return {
    stage: 1,
    role: 'guide',
    decision: 'approve',
    actorName: 'Dr Guide',
    actorTitle: 'Professor',
    decidedAt: '12 Mar 2026',
    comments: null,
    ...overrides,
  }
}

function input(overrides: Partial<ClaimRecordInput> = {}): ClaimRecordInput {
  return {
    claim: {
      reference: 'CQST/CLM/2026/0001',
      status: 'approved',
      statusLabel: 'approved',
      kind: 'contingency',
      scheme: 'ANRF/CRG/2024/000123',
      title: 'Winter school travel',
      purpose: 'Presented a paper.',
      incurredOn: '10 Mar 2026',
      submittedAt: '11 Mar 2026',
      totalAmount: 12_500,
      decidedAt: '14 Mar 2026',
      decidedBy: 'Prof Chair',
      decisionNote: null,
    },
    claimant: {
      name: 'Asha Scholar',
      programme: 'PhD',
      advisorName: 'Dr Guide',
    },
    items: [
      { description: 'Train fare', category: 'travel', amount: 10_000 },
      { description: 'Registration', category: 'registration', amount: 2_500 },
    ],
    verifyUrl: 'https://portal.example/claims/abc',
    orgCode: 'CQST',
    orgName: 'Centre for Quantum Science and Technologies (CQST)',
    ...overrides,
  }
}

describe('claimApprovalRole', () => {
  it('maps each route and stage to the acting body', () => {
    expect(claimApprovalRole('office', 1)).toBe('office')
    expect(claimApprovalRole('guide', 1)).toBe('guide')
    expect(claimApprovalRole('guide_chair', 1)).toBe('guide')
    expect(claimApprovalRole('guide_chair', 2)).toBe('chair')
  })
})

describe('buildClaimSignatures', () => {
  it('prints the guide and the chair who actually approved', () => {
    const signatures = buildClaimSignatures({
      claimantName: 'Asha Scholar',
      approvals: [
        approval(),
        approval({
          stage: 2,
          role: 'chair',
          actorName: 'Prof Chair',
          decidedAt: '14 Mar 2026',
        }),
      ],
      orgShortName: 'CQST',
    })

    expect(signatures.map((signature) => signature.name)).toEqual([
      'Asha Scholar',
      'Dr Guide',
      'Prof Chair',
    ])
    expect(signatures[1]?.title).toBe('Guide / Supervisor')
    expect(signatures[2]?.title).toBe('Chairperson, CQST')
  })

  it('never invents an office signature for a claim the office did not touch', () => {
    const signatures = buildClaimSignatures({
      claimantName: 'Asha Scholar',
      approvals: [approval()],
      orgShortName: 'CQST',
    })

    expect(signatures.some((signature) => signature.title.includes('Dealing'))).toBe(
      false,
    )
    expect(signatures).toHaveLength(2)
  })

  it('names the office on the office line, never as the Chairperson', () => {
    const signatures = buildClaimSignatures({
      claimantName: 'Asha Scholar',
      approvals: [
        approval({ role: 'office', actorName: 'Meera Office', stage: 1 }),
      ],
      orgShortName: 'CQST',
    })

    expect(signatures[1]?.title).toBe('Dealing Assistant / Office')
    expect(signatures[1]?.name).toBe('Meera Office')
    expect(signatures.some((signature) => signature.title.includes('Chairperson'))).toBe(
      false,
    )
  })

  it('ignores a returned decision when choosing signatories', () => {
    const signatures = buildClaimSignatures({
      claimantName: 'Asha Scholar',
      approvals: [
        approval({ decision: 'return', actorName: 'Dr Guide', comments: 'Fix it' }),
        approval({ stage: 1, role: 'guide', actorName: 'Dr Guide' }),
      ],
      orgShortName: 'CQST',
    })

    expect(signatures.map((signature) => signature.name)).toEqual([
      'Asha Scholar',
      'Dr Guide',
    ])
  })

  it('falls back to the recorded decider without a trail row', () => {
    const signatures = buildClaimSignatures({
      claimantName: 'Asha Scholar',
      decidedBy: 'Prof Chair',
      decidedAt: '14 Mar 2026',
      orgShortName: 'CQST',
    })

    expect(signatures[1]).toEqual({
      title: 'Approved by',
      name: 'Prof Chair',
      detail: '14 Mar 2026',
    })
  })
})

describe('buildClaimRecordDocument', () => {
  it('prints the real trail, the guide, the org and the attempt', () => {
    const doc = buildClaimRecordDocument(
      input({
        attempt: 2,
        approvals: [
          approval({
            decision: 'return',
            actorName: 'Dr Guide',
            comments: 'Attach the original ticket',
          }),
          approval({ stage: 1, role: 'guide', actorName: 'Dr Guide' }),
          approval({ stage: 2, role: 'chair', actorName: 'Prof Chair' }),
        ],
      }),
    )

    const trail = doc.sections.find((section) => section.title === 'Approval Trail')
    expect(trail?.table?.rows).toHaveLength(3)
    expect(trail?.table?.rows[0]).toEqual([
      '1',
      'Guide',
      'Returned',
      'Dr Guide',
      '12 Mar 2026',
      'Attach the original ticket',
    ])

    expect(
      doc.sections
        .find((section) => section.title === 'Claimant Particulars')
        ?.fields?.find((field) => field.label === 'Guide / Supervisor')?.value,
    ).toBe('Dr Guide')

    expect(doc.subtitle).toContain('Centre for Quantum Science and Technologies')
    expect(doc.meta.find((field) => field.label === 'Attempt')?.value).toBe('2')

    const signatureNames = doc.signatures.map((signature) => signature.name)
    expect(signatureNames).toEqual(['Asha Scholar', 'Dr Guide', 'Prof Chair'])
    expect(
      doc.officeUse.signatures.some((signature) => signature.name === 'Prof Chair'),
    ).toBe(true)
  })

  it('does not claim office verification on an unapproved claim', () => {
    const doc = buildClaimRecordDocument(
      input({
        claim: {
          ...input().claim,
          status: 'submitted',
          statusLabel: 'submitted',
          decidedAt: null,
          decidedBy: null,
        },
        approvals: [],
      }),
    )

    expect(doc.officeUse.signatures).toEqual([
      {
        title: 'CQST Office',
        name: 'Pending verification',
        detail: 'No office member has acted on this claim',
      },
    ])
    expect(doc.signatures.map((signature) => signature.name)).toEqual(['Asha Scholar'])
  })
})

describe('amountInWords', () => {
  it('carries a rounded paisa instead of printing a blank unit', () => {
    // 99.999 rounds to 100 rupees; the old builder produced "Ninety Nine Rupees
    // and  Paise".
    expect(amountInWords(99.999)).toBe('One Hundred Rupees Only')
    expect(amountInWords(99.999)).not.toContain('and  Paise')
  })

  it('still prints paise when there are some', () => {
    expect(amountInWords(10.5)).toBe('Ten Rupees and Fifty Paise Only')
  })
})
