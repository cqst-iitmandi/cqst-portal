import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { AlertTriangle } from 'lucide-react'

import { AppShell } from '@/components/layout/app-shell'
import { InstallBanner } from '@/components/pwa/install-banner'
import { getSession } from '@/server/auth/session'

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

  const user = {
    fullName: session.fullName,
    email: session.email,
    role: session.primaryRole,
    roles: session.roles,
    roleLabel: session.roleLabel,
  }

  const isReadOnlyLifecycle =
    session.status === 'on_hold' || session.status === 'alumni'

  // Only orgs the session actually holds an active membership in are offered,
  // and the switcher hides entirely for a single-org member (CQST today).
  const orgs = session.orgs.map((org) => ({ code: org.code, name: org.name }))

  return (
    <AppShell
      user={user}
      orgCode={session.orgCode}
      orgName={session.orgName}
      orgs={orgs}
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
                : ' Contact the CQST office for assistance.'}
            </p>
          </div>
        </div>
      ) : null}
      {children}
    </AppShell>
  )
}
