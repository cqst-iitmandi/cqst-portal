import { describe, expect, it } from 'vitest'

import {
  canAccessPath,
  canDecideClaims,
  canRaiseFor,
  canSubmitClaims,
} from '@/lib/access'
import {
  ROLE_KEYS,
  ROLES,
  canGrantRole,
  hasPermission,
  isPrivileged,
  isRoleKey,
  roleLabel,
  type PermissionKey,
  type RoleKey,
} from '@/lib/rbac'

/**
 * Course-based roles (`btech`, `msc`) are the newest least-privilege members.
 * They read their own record, use the shared operations (bookings, resources,
 * compute, tickets) and must never inherit teaching, office or chair authority.
 *
 * The role keys are part of `RoleKey` in this branch; the annotations below are
 * deliberate — if a key is renamed, typecheck fails here first rather than the
 * route table silently allowing a role it does not know.
 */

const COURSE_ROLES: readonly RoleKey[] = ['btech', 'msc']

const ALL_ROLES: readonly RoleKey[] = [
  'super_admin',
  'chair',
  'office',
  'prof',
  'resources_manager',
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
]

interface RouteExpectation {
  path: string
  allowed: readonly RoleKey[]
  note: string
}

/**
 * The routes where a wrong grant is a privilege escalation. Everything else in
 * `ROUTE_ACCESS` is open to every signed-in member by design.
 */
const ROUTE_EXPECTATIONS: readonly RouteExpectation[] = [
  {
    path: '/admin',
    allowed: ['super_admin', 'chair', 'office'],
    note: 'administration console is staff-only',
  },
  {
    path: '/admin/users/new',
    allowed: ['super_admin', 'chair', 'office'],
    note: 'account creation is staff-only',
  },
  {
    path: '/admin/onboarding',
    allowed: ['super_admin', 'chair', 'office'],
    note: 'onboarding approval is staff-only',
  },
  {
    path: '/approvals',
    allowed: ['chair', 'prof', 'office'],
    note: 'only deciders reach the queue',
  },
  {
    path: '/leave/new',
    allowed: [
      'prof',
      'office',
      'phd',
      'iphd',
      'joint_phd',
      'mtech',
      'mtech_coursework',
      'postdoc',
      'project_staff',
    ],
    note: 'self-service leave excludes course-based students and interns',
  },
  {
    path: '/claims/new',
    allowed: [
      'prof',
      'office',
      'phd',
      'iphd',
      'joint_phd',
      'mtech',
      'mtech_coursework',
      'postdoc',
      'project_staff',
    ],
    note: 'claim submission excludes chair, the platform role, course-based students and interns',
  },
  {
    path: '/projects',
    allowed: ['chair', 'prof', 'office'],
    note: 'project administration is academic staff only',
  },
  {
    path: '/announcements/new',
    allowed: ['chair', 'prof', 'office'],
    note: 'publishing announcements is academic staff only',
  },
  {
    path: '/meetings/new',
    allowed: ['chair', 'prof', 'office'],
    note: 'calling a meeting is academic staff only',
  },
]

describe('route access matrix', () => {
  for (const expectation of ROUTE_EXPECTATIONS) {
    it(`${expectation.path} — ${expectation.note}`, () => {
      for (const role of ALL_ROLES) {
        const expected = expectation.allowed.includes(role)
        expect(canAccessPath([role], expectation.path), `${role} ${expectation.path}`).toBe(
          expected,
        )
      }
    })
  }

  it('gives every signed-in role the read-only shared surfaces', () => {
    const shared = [
      '/dashboard',
      '/profile',
      '/directory',
      '/leave',
      '/claims',
      '/bookings',
      '/bookings/new',
      '/calendar',
      '/meetings',
      '/announcements',
      '/tasks',
      '/requests',
      '/bugs',
      '/chat',
      '/resources',
      '/compute',
      '/tickets',
      '/progress',
      '/guide',
      '/settings',
      '/mfa',
    ]

    for (const role of ALL_ROLES) {
      // The platform role is not a member of the org: it reads these org
      // surfaces only through the audited break-glass path (0054).
      if (role === 'super_admin') continue
      for (const path of shared) {
        expect(canAccessPath([role], path), `${role} ${path}`).toBe(true)
      }
    }
  })

  it('keeps the platform role out of academic queues and inside its console', () => {
    const closed = [
      '/leave',
      '/leave/new',
      '/approvals',
      '/claims',
      '/claims/new',
      '/progress',
      '/guide',
      '/projects',
      '/announcements/new',
      '/meetings/new',
      '/calendar/new',
      '/bookings',
      '/tasks',
      '/requests',
      '/bugs',
      '/chat',
      '/resources',
      '/compute',
      '/tickets',
    ]
    for (const path of closed) {
      expect(canAccessPath(['super_admin'], path), path).toBe(false)
    }

    const open = [
      '/dashboard',
      '/profile',
      '/directory',
      '/announcements',
      '/settings',
      '/mfa',
      '/admin',
      '/admin/users',
      '/admin/platform',
    ]
    for (const path of open) {
      expect(canAccessPath(['super_admin'], path), path).toBe(true)
    }
  })

  it('lets no role outside super_admin, chair and office past /admin', () => {
    for (const role of ALL_ROLES) {
      if (role === 'super_admin' || role === 'chair' || role === 'office') continue
      expect(canAccessPath([role], '/admin'), role).toBe(false)
      expect(canAccessPath([role], '/admin/users'), role).toBe(false)
      expect(canAccessPath([role], '/admin/bugs'), role).toBe(false)
    }
  })
})

