/**
 * Copy and small mappings for the in-portal bug reports.
 *
 * Labels live here so the form, the list, the detail page and the staff queue
 * cannot disagree about what a status means. `bugStatusVariant` returns a
 * `StatusStamp` variant name rather than importing the component, so this file
 * stays usable from a client island.
 */

export const BUG_CATEGORY_VALUES = [
  'bug',
  'feature',
  'performance',
  'access',
  'other',
] as const
export type BugCategory = (typeof BUG_CATEGORY_VALUES)[number]

export const BUG_SEVERITY_VALUES = ['low', 'normal', 'high', 'critical'] as const
export type BugSeverity = (typeof BUG_SEVERITY_VALUES)[number]

export const BUG_STATUS_VALUES = [
  'open',
  'triaged',
  'in_progress',
  'resolved',
  'closed',
] as const
export type BugStatus = (typeof BUG_STATUS_VALUES)[number]

/** The statuses an office decision can move a report to. */
export const BUG_DECISION_VALUES = ['triaged', 'in_progress', 'resolved', 'closed'] as const
export type BugDecision = (typeof BUG_DECISION_VALUES)[number]

export const BUG_CATEGORY_LABELS: Record<BugCategory, string> = {
  bug: 'Bug — something is broken',
  feature: 'Feature request',
  performance: 'Slow or unresponsive',
  access: 'Access or permissions',
  other: 'Other',
}

export const BUG_SEVERITY_LABELS: Record<BugSeverity, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  critical: 'Critical',
}

export const BUG_STATUS_LABELS: Record<BugStatus, string> = {
  open: 'Open',
  triaged: 'Triaged',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
}

export function bugStatusVariant(
  status: BugStatus,
): 'pending' | 'info' | 'approved' | 'neutral' {
  if (status === 'resolved') return 'approved'
  if (status === 'triaged' || status === 'in_progress') return 'info'
  if (status === 'closed') return 'neutral'
  return 'pending'
}

export function bugCategoryLabel(category: string): string {
  return BUG_CATEGORY_VALUES.includes(category as BugCategory)
    ? BUG_CATEGORY_LABELS[category as BugCategory]
    : category
}

export function bugSeverityLabel(severity: string): string {
  return BUG_SEVERITY_VALUES.includes(severity as BugSeverity)
    ? BUG_SEVERITY_LABELS[severity as BugSeverity]
    : severity
}

export function bugStatusLabel(status: string): string {
  return BUG_STATUS_VALUES.includes(status as BugStatus)
    ? BUG_STATUS_LABELS[status as BugStatus]
    : status
}

/** Staff states that are still waiting for someone. */
export const BUG_OPEN_QUEUE: readonly BugStatus[] = ['open', 'triaged', 'in_progress']

export const bugCopy = {
  list: {
    eyebrow: 'Support / Feedback',
    title: 'Report a bug',
    description:
      'Something broken, slow, or missing? Tell the CQST office what happened and where. Bug reports are visible to you and to the office team only.',
    formTitle: 'Describe the problem',
    yourReports: 'Your reports',
    emptyTitle: 'No bug reports yet',
    emptyDescription: 'Use the form above when something on the portal does not work as expected.',
    open: 'Open report',
  },
  form: {
    title: 'Title',
    titlePlaceholder: 'Short summary, e.g. "Leave balance shows 0 after approval"',
    description: 'What happened?',
    descriptionPlaceholder:
      'What were you doing, what did you expect, and what happened instead? Steps help us reproduce it.',
    category: 'Category',
    severity: 'Severity',
    pageUrl: 'Page where it happened',
    pageUrlHint: 'Prefilled with the page you came from. Edit it if the problem is elsewhere.',
    browserInfo: 'Browser / device',
    browserInfoHint: 'Optional. Your browser name and version are filled in automatically.',
    submit: 'Submit report',
    submitting: 'Submitting…',
    submitted: 'Report submitted.',
    viewReport: 'View report',
    error: 'The report could not be submitted.',
  },
  detail: {
    eyebrow: 'Support / Bug report',
    back: 'All bug reports',
    backToQueue: 'Bug queue',
    description: 'Description',
    context: 'Context',
    page: 'Page',
    browser: 'Browser',
    reporter: 'Reported by',
    assignee: 'Assigned to',
    created: 'Reported',
    resolved: 'Resolved',
    resolution: 'Resolution note',
    notFound: 'That bug report could not be found.',
    reopen: 'Reopen this report',
    reopening: 'Reopening…',
    reopened: 'Report reopened.',
  },
  admin: {
    eyebrow: 'Administration / Bug reports',
    title: 'Bug reports',
    description:
      'Everything members have reported about the portal itself. Triage, assign and resolve each report here; the reporter is emailed when the status changes.',
    backToAdmin: 'Administration',
    emptyTitle: 'Nothing in this view',
    emptyDescription: 'Try a different status filter.',
    selectPrompt: 'Select a report from the list to triage it.',
    filter: 'Status',
    reporter: 'Reporter',
    created: 'Received',
    report: 'Report',
    triage: 'Triage',
    columns: {
      ref: 'Ref',
      report: 'Report',
      reporter: 'Reporter',
      severity: 'Severity',
      status: 'Status',
      created: 'Received',
    },
  },
  decision: {
    title: 'Triage this report',
    description: 'The reporter is emailed and the change is written to the audit log.',
    status: 'Status',
    assignee: 'Assign to',
    unassigned: 'Unassigned',
    note: 'Resolution note',
    notePlaceholder: 'What was fixed, or why the report is being closed.',
    save: 'Save decision',
    saving: 'Saving…',
    saved: 'Report updated.',
    resolvedHint: 'Resolving records the time; the reporter is told it is fixed.',
    error: 'The report could not be updated.',
  },
} as const
