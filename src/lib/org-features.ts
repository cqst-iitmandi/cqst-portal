/**
 * Per-tenant surfaces.
 *
 * Most of the portal is the same for every org. A few pages describe one
 * tenant's own infrastructure (the CQST server and HPC guide), so they must be
 * resolved from the active org rather than assumed. This module is the single
 * place that answers "is this the CQST org?", so the nav, the guide index and
 * the guide pages cannot disagree.
 *
 * It is pure and client-safe: it takes a code, never a database row.
 */

/** The org whose own machine the Server & HPC guide documents. */
export const CQST_ORG_CODE = 'CQST'

/** True only when the active org really is CQST (case/space tolerant). */
export function isCqstOrg(orgCode?: string | null): boolean {
  return orgCode?.trim().toUpperCase() === CQST_ORG_CODE
}
