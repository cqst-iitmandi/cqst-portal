import {
  highestRank,
  ROLE_KEYS,
  ROLES,
  type RoleKey,
  type RoleList,
} from '@/lib/rbac'
import type { AccountCapabilities, AccountStatus } from './types'
import type { AdminActorShape, AdminTargetShape } from './types'

/**
 * The admin console authority model.
 *
 * Mirrors `PLAN §3.2`, `ROLES.md`, `0015_rbac_and_ordinance_alignment.sql` and
 * the org predicates in `0045_multi_org.sql` / `0047_org_admin_fixes.sql`:
 * - Account creation follows the same strict hierarchy as grants: an actor may
 *   create only roles whose rank is strictly below their own highest role.
 *   Office (40) creates scholars (20); chair (80) adds professor (60) and
 *   office (40); the chair exception that let the office create one was
 *   removed. `super_admin` creates every role below 100, and a second
 *   `super_admin` only with an explicit confirmation (see `createAccount`).
 * - Role grants and revokes are strictly reserved for `super_admin` (any role
 *   except transfer-only `chair`, never self) and `chair` (roles strictly below
 *   `chair` on non-`super_admin` targets, never self). `office` CANNOT grant or
 *   revoke roles.
 * - `office` manages account status moderation (hold/block/activate/alumni
 *   below `super_admin`) and atomic chair transfer (`transferChair`). It may not
 *   act on the chair (the org's final authority) and cannot suspend: suspension
 *   is platform-only. `profiles_update_admin` excludes `office`, so the status
 *   write goes through `public.set_account_status()` (0066), which applies the
 *   same rules in the database.
 *
 * Org scope: rank alone is not authority across organisations. When the caller
 * supplies seat state (`isOrgOffice` / `isOrgChair`) it decides who is office or
 * chair — a stale global grant answers false. Otherwise the org maps (`orgs` /
 * `orgIds`, read from `org_memberships` and `org_role_seats`) are used, and
 * every decision also requires the target to be in an org the actor belongs to.
 * Chair transfer additionally requires a live office or chair seat in the
 * target's org. A platform `super_admin` stays outside the org plane. Callers
 * that cannot supply org context (a database without 0045) keep the pre-org
 * rank rules, which are the single-org approximation.
 */

const CHAIR_GRANTABLE: readonly RoleKey[] = [
  'prof',
  'resources_manager',
  'office',
  'phd',
  'mtech',
  'postdoc',
  'project_staff',
]

/** Every role, highest rank first. Creation walks this list top-down. */
const ROLE_ORDER: readonly RoleKey[] = (Object.keys(ROLES) as RoleKey[]).sort(
  (a, b) => ROLES[b].rank - ROLES[a].rank,
)

/** An actor's authority inside the org plane. */
export interface AdminOrgAuthority {
  /** Orgs the actor actively belongs to. */
  orgIds: readonly string[]
  /** Orgs where the actor holds a live office seat (or the legacy bridge). */
  officeOrgIds: readonly string[]
  /** Orgs where the actor holds a live chair seat (or the legacy bridge). */
  chairOrgIds: readonly string[]
}

/** `undefined` means the org layer was not readable; fall back to single-org rules. */
export type AdminActorWithOrgs = AdminActorShape & {
  orgs?: AdminOrgAuthority
}

/** `undefined` means the target's orgs are unknown; an empty list is "no org". */
export type AdminTargetWithOrgs = AdminTargetShape & {
  orgIds?: readonly string[]
}

/**
 * Roles this actor may create. Strictly lower rank than the actor's highest
 * role, which also excludes `super_admin` itself (rank 100): creating another
 * one is a deliberate, separately confirmed case in `createAccount`.
 */
export function creatableRoles(actorRoles: RoleList): RoleKey[] {
  const rank = highestRank(actorRoles)
  if (rank === 0) return []
  return ROLE_ORDER.filter((role) => ROLES[role].rank < rank)
}

