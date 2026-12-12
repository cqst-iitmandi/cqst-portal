import { isOfficeOnlyRole, roleLabel } from '@/lib/onboarding'
import { hasAnyRole, type RoleList } from '@/lib/rbac'

/**
 * The two onboarding decisions that are narrower than "office or chair".
 *
 * Kept as pure predicates so the action, the console and the tests read the
 * same rule; neither depends on a session, a client or the database.
 */

/** Public registration is a platform setting, not a review decision. */
export const PUBLIC_ONBOARDING_TOGGLE_DENIAL =
  'Public registration is controlled by the platform administrator. Ask a super administrator to open or close the /join form.'

export function canTogglePublicOnboarding(roles: RoleList): boolean {
  return hasAnyRole(roles, ['super_admin'])
}

/**
 * Course-based and intern accounts only exist with a dated MTP or internship
 * (0049). Those records are created under Administration → Students, so an
 * approval from the application queue would produce an account with no access.
 * Existing approved rows are untouched: this guards new approvals only.
 */
export function legacyRoleApprovalDenial(roleKey: string): string | null {
  if (!isOfficeOnlyRole(roleKey)) return null

  return (
    `A ${roleLabel(roleKey)} account is created by the office under Administration → Students, ` +
    'together with an MTP or internship that dates the access. This application cannot be ' +
    'approved from the queue; record the assignment there instead.'
  )
}
