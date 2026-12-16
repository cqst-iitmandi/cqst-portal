import type { Metadata } from 'next'
import Link from 'next/link'
import { CalendarPlus, FolderKanban, GraduationCap, Users } from 'lucide-react'

import { GroupForm } from '@/components/admin/group-form'
import { GroupMemberActions } from '@/components/admin/group-member-actions'
import { GroupMemberForm } from '@/components/admin/group-member-form'
import {
  profileStatusLabel,
  profileStatusStampVariant,
} from '@/components/admin/status'
import { MemberActions } from '@/components/projects/member-actions'
import { MemberForm } from '@/components/projects/member-form'
import { ProjectForm } from '@/components/projects/project-form'
import {
  day,
  memberRoleLabel,
  memberStatusLabel,
  memberStatusStamp,
  period,
  projectStatusLabel,
  projectStatusStamp,
} from '@/components/projects/labels'
import { Avatar } from '@/components/ui/avatar'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import { listScholars } from '../admin/groups/_lib/people'

export const metadata: Metadata = { title: 'My group' }

const REJECTED = 'rejected'

interface ProjectRow {
  id: string
  code: string
  title: string
  agency: string | null
  status: string
  starts_on: string | null
  ends_on: string | null
  pi_id: string | null
}

interface ProjectMemberRow {
  id: string
  project_id: string
  user_id: string
  member_role: string
  status: string
  joined_on: string | null
  left_on: string | null
}

/**
 * A professor's own group and project roster.
 *
 * `/admin/groups` and `/projects` were closed to members in December 2026, so
 * this is the faculty-facing read: the research group they advise (members are
 * `profiles.group_id = group.id`) and the sanctioned projects they lead or
 * belong to, with every project member. Each section links straight to a
 * meeting call with those people pre-selected.
 */
