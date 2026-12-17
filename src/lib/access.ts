import type { RoleKey } from '@/lib/rbac'

/**
 * Route access.
 *
 * The navigation already hides links a role cannot use, but hiding a link is
 * not access control: anyone can type a URL. This table is the single source of
 * truth, and `requirePageAccess()` enforces it on the server for every guarded
 * route.
 *
 * Rules are matched by longest prefix, so `/claims/new` can be narrower than
 * `/claims` without special cases.
 *
 * Authority is no longer only a global role key (0045/0052): a live office or
 * chair **seat** in the active org carries the same operational authority the
 * legacy global role used to carry. `canAccessPath()` therefore accepts the
 * seat flags the session already resolves, and grants a seat exactly the routes
 * its legacy role is listed on — no more (`/leave/new` still excludes the
 * chair, `/claims/new` still excludes the chair) and no less.
 */

export interface RouteRule {
  prefix: string
  roles: readonly RoleKey[]
}

/**
 * The org-seat facts a route check needs.
 *
 * `SessionUser` satisfies this shape, so the guard passes the session directly.
 * All flags are optional: a caller that only knows the role list keeps the old
 * behaviour, and the pure module stays free of `server-only`.
 */
export interface AccessActor {
  /** Platform-global role, outside the org plane. */
  isSuperAdmin?: boolean
  /** Live office seat in the active org (or the legacy bridge). */
  isOrgOffice?: boolean
  /** Live chair seat in the active org (or the legacy bridge). */
  isOrgChair?: boolean
}

const EVERYONE: readonly RoleKey[] = [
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
]

/**
 * Routes the platform administrator may open without an org relationship.
 * The platform role is deliberately absent from the academic queues: it is not
 * a data superuser (REQUIREMENTS §1) and reads org records only through the
 * audited break-glass path (0054).
 */
const PORTAL: readonly RoleKey[] = [...EVERYONE, 'super_admin']

const STAFF: readonly RoleKey[] = ['super_admin', 'chair', 'office']
const ACADEMIC_STAFF: readonly RoleKey[] = ['chair', 'prof', 'office']

export const ROUTE_ACCESS: readonly RouteRule[] = [
  // Leave: scholars and project staff raise their own; the office may raise on
  // another person's behalf. Faculty and chair do not raise leave for
  // themselves, and the chair cannot raise for anyone.
  {
    prefix: '/leave/new',
    roles: [
      'phd',
      'iphd',
      'joint_phd',
      'mtech',
      'mtech_coursework',
      'postdoc',
      'project_staff',
      'office',
    ],
  },
  { prefix: '/leave', roles: EVERYONE },

  // Approvals: only people who can decide something.
  { prefix: '/approvals', roles: ['prof', 'chair', 'office'] },

  // Bills: scholars, project staff and faculty submit their own; office may
  // open /claims/new solely for proxy entry (`canRaiseFor`).
  {
    prefix: '/claims/new',
    roles: [
      'phd',
      'iphd',
      'joint_phd',
      'mtech',
      'mtech_coursework',
      'postdoc',
      'project_staff',
      'prof',
      'office',
    ],
  },
  { prefix: '/claims', roles: EVERYONE },

  // Meetings: staff call them; everyone sees the ones they are invited to.
  { prefix: '/meetings/new', roles: ACADEMIC_STAFF },
  { prefix: '/meetings', roles: EVERYONE },

  // Hall booking: any signed-in member may request a slot.
  { prefix: '/bookings/new', roles: EVERYONE },
  { prefix: '/bookings', roles: EVERYONE },

  // Announcements: staff publish; everyone reads. The platform console
  // publishes changelogs through its own action, not this composer.
  { prefix: '/announcements/new', roles: ['chair', 'prof', 'office', 'resources_manager'] },
  { prefix: '/announcements', roles: PORTAL },

  { prefix: '/calendar/new', roles: ACADEMIC_STAFF },
  { prefix: '/calendar/academic', roles: [] },
  { prefix: '/calendar', roles: EVERYONE },
  // A professor's own research group and project roster.
  { prefix: '/group', roles: ['prof', 'chair'] },
  { prefix: '/directory', roles: PORTAL },
  { prefix: '/guide', roles: EVERYONE },
  { prefix: '/settings', roles: PORTAL },
  { prefix: '/mfa', roles: PORTAL },
  { prefix: '/dashboard', roles: PORTAL },
  { prefix: '/profile', roles: PORTAL },
  { prefix: '/progress', roles: EVERYONE },

  // Project & group administration. The centre removed the project-management
  // surfaces in December 2026; the routes stay guarded so a bookmarked URL
  // cannot reach them. Committees are an office record only.
  { prefix: '/projects', roles: [] },
  { prefix: '/admin/groups', roles: [] },
  { prefix: '/admin/committees', roles: ['prof', 'chair', 'office'] },

  // Tickets, resources, computation jobs, tasks & chat.
  { prefix: '/tickets', roles: EVERYONE },
  { prefix: '/resources', roles: EVERYONE },
  { prefix: '/compute', roles: EVERYONE },
  { prefix: '/tasks', roles: [] },
  { prefix: '/chat', roles: [] },
  { prefix: '/requests', roles: [] },
  { prefix: '/bugs', roles: EVERYONE },

  // Removed project / assignment surfaces.
  { prefix: '/assignment', roles: [] },
  { prefix: '/supervision', roles: [] },

  // Administration console: office runs accounts (including the chair), and the
  // chair may inspect. Super admin controls everything. The platform console is
  // narrower than the console: super admin only (0053), and deliberately not
  // reachable by an org seat — platform administration is outside the org plane
  // and its policies accept only `super_admin`.
  { prefix: '/admin/platform', roles: ['super_admin'] },
  { prefix: '/admin/audit', roles: ['super_admin'] },
  { prefix: '/admin/requests', roles: [] },
  { prefix: '/admin', roles: STAFF },
]

