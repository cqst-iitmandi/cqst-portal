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
 */

export interface RouteRule {
  prefix: string
  roles: readonly RoleKey[]
}

const EVERYONE: readonly RoleKey[] = [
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
]

const STAFF: readonly RoleKey[] = ['super_admin', 'chair', 'office']
const ACADEMIC_STAFF: readonly RoleKey[] = ['super_admin', 'chair', 'prof', 'office']

export const ROUTE_ACCESS: readonly RouteRule[] = [
  // Leave: anyone may view their own record. Scholars and project staff raise
  // their own; the office and professors may raise on another person's behalf.
  { prefix: '/leave/new', roles: ['phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'postdoc', 'project_staff', 'office', 'prof'] },
  { prefix: '/leave', roles: EVERYONE },

  // Approvals: only people who can decide something.
  { prefix: '/approvals', roles: ['prof', 'chair', 'office', 'super_admin'] },

  // Bills: scholars, project staff and faculty submit their own; office and
  // super_admin may open /claims/new solely for proxy entry (`canRaiseFor`).
  { prefix: '/claims/new', roles: ['phd', 'iphd', 'joint_phd', 'mtech', 'mtech_coursework', 'postdoc', 'project_staff', 'prof', 'office', 'super_admin'] },
  { prefix: '/claims', roles: EVERYONE },

  // Meetings: staff call them; everyone sees the ones they are invited to.
  { prefix: '/meetings/new', roles: ACADEMIC_STAFF },
  { prefix: '/meetings', roles: EVERYONE },

  // Hall booking: any signed-in member may request a slot.
  { prefix: '/bookings/new', roles: EVERYONE },
  { prefix: '/bookings', roles: EVERYONE },

  // Announcements: staff publish; everyone reads.
  { prefix: '/announcements/new', roles: ACADEMIC_STAFF },
  { prefix: '/announcements', roles: EVERYONE },

  { prefix: '/calendar/new', roles: ACADEMIC_STAFF },
  { prefix: '/calendar', roles: EVERYONE },
  { prefix: '/directory', roles: EVERYONE },
  { prefix: '/guide', roles: EVERYONE },
  { prefix: '/settings', roles: EVERYONE },
  { prefix: '/mfa', roles: EVERYONE },
  { prefix: '/dashboard', roles: EVERYONE },
  { prefix: '/profile', roles: EVERYONE },
  { prefix: '/progress', roles: EVERYONE },

  // Project & group administration.
  { prefix: '/projects', roles: ACADEMIC_STAFF },
  { prefix: '/admin/groups', roles: ACADEMIC_STAFF },
  { prefix: '/admin/committees', roles: ['super_admin', 'chair', 'office', 'prof'] },

  // Tickets, resources, computation jobs, tasks & chat.
  { prefix: '/tickets', roles: EVERYONE },
  { prefix: '/resources', roles: EVERYONE },
  { prefix: '/compute', roles: EVERYONE },
  { prefix: '/tasks', roles: EVERYONE },
  { prefix: '/chat', roles: EVERYONE },
  { prefix: '/requests', roles: EVERYONE },
  { prefix: '/bugs', roles: EVERYONE },

  // Administration console: office runs accounts (including the chair), and the
  // chair may inspect. Super admin controls everything.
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

export function canAccessPath(roles: readonly RoleKey[], path: string): boolean {
  const rule = routeRuleFor(path)
  if (!rule) return true
  return roles.some((role) => rule.roles.includes(role))
}

/** Roles allowed to submit bills for themselves. Kept here so UI and server agree. */
export const CLAIMANT_ROLES: readonly RoleKey[] = [
  'phd',
  'mtech', 'postdoc',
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
