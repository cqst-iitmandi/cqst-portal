import type { ProfileStatus, RoleKey } from '@/types/database'

/** Statuses this console is allowed to set. `suspended` and `alumni` are set elsewhere. */
export type AccountStatus = 'active' | 'on_hold' | 'blocked'

export type AdminActionResult =
  { ok: true; message?: string } | { ok: false; message: string }

/** What the current actor may do to one account. Computed on the server, re-checked in the action. */
export interface AccountCapabilities {
  canActivate: boolean
  canHold: boolean
  canBlock: boolean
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
}

export const ACCOUNT_STATUSES: readonly AccountStatus[] = ['active', 'on_hold', 'blocked']
