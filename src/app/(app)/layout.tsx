import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { AlertTriangle } from 'lucide-react'

import { AppShell } from '@/components/layout/app-shell'
import { InstallBanner } from '@/components/pwa/install-banner'
import { ACCESS_ENDED_PATH, COURSE_BASED_ROLES } from '@/lib/access'
import { canSuperviseAssignments } from '@/lib/assignments'
import { avatarPublicUrl } from '@/lib/avatar'
import { orgBranding } from '@/lib/branding'
import { env } from '@/lib/env'
import { getUnreadNotificationCount } from '@/server/actions/notifications'
import { getSession } from '@/server/auth/session'
import { loadChatUnreadTotal } from '@/server/queries/chat-unread'
import { hasSupervisedAssignments } from '@/server/queries/student-access'

/**
 * Authenticated shell.
 *
 * The session, profile and roles are resolved once per request and shared with
 * any page that calls `getSession()` (React `cache`). Blocked and suspended
 * accounts are sent back to the login screen, accounts requiring AAL2 are sent
 * to `/mfa`, and `on_hold` / `alumni` accounts receive a read-only banner.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getSession()

  if (!session) redirect('/login')

  if (session.status === 'blocked' || session.status === 'suspended') {
    redirect(`/login?error=${session.status}`)
  }

  if (session.mfaRequired && session.aal !== 'aal2') {
    redirect('/mfa')
  }

  // Course-based student boundary (0049): no live MTP/internship means no app
  // shell at all, with an explanation instead of a generic denial.
  if (!session.hasActiveStudentAccess) {
    redirect(ACCESS_ENDED_PATH)
  }

  const user = {
    fullName: session.displayName,
    email: session.email,
    role: session.primaryRole,
    roles: session.roles,
    roleLabel: session.roleLabel,
    // Resolved on the server so the client chrome receives a plain URL, never
    // the storage path or a service key.
    avatarUrl: avatarPublicUrl(env.supabaseUrl, session.avatarPath) ?? null,
  }

  const isReadOnlyLifecycle =
    session.status === 'on_hold' || session.status === 'alumni'

  // The hold banner names the active org, never a compiled-in tenant: another
  // org's office must not appear on this account's screen.
  const org = orgBranding({ code: session.orgCode, name: session.orgName })
  const contactLine = session.orgCode
    ? `Contact the ${org.shortName} office for assistance.`
    : 'Contact your portal administrator for assistance.'

  // Only orgs the session actually holds an active membership in are offered,
  // and the switcher hides entirely for a single-org member.
  const orgs = session.orgs.map((org) => ({ code: org.code, name: org.name }))

  // Server-rendered unread count: the bell paints the real number on first
  // paint instead of starting at zero and waiting for a client fetch.
  // Nav gates (0049): the boundary above already guarantees a live assignment
  // for a btech/msc/intern inside the shell; the supervision flag is a cheap
  // count so a professor with no MTP or intern never sees an empty page link.
  const studentAssignment =
    session.hasActiveStudentAccess &&
    session.roles.some((role) => COURSE_BASED_ROLES.includes(role))
  const maySupervise = canSuperviseAssignments(session.roles)

  // The chat total is the Chat nav badge's first paint (0078 §7); the item polls
  // `GET /api/chat/unread` for every later value. `null` (a failed read, or a
  // deploy where 0078 is not applied yet) leaves the badge unset, never zero.
  const [unreadNotifications, unreadChat, supervision] = await Promise.all([
    getUnreadNotificationCount(),
    loadChatUnreadTotal(),
    maySupervise ? hasSupervisedAssignments(session.id) : Promise.resolve(false),
  ])

  return (
    <AppShell
      // The active org is a server fact (0061). Keying the shell on it remounts
      // the client islands when a person switches, so no org-scoped state — an
      // open chat channel, a filtered list, a composer draft — survives into the
      // other tenant.
      key={session.orgId ?? 'platform'}
      user={user}
      orgCode={session.orgCode}
      orgName={session.orgName}
      orgLogoPath={session.orgLogoPath}
      orgs={orgs}
      studentAssignment={studentAssignment}
      supervision={supervision}
      isOrgOffice={session.isOrgOffice}
      isOrgChair={session.isOrgChair}
      isSuperAdmin={session.isSuperAdmin}
      unreadNotifications={unreadNotifications}
      unreadChat={unreadChat ?? undefined}
    >
      <InstallBanner />
      {isReadOnlyLifecycle ? (
        <div
          role="status"
          className="mb-6 flex items-start gap-3 border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[13px] leading-relaxed text-ink"
        >
          <AlertTriangle
            aria-hidden="true"
            strokeWidth={1.75}
            className="mt-0.5 size-4 shrink-0 text-warning"
          />
          <div>
            <p className="font-medium text-ink">
              {session.status === 'on_hold'
                ? 'Account on hold — read-only access.'
                : 'Alumni archive — read-only historical access.'}
            </p>
            <p className="mt-0.5 text-[12px] text-ink-500">
              You can review your existing records, but new submissions, bookings, and approvals are disabled.
              {session.statusReason
                ? ` Reason: ${session.statusReason}`
                : ` ${contactLine}`}
            </p>
          </div>
        </div>
      ) : null}
      {children}
    </AppShell>
  )
}
