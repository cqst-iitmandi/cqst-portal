import {
  assignmentLifecycle,
  assignmentStatusLabel,
  formatAssignmentDate,
  remainingDays,
  type AssignmentRecord,
} from '@/lib/assignments'

/**
 * Copy for the read-only MTP / internship views (0049).
 *
 * The office counter at `/admin/students` is the write path; these pages only
 * explain what is recorded and when access ends.
 */
export const STUDENT_ACCESS_COPY = {
  my: {
    eyebrow: 'Student access',
    title: 'My MTP & internship',
    description:
      'The assignment recorded for you by the CQST office. It is read-only here; the office records, extends and ends it. Your portal access is exactly this record.',
    currentTitle: 'Current assignment',
    upcomingTitle: 'Starting soon',
    pastTitle: 'Earlier assignments',
    accessWindowLabel: 'Access window',
    noLiveAssignment: 'No live assignment is recorded for your account.',
    emptyTitle: 'No assignment recorded',
    emptyDescription:
      'The CQST office records the MTP or internship that opens the portal. Contact the office if this is unexpected.',
    officeNote:
      'Access ends on the assignment end date. The account and its records are kept; nothing is deleted.',
    manageLink: 'Office: student access',
  },
  supervision: {
    eyebrow: 'Supervision',
    title: 'MTP & internship supervision',
    description:
      'The MTP students and interns you guide. The list is read with your own permissions, so it contains only the assignments you supervise. The office records and extends them.',
    currentTitle: 'Current',
    pastTitle: 'Past',
    emptyTitle: 'No assignments yet',
    emptyDescription:
      'When the office records an MTP or internship with you as guide or supervisor, it appears here.',
    manageLink: 'Office: student access',
  },
  card: {
    student: 'Student',
    guide: 'Guide',
    supervisor: 'Supervisor',
    organisation: 'Organisation',
    starts: 'Starts',
    ends: 'Ends',
    remaining: 'Access remaining',
    notRecorded: 'Not recorded',
  },
} as const

/** One line under the supervision title; counts only, no names. */
export function supervisionSummary(
  total: number,
  current: number,
  past: number,
): string {
  const assignments = total === 1 ? '1 assignment' : `${total} assignments`
  return `${assignments} · ${current} current · ${past} past`
}

/**
 * The one sentence a student or guide needs: when access ends, and how long is
 * left. `endsOn` is inclusive; the last day reads "ends today".
 */
export function accessEndsMessage(endsOn: string | null, today: string): string {
  if (endsOn === null) {
    return 'Access is open-ended; the CQST office will confirm an end date.'
  }

  if (endsOn < today) {
    return `Access ended on ${formatAssignmentDate(endsOn)}.`
  }

  const remaining = remainingDays(endsOn, today)
  if (remaining === 0) {
    return 'Access ends today.'
  }

  const days = remaining === 1 ? '1 day remains' : `${remaining} days remain`
  return `Access ends on ${formatAssignmentDate(endsOn)} — ${days}.`
}

/**
 * The compact numeric form shown beside the dates. The prose form above is the
 * banner; this one answers "how many days" without repeating the sentence.
 */
export function remainingDaysMessage(endsOn: string | null, today: string): string {
  const remaining = remainingDays(endsOn, today)
  if (remaining === null) return 'No end date set'
  if (remaining === 0) return 'Ends today'
  return remaining === 1 ? '1 day' : `${remaining} days`
}

/** One line per row, so a past row reads as history rather than an error. */
export function lifecycleNote(assignment: AssignmentRecord, today: string): string {
  switch (assignmentLifecycle(assignment, today)) {
    case 'live':
      return accessEndsMessage(assignment.endsOn, today)
    case 'upcoming':
      return `Access begins on ${formatAssignmentDate(assignment.startsOn)}.`
    case 'ended':
      return `Access ended on ${formatAssignmentDate(assignment.endsOn)}.`
    case 'closed':
      return `${assignmentStatusLabel(assignment.status)} — access has ended.`
  }
}
