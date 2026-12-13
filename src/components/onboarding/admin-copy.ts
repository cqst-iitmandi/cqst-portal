import {
  AFFILIATIONS,
  affiliationLabel as taxonomyAffiliationLabel,
  COMPUTE_TIERS,
  GENDERS,
  LEGACY_REQUESTED_RESOURCES,
  REQUESTED_RESOURCES,
  TOOLS,
} from '@/lib/onboarding'

/**
 * Copy for the office onboarding console.
 *
 * The public form owns `src/components/onboarding/copy.ts`; this file is the
 * staff side. Taxonomy labels come from `src/lib/onboarding.ts` so the review
 * screen and the form cannot drift.
 */

function toMap<T extends string>(
  options: readonly { value: T; label: string }[],
): Record<string, string> {
  return Object.fromEntries(options.map((option) => [option.value, option.label]))
}

export const AFFILIATION_LABELS = toMap(AFFILIATIONS)
/** Current and retired resource values, so older applications still read well. */
export const RESOURCE_LABELS: Record<string, string> = {
  ...toMap(REQUESTED_RESOURCES),
  ...toMap(LEGACY_REQUESTED_RESOURCES),
}
export const COMPUTE_TIER_LABELS = toMap(COMPUTE_TIERS)
export const TOOL_LABELS = toMap(TOOLS)
export const GENDER_LABELS = toMap(GENDERS)

export const ONBOARDING_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  email_verification: 'Email pending',
  guide_pending: 'Guide pending',
  office_review: 'Office review',
  approved: 'Approved',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  expired: 'Expired',
}

function humanise(value: string): string {
  const spaced = value.replaceAll('_', ' ').replaceAll('-', ' ').trim()
  return spaced.length === 0 ? value : spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function labelled(
  map: Record<string, string>,
  value: string | null | undefined,
): string {
  if (!value) return '—'
  return map[value] ?? humanise(value)
}

/** Affiliations carry an optional free-text "other" answer. */
export function affiliationText(
  affiliation: string | null | undefined,
  other: string | null | undefined,
): string {
  if (affiliation === 'other') return other?.trim() || 'Other'
  return affiliation ? taxonomyAffiliationLabel(affiliation) : '—'
}

export const onboardingAdminCopy = {
  list: {
    eyebrow: 'Administration / Onboarding',
    title: 'Onboarding applications',
    description:
      'Every application from the public join form. Verify the details, approve to create the portal account, or reject with a recorded reason.',
    searchLabel: 'Search applications',
    searchPlaceholder: 'Name, email or reference',
    search: 'Search',
    clear: 'Clear',
    download: 'Download Excel',
    resultCount: 'applications',
    emptyTitle: 'No application matches',
    emptyDescription: 'Try a shorter search, or clear the status filter.',
    columns: {
      ref: 'Ref',
      applicant: 'Applicant',
      role: 'Role',
      status: 'Status',
      verified: 'Email',
      guide: 'Guide',
      created: 'Received',
      actions: '',
    },
    open: 'Review',
  },
  detail: {
    eyebrow: 'Administration / Onboarding',
    back: 'All applications',
    identity: 'Identity',
    roleBranch: 'Role and affiliation',
    academic: 'Academic and appointment',
    personal: 'Personal and emergency',
    resources: 'Requested access',
    files: 'Documents',
    declarations: 'Declarations',
    verification: 'Verification and routing',
    decision: 'Decision',
    provisioning: 'Server provisioning',
    fullName: 'Full name',
    ref: 'Reference',
    instituteEmail: 'Institute email',
    personalEmail: 'Personal email',
    phone: 'Phone',
    role: 'Role',
    affiliation: 'Affiliation',
    employeeId: 'Employee id',
    academicRank: 'Academic rank',
    groupName: 'Group name',
    groupCode: 'Group code',
    researchDomains: 'Research domains',
    officeLocation: 'Office',
    webpage: 'Webpage',
    projects: 'Projects',
    groupAdmin: 'Group administrator',
    rollNumber: 'Roll number',
    joinedOn: 'Joined on',
    tenureEnd: 'Tenure ends',
    guide: 'Guide',
    coGuide: 'Co-guide',
    taGuide: 'TA guide',
    project: 'Project',
    fundingSource: 'Funding source',
    dateOfBirth: 'Date of birth',
    gender: 'Gender',
    bloodGroup: 'Blood group',
    residence: 'Current residence',
    priorInstitution: 'Previous institution',
    highestDegree: 'Highest degree',
    orcid: 'ORCID iD',
    googleScholar: 'Google Scholar',
    emergencyName: 'Emergency contact',
    emergencyRelation: 'Relation',
    emergencyPhone: 'Emergency phone',
    requestedResources: 'Requested resources',
    linuxUsername: 'Linux username',
    sshPublicKey: 'SSH public key',
    computeTier: 'Compute tier',
    tools: 'Software you use on the server',
    softwareOther: 'Other software',
    labDesk: 'Lab desk',
    photo: 'Photograph',
    idCard: 'Institute ID',
    safety: 'Safety briefing',
    dataPolicy: 'Data policy',
    accepted: 'Accepted',
    notAccepted: 'Not accepted',
    emailVerified: 'Email verified',
    guideApproved: 'Guide approved',
    guideLink: 'Guide link',
    guideNote: 'Guide note',
    officeDecision: 'Office decision',
    officeNote: 'Office note',
    decidedBy: 'Decided by',
    decidedAt: 'Decided at',
    createdUser: 'Portal account',
    provisioningStatus: 'Provisioning status',
    createdAt: 'Received',
    openFile: 'Open',
    noFile: 'Not uploaded',
  },
  decision: {
    approveTitle: 'Approve this application',
    approveDescription:
      'Creates the portal account, grants the role, links the guide and records any server provisioning.',
    rejectTitle: 'Reject this application',
    rejectDescription:
      'The applicant is emailed the reason. Rejection cannot be undone from this screen.',
    noteLabel: 'Office note',
    approveHint: 'Optional. Recorded on the application and in the audit log.',
    rejectHint: 'At least 10 characters. Emailed to the applicant and audit-logged.',
    rejectRequired: 'Give a reason of at least 10 characters.',
    approve: 'Approve and create account',
    reject: 'Reject application',
    busy: 'Working…',
    finalised: 'This application has already been decided.',
    notReady:
      'The applicant has not verified their email or the guide has not approved yet.',
  },
  script: {
    title: 'Provisioning script',
    description:
      'Generated once, when the application was approved. Review it before running it as root.',
    download: 'Download .sh',
    copy: 'Copy',
    copied: 'Copied',
    unavailable: 'No script was generated for this application.',
  },
  resend: {
    title: 'Guide invitation',
    description:
      'Re-issue the invitation when the link was lost or has expired. The previous link stops working immediately. The guide can also decide from Approvals after signing in.',
    button: 'Resend guide invitation',
    busy: 'Sending…',
    missingGuide: 'This application has no named guide.',
  },
  remove: {
    title: 'Delete application',
    description:
      'Super administrator only. The record is removed; uploaded files stay in storage.',
    confirm: 'Delete permanently',
    busy: 'Deleting…',
  },
  toggle: {
    on: 'Accepting new applications',
    off: 'Public form is closed',
    hint: 'When closed, the public join form refuses new submissions.',
    save: 'Save',
    busy: 'Saving…',
    readOnlyTitle: 'Public registration',
    readOnlyExplanation:
      'Public registration is controlled by the platform administrator. The office can review applications but cannot open or close the form.',
  },
} as const
