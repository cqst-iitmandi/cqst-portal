import 'server-only'

import { redirect } from 'next/navigation'

import { ACCESS_ENDED_PATH, canAccessPath } from '@/lib/access'
import type { RoleKey } from '@/lib/rbac'
import { getSession, type SessionUser } from './session'

/**
 * Server-side route guard. Call at the top of any page that is role-restricted.
 *
 * Hiding a navigation link is presentation; this is the control. A blocked
 * account is signed out of the surface it is trying to reach, a course-based
 * student whose MTP/internship has ended is sent to the access-ended page
 * rather than a generic denial, and a role — or a live org seat — that cannot
 * use a path is sent back to the dashboard with a visible denial flag.
 */
export async function requirePageAccess(path: string): Promise<SessionUser> {
  const session = await getSession()

  if (!session) {
    redirect(`/login?next=${encodeURIComponent(path)}`)
  }

  if (session.status === 'blocked' || session.status === 'suspended') {
    redirect(`/login?error=${session.status}`)
  }

  if (session.mfaRequired && session.aal !== 'aal2' && path !== '/mfa') {
    redirect(`/mfa?next=${encodeURIComponent(path)}`)
  }

  // Course-based student boundary (0049). A btech/msc/intern without a live
  // assignment is not "denied a page": the whole portal is closed until the
  // office records or extends the assignment. RLS enforces the same rule, so
  // this branch only chooses the explanation the person reads.
  if (!session.hasActiveStudentAccess && path !== ACCESS_ENDED_PATH) {
    redirect(ACCESS_ENDED_PATH)
  }

  // `session` carries the live-seat facts (`isSuperAdmin`/`isOrgOffice`/
  // `isOrgChair`), so a future office or chair who holds only an
  // `org_role_seats` row is not redirected away from the staff console for want
  // of the legacy global role. Student surfaces gain nothing: their rules list
  // no seat-bearing role.
  if (!canAccessPath(session.roles, path, session)) {
    redirect(`/dashboard?denied=${encodeURIComponent(path)}`)
  }

  return session
}

/** For pages that only need a role check, not a specific path. */
export function hasAnyRole(roles: readonly RoleKey[], allowed: readonly RoleKey[]): boolean {
  return roles.some((role) => allowed.includes(role))
}
