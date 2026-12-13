/**
 * Tenant propagation for service-role writes (0060).
 *
 * The service role bypasses RLS, so a child row inserted by an action lands in
 * whatever org the *column default* resolves: `coalesce(app.active_org_id(),
 * app.default_org_id())`. For a staffer who belongs to two orgs, or for a
 * public form with no JWT at all, that is the actor's primary org or CQST - not
 * the parent record's org. 0060 §3 made the boundary restrictive, so the row is
 * then either invisible to the parent's org or visible to the wrong one.
 *
 * The rule these helpers enforce is narrow on purpose: **a child row carries
 * its parent's org, and an actor may only act on a row in an org they
 * administer.** A missing parent org (a row written before 0045 backfilled the
 * column) is left to the database default, which keeps single-org CQST
 * unchanged.
 *
 * Deliberately framework-free and `server-only`-free: actions and unit tests
 * both import it.
 */

/** A parent org id as it appears on the row the child hangs from. */
export type ParentOrgId = string | null | undefined

/**
 * Add `org_id` to a child row when the parent has one.
 *
 * The key is omitted, not set to `null`, when the parent has no org: an
 * explicit NULL would defeat the column default and, for a table under the
 * 0060 restrictive policy, make the row unreadable. Omission keeps the
 * historical `coalesce(active_org, default_org)` fallback for a database that
 * predates the backfill.
 */
export function withOrgId<T extends object>(
  row: T,
  orgId: ParentOrgId,
): T & { org_id?: string } {
  const trimmed = typeof orgId === 'string' ? orgId.trim() : ''
  return trimmed.length > 0 ? { ...row, org_id: trimmed } : { ...row }
}

/**
 * The first resolved org from the candidates an action has, in precedence
 * order: the record's own org, then the recipient's, then the caller's.
 * Empty strings are treated as absent so a blank id cannot win.
 */
export function resolveRecordOrg(...candidates: readonly ParentOrgId[]): string | null {
  for (const candidate of candidates) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : ''
    if (trimmed.length > 0) return trimmed
  }
  return null
}

export interface OrgActorScope {
  /** Orgs the actor administers (office or chair seat). */
  orgIds?: readonly string[]
  /** A platform super administrator is outside the org plane. */
  isSuperAdmin?: boolean
  /**
   * A database with no org rows at all: the pre-0045 global `office`/`chair`
   * grant still works, exactly as `requireOnboardingStaff` already allows.
   */
  legacyAdmin?: boolean
}

/**
 * True when the actor may read or decide a row belonging to `rowOrgId`.
 *
 * A row with no org is a pre-backfill row on a single-org database and is
 * allowed: 0045 backfilled every existing row and set the default, so this
 * branch is transitional, not a hole to aim at.
 */
export function canAdministerOrg(rowOrgId: ParentOrgId, scope: OrgActorScope): boolean {
  const orgId = typeof rowOrgId === 'string' ? rowOrgId.trim() : ''
  if (orgId.length === 0) return true
  if (scope.isSuperAdmin) return true

  const administered = scope.orgIds ?? []
  if (administered.includes(orgId)) return true

  return administered.length === 0 && scope.legacyAdmin === true
}

/**
 * The orgs a session may administer. Seat first: a transferred-out holder's
 * stale global grant does not appear here, which is the whole point of 0054.
 */
export function administeredOrgIds(
  orgs: readonly { id: string; office?: boolean; chair?: boolean }[],
): string[] {
  return orgs.filter((org) => org.office || org.chair).map((org) => org.id)
}

/**
 * The part of a session the org rules need. `SessionUser` satisfies it, and so
 * does a test fixture, so this module stays free of `server-only` imports.
 */
export interface SessionOrgShape {
  /** Active org; `null` for a platform super_admin. */
  orgId?: string | null
  roles: readonly string[]
  orgs: readonly { id: string; office?: boolean; chair?: boolean }[]
}

/**
 * Build the actor scope from a session.
 *
 * `legacyAdmin` mirrors `hasLegacyOrgAdmin` in the console actions: a database
 * with no org rows at all (pre-0045) still honours the global office/chair
 * grant. On a live org plane an empty seat list means "administers nothing",
 * which is exactly what a transferred-out holder must get.
 */
export function adminScopeFor(session: SessionOrgShape): OrgActorScope {
  return {
    orgIds: administeredOrgIds(session.orgs),
    isSuperAdmin: session.roles.includes('super_admin'),
    legacyAdmin:
      session.orgs.length === 0 &&
      (session.orgId ?? null) === null &&
      session.roles.some((role) => role === 'office' || role === 'chair'),
  }
}

/**
 * True when the session may act on a record belonging to `rowOrgId`.
 *
 * This is the action-layer complement to the RLS predicate: the service client
 * bypasses RLS, so a write that names another org's row must be refused before
 * it happens, not merely be invisible afterwards.
 */
export function sessionMayAdministerOrg(
  session: SessionOrgShape,
  rowOrgId: ParentOrgId,
): boolean {
  return canAdministerOrg(rowOrgId, adminScopeFor(session))
}

/**
 * `org_id` predicate for a service-role read that is tenant-scoped.
 * `undefined` means "no predicate": a platform super_admin, or a database with
 * no org plane yet (the pre-0045 single-org case).
 */
export function orgIdFilterFor(session: SessionOrgShape): string[] | undefined {
  if (session.roles.includes('super_admin')) return undefined
  const scope = administeredOrgIds(session.orgs)
  return scope.length > 0 ? scope : undefined
}
