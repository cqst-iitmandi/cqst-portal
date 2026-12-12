import 'server-only'

import { isRoleKey, ROLES, type RoleKey } from '@/lib/rbac'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { loadOrgsForUsers } from '@/server/queries/org-context'
import type { Json, ProfileStatus } from '@/types/database'

/**
 * Reads for the administration console.
 *
 * Profiles are read through the caller's RLS client (office, chair and super
 * admin may all list them). Role grants are the exception: `user_roles_select`
 * deliberately excludes the office, but the office must see role stamps to
 * manage accounts. Only that read falls back to the service-role client.
 */

export interface AdminAccount {
  id: string
  email: string
  fullName: string
  displayName: string | null
  roleTitle: string | null
  department: string | null
  status: ProfileStatus
  lastSeenAt: string | null
  createdAt: string
  roles: RoleKey[]
  /** Active org memberships; `null` when the org layer is unavailable. */
  orgIds: readonly string[] | null
}

export interface AdminRoleGrant {
  id: string
  roleKey: RoleKey
  scope: Json
  grantedAt: string
  expiresAt: string | null
  grantedByName: string | null
}

export interface AdminAuditEntry {
  id: number
  action: string
  actorName: string | null
  actorRole: string | null
  before: Json | null
  after: Json | null
  createdAt: string
}

export interface AdminAccountDetail extends AdminAccount {
  consentAt: string | null
  updatedAt: string
  roleGrants: AdminRoleGrant[]
  audit: AdminAuditEntry[]
}

export interface AdminSetting {
  key: string
  value: Json
  description: string | null
  updatedAt: string
}

function isLive(expiresAt: string | null): boolean {
  if (!expiresAt) return true
  const time = Date.parse(expiresAt)
  return Number.isNaN(time) || time > Date.now()
}

function sortRoles(roles: RoleKey[]): RoleKey[] {
  return roles.sort((a, b) => ROLES[b].rank - ROLES[a].rank)
}

