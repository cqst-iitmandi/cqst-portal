/**
 * User-facing strings for the annual DC/APC report.
 *
 * The portal records one annual report per scholar per office-set window. It is
 * not a monthly or continuous tracker: the office opens the window, the scholar
 * files once, the guide decides, and the committee reads the approved record.
 */
export const progressCopy = {
  title: 'Annual DC/APC report',
  description:
    'The office opens one report window each year. File your annual report once inside that window. Your guide reads it first; once approved, your DC or APC can open it through their review link.',
  pickerTitle: 'Open a scholar’s annual report',
  pickerDescription:
    'Choose a scholar whose annual report you may read. The office, the chair and an administrator see every scholar; a guide sees their own advisees.',
  pickerEmpty: 'No scholar is available to you.',
  submitTitle: 'File the annual report',
  summary: 'Report',
  summaryPlaceholder:
    'Research progress over the year: work completed, milestones met, and what comes next.',
  document: 'Annual report PDF (optional)',
  documentHint: 'One PDF, up to 10 MB. The written report above is still required.',
  submit: 'Submit annual report',
  submitted: 'Submitting…',
  reportsTitle: 'Annual reports',
  noReports: 'No annual report has been filed yet.',
  approvedReports: 'Approved',
  allReports: 'All reports',
  guideNote: 'Guide’s note',
  download: 'Download PDF',
  noFile: 'No file attached',
  approve: 'Record as reviewed',
  return: 'Return',
  decisionNote: 'Note to the scholar',
  decisionHint:
    'A returned report needs a note. An approved report becomes visible to the DC/APC.',
  decide: 'Record decision',
  statusSubmitted: 'Submitted',
  statusApproved: 'Approved',
  statusReturned: 'Returned',
  forScholar: 'Viewing',
  backToOwn: 'Back to my annual report',
  correct: 'Correct and resubmit',
  resubmit: 'Resubmit report',
  replaceDocument: 'Replace PDF (optional)',
  replaceDocumentHint: 'Leave empty to keep the PDF already filed. One PDF, up to 10 MB.',
  returnedHint:
    'The guide returned this report. Correct the report or attachment, then resubmit it.',
  decidedBy: 'Decided by',
  attempt: 'Attempt',

  // ── Office-set report window ──────────────────────────────────────────────
  windowTitle: 'Report window',
  windowOpen: 'Open',
  windowUpcoming: 'Not open yet',
  windowClosed: 'Closed',
  windowFrozen: 'Frozen',
  windowNotSet: 'Not set',
  windowRange: 'Window',
  windowGrace: 'Grace until',
  windowOpenHint:
    'The office has opened this year’s window. File the report before the closing date.',
  windowUpcomingHint:
    'The office has set this year’s window. The form opens on the first day shown here.',
  windowClosedHint:
    'This year’s window has closed. The office can reopen it or record a late report.',
  windowFrozenHint:
    'The office froze this window. No report can be filed until it is reopened.',
  windowNotSetHint:
    'The office has not set this year’s window yet. Check back after the office publishes it.',
  alreadyFiled: 'Annual report already filed',
  alreadyFiledHint:
    'One report is recorded for this window. A returned report can still be corrected below.',
  filedOn: 'Filed',
} as const
