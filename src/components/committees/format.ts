import type { StampVariant } from '@/components/ui/stamp'
import { roleLabel, type RoleKey } from '@/lib/rbac'
import { titleCase } from '@/lib/utils'

/**
 * Labels and small pure helpers shared by the committee screens, the public
 * review page and the server actions.
 *
 * The kind of committee follows the degree, as the case study states it:
 * PhD, iPhD and Joint PhD are reviewed by the Departmental Committee (DC), the
 * doctoral body; M.Tech (Research) and course-based degrees by the Academic
 * Progress Committee (APC). `kindForScholarRoles` and `app.review_kind_for`
 * (0055) must agree — `tests/unit/review-kind.test.ts` pins both.
 */

export type CommitteeKind = 'dc' | 'apc'
export type CommitteeStatus = 'active' | 'closed'
export type CommitteeMemberRole = 'chair' | 'member' | 'co_guide' | 'guide'
export type ProgressReportStatus = 'submitted' | 'approved' | 'returned'

export const COMMITTEE_KINDS: readonly CommitteeKind[] = ['dc', 'apc']

export const COMMITTEE_MEMBER_ROLES: readonly CommitteeMemberRole[] = [
  'chair',
  'member',
  'co_guide',
  'guide',
]

export const PROGRESS_STATUSES: readonly ProgressReportStatus[] = [
  'submitted',
  'approved',
  'returned',
]

/** Degrees that carry a committee. Coursework M.Tech and M.Sc. do not. */
export const COMMITTEE_SCHOLAR_ROLES: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
]

/** Degrees that submit progress reports to a committee. */
export const PROGRESS_SCHOLAR_ROLES: readonly RoleKey[] = [
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
]

export function isCommitteeScholarRole(role: RoleKey): boolean {
  return COMMITTEE_SCHOLAR_ROLES.includes(role)
}

export function isProgressScholarRole(role: RoleKey): boolean {
  return PROGRESS_SCHOLAR_ROLES.includes(role)
}

/** PhD / iPhD / Joint PhD -> DC; M.Tech (R) and course-based -> APC; else null. */
export function kindForScholarRoles(roles: readonly RoleKey[]): CommitteeKind | null {
  if (roles.includes('phd') || roles.includes('iphd') || roles.includes('joint_phd')) {
    return 'dc'
  }
  if (roles.includes('mtech') || roles.includes('mtech_coursework')) return 'apc'
  return null
}

export function scholarshipProgram(roles: readonly RoleKey[]): string {
  const scholarRole = roles.find((role) => isProgressScholarRole(role))
  return scholarRole ? roleLabel(scholarRole) : 'Scholar'
}

export function committeeKindLabel(kind: CommitteeKind): string {
  return kind === 'dc'
    ? 'Departmental Committee (DC)'
    : 'Academic Progress Committee (APC)'
}

export function committeeKindShort(kind: CommitteeKind): string {
  return kind === 'dc' ? 'DC' : 'APC'
}

export function committeeKindDescription(kind: CommitteeKind): string {
  return kind === 'dc'
    ? 'Reviews the six-monthly or annual progress of a PhD, iPhD or Joint PhD scholar.'
    : 'Reviews the six-monthly progress of an M.Tech (Research) or course-based scholar.'
}

export function committeeMemberRoleLabel(role: string): string {
  if (role === 'co_guide') return 'Co-guide'
  if (role === 'chair') return 'Chair'
  if (role === 'guide') return 'Guide'
  if (role === 'member') return 'Member'
  return titleCase(role)
}

export function committeeStatusLabel(status: CommitteeStatus): string {
  return status === 'active' ? 'Active' : 'Closed'
}

export function committeeStatusStamp(status: CommitteeStatus): StampVariant {
  return status === 'active' ? 'approved' : 'neutral'
}

export function progressStatusLabel(status: ProgressReportStatus): string {
  if (status === 'approved') return 'Approved'
  if (status === 'returned') return 'Returned'
  return 'Submitted'
}

export function progressStatusStamp(status: ProgressReportStatus): StampVariant {
  if (status === 'approved') return 'approved'
  if (status === 'returned') return 'rejected'
  return 'pending'
}

function toDate(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? null : date
}

/** `12 Jun 2026`, or an em dash. */
export function day(iso: string | null): string {
  if (!iso) return '—'
  const date = toDate(iso.slice(0, 10))
  if (!date) return iso
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

/** `Jan 2026 – Jun 2026`, or one open end, or an em dash. */
export function reportPeriod(
  start: string | null,
  end: string | null,
  label: string,
): string {
  if (start || end) {
    const left = start ? day(start) : 'open'
    const right = end ? day(end) : 'open'
    return `${left} – ${right}`
  }
  return label
}

/** Absolute public review URL for a committee member token. */
export function reviewUrl(appUrl: string, token: string): string {
  return `${appUrl.replace(/\/+$/, '')}/committee/${token}`
}
