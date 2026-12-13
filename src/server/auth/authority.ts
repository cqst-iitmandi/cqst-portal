import 'server-only'

import {
  canActAsOrgOffice as canActAsOrgOfficeFacts,
  canManageOrg as canManageOrgFacts,
} from '@/lib/authority'
import type { SessionUser } from './session'

/**
 * Seat-aware office/chair authority for server actions.
 *
 * One question, asked the same way everywhere: *may this person run the CQST
 * office's operational commands?* The answer is yes for the platform
 * `super_admin`, for a live office seat holder, for a live chair seat holder,
 * and (through the session bridge) for the legacy global role while the org has
 * no live seat for it.
 *
 * Before 0052 several actions asked `hasAnyRole(session.roles, ['office',
 * 'chair'])` instead. A future org office/chair who holds only a seat would
 * have been blocked at the action layer even though the policies already
 * accepted them. Ask this instead; it reads the same flags the policies use
 * (`app.is_org_office(app.active_org_id())` / `app.is_org_chair(...)`).
 *
 * This is still a hint, not the authority. Every action re-checks in Postgres
 * and surfaces the database's denial, because RLS is what actually decides.
 */
export function canManageOrg(session: SessionUser): boolean {
  return canManageOrgFacts(session)
}

/** Office authority only: raise-back and proxy entry, not the chair stage. */
export function canActAsOrgOffice(session: SessionUser): boolean {
  return canActAsOrgOfficeFacts(session)
}

/**
 * The MFA/authority rules live in the pure module so a unit test can pin them
 * without the `server-only` boundary. An action imports one module for the
 * gate, the AAL check and the database's denial.
 */
export {
  AAL2_DENIAL,
  hasRequiredAal,
  hasStrictAal2,
  isAuthorityDenial,
  requiresMfa,
  RLS_DENIED,
} from '@/lib/authority'
