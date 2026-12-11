import 'server-only'

import { createAdminClient } from '@/lib/supabase/server'

/**
 * People who may be assigned a bug report.
 *
 * `user_roles` is not readable by the office role (the policy is self or
 * chair/super admin), so this has to use the service client. Only ids of live
 * role holders are returned; the profile read supplies the display name.
 *
 * A missing service key (an unconfigured clone) or a transient failure returns
 * an empty list: the queue still renders, it just has no assignment options.
 */
export interface BugStaffOption {
  id: string
  label: string
}

export async function listBugStaff(): Promise<BugStaffOption[]> {
  try {
    const admin = createAdminClient()
    const now = Date.now()

    const { data: roleRows } = await admin
      .from('user_roles')
      .select('user_id, expires_at')
      .in('role_key', ['office', 'chair', 'super_admin'])

    const ids = [
      ...new Set(
        (roleRows ?? [])
          .filter((row) => {
            if (row.expires_at === null) return true
            const expires = Date.parse(row.expires_at)
            return Number.isFinite(expires) && expires > now
          })
          .map((row) => row.user_id),
      ),
    ]

    if (ids.length === 0) return []

    const { data: profiles } = await admin
      .from('profiles')
      .select('id, full_name')
      .in('id', ids)
      .eq('status', 'active')
      .order('full_name')

    return (profiles ?? []).map((profile) => ({ id: profile.id, label: profile.full_name }))
  } catch (error) {
    console.error('bug report staff lookup failed:', error)
    return []
  }
}
