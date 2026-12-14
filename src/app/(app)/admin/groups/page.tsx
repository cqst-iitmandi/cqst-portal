import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, GraduationCap, Plus } from 'lucide-react'

import { GroupForm } from '@/components/admin/group-form'
import { EmptyState } from '@/components/ui/empty-state'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import { listAdvisors } from './_lib/people'

export const metadata: Metadata = { title: 'Research groups' }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const
const FACULTY_ROLES = ['prof', 'chair'] as const

/**
 * The group register.
 *
 * Guarded against `/projects`, not `/admin`: a group belongs to a professor, and
 * a professor cannot open the office console. `/projects` is the one route both
 * the office and faculty hold (PLAN §3.2), so it is the honest gate here.
 */
export default async function GroupsPage() {
  const session = await requirePageAccess('/projects')
  const supabase = await createClient()

  const isCentre = hasAnyRole(session.roles, CENTRE_ROLES)
  const selfIsFaculty = hasAnyRole(session.roles, FACULTY_ROLES)

  // A research group belongs to one org (0081); RLS already scopes the read and
  // the register is pinned to the org the person is looking at.
  const groupQuery = supabase
    .from('prof_groups')
    .select('id, name, advisor_id, description, created_at')
    .order('name', { ascending: true })
    .limit(200)

  const [{ data: groupRows }, advisors] = await Promise.all([
    session.orgId ? groupQuery.eq('org_id', session.orgId) : groupQuery,
    isCentre ? listAdvisors() : Promise.resolve([]),
  ])

  const groups = groupRows ?? []
  const groupIds = groups.map((group) => group.id)
  const advisorIds = [...new Set(groups.map((group) => group.advisor_id))]

  // `profiles.group_id` is not visible to a colleague under `profiles_select`,
  // so the membership read uses the service client: ids only, never a payload.
  const admin = createAdminClient()

  const [{ data: memberRows }, { data: advisorPeople }, { data: projectRows }] =
    await Promise.all([
      groupIds.length > 0
        ? admin.from('profiles').select('id, group_id').in('group_id', groupIds)
        : Promise.resolve({ data: [] as Array<{ id: string; group_id: string | null }> }),
      advisorIds.length > 0
        ? supabase.from('directory').select('id, full_name').in('id', advisorIds)
        : Promise.resolve({ data: [] as Array<{ id: string; full_name: string }> }),
      advisorIds.length > 0
        ? supabase.from('projects').select('id, pi_id').in('pi_id', advisorIds)
        : Promise.resolve({ data: [] as Array<{ id: string; pi_id: string | null }> }),
    ])

  const namesById = new Map(
    (advisorPeople ?? []).map((person) => [person.id, person.full_name] as const),
  )

  const memberCount = new Map<string, number>()
  for (const row of memberRows ?? []) {
    if (!row.group_id) continue
    memberCount.set(row.group_id, (memberCount.get(row.group_id) ?? 0) + 1)
  }

  const projectCount = new Map<string, number>()
  for (const row of projectRows ?? []) {
    if (!row.pi_id) continue
    projectCount.set(row.pi_id, (projectCount.get(row.pi_id) ?? 0) + 1)
  }

  const canCreate = session.status === 'active' && (isCentre || selfIsFaculty)

  return (
    <div className="space-y-7">
      <header className="border-b border-line pb-6">
        <Link
          href={isCentre ? '/admin/advisees' : '/projects'}
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {isCentre ? 'Advisors' : 'Projects'}
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">Research groups</h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          One group per professor. Scholars join a group directly; the guide assignment is
          filed separately and becomes active when the professor accepts it.
        </p>
      </header>

      {groups.length === 0 ? (
        <EmptyState
          icon={<GraduationCap aria-hidden="true" strokeWidth={1.5} className="size-4" />}
          title="No groups yet"
          description={
            canCreate
              ? 'Create the first group, then add the scholars it supervises.'
              : 'A professor creates the group, or the office does it on their behalf.'
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-sm border border-line bg-surface">
          <table className="w-full min-w-[46rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {['Group', 'Professor', 'Scholars', 'Projects', 'Description'].map(
                  (heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                    >
                      {heading}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => (
                <tr key={group.id} className="border-b border-line last:border-0 hover:bg-paper/70">
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/groups/${group.id}`}
                      className="rounded-xs text-[13px] font-medium text-ink hover:underline hover:underline-offset-4"
                    >
                      {group.name}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-[12px] text-ink-500">
                    {namesById.get(group.advisor_id) ?? 'Not visible'}
                  </td>
                  <td className="px-4 py-3">
                    <span className="tnum font-mono text-[12px] text-ink">
                      {memberCount.get(group.id) ?? 0}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="tnum font-mono text-[12px] text-ink">
                      {projectCount.get(group.advisor_id) ?? 0}
                    </span>
                  </td>
                  <td className="max-w-[24rem] px-4 py-3">
                    <span className="line-clamp-2 text-[12px] text-ink-500">
                      {group.description ?? '—'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-[11px] text-ink-400">
        {pluralise(groups.length, 'group')}
        {groups.length === 200 ? ' · first 200 shown' : null}
      </p>

      {canCreate ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Plus aria-hidden="true" strokeWidth={1.75} className="size-4 text-ink-300" />
              New group
            </CardTitle>
            <p className="text-[12px] text-ink-400">
              {isCentre
                ? 'Choose the professor whose group this is. Each professor may hold one group.'
                : 'Your group is created under your name.'}
            </p>
          </CardHeader>
          <CardContent>
            <GroupForm
              advisors={advisors}
              selfName={session.fullName}
              selfIsFaculty={selfIsFaculty}
              canChooseAdvisor={isCentre}
            />
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
