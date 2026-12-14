import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { Avatar } from '@/components/ui/avatar'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { MemberActions } from '@/components/projects/member-actions'
import { MemberForm, type MemberCandidate } from '@/components/projects/member-form'
import {
  day,
  inr,
  memberRoleLabel,
  memberStatusLabel,
  memberStatusStamp,
  period,
  projectStatusLabel,
  projectStatusStamp,
} from '@/components/projects/labels'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Project' }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ code: string }>
}) {
  const session = await requirePageAccess('/projects')
  const { code } = await params
  const supabase = await createClient()

  // Codes are unique per org (0069). Resolve the code inside the active org so
  // two orgs may both run a project called the same thing without one URL
  // opening the other org's project. A platform super admin has no active org
  // and only an unambiguous code resolves.
  const baseQuery = supabase
    .from('projects')
    .select(
      'id, code, title, agency, sanctioned_amount, starts_on, ends_on, status, pi_id, description',
    )
    .eq('code', code.toUpperCase())

  const { data: project } = await (session.orgId
    ? baseQuery.eq('org_id', session.orgId)
    : baseQuery
  ).maybeSingle()

  if (!project) notFound()

  const { data: members } = await supabase
    .from('project_members')
    .select('id, user_id, member_role, status, joined_on, left_on, stipend')
    .eq('project_id', project.id)
    .order('created_at', { ascending: true })

  const memberRows = members ?? []

  // The PI's group, when they lead one. `prof_groups_read` is scoped to the
  // group's org (0081), so no service read is needed.
  let piGroup: { id: string; name: string } | null = null
  if (project.pi_id) {
    const { data: group } = await supabase
      .from('prof_groups')
      .select('id, name')
      .eq('advisor_id', project.pi_id)
      .maybeSingle()

    piGroup = group
  }

  const personIds = [
    ...new Set([
      ...(project.pi_id ? [project.pi_id] : []),
      ...memberRows.map((member) => member.user_id),
    ]),
  ]

  let people: Array<{ id: string; full_name: string; email: string }> = []
  if (personIds.length > 0) {
    const { data } = await supabase
      .from('directory')
      .select('id, full_name, email')
      .in('id', personIds)

    people = data ?? []
  }

  const peopleById = new Map(people.map((person) => [person.id, person] as const))

  const isCentre = hasAnyRole(session.roles, CENTRE_ROLES)
  const isPi = project.pi_id === session.id
  const isCoPi = memberRows.some(
    (member) =>
      member.user_id === session.id &&
      member.status === 'active' &&
      (member.member_role === 'pi' || member.member_role === 'co_pi'),
  )
  const isActive = session.status === 'active'
  const canManage = isActive && (isCentre || isPi || isCoPi)
  const canApproveMembers =
    isActive && (hasAnyRole(session.roles, ['super_admin', 'chair']) || isPi || isCoPi)

  const activeCount = memberRows.filter((member) => member.status === 'active').length
  const pendingCount = memberRows.filter((member) => member.status === 'pending').length

  const staffRoles = ['jrf', 'srf', 'ra', 'staff']
  const staffRows = memberRows.filter(
    (member) => member.status === 'active' && staffRoles.includes(member.member_role),
  )

  // The office nominates and the lead approves; a lead's appointment is final.
  const finalApproval = !isCentre || hasAnyRole(session.roles, ['super_admin', 'chair'])

  let candidates: MemberCandidate[] = []
  if (canManage) {
    const existing = new Set(memberRows.map((member) => member.user_id))
    const { data } = await supabase
      .from('directory')
      .select('id, full_name, role_title')
      .order('full_name', { ascending: true })
      .limit(200)

    candidates = (data ?? []).filter((person) => !existing.has(person.id))
  }

  const pi = project.pi_id ? peopleById.get(project.pi_id) : undefined

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/projects"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All projects
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] text-ink-400">{project.code}</p>
            <h1 className="mt-1.5 font-display text-3xl leading-tight text-ink">
              {project.title}
            </h1>
            <p className="mt-1 text-[13px] text-ink-500">
              {project.agency ?? 'No funding agency recorded'}
            </p>
          </div>
          <StatusStamp variant={projectStatusStamp(project.status)}>
            {projectStatusLabel(project.status)}
          </StatusStamp>
        </div>
      </div>

      <Card>
        <CardContent>
          <dl className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-5">
            <div>
              <dt className="text-stamp text-ink-400">Principal investigator</dt>
              <dd className="mt-1 text-[13px] leading-snug text-ink">
                {pi?.full_name ?? 'Not visible'}
              </dd>
            </div>
            <div>
              <dt className="text-stamp text-ink-400">Group</dt>
              <dd className="mt-1 text-[13px] leading-snug text-ink">
                {piGroup ? (
                  <Link
                    href={`/admin/groups/${piGroup.id}`}
                    className="rounded-xs hover:underline hover:underline-offset-4"
                  >
                    {piGroup.name}
                  </Link>
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div>
              <dt className="text-stamp text-ink-400">Period</dt>
              <dd className="mt-1 text-[13px] leading-snug text-ink">
                {period(project.starts_on, project.ends_on)}
              </dd>
            </div>
            <div>
              <dt className="text-stamp text-ink-400">Sanctioned</dt>
              <dd className="tnum mt-1 font-mono text-[13px] leading-snug text-ink">
                {inr(project.sanctioned_amount)}
              </dd>
            </div>
            <div>
              <dt className="text-stamp text-ink-400">Members</dt>
              <dd className="tnum mt-1 font-mono text-[13px] leading-snug text-ink">
                {activeCount}
                {pendingCount > 0 ? (
                  <span className="ml-1.5 font-sans text-[11px] text-gold-700">
                    +{pendingCount} pending
                  </span>
                ) : null}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      {project.description ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">About</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-[13px] leading-relaxed whitespace-pre-line text-ink-600">
              {project.description}
            </p>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="flex-row items-start justify-between gap-4">
          <div>
            <CardTitle className="text-base">Members</CardTitle>
            <p className="mt-1 text-[12px] text-ink-400">
              {pluralise(activeCount, 'active member')}
              {pendingCount > 0 ? ` · ${pendingCount} awaiting approval` : null}
            </p>
          </div>
          {pendingCount > 0 ? (
            <StatusStamp variant="pending">{pendingCount} pending</StatusStamp>
          ) : null}
        </CardHeader>

        {memberRows.length === 0 ? (
          <CardContent>
            <p className="text-[13px] leading-relaxed text-ink-500">
              No members appointed yet.
              {canManage
                ? ' Use the form below to add the first one.'
                : ' The project lead appoints members.'}
            </p>
          </CardContent>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  {['Member', 'Role', 'Status', 'Joined', 'Actions'].map((heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                    >
                      {heading === 'Actions' ? (
                        <span className="sr-only">{heading}</span>
                      ) : (
                        heading
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {memberRows.map((member) => {
                  const person = peopleById.get(member.user_id)

                  return (
                    <tr key={member.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={person?.full_name ?? 'Member'} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate text-[13px] text-ink">
                              {person?.full_name ?? 'Member not visible'}
                            </p>
                            {person?.email ? (
                              <p className="truncate font-mono text-[10px] text-ink-400">
                                {person.email}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[12px] text-ink-500">
                        {memberRoleLabel(member.member_role)}
                      </td>
                      <td className="px-4 py-3">
                        <StatusStamp variant={memberStatusStamp(member.status)}>
                          {memberStatusLabel(member.status)}
                        </StatusStamp>
                      </td>
                      <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                        {day(member.joined_on)}
                        {member.left_on ? (
                          <span className="mt-0.5 block text-[10px] text-ink-400">
                            Left {day(member.left_on)}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <MemberActions
                          memberId={member.id}
                          memberName={person?.full_name ?? 'this person'}
                          status={member.status}
                          canManage={canApproveMembers}
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Project staff</CardTitle>
          <p className="mt-1 text-[12px] text-ink-400">
            Fellows and staff appointed to this project, separate from the investigators.
          </p>
        </CardHeader>

        {staffRows.length === 0 ? (
          <CardContent>
            <p className="text-[13px] leading-relaxed text-ink-500">
              No project staff appointed yet.
            </p>
          </CardContent>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  {['Member', 'Role', 'Stipend', 'Joined'].map((heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {staffRows.map((member) => {
                  const person = peopleById.get(member.user_id)

                  return (
                    <tr key={member.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={person?.full_name ?? 'Member'} size="sm" />
                          <p className="truncate text-[13px] text-ink">
                            {person?.full_name ?? 'Member not visible'}
                          </p>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[12px] text-ink-500">
                        {memberRoleLabel(member.member_role)}
                      </td>
                      <td className="tnum px-4 py-3 font-mono text-[12px] whitespace-nowrap text-ink-500">
                        {inr(member.stipend)}
                      </td>
                      <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                        {day(member.joined_on)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Add a member</CardTitle>
            <p className="mt-1 text-[12px] text-ink-400">
              {isCentre
                ? 'The office files a nomination. The project lead approves it.'
                : 'As project lead you appoint members directly.'}
            </p>
          </CardHeader>
          <CardContent>
            <MemberForm
              projectId={project.id}
              people={candidates}
              finalApproval={finalApproval}
            />
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
