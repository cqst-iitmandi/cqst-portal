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
    access: 'Break-glass',
  },
  orgs: {
    title: 'Organisations',
    description:
      'Every organisation on the portal. The home organisation is the one seeded by the installer; any other row was created through the setup wizard.',
    boundary:
      'Setup creates the organisation, its office and chair seats, and a membership for each holder. It does not create an account, a password or a mailbox — the holders must already have active accounts.',
    columns: {
      code: 'Code',
      name: 'Name',
      kind: 'Kind',
      status: 'Status',
      setup: 'Setup',
      created: 'Created',
      actions: 'Lifecycle',
    },
    active: 'Active',
    inactive: 'Inactive',
    setupComplete: 'Setup complete',
    setupIncomplete: 'Not through the wizard',
    seededNote:
      'Created by the installer, this organisation predates the setup wizard. Its seats are managed under Seats & organisation.',
    activate: 'Activate',
    deactivate: 'Deactivate',
    activateTitle: 'Activate this organisation?',
    activateDescription:
      'Members can read and write in this organisation again. Give the reason for the change.',
    deactivateTitle: 'Deactivate this organisation?',
    deactivateDescription:
      'The organisation stops accepting work. No account, password or mailbox is changed, and seats are kept as history. The home organisation cannot be deactivated. Give the reason.',
    confirmActivate: 'Activate organisation',
    confirmDeactivate: 'Deactivate organisation',
    homeProtected: 'The home organisation cannot be deactivated.',
    lifecycleNote:
      'Activation is the only organisation edit in this console. Names, logos and mailboxes remain a database operation, and no function here creates an account or a mailbox.',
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
    emptyHint: 'The home organisation should exist after a fresh install; check the database.',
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
  access: {
    title: 'Break-glass access',
    description:
      'The platform role is not a data superuser. Reading an academic queue (leave, claims) needs an explicit, reasoned grant that expires by itself and is recorded in the hash-chained audit log.',
    activeTitle: 'Break-glass is live',
    activeBody: (expiresAt: string) =>
      `You can read the academic queues until ${expiresAt}. End it as soon as the support task is finished.`,
    reason: 'Reason',
    reasonHint:
      'What are you investigating, and for whom? At least 10 characters. Stored in the audit log.',
    minutes: 'Duration',
    minutesOption: (minutes: number) =>
      minutes === 60 ? '1 hour' : `${minutes} minutes`,
    minutesHint: 'Between 5 and 120 minutes. The grant expires automatically.',
    submit: 'Request break-glass',
    end: 'End now',
    endHint: 'Ending early writes an end row; it does not delete the start row.',
    requestTitle: 'Request break-glass',
    requestNote:
      'This does not create an account, a password or a mailbox, and it does not queue a data export. It opens the academic queues for the duration only.',
    historyTitle: 'Recent break-glass activity',
    historyEmpty: 'No break-glass grant has been requested from this console.',
    historyStart: 'Started',
    historyEnd: 'Ended',
    started: 'Started',
    expires: 'Expires',
    noReason: 'No reason recorded',
    done: 'Break-glass access ended.',
  },
} as const
