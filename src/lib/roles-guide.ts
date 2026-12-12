import type { RoleKey } from '@/lib/rbac'

/**
 * The in-app reference. Kept as data so the page, the printed guide and the
 * documentation cannot drift apart.
 */

export interface RoleGuide {
  key: RoleKey
  title: string
  /** One line, used where the full card would be noise (other roles). */
  summary: string
  purpose: string
  landsAt: string
  can: string[]
  cannot: string[]
}

export const ROLE_GUIDES: readonly RoleGuide[] = [
  {
    key: 'super_admin',
    title: 'Super Administrator',
    summary: 'Technical owner: roles, policy, integrations and the audit log.',
    purpose:
      'Technical owner of the portal. Controls roles, policy, integrations and the audit log. Not a day-to-day approver.',
    landsAt: 'Dashboard',
    can: [
      'Everything the chair and office can do, plus system settings',
      'Grant or revoke any role, including chair',
      'Reset any password and force a sign-out',
      'Read the full audit log and export it',
      'Change leave policy thresholds and email templates',
    ],
    cannot: [
      'Submit bills or leave on behalf of a scholar',
      'Approve a leave request as if it were the advisor',
      'See a password — only issue a reset link',
    ],
  },
  {
    key: 'chair',
    title: 'Chairperson, CQST',
    summary: 'Final authority on leave and centre-wide communication.',
    purpose:
      'Final authority on leave and centre-wide communication. Decides every leave request after the advisor recommends it.',
    landsAt: 'Approvals',
    can: [
      'Decide every leave request (approve, return or reject)',
      'Grant or revoke roles strictly below chair',
      'Broadcast announcements to the whole centre',
      'View every record and its correspondence',
      'Hold or block non-administrator accounts',
    ],
    cannot: [
      'Submit bills or leave',
      'Create or modify a super administrator or another chair',
      'Approve hall bookings — those are confirmed by the office',
    ],
  },
  {
    key: 'prof',
    title: 'Professor / Faculty Advisor',
    summary: 'First leave stage for advisees; owns projects and project staff.',
    purpose:
      'First stage of every leave request for their advisees, and owner of their own projects and project staff.',
    landsAt: 'Approvals',
    can: [
      'Recommend, return or reject leave for their own advisees',
      'Submit their own leave — the office verifies, the chair decides',
      'Add and finally approve project staff on their own projects',
      'Submit bills for their own expenses',
      'Call meetings and book the hall',
      'Publish announcements to their advisees',
      'Sponsor and supervise group HPC accounts; review Pueue usage',
    ],
    cannot: [
      'Decide the chair stage of a leave request',
      'Approve leave for a student who is not their advisee',
      'Raise a request on another person’s behalf — that is the office',
      'Manage accounts other than their own project staff',
    ],
  },
  {
    key: 'phd',
    title: 'PhD Scholar',
    summary: 'Raises leave and bills, and follows the centre calendar.',
    purpose:
      'Raises leave requests and bills, and sees the centre calendar and announcements.',
    landsAt: 'Dashboard',
    can: [
      'Submit a leave request with a reason and dates',
      'Track the advisor and chair stages of their own request',
      'Submit bills with a receipt for each line',
      'Book the common hall for centre work',
      'RSVP to meeting invitations',
      'Use the shared student account, Pueue queues, NAS and JupyterHub',
    ],
    cannot: [
      'Approve any request, including their own',
      'See another scholar’s leave or bills',
      'Change their own role or account status',
    ],
  },
  {
    key: 'mtech',
    title: 'M.Tech (Research) Scholar',
    summary: 'Research scholar with the same access as a PhD scholar.',
    purpose:
      'M.Tech by research scholar. Raises leave requests and bills, and sees the centre calendar and announcements.',
    landsAt: 'Dashboard',
    can: [
      'Submit a leave request with a reason and dates',
      'Track the advisor and chair stages of their own request',
      'Submit bills with a receipt for each line',
      'Book the common hall for centre work',
      'RSVP to meeting invitations',
      'Use the shared student account, Pueue queues, NAS and JupyterHub',
    ],
    cannot: [
      'Approve any request, including their own',
      'See another scholar’s leave or bills',
      'Change their own role or account status',
    ],
  },
  {
    key: 'postdoc',
    title: 'Postdoctoral Fellow',
    summary: 'Fellow with scholar-level access to leave, claims and bookings.',
    purpose:
      'Postdoctoral researcher. Raises leave and bills, books the hall, and sees the centre calendar and announcements.',
    landsAt: 'Dashboard',
    can: [
      'Submit a leave request with a reason and dates',
      'Track the advisor and chair stages of their own request',
      'Submit bills with a receipt for each line',
      'Book the common hall for centre work',
      'RSVP to meeting invitations',
      'Use the shared student account, Pueue queues, NAS and JupyterHub',
    ],
    cannot: [
      'Approve any request, including their own',
      'See another scholar’s leave or bills',
      'Change their own role or account status',
    ],
  },
  {
    key: 'office',
    title: 'Office Staff',
    summary: 'Runs the centre day to day: accounts, records, bills and the calendar.',
    purpose: 'Runs the centre day to day: accounts, records, receipts and the calendar.',
    landsAt: 'Dashboard',
    can: [
      'Create and edit accounts for scholars, faculty and the chair',
      'Block, hold or reactivate accounts with a recorded reason',
      'Transfer the chair role in one action',
      'Raise a leave request or bill on behalf of a user, with a recorded reason',
      'Verify and approve bills',
      'Print, certify and export records',
      'Reset passwords by issuing a single-use link',
    ],
    cannot: [
      'Create or modify a super administrator',
      'Grant or revoke roles — only the chair or super administrator does that',
      'Approve project membership — the PI or chair does that',
      'Submit own bills (may raise on another user’s behalf with a reason)',
      'Decide the chair stage of a leave request',
      'Change system settings or policy',
    ],
  },
  {
    key: 'project_staff',
    title: 'Project Staff (JRF / SRF / RA)',
    summary: 'Project member with scholar-level access to their own records.',
    purpose:
      'Members of a funded project. Same day-to-day access as a scholar, scoped to their own records.',
    landsAt: 'Dashboard',
    can: [
      'Submit leave requests',
      'Submit bills with receipts',
      'Book the hall and RSVP to meetings',
    ],
    cannot: ['Approve any request', 'See records outside their own'],
  },
  {
    key: 'resources_manager',
    title: 'Resources Manager',
    summary: 'Secondary role: shared/role-based resources and compute job scheduling.',
    purpose:
      'Controls lab/server resources, approves resource access requests, and schedules computation jobs.',
    landsAt: 'Resources',
    can: [
      'Create and configure common, role-based, and user-specific resources',
      'Approve or reject resource access requests',
      'Schedule, start, complete, or manage computation jobs',
      'Triage and resolve tickets assigned to resources',
      'Adjust NAS quotas and JupyterHub/Pueue capacity when a project needs it',
    ],
    cannot: [
      'Grant or revoke user roles or change account statuses',
      'Approve leave requests or financial claims',
    ],
  },
]

