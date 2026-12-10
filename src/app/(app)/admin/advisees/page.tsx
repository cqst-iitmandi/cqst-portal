import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { AdvisorForm } from '@/components/admin/advisor-form'
import { EmptyState } from '@/components/ui/empty-state'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Advisors' }

function isLiveGrant(expiresAt: string | null): boolean {
  if (!expiresAt) return true
  const ms = Date.parse(expiresAt)
  return Number.isNaN(ms) || ms > Date.now()
}

export default async function AdvisorsPage() {
  const session = await requirePageAccess('/admin/advisees')
  const supabase = await createClient()

  // `user_roles_select` excludes office; use admin client only for role list read when office.
  const canReadRoles =
    session.roles.includes('super_admin') || session.roles.includes('chair')
  const roleClient = canReadRoles ? supabase : createAdminClient()

  const [{ data: roles }, { data: assignments }] = await Promise.all([
    roleClient.from('user_roles').select('user_id, role_key, expires_at'),
    supabase
      .from('advisor_assignments')
      .select('student_id, advisor_id')
      .eq('is_primary', true)
      .is('effective_to', null),
  ])

  const liveRoles = (roles ?? []).filter((row) => isLiveGrant(row.expires_at))

  const scholarIds = [
    ...new Set(
      liveRoles
        .filter(
          (row) =>
            row.role_key === 'phd' ||
            row.role_key === 'mtech' ||
            row.role_key === 'project_staff',
        )
        .map((row) => row.user_id),
    ),
  ]
  const advisorIds = [
    ...new Set(
      liveRoles
        .filter((row) => row.role_key === 'prof' || row.role_key === 'chair')
        .map((row) => row.user_id),
    ),
  ]

  const ids = [...new Set([...scholarIds, ...advisorIds])]
  const { data: people } = ids.length
    ? await supabase.from('profiles').select('id, full_name, status').in('id', ids)
    : { data: [] }

  const activePeople = (people ?? []).filter((person) => person.status === 'active')
  const nameOf = new Map(activePeople.map((person) => [person.id, person.full_name]))

  const scholars = scholarIds
    .filter((id) => nameOf.has(id))
    .map((id) => ({ id, name: nameOf.get(id) ?? id.slice(0, 8) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const advisors = advisorIds
    .filter((id) => nameOf.has(id))
    .map((id) => ({ id, name: nameOf.get(id) ?? id.slice(0, 8) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const current = (assignments ?? []).map((row) => ({
    studentId: row.student_id,
    advisorName: nameOf.get(row.advisor_id) ?? 'Unknown',
  }))

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/admin/users"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          All accounts
        </Link>
        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">Advisors</h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Assign the faculty advisor (guide) for a scholar. The previous assignment is closed,
          not deleted, so history is preserved.
        </p>
      </div>

      {scholars.length === 0 || advisors.length === 0 ? (
        <EmptyState
          title="Not enough accounts yet"
          description="You need at least one scholar and one professor before an advisor can be assigned."
        />
      ) : (
        <AdvisorForm scholars={scholars} advisors={advisors} current={current} />
      )}
    </div>
  )
}