function normaliseSearch(value: string | undefined): string | null {
  if (!value) return null
  // PostgREST `or()` treats commas and parentheses as syntax. Keep the search
  // to characters a name or email actually contains.
  const cleaned = value
    .trim()
    .replace(/[^a-zA-Z0-9@._\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim()

  return cleaned.length > 0 ? cleaned : null
}

function groupRoleRows(
  rows: ReadonlyArray<{ user_id: string; role_key: string; expires_at: string | null }>,
): Map<string, RoleKey[]> {
  const grouped = new Map<string, RoleKey[]>()

  for (const row of rows) {
    if (!isLive(row.expires_at) || !isRoleKey(row.role_key)) continue

    const current = grouped.get(row.user_id) ?? []
    if (!current.includes(row.role_key)) current.push(row.role_key)
    grouped.set(row.user_id, current)
  }

  for (const roles of grouped.values()) sortRoles(roles)
  return grouped
}

async function rolesByUser(
  userIds: readonly string[],
  canReadRoles: boolean,
): Promise<Map<string, RoleKey[]>> {
  if (userIds.length === 0) return new Map()

  const supabase = canReadRoles ? await createClient() : createAdminClient()
  const { data, error } = await supabase
    .from('user_roles')
    .select('user_id, role_key, expires_at')
    .in('user_id', [...userIds])

  if (error || !data) return new Map()
  return groupRoleRows(data)
}

export interface ListAccountsOptions {
  query?: string
  status?: ProfileStatus
  /** True for chair/super_admin, whose RLS policy already exposes every grant. */
  canReadRoles: boolean
}

export async function listAccounts(
  options: ListAccountsOptions,
): Promise<AdminAccount[]> {
  const supabase = await createClient()

  let query = supabase
    .from('profiles')
    .select(
      'id, email, full_name, display_name, role_title, department, status, last_seen_at, created_at',
    )

  const search = normaliseSearch(options.query)
  if (search) {
    query = query.or(`full_name.ilike.%${search}%,email.ilike.%${search}%`)
  }
  if (options.status) {
    query = query.eq('status', options.status)
  }

  const { data, error } = await query
    .order('full_name', { ascending: true })
    .order('email', { ascending: true })
    .limit(200)

  if (error || !data) return []

  const roles = await rolesByUser(
    data.map((profile) => profile.id),
    options.canReadRoles,
  )
  const orgs = await loadOrgsForUsers(data.map((profile) => profile.id))

  return data.map((profile) => ({
    id: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    displayName: profile.display_name,
    roleTitle: profile.role_title,
    department: profile.department,
    status: profile.status,
    lastSeenAt: profile.last_seen_at,
    createdAt: profile.created_at,
    roles: roles.get(profile.id) ?? [],
    orgIds: orgs ? (orgs.get(profile.id)?.orgIds ?? []) : null,
  }))
}

export async function getAccountDetail(
  userId: string,
  canReadRoles: boolean,
): Promise<AdminAccountDetail | null> {
  const supabase = await createClient()

  const { data: profile, error } = await supabase
    .from('profiles')
    .select(
      'id, email, full_name, display_name, role_title, department, status, consent_at, last_seen_at, created_at, updated_at',
    )
    .eq('id', userId)
    .maybeSingle()

  if (error || !profile) return null

  const roleClient = canReadRoles ? supabase : createAdminClient()

  const [{ data: grantRows }, { data: auditRows }] = await Promise.all([
    roleClient
      .from('user_roles')
      .select('id, role_key, scope, granted_by, granted_at, expires_at')
      .eq('user_id', userId)
      .order('granted_at', { ascending: false }),
    supabase
      .from('audit_log')
      .select(
        'id, actor_id, actor_role, action, entity_type, entity_id, before, after, created_at',
      )
      .eq('entity_type', 'profile')
      .eq('entity_id', userId)
      .order('created_at', { ascending: false })
      .limit(40),
  ])

  const grants = grantRows ?? []
  const audit = auditRows ?? []

  const grantorIds = [
    ...new Set(
      grants
        .map((grant) => grant.granted_by)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]
  const actorIds = [
    ...new Set(
      audit
        .map((row) => row.actor_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  const namesById = new Map<string, string>()
  const nameIds = [...new Set([...grantorIds, ...actorIds])]

  if (nameIds.length > 0) {
    const { data: people } = await supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', nameIds)

    for (const person of people ?? []) namesById.set(person.id, person.full_name)
  }

  const liveRoles: RoleKey[] = []
  const roleGrants: AdminRoleGrant[] = []

  for (const grant of grants) {
    if (!isRoleKey(grant.role_key)) continue

    if (isLive(grant.expires_at) && !liveRoles.includes(grant.role_key)) {
      liveRoles.push(grant.role_key)
    }

    roleGrants.push({
      id: grant.id,
      roleKey: grant.role_key,
      scope: grant.scope,
      grantedAt: grant.granted_at,
      expiresAt: grant.expires_at,
      grantedByName: grant.granted_by ? (namesById.get(grant.granted_by) ?? null) : null,
    })
  }

  sortRoles(liveRoles)

  const orgs = await loadOrgsForUsers([userId])

  return {
    id: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    displayName: profile.display_name,
    roleTitle: profile.role_title,
    department: profile.department,
    status: profile.status,
    consentAt: profile.consent_at,
    lastSeenAt: profile.last_seen_at,
    createdAt: profile.created_at,
    updatedAt: profile.updated_at,
    roles: liveRoles,
    orgIds: orgs ? (orgs.get(userId)?.orgIds ?? []) : null,
    roleGrants,
    audit: audit.map((row) => ({
      id: row.id,
      action: row.action,
      actorName: row.actor_id ? (namesById.get(row.actor_id) ?? null) : null,
      actorRole: row.actor_role,
      before: row.before,
      after: row.after,
      createdAt: row.created_at,
    })),
  }
}

export async function listSettings(): Promise<AdminSetting[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('app_settings')
    .select('key, value, description, updated_at')
    .order('key', { ascending: true })

  if (error || !data) return []

  return data.map((row) => ({
    key: row.key,
    value: row.value,
    description: row.description,
    updatedAt: row.updated_at,
  }))
}
