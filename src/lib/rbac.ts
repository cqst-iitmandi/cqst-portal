/**
 * Role-based access control — the TypeScript mirror of the database helpers in
 * `supabase/migrations/0002_rls.sql`.
 *
 * This module is pure: no database, no React, no environment. It is safe to
 * import from a Server Component, a client island, or a unit test.
 *
 * Postgres remains the authority (PLAN §5.3). These helpers exist so the UI can
 * hide what the user cannot do and so a server action can fail fast with a good
 * message — never as the only gate.
 *
 * Matrix: PLAN §3.2. A user may hold several roles; the union applies.
 */

import type { RoleKey } from '@/types/database'

export type { RoleKey }

type RoleDefinition = {
  key: RoleKey
  label: string
  rank: number
  description: string
}

/** Authority order. `rank` is what `canGrantRole` compares. */
export const ROLES = {
  super_admin: {
    key: 'super_admin',
    label: 'Super Administrator',
    rank: 100,
    description:
      'Full control: settings, role grants, audit, overrides. The last active one cannot be demoted.',
  },
  chair: {
    key: 'chair',
    label: 'Chairperson, CQST',
    rank: 80,
    description:
      'Final authority on every leave request; creates PhD, faculty and office accounts.',
  },
  prof: {
    key: 'prof',
    label: 'Professor / Faculty Advisor',
    rank: 60,
    description:
      'First-stage approval for advisees; owns projects, project staff and their own events.',
  },
  resources_manager: {
    key: 'resources_manager',
    label: 'Resources Manager',
    rank: 45,
    description:
      'Secondary role: controls shared/role-based resources, access approvals, and computation job scheduling.',
  },
  office: {
    key: 'office',
    label: 'Office Staff',
    rank: 40,
    description:
      'Operational visibility, notices, printing and certifying records, reimbursement verification.',
  },
  phd: {
    key: 'phd',
    label: 'PhD Scholar',
    rank: 20,
    description: 'Raises leave and conference requests; reads only their own records.',
  },
  iphd: {
    key: 'iphd',
    label: 'Integrated PhD (M.Sc + PhD)',
    rank: 20,
    description: 'Integrated M.Sc + PhD scholar; guide and committee managed like a PhD.',
  },
  joint_phd: {
    key: 'joint_phd',
    label: 'Joint PhD Scholar',
    rank: 20,
    description: 'Joint PhD with an external partner institute; same portal access as a PhD.',
  },
  mtech: {
    key: 'mtech',
    label: 'M.Tech (Research) Scholar',
    rank: 20,
    description: 'M.Tech by research; scholar-level access, same as a PhD scholar.',
  },
  mtech_coursework: {
    key: 'mtech_coursework',
    label: 'M.Tech (Coursework) / M.Sc. Project',
    rank: 20,
    description: 'Coursework M.Tech or M.Sc. project student attached to a CQST guide.',
  },
  btech: {
    key: 'btech',
    label: 'B.Tech Student',
    rank: 20,
    description:
      'Course-based B.Tech student; no monthly stipend. Leave and claims are office/chair routed and entered by the office.',
  },
  msc: {
    key: 'msc',
    label: 'M.Sc. Student',
    rank: 20,
    description:
      'Course-based M.Sc. student; no monthly stipend. Leave and claims are office/chair routed and entered by the office.',
  },
  postdoc: {
    key: 'postdoc',
    label: 'Postdoctoral Fellow',
    rank: 20,
    description: 'Postdoctoral researcher; scholar-level access for leave, claims and bookings.',
  },
  project_staff: {
    key: 'project_staff',
    label: 'Project Staff (JRF/SRF/RA)',
    rank: 20,
    description: 'Project-funded staff; leave and reimbursement.',
  },
  intern: {
    key: 'intern',
    label: 'Research Intern / Visiting Student',
    rank: 10,
    description: 'Short-term intern or visiting student, controlled by their guide.',
  },
} as const satisfies Record<RoleKey, RoleDefinition>

