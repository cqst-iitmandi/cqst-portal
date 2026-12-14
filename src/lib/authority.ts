import { isPrivileged } from '@/lib/rbac'

/**
 * Org operational authority, for the action layer.
 *
 * Mirrors `app.can_manage_org()` (0052) and the seat helpers in
 * `0045_multi_org.sql`:
 *   - a live office/chair **seat** in the active org carries the same
 *     operational authority the legacy global `office`/`chair` role used to
 *     carry on its own;
 *   - the platform `super_admin` keeps break-glass for platform actions; its
 *     access to academic data is the audited, time-bounded path in 0054, not a
 *     blanket read;
 *   - the legacy global role still works where the org has no live seat
 *     (`SessionUser.isOrgOffice`/`isOrgChair` resolve that bridge once per
 *     request), so nothing that worked before stops working.
 *
 * This module is pure — no database, no React, no `server-only` — so a unit
 * test can pin the rule and a Server Component could read it too. Postgres is
 * still the authority (PLAN §5.3): every action that gates on this also lets
 * RLS decide, and reports the database's answer when it disagrees.
 */
export interface OrgAuthorityFacts {
  /** Platform-global role, outside the org plane. */
  isSuperAdmin: boolean
  /** Live office seat in the active org, or the legacy bridge. */
  isOrgOffice: boolean
  /** Live chair seat in the active org, or the legacy bridge. */
  isOrgChair: boolean
}

/** Office *or* chair authority in the active org, plus the platform admin. */
export function canManageOrg(actor: OrgAuthorityFacts): boolean {
  return actor.isSuperAdmin || actor.isOrgOffice || actor.isOrgChair
}

/**
 * Office/chair authority in a named org, for an action that has already loaded
 * the record (a meeting, a booking). The active-org flags are not enough when a
 * member holds seats in two orgs and acts on the other one.
 */
export interface OrgSeatListFacts {
  isSuperAdmin: boolean
  orgs: readonly { id: string; office: boolean; chair: boolean }[]
}

export function canManageOrgId(actor: OrgSeatListFacts, orgId: string | null): boolean {
  if (actor.isSuperAdmin) return true
  if (!orgId) return false
  return actor.orgs.some((org) => org.id === orgId && (org.office || org.chair))
}

/**
 * Office authority only. The chair is deliberately excluded: the office
 * raise-back and proxy-entry paths are the office's job, and a chair deciding a
 * request goes through the ordinary chair stage instead.
 */
export function canActAsOrgOffice(actor: OrgAuthorityFacts): boolean {
  return actor.isSuperAdmin || actor.isOrgOffice
}

/** PostgreSQL SQLSTATE for a row-level security refusal. */
export const RLS_DENIED = '42501'

// ── Office / chair, from a seat or the transitional global role ─────────────

/**
 * The facts that decide office/chair authority. `SessionUser`, `AuthorityFacts`
 * and `ClaimAuthorityTarget` callers all satisfy this shape.
 *
 * Precedence: the platform `super_admin`, then an explicit seat flag, then —
 * only when the caller supplied no seat fact at all — the legacy global role.
 * A live seat held by someone else must answer false even if the transferred-out
 * holder's `user_roles` row survived for the audit trail.
 */
export interface SeatRoleFacts {
  roles: readonly string[]
  isOrgOffice?: boolean
  isOrgChair?: boolean
}

export function hasOfficeAuthority(facts: SeatRoleFacts): boolean {
  if (facts.roles.includes('super_admin')) return true
  if (typeof facts.isOrgOffice === 'boolean') return facts.isOrgOffice
  return facts.roles.includes('office')
}

export function hasChairAuthority(facts: SeatRoleFacts): boolean {
  if (facts.roles.includes('super_admin')) return true
  if (typeof facts.isOrgChair === 'boolean') return facts.isOrgChair
  return facts.roles.includes('chair')
}

// ── MFA / assurance level ───────────────────────────────────────────────────

/** The facts that decide whether a session must complete AAL2. */
export interface MfaRequirementFacts {
  roles: readonly string[]
  /**
   * A live office/chair seat in any org the caller belongs to, or the legacy
   * bridge. A seat is operational authority in Postgres (`can_manage_org`), so
   * it carries the same MFA obligation the global role always did.
   */
  hasOrgSeat: boolean
  /** The caller already registered an authenticator; keep them required. */
  mfaEnrolled: boolean
  /**
   * The `policy.mfa_required` platform switch. Omitted means "on": an unreadable
   * flag must not silently lower the bar (`getSession` passes the resolved
   * value).
   */
  policyEnabled?: boolean
  /**
   * Temporary operational bypass: when `MFA_DISABLED=true`, no session is
   * required to complete AAL2. Re-enable by removing the flag and restarting.
   */
  disabled?: boolean
}

/**
 * Whether this session must be AAL2. One rule, used by `getSession()` so the
 * page guard, the action gates and the UI all read the same answer.
 *
 * Seat-only staff are the reason this is not `isPrivileged(roles)` alone: a
 * future office/chair who holds the seat without the legacy global role would
 * otherwise keep a password-only session while being able to move authority
 * (audit 01 H3). An enrolled person stays required even if the policy flag is
 * switched off, so an existing authenticator is never quietly bypassed.
 */
export function requiresMfa(facts: MfaRequirementFacts): boolean {
  if (facts.disabled) return false
  if (facts.mfaEnrolled) return true
  if (facts.policyEnabled === false) return false
  return isPrivileged(facts.roles) || facts.hasOrgSeat
}

/** The assurance-level facts the gate needs; `SessionUser` satisfies this. */
export interface AalFacts {
  aal: 'aal1' | 'aal2' | null
  mfaRequired: boolean
}

export const AAL2_DENIAL =
  'Complete two-factor authentication (AAL2) before performing this action.'

/**
 * The request-boundary MFA rule: a session that needs MFA is only usable at
 * AAL2; a session that does not need it is fine at AAL1.
 *
 * `SessionUser.mfaRequired` is always resolved by `getSession()`, so there is no
 * second live AAL read here. (The five copies this replaces each kept a dead
 * fallback branch for a session that never appeared.)
 */
export function hasRequiredAal(session: AalFacts): boolean {
  return !session.mfaRequired || session.aal === 'aal2'
}

/**
 * A privileged write always needs AAL2, whatever the feature flag says.
 *
 * Used by actions whose authority is office/chair by definition (seat
 * transfer). The proxy's AAL gate is path-based; a Server Action is a POST to
 * any URL, so the action itself must be the gate (audit H3).
 */
export function hasStrictAal2(session: AalFacts): boolean {
  return session.aal === 'aal2'
}

/**
 * True when the database refused on authority grounds (an RLS `using` /
 * `with check`, or a `raise ... errcode = '42501'` inside a helper).
 *
 * A seat can lapse between the session read and the write, and a database that
 * has not applied 0052 still knows only the global role. Either way the action
 * should repeat the same denial the gate would have given instead of leaking
 * "new row violates row-level security policy".
 */
export function isAuthorityDenial(error: { code?: string | null } | null): boolean {
  return error?.code === RLS_DENIED
}
