import { ROLE_KEYS, type RoleKey } from '@/lib/rbac'
import type { AccountCapabilities, AccountStatus } from './types'
import type { AdminActorShape, AdminTargetShape } from './types'

/**
 * The admin console authority model.
 *
 * Mirrors `PLAN §3.2`, `ROLES.md` and `0015_rbac_and_ordinance_alignment.sql`:
 * - Role grants and revokes are strictly reserved for `super_admin` (any role
 *   except transfer-only `chair`, never self) and `chair` (roles strictly below
 *   `chair` on non-`super_admin` targets, never self). `office` CANNOT grant or
 *   revoke roles.
 * - `office` manages account creation, status moderation (hold/block/activate
 *   below `super_admin`), and atomic chair transfer (`transferChair`).
 *   `profiles_update_admin` still excludes `office`, so status writes by
 *   `office` use the service-role client after explicit checks.
 */

const CHAIR_GRANTABLE: readonly RoleKey[] = ['prof', 'office', 'phd', 'mtech', 'project_staff']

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
 * role. The target must be active and must not already hold chair.
 */
export function canTransferChair(
  actor: AdminActorShape,
  target: AdminTargetShape,
): boolean {
  if (actor.id === target.id) return false
  if (target.status !== 'active' || isChairAccount(target) || isAdminAccount(target)) return false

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