/** Every role key, in descending authority order. */
export const ROLE_KEYS = [
  'super_admin',
  'chair',
  'prof',
  'resources_manager',
  'office',
  'phd',
  'iphd',
  'joint_phd',
  'mtech',
  'mtech_coursework',
  'btech',
  'msc',
  'postdoc',
  'project_staff',
  'intern',
] as const satisfies readonly RoleKey[]

/**
 * Every capability the UI can ask about. Keys are namespaced by module so a
 * missing permission reads as `leave.approve.chair` in a log.
 */
export const PERMISSIONS = {
  // Identity
  'profile.update': 'Change own profile',
  'profile.view.directory': 'Read the staff directory',
  'roles.assign': 'Grant or revoke a role',
  'accounts.invite.staff': 'Invite PhD, faculty or office accounts',
  'accounts.invite.project_staff': 'Invite project staff',
  'accounts.reset_password': 'Send a password recovery link for another user',
  'accounts.suspend': 'Suspend or reactivate an account',

  // Leave
  'leave.request': 'Raise a leave request',
  'leave.cancel.own': 'Cancel own leave',
  'leave.view.own': 'Read own leave records',
  'leave.view.advisees': 'Read the leave records of own advisees',
  'leave.view.all': 'Read every leave record',
  'leave.approve.advisor': 'Recommend leave at the advisor stage',
  'leave.approve.chair': 'Decide leave at the chair stage',
  'leave.decide.email': 'Decide from a signed email link',
  'leave.reply.email': 'Reply by email with the reply recorded',
  'leave.override': 'Force a decision outside the normal chain',
  'leave.return.office': 'Raise back a leave request with a strong reason',
  'leave.support.time_based': 'Support or approve time-based leave requests',

  // Tickets, resources & compute
  'tickets.create': 'Raise complaint or improvement tickets',
  'tickets.manage': 'Triage, assign, and resolve tickets',
  'resources.manage': 'Create and manage shared or restricted resources',
  'resources.approve': 'Approve resource access requests',
  'compute.submit': 'Submit computation jobs',
  'compute.schedule': 'Schedule and manage computation jobs',

  // Email ledger and records
  'email.view.thread': 'Read the correspondence on a record',
  'email.download.raw': 'Download the raw .eml evidence',
  'triage.view': 'See the unparsed-email triage queue',
  'records.print': 'Print or export a signed decision record',
  'records.certify': 'Certify a printed record',
  'records.verify': 'Verify a record hash',

  // Announcements
  'announcements.publish': 'Publish an announcement',
  'announcements.broadcast': 'Broadcast to the whole centre',
  'announcements.target': 'Target an announcement to a cohort',

  // Events
  'events.create': 'Create an event',
  'events.publish': 'Publish or cancel an event',
  'events.approve': 'Approve a public event',
  'events.register': 'Register for an event',

  // Conference and travel
  'conferences.request': 'Submit a conference or travel request',
  'conferences.approve.academic': 'Approve the academic case for a conference',
  'conferences.approve.financial': 'Approve the financial case for a conference',
  'reimbursements.submit': 'Submit a reimbursement claim',
  'reimbursements.verify': 'Verify or settle a reimbursement',

  // Projects
  'projects.create': 'Create a project',
  'projects.manage.own': 'Manage own projects and staff',
  'projects.members.approve': 'Approve project membership',
  'projects.view.all': 'Read every project',

  // Administration
  'policy.manage': 'Manage leave policy, types and thresholds',
  'email.templates.manage': 'Manage email templates and senders',
  'audit.view': 'Read the audit log',
  'reports.export': 'Export reports',
  'settings.manage': 'Manage system settings and integrations',
} as const

export type PermissionKey = keyof typeof PERMISSIONS

/**
 * The matrix. `super_admin` is deliberately given every key (including
 * `leave.request`) so an override path never needs a special case.
 */