describe('course-based roles: B.Tech and M.Sc', () => {
  it('are known role keys ranked with the scholars', () => {
    for (const role of COURSE_ROLES) {
      expect(ROLE_KEYS).toContain(role)
      expect(isRoleKey(role)).toBe(true)
      expect(ROLES[role].rank).toBe(20)
    }
    expect(roleLabel('btech')).toContain('B.Tech')
    expect(roleLabel('msc')).toContain('M.Sc')
  })

  it('can read their own leave and claims but not raise them', () => {
    for (const role of COURSE_ROLES) {
      expect(canAccessPath([role], '/leave'), role).toBe(true)
      expect(canAccessPath([role], '/claims'), role).toBe(true)
      expect(canAccessPath([role], '/leave/new'), role).toBe(false)
      expect(canAccessPath([role], '/claims/new'), role).toBe(false)
      expect(canSubmitClaims([role]), role).toBe(false)
    }
  })

  it('cannot decide, proxy or approve anything', () => {
    for (const role of COURSE_ROLES) {
      expect(canAccessPath([role], '/approvals'), role).toBe(false)
      expect(canDecideClaims([role]), role).toBe(false)
      expect(canRaiseFor([role]), role).toBe(false)
      expect(canAccessPath([role], '/admin/onboarding'), role).toBe(false)
      expect(canAccessPath([role], '/admin/requests'), role).toBe(false)
      expect(canAccessPath([role], '/admin/bugs'), role).toBe(false)
      expect(canAccessPath([role], '/admin/groups'), role).toBe(false)
      expect(canAccessPath([role], '/admin/committees'), role).toBe(false)
      expect(canAccessPath([role], '/projects'), role).toBe(false)
    }
  })

  it('hold no office, chair or professor permission', () => {
    const forbidden: readonly PermissionKey[] = [
      'roles.assign',
      'accounts.invite.staff',
      'accounts.invite.project_staff',
      'accounts.reset_password',
      'accounts.suspend',
      'leave.request',
      'leave.cancel.own',
      'leave.view.advisees',
      'leave.view.all',
      'leave.approve.advisor',
      'leave.approve.chair',
      'leave.override',
      'leave.return.office',
      'leave.support.time_based',
      'tickets.manage',
      'resources.manage',
      'resources.approve',
      'compute.schedule',
      'projects.create',
      'projects.manage.own',
      'projects.members.approve',
      'projects.view.all',
      'announcements.publish',
      'announcements.broadcast',
      'announcements.target',
      'policy.manage',
      'settings.manage',
      'audit.view',
      'email.download.raw',
      'triage.view',
      'reimbursements.verify',
    ]

    for (const role of COURSE_ROLES) {
      for (const permission of forbidden) {
        expect(hasPermission([role], permission), `${role} ${permission}`).toBe(false)
      }
      expect(isPrivileged([role]), role).toBe(false)
    }
  })

  it('keep the harmless member permissions', () => {
    const allowed: readonly PermissionKey[] = [
      'profile.update',
      'profile.view.directory',
      'leave.view.own',
      'email.view.thread',
      'records.print',
      'records.verify',
      'events.register',
      'tickets.create',
      'compute.submit',
      'reports.export',
    ]

    for (const role of COURSE_ROLES) {
      for (const permission of allowed) {
        expect(hasPermission([role], permission), `${role} ${permission}`).toBe(true)
      }
    }
  })

  it('cannot grant any role, including to themselves', () => {
    for (const role of COURSE_ROLES) {
      for (const target of ROLE_KEYS) {
        expect(canGrantRole([role], target), `${role} -> ${target}`).toBe(false)
      }
    }
  })

  it('gain staff powers only when a staff role is actually held', () => {
    expect(canAccessPath(['btech'], '/admin')).toBe(false)
    expect(canAccessPath(['btech', 'office'], '/admin')).toBe(true)
    expect(canAccessPath(['msc', 'chair'], '/approvals')).toBe(true)
  })

  it('are not granted access by a near-miss role string', () => {
    const nearMiss = 'btech ' as RoleKey
    expect(canAccessPath([nearMiss], '/admin')).toBe(false)
    expect(hasPermission([nearMiss], 'profile.update')).toBe(false)
  })
})

describe('intern boundary', () => {
  it('reads shared surfaces but not leave or claims', () => {
    expect(canAccessPath(['intern'], '/directory')).toBe(true)
    expect(canAccessPath(['intern'], '/compute')).toBe(true)
    expect(hasPermission(['intern'], 'leave.view.own')).toBe(false)
    expect(canSubmitClaims(['intern'])).toBe(false)
    expect(canAccessPath(['intern'], '/leave/new')).toBe(false)
    expect(canAccessPath(['intern'], '/claims/new')).toBe(false)
  })
})
