import 'server-only'

import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'
import { isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'
import type { ProfileStatus } from '@/types/database'

/**
 * The signed-in person, resolved once per request.
 *
 * `cache()` deduplicates the queries across the layout and the page that both
 * need them, so a route does not pay for the profile twice.
 */
export interface SessionUser {
  id: string
  email: string
  fullName: string
  status: ProfileStatus
  roles: RoleKey[]
  primaryRole: RoleKey
  roleLabel: string
}

export const getSession = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) return null

  const [{ data: profile }, { data: roleRows }] = await Promise.all([
    supabase
      .from('profiles')
      .select('full_name, email, status')
      .eq('id', user.id)
      .maybeSingle(),
    supabase.from('user_roles').select('role_key').eq('user_id', user.id),
  ])

  if (!profile) return null

  const roles: RoleKey[] = (roleRows ?? [])
    .map((row) => row.role_key)
    .filter(isRoleKey)
    .sort((a, b) => ROLES[b].rank - ROLES[a].rank)

  const primaryRole: RoleKey = roles[0] ?? 'phd'

  return {
    id: user.id,
    email: profile.email,
    fullName: profile.full_name,
    status: profile.status,
    roles,
    primaryRole,
    roleLabel: roles.length > 0 ? ROLES[primaryRole].label : 'Awaiting role assignment',
  }
})
