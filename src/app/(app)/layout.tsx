import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'

import { AppShell, type AppShellUser } from '@/components/layout/app-shell'
import { createClient } from '@/lib/supabase/server'
import { isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'

/**
 * Authenticated shell.
 *
 * Everything under `(app)` is resolved here: the session, the profile, and the
 * highest role the person holds. A blocked account is signed out and sent back
 * to the login screen — the proxy would let the session through, so the check
 * has to happen where the profile is read.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) redirect('/login')

  const [{ data: profile }, { data: roleRows }] = await Promise.all([
    supabase
      .from('profiles')
      .select('full_name, email, status')
      .eq('id', user.id)
      .maybeSingle(),
    supabase.from('user_roles').select('role_key').eq('user_id', user.id),
  ])

  if (!profile) redirect('/login?error=profile')

  if (profile.status === 'blocked') {
    await supabase.auth.signOut()
    redirect('/login?error=blocked')
  }

  const roles: RoleKey[] = (roleRows ?? [])
    .map((row) => row.role_key)
    .filter(isRoleKey)
    .sort((a, b) => ROLES[b].rank - ROLES[a].rank)

  const primary: RoleKey = roles[0] ?? 'phd'

  const session: AppShellUser = {
    fullName: profile.full_name,
    email: profile.email,
    role: primary,
    roleLabel:
      roles.length > 0 ? ROLES[primary].label : 'Awaiting role assignment',
  }

  return <AppShell user={session}>{children}</AppShell>
}