/** True when `role` sits strictly below the actor's own rank. */
export function canCreateRole(actorRoles: RoleList, role: RoleKey): boolean {
  return creatableRoles(actorRoles).includes(role)
}

function isSuperAdmin(actor: AdminActorShape): boolean {
  return actor.roles.includes('super_admin')
}

/**
 * True when the actor's seat state was supplied by the caller.
 *
 * `getSession()` resolves the flags per org (a live seat wins; the global role
 * only bridges while that org has no seat). Once the caller passes them, the
 * raw role list must not override them: a transferred-out office still holds
 * `user_roles.office` for the audit trail and answers false here.
 */
function hasSeatFacts(actor: AdminActorShape): boolean {
  return typeof actor.isOrgOffice === 'boolean' || typeof actor.isOrgChair === 'boolean'
}

/**
 * Office authority in the target's org.
 *
 * Precedence: the per-org seat map (it covers every org the person belongs to,
 * not only the active one), then explicit seat flags, then — only for a caller
 * with no org information at all (pre-0045) — the legacy global role.
 */
function officeAuthority(
  actor: AdminActorWithOrgs,
  target: AdminTargetWithOrgs,
): boolean {
  if (isSuperAdmin(actor)) return true

  const authority = actor.orgs
  if (authority) {
    return orgsOverlap(authority.officeOrgIds, target.orgIds)
  }

  if (hasSeatFacts(actor)) return actor.isOrgOffice === true

  return actor.roles.includes('office')
}

/** Chair authority in the target's org, with the same precedence. */
function chairAuthority(
  actor: AdminActorWithOrgs,
  target: AdminTargetWithOrgs,
): boolean {
  if (isSuperAdmin(actor)) return true

  const authority = actor.orgs
  if (authority) {
    return orgsOverlap(authority.chairOrgIds, target.orgIds)
  }

  if (hasSeatFacts(actor)) return actor.isOrgChair === true

  return actor.roles.includes('chair')
}

/**
 * A managed-org set intersects the target's orgs. Unknown target orgs fall back
 * to "the actor manages something", matching the pre-0045 approximation.
 */
function orgsOverlap(
  managed: readonly string[],
  targetOrgs: readonly string[] | undefined,
): boolean {
  if (!targetOrgs) return managed.length > 0
  return targetOrgs.some((org) => managed.includes(org))
}

function isAdminAccount(target: AdminTargetShape): boolean {
  return target.roles.includes('super_admin')
}

function isChairAccount(target: AdminTargetShape): boolean {
  return target.isChairHolder === true || target.roles.includes('chair')
}

/**
 * A non-platform actor may only act on a person who shares an org. When org
 * context is absent (pre-0045), the legacy rank rules apply unchanged.
 */
function sharesOrg(
  actor: AdminActorWithOrgs,
  target: AdminTargetWithOrgs,
): boolean {
  if (isSuperAdmin(actor)) return true

  const authority = actor.orgs
  if (!authority) return true

  const targetOrgs = target.orgIds
  if (!targetOrgs) return true

  return targetOrgs.some((org) => authority.orgIds.includes(org))
}

/**
 * Status changes.
 *
 * - Nobody may change their own status; `alumni` is terminal.
 * - Super admin: any status, any account (the last-super-admin guard still runs).
 * - Office: any status below super_admin except the chair, which is the org's
 *   final authority and needs a super_admin. `suspended` is platform-only.
 * - Chair: hold/release a non-admin, non-chair account only. Releasing is
 *   limited to an existing hold so a chair cannot undo the office's block.
 * - `alumni` starts from `active` only (the RPC also refuses while a seat is held).
 */
