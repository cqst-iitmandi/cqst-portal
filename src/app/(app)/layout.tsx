import type { ReactNode } from 'react'
import { AppShell, type AppShellUser } from '@/components/layout/app-shell'

/**
 * Temporary session while authentication lands. Replace with the Supabase
 * session + profile lookup; the shell only needs these four strings.
 */
function getMockSession(): AppShellUser {
  return {
    fullName: 'Meera Krishnan',
    email: 'meera.krishnan@iitmandi.ac.in',
    role: 'prof',
    roleLabel: 'Professor & Faculty Advisor',
  }
}

export default function AppLayout({ children }: { children: ReactNode }) {
  const session = getMockSession()

  return <AppShell user={session}>{children}</AppShell>
}
