/**
 * Org operational authority, for the action layer.
 *
 * Mirrors `app.can_manage_org()` (0052) and the seat helpers in
 * `0045_multi_org.sql`:
 *   - a live office/chair **seat** in the active org carries the same
 *     operational authority the legacy global `office`/`chair` role used to
 *     carry on its own;
 *   - the platform `super_admin` keeps its break-glass;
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
 * Office authority only. The chair is deliberately excluded: the office
 * raise-back and proxy-entry paths are the office's job, and a chair deciding a
 * request goes through the ordinary chair stage instead.
 */
export function canActAsOrgOffice(actor: OrgAuthorityFacts): boolean {
  return actor.isSuperAdmin || actor.isOrgOffice
}

/** PostgreSQL SQLSTATE for a row-level security refusal. */
export const RLS_DENIED = '42501'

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
