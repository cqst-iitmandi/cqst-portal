import type { InternshipKind, MtpStatus } from '@/types/database'

/**
 * MTP / internship presentation logic (0049).
 *
 * The database owns access: `app.has_active_student_access()` and the RLS
 * policies decide who may read a row and when access ends. This module only
 * turns a dated assignment into the words a person reads: live, upcoming,
 * ended or closed, how many days are left, and the status label.
 *
 * Pure functions, no database, no clock. Dates are inclusive ISO days
 * (`YYYY-MM-DD`) exactly as Postgres `date` columns return them: `ends_on` is
 * the last day access is granted.
 */

export type AssignmentStatus = MtpStatus
export type AssignmentKind = 'mtp' | 'internship'
export type AssignmentLifecycle = 'live' | 'upcoming' | 'ended' | 'closed'
export type AssignmentStamp = 'approved' | 'neutral' | 'rejected'

/** The part of an assignment row the lifecycle rules read. */
export interface AssignmentWindow {
  startsOn: string
  endsOn: string | null
  status: string
}

/** An assignment as a view may render it, independent of the query module. */
export interface AssignmentRecord extends AssignmentWindow {
  id: string
  kind: AssignmentKind
  internshipKind: InternshipKind | null
  title: string
  /** MTP academic term; `null` for an internship. */
  term: string | null
  personName: string
  /** Guide (MTP) or supervisor (internship). */
  leadName: string | null
  orgName: string
  stipendAmount: number | null
}

/**
 * `live` is the only state that grants access. `closed` is a completed or
 * cancelled row: its dates no longer matter. An open-ended row is live until
 * the office sets an end date.
 */
export function assignmentLifecycle(
  window: AssignmentWindow,
  today: string,
): AssignmentLifecycle {
  if (window.status !== 'active') return 'closed'
  if (window.startsOn > today) return 'upcoming'
  if (window.endsOn !== null && window.endsOn < today) return 'ended'
  return 'live'
}

/**
 * Whole days after `today` until the inclusive end date. The last day is `0`
 * ("ends today"), so a positive number always means at least that many more
 * days still follow. `null` means the assignment has no end date.
 */
export function remainingDays(endsOn: string | null, today: string): number | null {
  if (endsOn === null) return null

  const end = Date.parse(`${endsOn}T00:00:00Z`)
  const start = Date.parse(`${today}T00:00:00Z`)
  if (Number.isNaN(end) || Number.isNaN(start)) return null

  const diff = Math.floor((end - start) / 86_400_000)
  return diff > 0 ? diff : 0
}

/**
 * The furthest end date among live assignments, or `null` when every live row
 * is open-ended (an internal internship may be) or there is no live row.
 * Used for the single "Access ends on …" banner.
 */
export function latestLiveEnd(
  windows: readonly AssignmentWindow[],
  today: string,
): string | null {
  let latest: string | null = null

  for (const window of windows) {
    if (assignmentLifecycle(window, today) !== 'live') continue
    if (window.endsOn === null) continue
    if (latest === null || window.endsOn > latest) latest = window.endsOn
  }

  return latest
}

/** `31 May 2027`, or an em dash when the row has no end date. */
export function formatAssignmentDate(iso: string | null): string {
  if (iso === null) return '—'

  const ms = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(ms)) return iso

  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(ms)
}

export function assignmentKindLabel(
  kind: AssignmentKind,
  internshipKind: InternshipKind | null,
): string {
  if (kind === 'mtp') return 'MTP'
  if (internshipKind === 'external') return 'Internship · external'
  if (internshipKind === 'internal') return 'Internship · internal'
  return 'Internship'
}

export function assignmentStatusLabel(status: string): string {
  if (status === 'active') return 'Active'
  if (status === 'completed') return 'Completed'
  if (status === 'cancelled') return 'Cancelled'
  return status
}

export function assignmentStatusStamp(status: string): AssignmentStamp {
  if (status === 'active') return 'approved'
  if (status === 'cancelled') return 'rejected'
  return 'neutral'
}

/**
 * Roles that may appear as the guide of an MTP or the supervisor of an
 * internship. The nav entry is further gated on an actual assignment row.
 */
export const ASSIGNMENT_SUPERVISOR_ROLES: readonly string[] = [
  'super_admin',
  'chair',
  'prof',
  'office',
]

export function canSuperviseAssignments(roles: readonly string[]): boolean {
  return roles.some((role) => ASSIGNMENT_SUPERVISOR_ROLES.includes(role))
}
