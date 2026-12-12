/**
 * User-facing strings for the platform console. Kept out of JSX so the copy can
 * be reviewed as copy, like the other module `copy.ts` files.
 */
export const platformCopy = {
  eyebrow: 'Administration / Platform',
  title: 'Platform console',
  description:
    'Organisations, feature flags and platform changelogs. Only the platform super administrator can open this page.',
  backToAdmin: 'Administration',
  tabs: {
    orgs: 'Organisations',
    flags: 'Feature flags',
    changelog: 'Changelog',
  },
  orgs: {
    title: 'Organisations',
    description:
      'Every organisation on the portal. CQST is the only one seeded by the installer; any other row was created through the setup wizard.',
    boundary:
      'Setup creates the organisation, its office and chair seats, and a membership for each holder. It does not create an account, a password or a mailbox — the holders must already have active accounts.',
    columns: {
      code: 'Code',
      name: 'Name',
      kind: 'Kind',
      status: 'Status',
      setup: 'Setup',
      created: 'Created',
    },
    active: 'Active',
    inactive: 'Inactive',
    setupComplete: 'Setup complete',
    setupIncomplete: 'Not through the wizard',
    seededNote:
      'CQST was created by the installer and predates the setup wizard, so it has no setup record. Its seats are managed under Seats & organisation.',
    wizardTitle: 'Set up a new organisation',
    wizardDescription:
      'One-time setup. Choose the organisation, then its office and chair holders. The chair holder must already hold the professor role.',
    stepLabel: (step: number, total: number) => `Step ${step} of ${total}`,
    identity: 'Organisation',
    seats: 'Seats',
    code: 'Code',
    codeHint: '2–24 letters, digits, hyphens or underscores. Stored as entered.',
    name: 'Name',
    nameHint: 'The name members see in the directory.',
    kind: 'Kind',
    kinds: {
      school: 'School',
      centre: 'Centre',
      institute: 'Institute',
    },
    parent: 'Parent organisation',
    parentNone: 'None (top level)',
    logo: 'Logo path',
    logoHint: 'Optional path in the storage bucket. A mailbox is never created.',
    office: 'Office holder',
    chair: 'Chair holder',
    chooseHolder: 'Choose a person',
    noChairCandidates:
      'No active professor holds a live professor role. Appoint a professor before setting up the organisation.',
    samePerson:
      'The office and chair seats must be held by different people.',
    next: 'Continue',
    back: 'Back',
    submit: 'Create organisation',
    summary: 'Review',
    confirmNote:
      'This creates the organisation, two seats and up to two memberships. It cannot be re-run for the same code.',
    created: (code: string) => `${code} was set up. No account, password or mailbox was created.`,
    empty: 'No organisation was found.',
    emptyHint: 'CQST should exist after a fresh install; check the database.',
  },
  accounts: {
    title: 'Accounts & office',
    description:
      'The platform console does not create accounts. Create and manage people, seats and provisioning in the existing account console.',
    action: 'Open Accounts',
    seats: 'Seats & organisation',
  },
  flags: {
    title: 'Feature flags',
    description:
      'Portal switches. Only a platform super administrator can change one, and every change is audited.',
    columns: {
      key: 'Key',
      state: 'State',
      description: 'Description',
      updated: 'Updated',
    },
    on: 'On',
    off: 'Off',
    enable: 'Enable',
    disable: 'Disable',
    noUpdater: 'No recorded update',
    empty: 'No feature flags are seeded.',
    emptyHint: 'Apply the seed, or add a flag through a migration.',
    readonlyNote:
      'A key can be changed only if it is on the platform allowlist. A flag that is not listed is read-only here.',
  },
  changelog: {
    title: 'Platform changelog',
    description:
      'Publish a release note to every member. It appears in Announcements as a changelog entry and in the notification list.',
    formTitle: 'Publish a changelog',
    titleLabel: 'Title',
    titleHint: 'Short and specific, for example “Search is faster”.',
    version: 'Version',
    versionHint: 'For example 1.4.0 or 2026-12.',
    body: 'What changed',
    bodyHint: 'Markdown is supported. Keep it short and factual.',
    publishedAt: 'Publish at (optional)',
    publishedAtHint: 'Leave blank to publish now.',
    preview: 'Preview',
    previewEmpty: 'The preview appears as you type.',
    submit: 'Publish changelog',
    recentTitle: 'Recent changelogs',
    recentEmpty: 'No platform changelog has been published yet.',
    published: (title: string) => `“${title}” was published.`,
    by: 'by',
    view: 'Read',
  },
} as const
