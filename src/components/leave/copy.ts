import type { StampVariant } from '@/components/ui/stamp'
import type { LeaveStatus } from '@/types/database'
import { LEAVE_TYPE_CONFIG } from '@/server/services/leave-policy'
import { pluralise } from '@/lib/utils'

/**
 * User-facing strings and presentation helpers for the leave module. Keeping
 * them here means a wording change is one file, and the pages read as markup
 * rather than prose.
 */

export const LEAVE_COPY = {
  academicYear: 'Academic year',
  balance: 'Balance',
  balanceHint: 'Master entitlement · unused days do not carry forward',
  daysAvailable: 'days available',
  emptyTitle: 'Nothing here',
  emptyDescription: 'No requests match this filter.',
  emptyAction: 'New request',
  newRequest: 'New request',
  submit: 'Submit request',
  submitting: 'Submitting…',
  reference: 'Reference',
  type: 'Type',
  dates: 'Dates',
  days: 'Days',
  status: 'Status',
  applicant: 'Applicant',
  scopeMine: 'My requests',
  scopeAll: 'All requests',
  proxyLabel: 'Raised on behalf',
  approvalsTitle: 'Approvals',
  approvalsIntro:
    'Every request is recommended at the first stage and decided by the Chairperson. Actions taken here are signed and recorded.',
  decideApprove: 'Approve',
  decideReturn: 'Return for correction',
  decideReject: 'Reject',
  comments: 'Comments',
  commentsHint: 'Required for a return or a rejection; optional when approving.',
} as const

export const STATUS_LABELS: Record<LeaveStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  advisor_review: 'With advisor',
  chair_review: 'With chair',
  approved: 'Approved',
  rejected: 'Rejected',
  returned: 'Returned',
  withdrawn: 'Withdrawn',
  active: 'On leave',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export function statusVariant(status: LeaveStatus): StampVariant {
  if (status === 'approved' || status === 'active' || status === 'completed') {
    return 'approved'
  }
  if (status === 'rejected') return 'rejected'
  if (status === 'returned') return 'info'
  if (status === 'draft' || status === 'withdrawn' || status === 'cancelled') {
    return 'neutral'
  }
  return 'pending'
}

/** The database stores the type key; the label lives in the policy config. */
export function leaveTypeLabel(key: string): string {
  if (key in LEAVE_TYPE_CONFIG) {
    return LEAVE_TYPE_CONFIG[key as keyof typeof LEAVE_TYPE_CONFIG].label
  }
  return key
}

/** `2026-27` -> `2026–27`. */
export function academicYearLabel(year: string): string {
  return year.replace('-', '–')
}

const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})

const DAY_YEAR = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

function parseDay(iso: string): Date | null {
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatDay(iso: string): string {
  const date = parseDay(iso)
  return date ? DAY.format(date) : iso
}

export function formatRange(startsOn: string, endsOn: string): string {
  if (startsOn.slice(0, 10) === endsOn.slice(0, 10)) return formatDay(startsOn)
  return `${formatDay(startsOn)} – ${formatDay(endsOn)}`
}

/** `9 Dec 2026, 11:12` — always rendered in UTC so server and client agree. */
export function formatMoment(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const day = DAY_YEAR.format(date)
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(date)
  return `${day}, ${time}`
}

export function daysLabel(days: number): string {
  return pluralise(days, 'day')
}
