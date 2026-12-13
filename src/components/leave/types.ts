import type { RoleKey } from '@/lib/rbac'
import type { Balance, LeaveWindow } from '@/server/services/leave-policy'

/**
 * Shapes shared by the leave server actions and the client islands that call
 * them. Kept free of `server-only` so both sides can import it.
 */

export type SubmitLeaveResult =
  { ok: true; id: string; ref: string } | { ok: false; message: string }

export type DecideLeaveResult =
  { ok: true; status: string } | { ok: false; message: string }

export type CancelLeaveResult = { ok: true } | { ok: false; message: string }

export type ResubmitLeaveResult = { ok: true } | { ok: false; message: string }

export interface TypeUsage {
  ayDays: number
  lifetimeCount: number
}

/** What the live calculator needs for one possible applicant. */
export interface ApplicantContext {
  balance: Balance
  existing: LeaveWindow[]
  applicantRoles?: RoleKey[]
  typeUsage?: Record<string, TypeUsage>
  joinedOn?: string | null
  fundingSource?: string | null
  hasActivePrimaryAdvisor?: boolean
  hasActiveProjectLead?: boolean
}

export type PreviewLeaveResult =
  ({ ok: true } & ApplicantContext) | { ok: false; message: string }

export interface PersonOption {
  id: string
  fullName: string
  email: string
  roleTitle: string | null
}
