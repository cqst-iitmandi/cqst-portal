/**
 * User-facing strings for the committee screens.
 * Kept out of JSX so copy can be reviewed as copy.
 */
export const committeeCopy = {
  list: {
    eyebrow: 'Committees',
    title: 'Scholar committees',
    description:
      'A Departmental Committee for M.Tech (Research), an Academic Progress Committee for PhD, iPhD and Joint PhD. Members read the annual reports the guide has approved.',
    searchLabel: 'Search scholars',
    searchPlaceholder: 'Name or email',
    search: 'Search',
    clear: 'Clear',
    selectLabel: 'Open a scholar',
    selectPlaceholder: 'Choose a scholar',
    emptyTitle: 'No scholars found',
    emptyDescription:
      'No scholar matches this search. Committees are formed for PhD, iPhD, Joint PhD and M.Tech (Research) scholars.',
    guideMissing: 'No guide',
    notFormed: 'Not formed',
    lockedTitle: 'Only your own scholars',
    lockedDescription:
      'A guide manages the committees of their own advisees. The office, the chair and an administrator see every scholar.',
  },
  detail: {
    eyebrow: 'Committees',
    back: 'All committees',
    members: 'Members',
    noMembers:
      'No members yet. Add the chair, the members and any external reviewer below.',
    reviewLink: 'Review link',
    reviewLinkHint:
      'Only approved annual reports are visible on this page. The link stops working when it expires or the committee is closed.',
    rotate: 'New link',
    remove: 'Remove',
    close: 'Close committee',
    closed: 'This committee is closed. Its review links no longer work.',
    addMember: 'Add a member',
    internal: 'From the directory',
    external: 'External reviewer',
    name: 'Full name',
    email: 'Email',
    affiliation: 'Institution',
    titleLabel: 'Title or position',
    role: 'Committee role',
    add: 'Add member',
    createTitle: 'Form the committee',
    createDescription:
      'One committee per kind. Adding members and sharing the review link comes next.',
    create: 'Create committee',
    kindOverride:
      'The degree decides the kind. The office may form the other one deliberately.',
    ta: 'TA guide',
    taHint:
      'The TA guide supervises teaching duties and is separate from the academic guide. Every change is kept in the history below.',
    annualReport: 'Annual DC/APC report',
    annualReportHint:
      'The office sets one report window each year. The scholar files the annual report once; the guide records it here or on the report page, and an approved report is visible to the committee.',
    openAnnualReport: 'Open annual report',
    taCurrent: 'Current TA guide',
    taNone: 'Not assigned',
    taChoose: 'Choose a professor',
    taReason: 'Reason (optional)',
    taAssign: 'Assign TA guide',
    taHistory: 'TA guide history',
    taNoHistory: 'No TA guide has been recorded yet.',
    effectiveFrom: 'From',
    effectiveTo: 'To',
    present: 'Present',
    untilNow: 'Present',
  },
  roles: {
    guide: 'Guide',
    chair: 'Chair',
    member: 'Member',
    co_guide: 'Co-guide',
  },
  status: {
    active: 'Active',
    closed: 'Closed',
    submitted: 'Submitted',
    approved: 'Approved',
    returned: 'Returned',
  },
} as const
