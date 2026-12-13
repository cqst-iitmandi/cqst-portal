import type { StampVariant } from '@/components/ui/stamp'
import type { LeaveStatus } from '@/types/database'
import {
  leaveTypeLabelFor,
  type SanctioningAuthority,
} from '@/server/services/leave-policy'
import { pluralise } from '@/lib/utils'

/**
 * User-facing strings and presentation helpers for the leave module.
 * Aligned with IIT Mandi Leave Ordinances (Ref. IITMandi/Acad/Notf./2022/4706-13).
 */

export const LEAVE_COPY = {
  academicYear: 'Academic year',
  academicYearSpan: '1 August – 31 July',
  balance: 'Personal Leave balance',
  balanceHint:
    '30 days per academic year (1 Aug – 31 Jul). Unavailed 1st-half leave carries to 2nd half and lapses on 31 July.',
  daysAvailable: 'days available',
  separatePoolNote:
    'Does not deduct from the 30-day Personal Leave quota.',
  medicalNotice:
    'Medical Leave (up to 30 days/AY, separate pool) is subject to verification by the Institute Medical Officer. Scholarship is paid at half rate upon submitting medical reports and a fitness certificate through your Guide.',
  projectStaffNote:
    'Project-funded scholars and staff follow SRIC Project Staff leave norms; unavailed leave lapses at year-end with no encashment.',
  advanceNoticeNote:
    'IIT Mandi Clause 1 requires applying at least 10 days before the start date. Emergency cases may be submitted with justification.',
  noClubbingNote:
    'Clubbing two different leave types on consecutive days is not permitted (Clause 11). Prefixing or suffixing Saturdays, Sundays, and closed holidays is permitted (Clause 10).',
  stationLeaveNote:
    'You must not leave the campus/station before official sanction (Clause 1).',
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
    'Each request shows the authority that actually decides it: a project PI closes in one stage, a guide or the office recommends and the Chairperson decides, and the Chairperson’s own leave is recorded as an out-of-scope institute sanction. Actions taken here are signed into the hash chain.',
  decideApprove: 'Approve',
  decideReturn: 'Return for correction',
  decideReject: 'Reject',
  comments: 'Comments',
  commentsHint: 'Required for a return or a rejection; optional when approving.',
  printRecord: 'Print / Official Record',
  verifyLink: 'Verify hash seal',
  resubmitTitle: 'Correct and resubmit',
  resubmitHint:
    'Change the dates or the reason, then send the request back to the first approver.',
  resubmitAction: 'Resubmit for review',
  resubmitPending: 'Resubmitting…',
  resubmitReset: 'Discard changes',
  resubmitReasonLabel: 'Reason for leave',
  /**
   * Retired types still print on records. The label marks them as history so a
   * reader is not led to think half-day leave can still be requested.
   */
  historicalHalfDay: 'half day (historical)',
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
  return leaveTypeLabelFor(key)
}

export function sanctioningAuthorityLabel(
  authority: SanctioningAuthority | string,
  applicantIsChair = false,
): string {
  if (applicantIsChair) {
    return 'Dean (Academics) — out of scope; institute sanction recorded by the office'
  }
  return authority === 'dean_academics'
    ? 'Dean (Academics) — endorsed & forwarded via Chairperson, CQST'
    : 'Chairperson, CQST'
}

export function sanctioningStampText(
  authority: SanctioningAuthority | string,
): string {
  return authority === 'dean_academics'
    ? 'Endorsed & Forwarded by Chairperson, CQST for Dean (Academics) Sanction'
    : 'Sanctioned by Chairperson, CQST'
}

/** `2026-27` -> `2026–27`. */
export function academicYearLabel(year: string): string {
  return year.replace('-', '–')
}

export function academicHalfLabel(half: 1 | 2): string {
  return half === 1 ? 'First Half (1 Aug – 31 Jan)' : 'Second Half (1 Feb – 31 Jul)'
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
