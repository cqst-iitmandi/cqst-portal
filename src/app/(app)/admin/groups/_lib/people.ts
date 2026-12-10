import 'server-only'

import { isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'

/**
 * People reads shared by the group and guide screens.
 *
 * Role grants are read with the service-role client because `user_roles_select`
 * deliberately hides them from the office, which runs guide allocation. Only
 * live grants of a fixed role set are used, and nothing from `user_roles`
 * reaches the browser.
 */

export interface PersonOption {
  id: string
  name: string
}

function isLiveGrant(expiresAt: string | null) {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

export async function peopleWithRoles(
  roleKeys: readonly RoleKey[],
): Promise<PersonOption[]> {
  if (roleKeys.length === 0) return []

  const admin = createAdminClient()
  const { data: grants } = await admin
    .from('user_roles')
    .select('user_id, role_key, expires_at')
    .in('role_key', [...roleKeys])

  const ids = [
    ...new Set(
      (grants ?? [])
        .filter((row) => isLiveGrant(row.expires_at) && isRoleKey(row.role_key))
        .map((row) => row.user_id),
    ),
  ]

  if (ids.length === 0) return []

  const supabase = await createClient()
  const { data: people } = await supabase
    .from('profiles')
    .select('id, full_name, status')
    .in('id', ids)
    .eq('status', 'active')

  return (people ?? [])
    .map((person) => ({ id: person.id, name: person.full_name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function listAdvisors(): Promise<PersonOption[]> {
  return peopleWithRoles(['prof', 'chair'])
}

export function listScholars(): Promise<PersonOption[]> {
  return peopleWithRoles(['phd', 'mtech', 'postdoc', 'project_staff'])
}