function normalise(path: string): string {
  const cut = path.split('?')[0] ?? path
  return cut.length > 1 ? cut.replace(/\/+$/, '') : cut
}

/** Longest matching rule, or undefined when the route is unrestricted. */
export function routeRuleFor(path: string): RouteRule | undefined {
  const target = normalise(path)
  let best: RouteRule | undefined

  for (const rule of ROUTE_ACCESS) {
    const matches = target === rule.prefix || target.startsWith(`${rule.prefix}/`)
    if (!matches) continue
    if (!best || rule.prefix.length > best.prefix.length) best = rule
  }

  return best
}

export function canAccessPath(
  roles: readonly RoleKey[],
  path: string,
  actor: AccessActor = {},
): boolean {
  const rule = routeRuleFor(path)
  if (!rule) return true

  // Seat wins. Once the caller supplies the resolved seat flags, a global
  // `office`/`chair` that no longer holds the live seat must not keep an
  // authority route: the transferred-out holder's role row survives for the
  // audit trail. A universal ("every signed-in member") rule still admits them
  // as a member, so losing the seat does not lock them out of their own record.
  const seatResolved =
    typeof actor.isOrgOffice === 'boolean' || typeof actor.isOrgChair === 'boolean'
  const universal = rule.roles.length >= EVERYONE.length
  const effectiveRoles =
    seatResolved && !universal
      ? [
          ...roles.filter((role) => role !== 'office' && role !== 'chair'),
          ...(actor.isOrgOffice ? (['office'] as const) : []),
          ...(actor.isOrgChair ? (['chair'] as const) : []),
        ]
      : roles

  if (effectiveRoles.some((role) => rule.roles.includes(role))) return true

  // A live seat grants what its legacy global role granted on this route, and
  // only that. The route table, not the seat flag, decides whether a chair may
  // use a surface: routes that deliberately omit `chair` keep excluding a chair
  // seat too. No seat key appears on the student surfaces, so they do not widen.
  if (actor.isSuperAdmin && rule.roles.includes('super_admin')) return true
  if (actor.isOrgOffice && rule.roles.includes('office')) return true
  if (actor.isOrgChair && rule.roles.includes('chair')) return true

  return false
}

/** Roles allowed to submit bills for themselves. Kept here so UI and server agree. */
export const CLAIMANT_ROLES: readonly RoleKey[] = [
  'phd',
  'mtech',
  'postdoc',
  'project_staff',
  'prof',
]