export interface Capability {
  area: string
  capability: string
  roles: readonly RoleKey[]
}

const ALL: RoleKey[] = [
  'super_admin',
  'chair',
  'prof',
  'resources_manager',
  'office',
  'phd',
  'mtech',
  'postdoc',
  'project_staff',
]

export const CAPABILITIES: readonly Capability[] = [
  {
    area: 'Leave',
    capability: 'Submit a leave request',
    roles: ['phd', 'mtech', 'postdoc', 'project_staff', 'prof'],
  },
  {
    area: 'Leave',
    capability: 'Raise on behalf of a user (with a note)',
    roles: ['office', 'super_admin'],
  },
  {
    area: 'Leave',
    capability: 'Recommend at the advisor stage',
    roles: ['prof', 'chair', 'super_admin'],
  },
  {
    area: 'Leave',
    capability: 'Decide at the chair stage',
    roles: ['chair', 'super_admin'],
  },
  {
    area: 'Leave',
    capability: 'View own requests',
    roles: ['phd', 'mtech', 'postdoc', 'project_staff', 'prof'],
  },
  {
    area: 'Leave',
    capability: 'View every request across the centre',
    roles: ['chair', 'office', 'super_admin'],
  },
  {
    area: 'Bills',
    capability: 'Submit bills with receipts',
    roles: ['phd', 'mtech', 'postdoc', 'project_staff', 'prof'],
  },
  {
    area: 'Bills',
    capability: 'Raise a bill on behalf of a user (with a note)',
    roles: ['office', 'super_admin'],
  },
  {
    area: 'Bills',
    capability: 'Approve or reject claims',
    roles: ['office', 'chair', 'super_admin'],
  },
  {
    area: 'Hall',
    capability: 'Book the common hall',
    roles: ALL,
  },
  {
    area: 'Hall',
    capability: 'Confirm bookings and block the room',
    roles: ['office', 'super_admin'],
  },
  {
    area: 'Meetings',
    capability: 'Call a meeting',
    roles: ['prof', 'chair', 'office', 'super_admin'],
  },
  { area: 'Meetings', capability: 'RSVP to an invitation', roles: ALL },
  {
    area: 'Comms',
    capability: 'Publish an announcement',
    roles: ['prof', 'chair', 'office', 'super_admin'],
  },
  {
    area: 'Comms',
    capability: 'Broadcast to the whole centre',
    roles: ['chair', 'super_admin'],
  },
  {
    area: 'Accounts',
    capability: 'Create and edit accounts (incl. chair)',
    roles: ['office', 'super_admin'],
  },
  {
    area: 'Accounts',
    capability: 'Block, hold or reactivate an account',
    roles: ['office', 'chair', 'super_admin'],
  },
  {
    area: 'Accounts',
    capability: 'Transfer the chair role',
    roles: ['office', 'super_admin'],
  },
  {
    area: 'Accounts',
    capability: 'Grant roles below chair',
    roles: ['chair', 'super_admin'],
  },
  { area: 'Accounts', capability: 'Grant super administrator', roles: ['super_admin'] },
  {
    area: 'Projects',
    capability: 'Approve project membership',
    roles: ['prof', 'chair', 'super_admin'],
  },
  {
    area: 'Records',
    capability: 'Print and certify a decision record',
    roles: ['office', 'chair', 'super_admin'],
  },
  {
    area: 'System',
    capability: 'Change policy, settings and templates',
    roles: ['super_admin'],
  },
  { area: 'System', capability: 'Read the full audit log', roles: ['super_admin'] },
]