export function canSetStatus(
  actor: AdminActorWithOrgs,
  target: AdminTargetWithOrgs,
  status: AccountStatus,
): boolean {
  if (actor.id === target.id) return false
  if (target.status === 'alumni') return false
  // `alumni` is a graduation of a live account, never a rescue from a hold or
  // a block. The RPC applies the same rule for every actor, including the SA.
  if (status === 'alumni' && target.status !== 'active') return false
  if (!sharesOrg(actor, target)) return false

  if (isSuperAdmin(actor)) return true

  // Suspension is a platform decision, not an office one.
  if (status === 'suspended') return false

  if (officeAuthority(actor, target)) {
    if (isAdminAccount(target) || isChairAccount(target)) return false
    if (status === 'alumni') return target.status === 'active'
    return true
  }

  if (chairAuthority(actor, target)) {
    if (isAdminAccount(target) || isChairAccount(target)) return false
    if (status === 'on_hold') return target.status === 'active'
    if (status === 'active') return target.status === 'on_hold'
    return false
  }

  return false
}

/**
 * Grants. The chair role is never granted here: it has exactly one holder per
 * org and moves only through `transferChair()`. Super admin is grantable by a
 * super admin only. Office staff cannot grant or revoke roles.
 */
export function canGrant(
  actor: AdminActorWithOrgs,
  target: AdminTargetWithOrgs,
  role: RoleKey,
): boolean {
  if (actor.id === target.id) return false
  if (target.status === 'alumni') return false
  if (role === 'chair') return false
  if (!sharesOrg(actor, target)) return false

  if (isSuperAdmin(actor)) return true

  if (chairAuthority(actor, target)) {
    if (isAdminAccount(target)) return false
    return CHAIR_GRANTABLE.includes(role)
  }

  // The office seat administers the centre's accounts and may assign or remove
  // any operational role below chair. Chair transfer and platform super-admin
  // stay outside its reach.
  if (officeAuthority(actor, target)) {
    if (isAdminAccount(target) || isChairAccount(target)) return false
    return role !== 'super_admin'
  }

  return false
}

export function canRevoke(
  actor: AdminActorWithOrgs,
  target: AdminTargetWithOrgs,
  role: RoleKey,
): boolean {
  return canGrant(actor, target, role)
}

/**
 * Chair transfer. The live chair of the target's org, or a platform super
 * admin; an office seat may not install a chair above its own authority (0071).
 * The chair cannot move its own role, and the outgoing holder never sees the
 * control on themselves. The target must be active, hold the professor role
 * (the chair is drawn from the faculty) and must not already hold chair.
 */
export function canTransferChair(
  actor: AdminActorWithOrgs,
  target: AdminTargetWithOrgs,
): boolean {
  if (actor.id === target.id) return false
  if (target.status !== 'active' || isChairAccount(target) || isAdminAccount(target)) return false
  if (!target.roles.includes('prof')) return false
  if (!sharesOrg(actor, target)) return false

  return chairAuthority(actor, target)
}

export function accountCapabilities(
  actor: AdminActorWithOrgs,
  target: AdminTargetWithOrgs,
): AccountCapabilities {
  const grantableRoles = ROLE_KEYS.filter((role) => canGrant(actor, target, role))

  return {
    canActivate: canSetStatus(actor, target, 'active'),
    canHold: canSetStatus(actor, target, 'on_hold'),
    canBlock: canSetStatus(actor, target, 'blocked'),
    canSuspend: canSetStatus(actor, target, 'suspended'),
    canAlumni: canSetStatus(actor, target, 'alumni'),
    grantableRoles,
    revocableRoles: grantableRoles.filter(
      (role) => target.roles.includes(role) && canRevoke(actor, target, role),
    ),
    canTransferChair: canTransferChair(actor, target),
  }
}

export function hasAccountActions(capabilities: AccountCapabilities): boolean {
  return (
    capabilities.canActivate ||
    capabilities.canHold ||
    capabilities.canBlock ||
    capabilities.canSuspend ||
    capabilities.canAlumni ||
    capabilities.grantableRoles.length > 0 ||
    capabilities.revocableRoles.length > 0 ||
    capabilities.canTransferChair
  )
}
