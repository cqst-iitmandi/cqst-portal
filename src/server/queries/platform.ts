import 'server-only'

import { createClient } from '@/lib/supabase/server'
import type { OrgKind } from '@/types/database'

/**
 * Reads for the platform console.
 *
 * Every query runs through the caller's RLS client. The console is restricted
 * to a super_admin, whose policies already expose every org, profile and role
 * grant; there is no service-role fallback here.
 */

export interface PlatformOrg {
  id: string
  code: string
  name: string
  kind: OrgKind
  active: boolean
  parentId: string | null
  logoPath: string | null
  setupCompletedAt: string | null
  setupByName: string | null
  createdAt: string
}

export interface PlatformOrgChoice {
  id: string
  code: string
  name: string
}

export interface PlatformFlag {
  key: string
  enabled: boolean
  description: string | null
  updatedAt: string
  updatedByName: string | null
}

export interface PlatformChangelog {
  id: string
  slug: string | null
  title: string
  bodyMd: string
  status: string
  publishedAt: string | null
  createdAt: string
  authorName: string | null
}

export interface HolderOption {
  id: string
  label: string
}

export interface SetupHolders {
  office: HolderOption[]
  chair: HolderOption[]
}

function namesById(rows: ReadonlyArray<{ id: string; full_name: string }>): Map<string, string> {
  return new Map(rows.map((row) => [row.id, row.full_name]))
}

/** Every org, with the setup bookkeeping the console shows. */
export async function listPlatformOrgs(): Promise<PlatformOrg[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('org_units')
    .select(
      'id, code, name, kind, active, parent_id, logo_path, setup_completed_at, setup_by, created_at',
    )
    .order('created_at', { ascending: true })

  if (error || !data) return []

  const setupByIds = [
    ...new Set(
      data
        .map((row) => row.setup_by)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  let names = new Map<string, string>()
  if (setupByIds.length > 0) {
    const { data: people } = await supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', setupByIds)
    names = namesById(people ?? [])
  }

  return data.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    active: row.active,
    parentId: row.parent_id,
    logoPath: row.logo_path,
    setupCompletedAt: row.setup_completed_at,
    setupByName: row.setup_by ? (names.get(row.setup_by) ?? null) : null,
    createdAt: row.created_at,
  }))
}

/** Active orgs, shaped for the parent selector. */
export async function listPlatformOrgChoices(): Promise<PlatformOrgChoice[]> {
  const orgs = await listPlatformOrgs()
  return orgs
    .filter((org) => org.active)
    .map((org) => ({ id: org.id, code: org.code, name: org.name }))
}

/** Feature flags with the name of whoever last wrote each one. */
export async function readPlatformFlags(): Promise<PlatformFlag[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('feature_flags')
    .select('key, enabled, description, updated_at, updated_by')
    .order('key', { ascending: true })

  if (error || !data) return []

  const updaterIds = [
    ...new Set(
      data
        .map((row) => row.updated_by)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  let names = new Map<string, string>()
  if (updaterIds.length > 0) {
    const { data: people } = await supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', updaterIds)
    names = namesById(people ?? [])
  }

  return data.map((row) => ({
    key: row.key,
    enabled: row.enabled,
    description: row.description,
    updatedAt: row.updated_at,
    updatedByName: row.updated_by ? (names.get(row.updated_by) ?? null) : null,
  }))
}

/** The most recent published platform changelogs. */
export async function listRecentChangelogs(limit = 12): Promise<PlatformChangelog[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('announcements')
    .select('id, slug, title, body_md, status, published_at, created_at, created_by')
    .eq('kind', 'changelog')
    .order('published_at', { ascending: false })
    .limit(limit)

  if (error || !data) return []

  const authorIds = [
    ...new Set(
      data
        .map((row) => row.created_by)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  let names = new Map<string, string>()
  if (authorIds.length > 0) {
    const { data: people } = await supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', authorIds)
    names = namesById(people ?? [])
  }

  return data.map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    bodyMd: row.body_md,
    status: row.status,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    authorName: names.get(row.created_by) ?? null,
  }))
}

/**
 * People who can hold a seat in a new org. Every active profile may hold the
 * office seat; only a live `prof` holder may chair (0053 enforces the same
 * rule in `setup_org`).
 */
export async function listSetupHolders(): Promise<SetupHolders> {
  const supabase = await createClient()

  const [{ data: profiles }, { data: roleRows }] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, full_name, email')
      .eq('status', 'active')
      .order('full_name', { ascending: true })
      .limit(500),
    supabase
      .from('user_roles')
      .select('user_id, role_key, expires_at')
      .eq('role_key', 'prof'),
  ])

  const people = profiles ?? []
  const now = Date.now()
  const chairIds = new Set(
    (roleRows ?? [])
      .filter(
        (row) => row.expires_at === null || Date.parse(row.expires_at) > now,
      )
      .map((row) => row.user_id),
  )

  const office: HolderOption[] = people.map((person) => ({
    id: person.id,
    label: `${person.full_name} · ${person.email}`,
  }))

  const chair: HolderOption[] = people
    .filter((person) => chairIds.has(person.id))
    .map((person) => ({ id: person.id, label: `${person.full_name} · ${person.email}` }))

  return { office, chair }
}
