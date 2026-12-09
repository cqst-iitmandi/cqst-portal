import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'

import { AppShell, type AppShellUser } from '@/components/layout/app-shell'
import { getSession } from '@/server/auth/session'

/**
 * Authenticated shell.
 *
 * The session, profile and roles are resolved once per request and shared with
 * any page that calls `getSession()` (React `cache`). A blocked account is sent
 * back to the login screen; a person with no role still sees the shell so an
 * administrator can tell them their account exists.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getSession()

  if (!session) redirect('/login')

  if (session.status === 'blocked') {
    redirect('/login?error=blocked')
  }

  const user: AppShellUser = {
    fullName: session.fullName,
    email: session.email,
    role: session.primaryRole,
    roleLabel: session.roleLabel,
  }

  return <AppShell user={user}>{children}</AppShell>
}
