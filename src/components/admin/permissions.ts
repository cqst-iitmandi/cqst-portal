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
 * Mirrors `PLAN §3.2`, `ROLES.md` and `0015_rbac_and_ordinance_alignment.sql`:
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
 * - `office` manages account status moderation (hold/block/activate below
 *   `super_admin`) and atomic chair transfer (`transferChair`).
 *   `profiles_update_admin` still excludes `office`, so status writes by
 *   `office` use the service-role client after explicit checks.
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

function isOffice(actor: AdminActorShape): boolean {
  return actor.roles.includes('office')
}

function isChair(actor: AdminActorShape): boolean {
  return actor.roles.includes('chair')
}

function isAdminAccount(target: AdminTargetShape): boolean {
  return target.roles.includes('super_admin')
}

function isChairAccount(target: AdminTargetShape): boolean {
  return target.roles.includes('chair')
}

/**
 * Status changes.
 *
 * - Nobody may change their own status.
 * - Super admin: any status, any account.
 * - Office: any status below super_admin (including the chair).
 * - Chair: hold/release a non-admin account only; never block, never touch an
 *   administrator or another chair. Releasing is limited to an existing hold so
 *   a chair cannot undo the office's block.
 */
export function canSetStatus(
  actor: AdminActorShape,
  target: AdminTargetShape,
  status: AccountStatus,
): boolean {
  if (actor.id === target.id) return false

  if (isSuperAdmin(actor)) return true

  if (isOffice(actor)) return !isAdminAccount(target)

  if (isChair(actor)) {
    if (isAdminAccount(target) || isChairAccount(target)) return false
    if (status === 'on_hold') return target.status === 'active'
    if (status === 'active') return target.status === 'on_hold'
    return false
  }

  return false
}

/**
 * Grants. The chair role is never granted here: it has exactly one holder and
 * moves only through `transferChair()`. Super admin is grantable by a super
 * admin only. Office staff cannot grant or revoke roles.
 */
export function canGrant(
  actor: AdminActorShape,
  target: AdminTargetShape,
  role: RoleKey,
): boolean {
  if (actor.id === target.id) return false
  if (role === 'chair') return false

  if (isSuperAdmin(actor)) return true

  if (isChair(actor)) {
    if (isAdminAccount(target)) return false
    return CHAIR_GRANTABLE.includes(role)
  }

  return false
}

export function canRevoke(
  actor: AdminActorShape,
  target: AdminTargetShape,
  role: RoleKey,
): boolean {
  return canGrant(actor, target, role)
}

/**
 * Chair transfer. Office and super admin only; the chair cannot move its own
 * role, and the outgoing holder never sees the control on themselves. The
 * target must be active, hold the professor role (the chair is drawn from the
 * faculty) and must not already hold chair.
 */
export function canTransferChair(
  actor: AdminActorShape,
  target: AdminTargetShape,
): boolean {
  if (actor.id === target.id) return false
  if (target.status !== 'active' || isChairAccount(target) || isAdminAccount(target)) return false
  if (!target.roles.includes('prof')) return false

  if (isSuperAdmin(actor)) return true
  if (isOffice(actor)) return true

  return false
}

export function accountCapabilities(
  actor: AdminActorShape,
  target: AdminTargetShape,
): AccountCapabilities {
  const grantableRoles = ROLE_KEYS.filter((role) => canGrant(actor, target, role))

  return {
    canActivate: canSetStatus(actor, target, 'active'),
    canHold: canSetStatus(actor, target, 'on_hold'),
    canBlock: canSetStatus(actor, target, 'blocked'),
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
    capabilities.grantableRoles.length > 0 ||
    capabilities.revocableRoles.length > 0 ||
    capabilities.canTransferChair
  )
}