export const ROLE_PERMISSIONS: Record<RoleKey, readonly PermissionKey[]> = {
  super_admin: [
    'profile.update',
    'profile.view.directory',
    'roles.assign',
    'accounts.invite.staff',
    'accounts.invite.project_staff',
    'accounts.reset_password',
    'accounts.suspend',
    'leave.view.advisees',
    'leave.view.all',
    'leave.approve.advisor',
    'leave.approve.chair',
    'leave.decide.email',
    'leave.reply.email',
    'leave.override',
    'leave.return.office',
    'leave.support.time_based',
    'tickets.create',
    'tickets.manage',
    'resources.manage',
    'resources.approve',
    'compute.submit',
    'compute.schedule',
    'email.view.thread',
    'email.download.raw',
    'triage.view',
    'records.print',
    'records.certify',
    'records.verify',
    'announcements.publish',
    'announcements.broadcast',
    'announcements.target',
    'events.create',
    'events.publish',
    'events.approve',
    'events.register',
    'conferences.request',
    'conferences.approve.academic',
    'conferences.approve.financial',
    'reimbursements.verify',
    'projects.create',
    'projects.manage.own',
    'projects.members.approve',
    'projects.view.all',
    'policy.manage',
    'email.templates.manage',
    'audit.view',
    'reports.export',
    'settings.manage',
  ],
  chair: [
    'profile.update',
    'profile.view.directory',
    'roles.assign',
    'accounts.invite.staff',
    'accounts.invite.project_staff',
    'accounts.reset_password',
    'accounts.suspend',
    'leave.view.own',
    'leave.view.advisees',
    'leave.view.all',
    'leave.approve.advisor',
    'leave.approve.chair',
    'leave.decide.email',
    'leave.reply.email',
    'email.view.thread',
    'email.download.raw',
    'triage.view',
    'records.print',
    'records.certify',
    'records.verify',
    'announcements.publish',
    'announcements.broadcast',
    'announcements.target',
    'events.create',
    'events.publish',
    'events.approve',
    'events.register',
    'conferences.approve.academic',
    'conferences.approve.financial',
    'projects.members.approve',
    'projects.view.all',
    'audit.view',
    'reports.export',
    'tickets.create',
    'tickets.manage',
    'compute.submit',
  ],
  resources_manager: [
    'profile.update',
    'profile.view.directory',
    'events.register',
    'tickets.create',
    'tickets.manage',
    'resources.manage',
    'resources.approve',
    'compute.submit',
    'compute.schedule',
    'reports.export',
  ],
  prof: [
    'profile.update',
    'profile.view.directory',
    'accounts.invite.project_staff',
    'accounts.reset_password',
    'leave.cancel.own',
    'leave.request',
    'leave.view.own',
    'leave.view.advisees',
    'leave.approve.advisor',
    'leave.decide.email',
    'leave.reply.email',
    'email.view.thread',
    'triage.view',
    'records.print',
    'records.verify',
    'announcements.publish',
    'announcements.target',
    'events.create',
    'events.publish',
    'events.register',
    'conferences.request',
    'conferences.approve.academic',
    'reimbursements.submit',
    'projects.create',
    'projects.manage.own',
    'projects.members.approve',
    'audit.view',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  office: [
    'profile.update',
    'profile.view.directory',
    'leave.view.all',
    'leave.request',
    'leave.cancel.own',
    'leave.view.own',
    'leave.return.office',
    'leave.support.time_based',
    'leave.reply.email',
    'tickets.create',
    'tickets.manage',
    'email.view.thread',
    'email.download.raw',
    'triage.view',
    'records.print',
    'records.certify',
    'records.verify',
    'announcements.publish',
    'announcements.target',
    'events.create',
    'events.publish',
    'events.register',
    'conferences.request',
    'reimbursements.verify',
    'projects.view.all',
    'audit.view',
    'reports.export',
  ],
  phd: [
    'profile.update',
    'profile.view.directory',
    'leave.request',
    'leave.cancel.own',
    'leave.request',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'conferences.request',
    'reimbursements.submit',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  iphd: [
    'profile.update',
    'profile.view.directory',
    'leave.request',
    'leave.cancel.own',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'conferences.request',
    'reimbursements.submit',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  joint_phd: [
    'profile.update',
    'profile.view.directory',
    'leave.request',
    'leave.cancel.own',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'conferences.request',
    'reimbursements.submit',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  mtech: [
    'profile.update',
    'profile.view.directory',
    'leave.request',
    'leave.cancel.own',
    'leave.request',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'conferences.request',
    'reimbursements.submit',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  postdoc: [
    'profile.update',
    'profile.view.directory',
    'leave.request',
    'leave.cancel.own',
    'leave.request',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'conferences.request',
    'reimbursements.submit',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  project_staff: [
    'profile.update',
    'profile.view.directory',
    'leave.request',
    'leave.cancel.own',
    'leave.request',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'conferences.request',
    'reimbursements.submit',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  mtech_coursework: [
    'profile.update',
    'profile.view.directory',
    'leave.request',
    'leave.cancel.own',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'conferences.request',
    'reimbursements.submit',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  // Course-based students: office/chair own their leave and claim route until
  // open item A1 is decided, so they read their own records but do not raise a
  // request themselves (the office enters it on their behalf).
  btech: [
    'profile.update',
    'profile.view.directory',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  msc: [
    'profile.update',
    'profile.view.directory',
    'leave.view.own',
    'email.view.thread',
    'records.print',
    'records.verify',
    'events.register',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
  intern: [
    'profile.update',
    'profile.view.directory',
    'email.view.thread',
    'records.print',
    'events.register',
    'reports.export',
    'tickets.create',
    'compute.submit',
  ],
}

/** True when `value` is a role key the app knows about. */
export function isRoleKey(value: string): value is RoleKey {
  return Object.prototype.hasOwnProperty.call(ROLES, value)
}

/**
 * Roles arrive from the database as `string[]` (and from a JWT claim as
 * `unknown`), so every helper accepts loose input and narrows.
 */
export type RoleList = readonly string[] | null | undefined

function toRoleKeys(roles: RoleList): RoleKey[] {
  if (!roles) return []
  const keys: RoleKey[] = []
  for (const role of roles) {
    if (isRoleKey(role)) keys.push(role)
  }
  return keys
}

/** Union of permissions across every role held. */
export function permissionsOf(roles: RoleList): PermissionKey[] {
  const granted = new Set<PermissionKey>()
  for (const role of toRoleKeys(roles)) {
    for (const permission of ROLE_PERMISSIONS[role]) {
      granted.add(permission)
    }
  }
  return [...granted]
}

export function hasPermission(roles: RoleList, permission: PermissionKey): boolean {
  for (const role of toRoleKeys(roles)) {
    if (ROLE_PERMISSIONS[role].includes(permission)) return true
  }
  return false
}

export function hasAnyRole(roles: RoleList, required: readonly RoleKey[]): boolean {
  for (const role of toRoleKeys(roles)) {
    if (required.includes(role)) return true
  }
  return false
}

export function hasRole(roles: RoleList, required: RoleKey): boolean {
  return hasAnyRole(roles, [required])
}

/** Highest authority held; 0 when the list is empty or holds only unknown keys. */
export function highestRank(roles: RoleList): number {
  let rank = 0
  for (const role of toRoleKeys(roles)) {
    const roleRank = ROLES[role].rank
    if (roleRank > rank) rank = roleRank
  }
  return rank
}

/**
 * Mirrors `app.can_grant_role()`: never exceed your own rank, never create or
 * remove a chair/super_admin unless you are a super_admin, and never self-grant.
 */
export function canGrantRole(grantorRoles: RoleList, targetRole: RoleKey): boolean {
  const grantor = toRoleKeys(grantorRoles)
  if (grantor.length === 0) return false

  if (grantor.includes('super_admin')) return true
  if (targetRole === 'super_admin' || targetRole === 'chair') return false
  if (grantor.includes('chair')) return ROLES[targetRole].rank < highestRank(grantor)
  // The office seat administers the centre's operational roles in Accounts.
  if (grantor.includes('office')) return true

  return false
}

/** Roles that carry MFA, step-up re-authentication and audit obligations. */
export function isPrivileged(roles: RoleList): boolean {
  return hasAnyRole(roles, ['super_admin', 'chair', 'prof', 'office'])
}

/** Label for a role key, for stamps and tables. Falls back to the raw key. */
export function roleLabel(role: string): string {
  return isRoleKey(role) ? ROLES[role].label : role
}
