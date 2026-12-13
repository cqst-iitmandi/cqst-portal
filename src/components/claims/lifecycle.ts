import { hasOfficeAuthority } from '@/lib/authority'

import { isRelationshipStage, type ClaimRoute } from './routing'

/**
 * The return → correct → resubmit loop, as pure predicates.
 *
 * The same rules are enforced by `app.claim_awaiting_correction()` (0055) and
 * by `src/server/actions/claims.ts`. Keeping the predicate here means the page,
 * the action and the tests cannot disagree about what "waiting for correction"
 * means, and it stays testable without a database.
 */

export interface ClaimLifecycleClaim {
  status: string
  route: ClaimRoute
  stage: number
  claimantId: string
  raisedBy: string | null
  returnedAt: string | null
  resubmittedAt: string | null
  attempt?: number | null
}

/** True while a returned claim has not been resubmitted since the return. */
export function isAwaitingCorrection(claim: ClaimLifecycleClaim): boolean {
  if (claim.status !== 'submitted') return false
  if (!claim.returnedAt) return false
  if (!claim.resubmittedAt) return true
  return Date.parse(claim.resubmittedAt) < Date.parse(claim.returnedAt)
}

/** A claim somebody entered for another member. */
export function isProxyClaim(
  claim: Pick<ClaimLifecycleClaim, 'raisedBy' | 'claimantId'>,
): boolean {
  return Boolean(claim.raisedBy && claim.raisedBy !== claim.claimantId)
}

/**
 * Whether this member may replace the line items of a returned claim.
 *
 * The claimant always may. The office/super-admin who raised the claim on their
 * behalf may too — but only inside the correction window, and the column guard
 * refuses them any advance (0055). Office authority is the live seat when the
 * session carries one, so a transferred-out global `office` role does not keep
 * the correction right.
 */
export function canCorrectReturnedClaim(
  actor: {
    id: string
    roles: readonly string[]
    isOrgOffice?: boolean
    isOrgChair?: boolean
  },
  claim: ClaimLifecycleClaim,
): boolean {
  if (!isAwaitingCorrection(claim)) return false
  if (claim.claimantId === actor.id) return true

  return claim.raisedBy === actor.id && hasOfficeAuthority(actor)
}

/**
 * The proxy raiser is not the decider of a relationship-stage claim (audit C1).
 * RLS refuses the write and the action refuses with a sentence; the page hides
 * the decision form.
 */
export function proxyRaiserCannotDecide(
  actorId: string,
  claim: Pick<
    ClaimLifecycleClaim,
    'raisedBy' | 'claimantId' | 'route' | 'stage'
  >,
): boolean {
  return (
    isProxyClaim(claim) &&
    claim.raisedBy === actorId &&
    isRelationshipStage(claim.route, claim.stage)
  )
}

/** `Attempt 2` — printed beside the claim status after a correction. */
export function attemptLabel(claim: { attempt?: number | null }): string {
  const attempt = claim.attempt ?? 1
  return attempt > 1 ? `Attempt ${attempt}` : 'First attempt'
}
