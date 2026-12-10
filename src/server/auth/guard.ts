import 'server-only'

import { redirect } from 'next/navigation'

import { canAccessPath } from '@/lib/access'
import type { RoleKey } from '@/lib/rbac'
import { getSession, type SessionUser } from './session'

/**
 * Server-side route guard. Call at the top of any page that is role-restricted.
 *
 * Hiding a navigation link is presentation; this is the control. A blocked
 * account is signed out of the surface it is trying to reach, and a role that
 * cannot use a path is sent back to the dashboard with a visible denial flag.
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

  if (!canAccessPath(session.roles, path)) {
    redirect(`/dashboard?denied=${encodeURIComponent(path)}`)
  }

  return session
}

/** For pages that only need a role check, not a specific path. */
export function hasAnyRole(roles: readonly RoleKey[], allowed: readonly RoleKey[]): boolean {
  return roles.some((role) => allowed.includes(role))
}
