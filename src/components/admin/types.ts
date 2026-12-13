import type { ProfileStatus, RoleKey } from '@/types/database'

/** Every status this console may set. `alumni` is terminal; `suspended` is platform-only. */
export type AccountStatus = 'active' | 'on_hold' | 'blocked' | 'suspended' | 'alumni'

export type AdminActionResult =
  { ok: true; message?: string } | { ok: false; message: string }

/** What the current actor may do to one account. Computed on the server, re-checked in the action. */
export interface AccountCapabilities {
  canActivate: boolean
  canHold: boolean
  canBlock: boolean
  /** Platform only: a super administrator suspends an account. */
  canSuspend: boolean
  /** Office or super administrator: an active account graduates (terminal). */
  canAlumni: boolean
  grantableRoles: RoleKey[]
  revocableRoles: RoleKey[]
  canTransferChair: boolean
}

export interface AdminActorShape {
  id: string
  roles: readonly RoleKey[]
  /**
   * Live office seat in the actor's active org (or the legacy bridge). When
   * present it is authoritative: a stale global `office` role with a live seat
   * held by someone else answers false and must be denied.
   */
  isOrgOffice?: boolean
  /** Live chair seat in the actor's active org (or the legacy bridge). */
  isOrgChair?: boolean
}

export interface AdminTargetShape {
  id: string
  status: ProfileStatus
  roles: readonly RoleKey[]
  /**
   * True when the target holds a live office/chair seat. A seat-only chair has
   * no global `chair` role, so the office must not be able to act on them.
   */
  isChairHolder?: boolean
}

export const ACCOUNT_STATUSES: readonly AccountStatus[] = [
  'active',
  'on_hold',
  'blocked',
  'suspended',
  'alumni',
]
