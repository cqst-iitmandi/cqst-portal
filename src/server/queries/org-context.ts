import 'server-only'

import { createAdminClient } from '@/lib/supabase/server'

/**
 * Org membership reads for the administration console.
 *
 * `org_memberships` is the authority for org scoping (`0045_multi_org.sql`);
 * `profiles.org_id` is only a display/home default. These reads use the service
 * role because the caller has already been authorised as office/chair, and the
 * office cannot read another person's membership rows through RLS.
 *
 * `null` means the org layer is unreachable (a database that has not applied
 * 0045). Callers then fall back to the single-org rules instead of locking the
 * console for everyone.
 */

export interface UserOrgs {
  orgIds: string[]
  primaryOrgId: string | null
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function coversToday(
  row: { effective_from: string; effective_to: string | null },
  today: string,
): boolean {
  return (
    row.effective_from <= today &&
    (row.effective_to === null || row.effective_to >= today)
  )
}

export async function loadOrgsForUsers(
  userIds: readonly string[],
): Promise<Map<string, UserOrgs> | null> {
  const ids = [...new Set(userIds.filter((id) => id.length > 0))]
  if (ids.length === 0) return new Map()

  try {
    const admin = createAdminClient()
    const { data, error } = await admin
      .from('org_memberships')
      .select('user_id, org_id, is_primary, effective_from, effective_to')
      .in('user_id', ids)
      .eq('status', 'active')

    if (error) return null

    const today = todayIso()
    const byUser = new Map<string, UserOrgs>()

    for (const row of data ?? []) {
      if (!coversToday(row, today)) continue

      const current = byUser.get(row.user_id) ?? {
        orgIds: [],
        primaryOrgId: null,
      }
      if (!current.orgIds.includes(row.org_id)) current.orgIds.push(row.org_id)
      if (row.is_primary) current.primaryOrgId = row.org_id
      byUser.set(row.user_id, current)
    }

    return byUser
  } catch {
    return null
  }
}