/**
 * Who may raise a record for someone else.
 *
 * Only the office (and the super admin, as controller) may enter a request on
 * another person's behalf. A professor raises their own leave; they do not act
 * as a proxy for others.
 */
export function canRaiseFor(roles: readonly RoleKey[]): boolean {
  return roles.includes('office') || roles.includes('super_admin')
}

export function canSubmitClaims(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => CLAIMANT_ROLES.includes(role))
}

export function canDecideClaims(roles: readonly RoleKey[]): boolean {
  return roles.some((role) => ['super_admin', 'chair', 'office'].includes(role))
}

// ── Course-based student access boundary (0049) ─────────────────────────────

/**
 * Where a course-based student is sent when their MTP/internship has ended.
 * Deliberately outside the `(app)` shell so the page does not depend on the
 * access it is explaining.
 */
export const ACCESS_ENDED_PATH = '/access-ended'

/** Roles that exist only while an assignment does. */
export const COURSE_BASED_ROLES: readonly RoleKey[] = ['btech', 'msc', 'intern']

/** Roles that keep portal access without an MTP/internship. Mirrors
 * `app.has_active_student_access()`; keep the two lists in step. */
export const UNCONDITIONAL_ROLES: readonly RoleKey[] = [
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
  'postdoc',
  'project_staff',
]

/**
 * Roles whose appointment carries a recorded end date in
 * `profiles.tenure_end`. A past date ends access even while the grant row is
 * live (audit 04 §2.9); another unconditional role still outranks it.
 */
export const TENURE_BOUND_ROLES: readonly RoleKey[] = ['postdoc', 'project_staff']

/**
 * True when the role list means "this person's access depends on a live MTP or
 * internship": at least one course role and no unconditional role.
 */
export function needsActiveStudentAssignment(roles: readonly RoleKey[]): boolean {
  if (roles.some((role) => UNCONDITIONAL_ROLES.includes(role))) return false
  return roles.some((role) => COURSE_BASED_ROLES.includes(role))
}

/** One dated assignment row, reduced to what the boundary reads. */
export interface CourseAssignmentWindow {
  status: string
  startsOn: string
  endsOn: string | null
}

export interface StudentAssignments {
  mtp: readonly CourseAssignmentWindow[]
  internships: readonly CourseAssignmentWindow[]
}

export interface StudentAccessFacts {
  /** Live role keys only. */
  roles: readonly RoleKey[]
  /** True when any grant row exists, live or expired. */
  hasAnyGrant: boolean
  /**
   * `profiles.tenure_end` for a postdoc/project-staff appointment. Optional so
   * older callers and tests keep the pre-0065 answer.
   */
  tenureEnd?: string | null
}

/**
 * TypeScript mirror of `app.has_active_student_access()`.
 *
 * Postgres is the authority; this exists so the session can expose the same
 * answer to the guard and the shell without a second RPC, and so the rule is
 * testable. Dates are inclusive ISO days (`YYYY-MM-DD`).
 */
export function resolveStudentAccess(
  facts: StudentAccessFacts,
  assignments: StudentAssignments,
  today: string,
): boolean {
  const programmeRoles = facts.roles.filter(
    (role) => UNCONDITIONAL_ROLES.includes(role) && !TENURE_BOUND_ROLES.includes(role),
  )
  if (programmeRoles.length > 0) return true

  const tenureRoles = facts.roles.filter((role) => TENURE_BOUND_ROLES.includes(role))
  if (tenureRoles.length > 0) {
    // The appointment, not the grant, is the boundary. A missing date means the
    // office did not record one, so the grant remains the only limit.
    return !(facts.tenureEnd && facts.tenureEnd < today)
  }

  const isLive = (row: CourseAssignmentWindow): boolean =>
    row.status === 'active' &&
    row.startsOn <= today &&
    (row.endsOn === null || row.endsOn >= today)

  const hasCourseRole = facts.roles.some((role) => COURSE_BASED_ROLES.includes(role))
  if (hasCourseRole) {
    if (assignments.mtp.some(isLive)) return true
    if (assignments.internships.some(isLive)) return true
    return false
  }

  // No role at all: a freshly created account awaiting its first grant is left
  // to the profile-status gate. A person whose grants all expired is not.
  return !facts.hasAnyGrant
}