export default async function MyGroupPage() {
  const session = await requirePageAccess('/group')
  const supabase = await createClient()

  const { data: group } = await supabase
    .from('prof_groups')
    .select('id, name, code, description')
    .eq('advisor_id', session.id)
    .maybeSingle()

  let groupMembers: Array<{
    id: string
    full_name: string
    email: string
    status: string
  }> = []

  if (group) {
    // `profiles.group_id` is hidden from a colleague by `profiles_select`; this
    // service read is scoped to the group the signed-in professor advises and
    // returns only the fields the admin group page already shows.
    const admin = createAdminClient()
    const { data } = await admin
      .from('profiles')
      .select('id, full_name, email, status')
      .eq('group_id', group.id)
      .order('full_name', { ascending: true })
    groupMembers = data ?? []
  }

  const { data: memberships } = await supabase
    .from('project_members')
    .select('project_id')
    .eq('user_id', session.id)
    .neq('status', REJECTED)
    .limit(200)

  const memberProjectIds = [...new Set((memberships ?? []).map((row) => row.project_id))]

  let projectQuery = supabase
    .from('projects')
    .select('id, code, title, agency, status, starts_on, ends_on, pi_id')
    .order('code', { ascending: true })
    .limit(50)

  projectQuery =
    memberProjectIds.length > 0
      ? projectQuery.or(
          `pi_id.eq.${session.id},id.in.(${memberProjectIds.join(',')})`,
        )
      : projectQuery.eq('pi_id', session.id)

  const { data: projectData } = await projectQuery
  const projects: ProjectRow[] = projectData ?? []

  const projectIds = projects.map((project) => project.id)
  const { data: memberData } =
    projectIds.length > 0
      ? await supabase
          .from('project_members')
          .select(
            'id, project_id, user_id, member_role, status, joined_on, left_on',
          )
          .in('project_id', projectIds)
          .neq('status', REJECTED)
          .order('created_at', { ascending: true })
      : { data: [] as ProjectMemberRow[] }

  const projectMembers: ProjectMemberRow[] = memberData ?? []

  const personIds = [
    ...new Set([
      ...(projectData ?? [])
        .map((project) => project.pi_id)
        .filter((id): id is string => Boolean(id)),
      ...projectMembers.map((member) => member.user_id),
    ]),
  ]

  const [{ data: people }, { data: directoryRows }, scholars] = await Promise.all([
    personIds.length > 0
      ? supabase
          .from('directory')
          .select('id, full_name, email')
          .in('id', personIds)
      : Promise.resolve({ data: [] as Array<{ id: string; full_name: string; email: string }> }),
    supabase
      .from('directory')
      .select('id, full_name, role_title')
      .order('full_name', { ascending: true })
      .limit(200),
    group ? listScholars() : Promise.resolve([]),
  ])

  const peopleById = new Map(
    (people ?? []).map((person) => [person.id, person] as const),
  )

  const directoryPeople = directoryRows ?? []
  const groupMemberIds = new Set(groupMembers.map((member) => member.id))
  const groupCandidates = scholars
    .filter((person) => !groupMemberIds.has(person.id))
    .map((person) => ({ id: person.id, name: person.name }))

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Research roster</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">My group</h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            The scholars in your research group and the members appointed to your
            projects. Call a meeting directly from either list with the invitees
            pre-selected.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/meetings/new"
            className={buttonVariants({ variant: 'outline', size: 'md' })}
          >
            <CalendarPlus aria-hidden="true" strokeWidth={1.75} className="size-4" />
            Call a meeting
          </Link>
          {group ? (
            <Link
              href="/meetings/new?group=1"
              className={buttonVariants({ variant: 'primary', size: 'md' })}
            >
              <Users aria-hidden="true" strokeWidth={1.75} className="size-4" />
              Call group meeting
            </Link>
          ) : null}
        </div>
      </header>

      <section aria-labelledby="group-heading" className="space-y-3">
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle id="group-heading" className="flex items-center gap-2 text-base">
                <GraduationCap aria-hidden="true" strokeWidth={1.75} className="size-4 text-ink-300" />
                Research group
              </CardTitle>
              <p className="mt-1 text-[12px] text-ink-400">
                {group
                  ? `${group.name} · ${pluralise(groupMembers.length, 'member')}`
                  : 'No research group is recorded under your name yet.'}
              </p>
            </div>
            {group ? (
              <Link
                href="/meetings/new?group=1"
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                <CalendarPlus aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
                Call group meeting
              </Link>
            ) : null}
          </CardHeader>

          {!group ? (
            <CardContent className="space-y-4">
              <p className="text-[13px] leading-relaxed text-ink-500">
                You do not have a research group yet. Create one here, then add the
                scholars it supervises or accept a guide assignment.
              </p>
              <GroupForm
                advisors={[]}
                selfName={session.fullName}
                selfIsFaculty={true}
                canChooseAdvisor={false}
              />
            </CardContent>
          ) : groupMembers.length === 0 ? (
            <CardContent>
              <p className="text-[13px] leading-relaxed text-ink-500">
                No scholars are in this group yet.
              </p>
            </CardContent>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[32rem] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-paper">
                    {['Member', 'Status', 'Email', ''].map((heading, index) => (
                      <th
                        key={heading || 'actions'}
                        scope="col"
                        className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                      >
                        {index === 3 ? <span className="sr-only">Actions</span> : heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groupMembers.map((member) => (
                    <tr key={member.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={member.full_name} size="sm" />
                          <span className="truncate text-[13px] text-ink">
                            {member.full_name}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <StatusStamp variant={profileStatusStampVariant(member.status)}>
                          {profileStatusLabel(member.status)}
                        </StatusStamp>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-ink-400">
                        {member.email}
                      </td>
                      <td className="px-4 py-3">
                        {group ? (
                          <GroupMemberActions
                            groupId={group.id}
                            studentId={member.id}
                            studentName={member.full_name}
                          />
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {group ? (
            <div className="border-t border-line px-5 py-4">
              <GroupMemberForm groupId={group.id} candidates={groupCandidates} />
            </div>
          ) : null}
        </Card>
      </section>

      <section aria-labelledby="projects-heading" className="space-y-3">
        <div>
          <h2 id="projects-heading" className="font-display text-xl leading-tight text-ink">
            Projects &amp; members
          </h2>
          <p className="mt-1 text-[12px] text-ink-500">
            {projects.length === 0
              ? 'You are not recorded as a lead or member of a project.'
              : `${pluralise(projects.length, 'project')} you lead or belong to.`}
          </p>
        </div>

        {projects.length === 0 ? (
          <EmptyState
            icon={<FolderKanban aria-hidden="true" strokeWidth={1.5} className="size-4" />}
            title="No projects yet"
            description="Projects you lead or join appear here with their appointed members."
          />
        ) : (
          <div className="space-y-4">
            {projects.map((project) => {
              const rows = projectMembers.filter(
                (member) => member.project_id === project.id,
              )
              const pi = project.pi_id ? peopleById.get(project.pi_id) : undefined
              const activeLead = rows.some(
                (member) =>
                  member.user_id === session.id &&
                  member.status === 'active' &&
                  (member.member_role === 'pi' || member.member_role === 'co_pi'),
              )
              const canManageProject = project.pi_id === session.id || activeLead
              const candidates = directoryPeople.filter(
                (person) => !rows.some((member) => member.user_id === person.id),
              )

              return (
                <Card key={project.id}>
                  <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] text-ink-400">{project.code}</p>
                      <CardTitle className="mt-1 text-base">{project.title}</CardTitle>
                      <p className="mt-1 text-[12px] text-ink-400">
                        {project.agency ?? 'No funding agency recorded'} ·{' '}
                        {period(project.starts_on, project.ends_on)}
                        {pi ? ` · PI ${pi.full_name}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusStamp variant={projectStatusStamp(project.status)}>
                        {projectStatusLabel(project.status)}
                      </StatusStamp>
                      <Link
                        href={`/meetings/new?project=${encodeURIComponent(project.code)}`}
                        className={buttonVariants({ variant: 'outline', size: 'sm' })}
                      >
                        <CalendarPlus
                          aria-hidden="true"
                          strokeWidth={1.75}
                          className="size-3.5"
                        />
                        Call meeting
                      </Link>
                    </div>
                  </CardHeader>

                  {rows.length === 0 ? (
                    <CardContent>
                      <p className="text-[12px] leading-relaxed text-ink-400">
                        No members are appointed to this project yet.
                      </p>
                    </CardContent>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[40rem] border-collapse text-left">
                        <thead>
                          <tr className="border-b border-line bg-paper">
                            {['Member', 'Role', 'Status', 'Joined', ''].map(
                              (heading, index) => (
                                <th
                                  key={heading || 'actions'}
                                  scope="col"
                                  className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                                >
                                  {index === 4 ? (
                                    <span className="sr-only">Actions</span>
                                  ) : (
                                    heading
                                  )}
                                </th>
                              ),
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((member) => {
                            const person = peopleById.get(member.user_id)
                            return (
                              <tr
                                key={member.id}
                                className="border-b border-line last:border-0"
                              >
                                <td className="px-4 py-3">
                                  <div className="flex items-center gap-2.5">
                                    <Avatar
                                      name={person?.full_name ?? 'Member'}
                                      size="sm"
                                    />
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
                                  {member.left_on ? ` – ${day(member.left_on)}` : ''}
                                </td>
                                <td className="px-4 py-3">
                                  <MemberActions
                                    memberId={member.id}
                                    memberName={person?.full_name ?? 'this person'}
                                    status={member.status}
                                    canManage={canManageProject}
                                  />
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {canManageProject ? (
                    <div className="border-t border-line px-5 py-4">
                      <p className="mb-2 text-[12px] font-medium text-ink">
                        Add a project member
                      </p>
                      <MemberForm
                        projectId={project.id}
                        people={candidates}
                        finalApproval={true}
                      />
                    </div>
                  ) : null}
                </Card>
              )
            })}
          </div>
        )}

        {session.status === 'active' ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Add a new project</CardTitle>
              <p className="text-[12px] text-ink-400">
                You are recorded as the principal investigator. Add members from the
                project card once it exists.
              </p>
            </CardHeader>
            <CardContent>
              <ProjectForm
                canChoosePi={false}
                creatorIsFaculty={true}
                creatorName={session.fullName}
                piOptions={[]}
                afterCreatePath="/group"
              />
            </CardContent>
          </Card>
        ) : null}
      </section>
    </div>
  )
}
