import 'server-only'

import {
  COMMITTEE_SCHOLAR_ROLES,
  kindForScholarRoles,
  scholarshipProgram,
  type CommitteeKind,
} from '@/components/committees/format'
import { isRoleKey, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'

/**
 * People and committee reads shared by the committee register and its detail
 * page.
 *
 * Role grants live in `user_roles`, which `user_roles_select` hides from the
 * office even though the office runs committee administration. They are read
 * with the service client for filtering only; nothing from `user_roles` is
 * rendered. Names and emails come from `profiles`, narrowed to directory-level
 * fields.
 */

export interface CommitteeScholar {
  id: string
  name: string
  email: string
  roles: RoleKey[]
  program: string
  defaultKind: CommitteeKind | null
}

export interface PersonOption {
  id: string
  name: string
}

function todayISO(): string {
  return new Date().toISOString().slice(0, 10)
}

function isLiveGrant(expiresAt: string | null): boolean {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

/** Live roles for a set of people, grouped by user id. */
export async function liveRolesByUserIds(
  userIds: readonly string[],
): Promise<Map<string, RoleKey[]>> {
  const map = new Map<string, RoleKey[]>()
  if (userIds.length === 0) return map

  const admin = createAdminClient()
  const { data } = await admin
    .from('user_roles')
    .select('user_id, role_key, expires_at')
    .in('user_id', [...userIds])

  for (const row of data ?? []) {
    if (!isLiveGrant(row.expires_at) || !isRoleKey(row.role_key)) continue
    const current = map.get(row.user_id) ?? []
    if (!current.includes(row.role_key)) current.push(row.role_key)
    map.set(row.user_id, current)
  }

  return map
}

async function peopleWithRoles(roleKeys: readonly RoleKey[]): Promise<PersonOption[]> {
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

  // Service-role read: a professor/guide may add a faculty member from another
  // department, whose profile is not visible through profiles_select.
  const { data: people } = await admin
    .from('profiles')
    .select('id, full_name, status')
    .in('id', ids)
    .eq('status', 'active')

  return (people ?? [])
    .map((person) => ({ id: person.id, name: person.full_name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Active professors and the chair, for committee seats and TA-guide duty. */
export function listFaculty(): Promise<PersonOption[]> {
  return peopleWithRoles(['prof', 'chair'])
}

/**
 * Scholars that carry a committee, newest first by name. Roles are resolved for
 * filter only; the page never shows a grant.
 */
export async function listCommitteeScholars(): Promise<CommitteeScholar[]> {
  const admin = createAdminClient()
  const { data: grants } = await admin
    .from('user_roles')
    .select('user_id, role_key, expires_at')
    .in('role_key', [...COMMITTEE_SCHOLAR_ROLES])

  const ids = [
    ...new Set(
      (grants ?? [])
        .filter((row) => isLiveGrant(row.expires_at) && isRoleKey(row.role_key))
        .map((row) => row.user_id),
    ),
  ]
  if (ids.length === 0) return []

  const { data: people } = await admin
    .from('profiles')
    .select('id, full_name, email, status')
    .in('id', ids)
    .eq('status', 'active')

  const rolesById = await liveRolesByUserIds(ids)

  return (people ?? [])
    .map((person) => {
      const roles = rolesById.get(person.id) ?? []
      return {
        id: person.id,
        name: person.full_name,
        email: person.email,
        roles,
        program: scholarshipProgram(roles),
        defaultKind: kindForScholarRoles(roles),
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Mirror of `app.is_advisor_of()` using the same effective-date rule. */
export async function isAdvisorOf(actorId: string, scholarId: string): Promise<boolean> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data } = await admin
    .from('advisor_assignments')
    .select('effective_from, effective_to')
    .eq('student_id', scholarId)
    .eq('advisor_id', actorId)
    .lte('effective_from', today)

  return (data ?? []).some(
    (row) => row.effective_to === null || row.effective_to >= today,
  )
}

/** Scholar ids this professor guides today. */
export async function adviseeIds(advisorId: string): Promise<Set<string>> {
  const admin = createAdminClient()
  const today = todayISO()
  const { data } = await admin
    .from('advisor_assignments')
    .select('student_id, is_primary, status, effective_from, effective_to')
    .eq('advisor_id', advisorId)
    .lte('effective_from', today)

  const ids = new Set<string>()
  for (const row of data ?? []) {
    if (!row.is_primary || row.status !== 'accepted') continue
    if (row.effective_to !== null && row.effective_to < today) continue
    ids.add(row.student_id)
  }
  return ids
}

/** The academic guide in force today for each scholar. */
export async function guidesFor(
  scholarIds: readonly string[],
): Promise<Map<string, { id: string; name: string }>> {
  const map = new Map<string, { id: string; name: string }>()
  if (scholarIds.length === 0) return map

  const admin = createAdminClient()
  const today = todayISO()
  const { data } = await admin
    .from('advisor_assignments')
    .select('student_id, advisor_id, effective_from, effective_to, is_primary, status')
    .in('student_id', [...scholarIds])
    .eq('is_primary', true)
    .eq('status', 'accepted')
    .lte('effective_from', today)
    .order('effective_from', { ascending: false })

  const advisorIdByScholar = new Map<string, string>()
  for (const row of data ?? []) {
    if (advisorIdByScholar.has(row.student_id)) continue
    if (row.effective_to !== null && row.effective_to < today) continue
    advisorIdByScholar.set(row.student_id, row.advisor_id)
  }

  const advisorIds = [...new Set(advisorIdByScholar.values())]
  const names = await directoryNames(advisorIds)

  for (const [scholarId, advisorId] of advisorIdByScholar) {
    const name = names.get(advisorId)
    if (name) map.set(scholarId, { id: advisorId, name })
  }
  return map
}

/** Directory names for internal accounts (visible to every signed-in member). */
export async function directoryNames(
  ids: readonly string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  if (ids.length === 0) return map

  const supabase = await createClient()
  const { data } = await supabase
    .from('directory')
    .select('id, full_name')
    .in('id', [...ids])

  for (const person of data ?? []) map.set(person.id, person.full_name)
  return map
}