export interface UseCase {
  title: string
  actor: string
  steps: string[]
}

export const USE_CASES: readonly UseCase[] = [
  {
    title: 'A scholar applies for three days of personal leave',
    actor: 'PhD / M.Tech → Advisor → Chair',
    steps: [
      'The scholar opens Leave → New request at least 10 days ahead, picks dates and writes a reason.',
      'The portal shows the days, the 30-day Personal Leave balance and any clash before submission.',
      'The advisor receives one email and recommends or returns it.',
      'The chair receives the recommended request and decides.',
      'The scholar sees the decision and receives a reference for the record.',
    ],
  },
  {
    title: 'Two groups want the common hall at the same time',
    actor: 'Any member',
    steps: [
      'The first booking is confirmed.',
      'The second submission is rejected by the database, not just the form.',
      'The requester is offered free slots of the same length on that day.',
    ],
  },
  {
    title: 'A scholar submits a bill for a train ticket',
    actor: 'Scholar → Office',
    steps: [
      'The scholar opens Bills → Submit bills and adds a line with the amount.',
      'They attach a JPEG, PNG or PDF receipt; the type is checked by content, not extension.',
      'The claim is created with a reference and the total computed from its lines.',
      'The office opens the claim, views the receipt through a short-lived link and approves it.',
    ],
  },
  {
    title: 'A professor is away and leave is piling up',
    actor: 'Advisor → Chair',
    steps: [
      'The advisor sets a delegate with a date range.',
      'Requests route to the delegate, and the delegation is recorded on each decision.',
      'If there is no delegate, the chair can act after the escalation window.',
    ],
  },
  {
    title: 'The chair changes at the end of a term',
    actor: 'Office',
    steps: [
      'The office opens Administration and chooses Transfer chair.',
      'The outgoing chair becomes a professor and the incoming person becomes chair.',
      'Both are notified and the change is written to the audit log with a reason.',
    ],
  },
  {
    title: 'A student’s account must be blocked',
    actor: 'Office',
    steps: [
      'The office selects the account and chooses Block, entering a reason.',
      'Every active session stops working on the next request.',
      'The student sees why when they try to sign in, and the action is audited.',
    ],
  },
  {
    title: 'An auditor asks for proof of a decision',
    actor: 'Office',
    steps: [
      'The office opens the record and prints the signed decision sheet.',
      'The sheet carries the reference, the approval chain, timestamps and a verification QR.',
      'Anyone can check the hash to confirm the record was not altered.',
    ],
  },
]

export const ROLE_ORDER: readonly RoleKey[] = [
  'intern',
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'btech',
  'msc',
  'postdoc',
  'project_staff',
  'prof',
  'resources_manager',
  'chair',
  'office',
  'super_admin',
]

export const ROLE_SHORT: Record<RoleKey, string> = {
  super_admin: 'Super admin',
  chair: 'Chair',
  prof: 'Professor',
  resources_manager: 'Resources mgr',
  office: 'Office',
  phd: 'PhD',
  iphd: 'iPhD',
  joint_phd: 'Joint PhD',
  mtech: 'M.Tech',
  mtech_coursework: 'M.Tech (CW)',
  btech: 'B.Tech',
  msc: 'M.Sc.',
  postdoc: 'Postdoc',
  project_staff: 'Project staff',
  intern: 'Intern',
}
