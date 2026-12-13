import { describe, expect, it } from 'vitest'

import {
  attemptLabel,
  canCorrectReturnedClaim,
  isAwaitingCorrection,
  isProxyClaim,
  proxyRaiserCannotDecide,
  type ClaimLifecycleClaim,
} from '@/components/claims/lifecycle'

/**
 * The return → correct → resubmit loop (0055).
 *
 * `app.claim_awaiting_correction()`, the restrictive claim policy and the
 * server action all read the same three fields. These cases pin the meaning so
 * a page, an action or a migration cannot drift from the others.
 */

function claim(overrides: Partial<ClaimLifecycleClaim> = {}): ClaimLifecycleClaim {
  return {
    status: 'submitted',
    route: 'guide_chair',
    stage: 1,
    claimantId: 'scholar-1',
    raisedBy: 'scholar-1',
    returnedAt: '2026-03-01T10:00:00.000Z',
    resubmittedAt: null,
    attempt: 1,
    ...overrides,
  }
}

const CLAIMANT = { id: 'scholar-1', roles: ['phd'] as const }
const OFFICE = { id: 'office-1', roles: ['office'] as const }

describe('isAwaitingCorrection', () => {
  it('is true for a returned claim that has not been resubmitted', () => {
    expect(isAwaitingCorrection(claim())).toBe(true)
  })

  it('is false once the resubmission postdates the return', () => {
    expect(
      isAwaitingCorrection(
        claim({ resubmittedAt: '2026-03-02T10:00:00.000Z', attempt: 2 }),
      ),
    ).toBe(false)
  })

  it('stays true when the resubmission timestamp predates the return', () => {
    // A stale marker from an earlier round must not reopen the claim.
    expect(
      isAwaitingCorrection(
        claim({ resubmittedAt: '2026-02-01T10:00:00.000Z' }),
      ),
    ).toBe(true)
  })

  it('is false for any status other than submitted', () => {
    for (const status of ['draft', 'under_review', 'approved', 'rejected', 'cancelled']) {
      expect(isAwaitingCorrection(claim({ status })), status).toBe(false)
    }
  })

  it('is false when the claim was never returned', () => {
    expect(isAwaitingCorrection(claim({ returnedAt: null }))).toBe(false)
  })
})

describe('canCorrectReturnedClaim', () => {
  it('lets the claimant correct their own returned claim', () => {
    expect(canCorrectReturnedClaim(CLAIMANT, claim())).toBe(true)
  })

  it('refuses the claimant outside the correction window', () => {
    expect(
      canCorrectReturnedClaim(CLAIMANT, claim({ resubmittedAt: '2026-03-02T10:00:00.000Z' })),
    ).toBe(false)
  })

  it('lets the office that raised a proxy claim correct it in the window', () => {
    expect(
      canCorrectReturnedClaim(
        OFFICE,
        claim({ raisedBy: 'office-1', claimantId: 'scholar-1' }),
      ),
    ).toBe(true)
  })

  it('uses the seat, not a stale global office grant', () => {
    const proxy = claim({ raisedBy: 'office-1', claimantId: 'scholar-1' })

    // Seat-only office: no global role, but the live seat flag is true.
    expect(
      canCorrectReturnedClaim(
        { id: 'office-1', roles: [], isOrgOffice: true },
        proxy,
      ),
    ).toBe(true)

    // Transferred-out holder: the global role survived for the audit trail, but
    // the session resolved a live seat held by somebody else.
    expect(
      canCorrectReturnedClaim(
        { id: 'office-1', roles: ['office'], isOrgOffice: false },
        proxy,
      ),
    ).toBe(false)
  })

  it('refuses an office member who did not raise the claim', () => {
    expect(
      canCorrectReturnedClaim(
        OFFICE,
        claim({ raisedBy: 'other-office', claimantId: 'scholar-1' }),
      ),
    ).toBe(false)
  })

  it('refuses a non-office member who did not raise the claim', () => {
    expect(
      canCorrectReturnedClaim(
        { id: 'prof-1', roles: ['prof'] },
        claim({ raisedBy: 'office-1' }),
      ),
    ).toBe(false)
  })
})

describe('proxyRaiserCannotDecide', () => {
  it('blocks the proxy raiser at a relationship stage', () => {
    for (const route of ['guide', 'guide_chair'] as const) {
      expect(
        proxyRaiserCannotDecide('office-1', {
          route,
          stage: 1,
          claimantId: 'scholar-1',
          raisedBy: 'office-1',
        }),
        route,
      ).toBe(true)
    }
  })

  it('does not block the claimant or a different decider', () => {
    expect(
      proxyRaiserCannotDecide('scholar-1', {
        route: 'guide_chair',
        stage: 1,
        claimantId: 'scholar-1',
        raisedBy: 'office-1',
      }),
    ).toBe(false)
    expect(
      proxyRaiserCannotDecide('guide-1', {
        route: 'guide_chair',
        stage: 1,
        claimantId: 'scholar-1',
        raisedBy: 'office-1',
      }),
    ).toBe(false)
  })

  it('leaves the office route and the chair stage alone', () => {
    expect(
      proxyRaiserCannotDecide('office-1', {
        route: 'office',
        stage: 1,
        claimantId: 'scholar-1',
        raisedBy: 'office-1',
      }),
    ).toBe(false)
    expect(
      proxyRaiserCannotDecide('office-1', {
        route: 'guide_chair',
        stage: 2,
        claimantId: 'scholar-1',
        raisedBy: 'office-1',
      }),
    ).toBe(false)
  })
})

describe('isProxyClaim / attemptLabel', () => {
  it('recognises a claim entered for somebody else', () => {
    expect(isProxyClaim(claim({ raisedBy: 'office-1' }))).toBe(true)
    expect(isProxyClaim(claim({ raisedBy: 'scholar-1' }))).toBe(false)
    expect(isProxyClaim(claim({ raisedBy: null }))).toBe(false)
  })

  it('labels the correction round', () => {
    expect(attemptLabel({ attempt: 1 })).toBe('First attempt')
    expect(attemptLabel({ attempt: 2 })).toBe('Attempt 2')
    expect(attemptLabel({ attempt: null })).toBe('First attempt')
  })
})
