import type { Metadata } from 'next'
import Link from 'next/link'
import { FolderKanban, GraduationCap, Plus } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import {
  day,
  period,
  projectStatusLabel,
  projectStatusStamp,
} from '@/components/projects/labels'
import { GuideRequestActions } from '@/components/projects/guide-request-actions'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Projects' }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const

export default async function ProjectsPage() {
  const session = await requirePageAccess('/projects')
  const supabase = await createClient()

  const isCentre = hasAnyRole(session.roles, CENTRE_ROLES)

  // Guide requests addressed to the signed-in professor are answered here:
  // `/projects` is the surface both the office and faculty can reach, while
  // `/admin` is closed to professors.
  const { data: guideRows } = await supabase
    .from('advisor_assignments')
    .select('id, student_id, effective_from, created_at')
    .eq('advisor_id', session.id)
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(20)

  const guideRequests = guideRows ?? []
  const studentNames = new Map<string, string>()

  if (guideRequests.length > 0) {
    const studentIds = [...new Set(guideRequests.map((row) => row.student_id))]
    const { data: students } = await supabase
      .from('directory')
      .select('id, full_name')
      .in('id', studentIds)

    for (const student of students ?? []) studentNames.set(student.id, student.full_name)
  }

  let query = supabase
    .from('projects')
    .select(
      'id, code, title, agency, sanctioned_amount, starts_on, ends_on, status, pi_id',
    )
    .order('code', { ascending: true })
    .limit(200)

  /*
   * RLS already narrows this to projects the session can see (0002_rls.sql
   * §project policies). The explicit filter mirrors the rule for a professor so
   * the intent survives a future policy change and reads plainly here: centre
   * staff see the portfolio, a professor sees the projects they lead or join.
   */
  if (!isCentre) {
    const { data: memberships } = await supabase
      .from('project_members')
      .select('project_id')
      .eq('user_id', session.id)
      .neq('status', 'rejected')
      .limit(200)

    const memberProjectIds = [
      ...new Set((memberships ?? []).map((row) => row.project_id)),
    ]

    const filter =
      memberProjectIds.length > 0
        ? `pi_id.eq.${session.id},id.in.(${memberProjectIds.join(',')})`
        : `pi_id.eq.${session.id}`

    query = query.or(filter)
  }

  const { data } = await query
  const projects = data ?? []

  const counts = new Map<string, { active: number; pending: number }>()
  let piRows: Array<{ id: string; full_name: string }> = []

  if (projects.length > 0) {
    const projectIds = projects.map((project) => project.id)
    const piIds = [
      ...new Set(
        projects
          .map((project) => project.pi_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ]

    const [{ data: memberRows }, piResult] = await Promise.all([
      supabase
        .from('project_members')
        .select('project_id, status')
        .in('project_id', projectIds),
      piIds.length > 0
        ? supabase.from('directory').select('id, full_name').in('id', piIds)
        : Promise.resolve({ data: [] as Array<{ id: string; full_name: string }> }),
    ])

    for (const member of memberRows ?? []) {
      const entry = counts.get(member.project_id) ?? { active: 0, pending: 0 }
      if (member.status === 'active') entry.active += 1
      else if (member.status === 'pending') entry.pending += 1
      counts.set(member.project_id, entry)
    }

    piRows = piResult.data ?? []
  }

  const piNames = new Map(piRows.map((person) => [person.id, person.full_name] as const))

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Sponsored research</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Projects</h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            {isCentre
              ? 'The centre portfolio: sanctioned projects, their principal investigator and the people appointed to them.'
              : 'Projects you lead or contribute to, with their members and appointments.'}
          </p>
        </div>

        {session.status === 'active' ? (
          <div className="flex items-center gap-2">
            <Link
              href="/admin/groups"
              className={buttonVariants({ variant: 'outline', size: 'md' })}
            >
              <GraduationCap aria-hidden="true" strokeWidth={1.75} className="size-4" />
              Research groups
            </Link>
            <Link
              href="/projects/new"
              className={buttonVariants({ variant: 'primary', size: 'md' })}
            >
              <Plus aria-hidden="true" strokeWidth={1.75} className="size-4" />
              New project
            </Link>
          </div>
        ) : null}
      </header>

      {guideRequests.length > 0 ? (
        <Card>
          <CardHeader>
            <div className="flex items-start justify-between gap-3">
              <div>
                <CardTitle className="text-base">Guide requests</CardTitle>
                <p className="mt-1 text-[12px] text-ink-400">
                  A scholar has asked you to be their guide. Accepting starts the assignment
                  today; declining leaves them unassigned.
                </p>
              </div>
              <StatusStamp variant="pending">{guideRequests.length} pending</StatusStamp>
            </div>
          </CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  {['Scholar', 'Filed', 'Actions'].map((heading) => (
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
                {guideRequests.map((request) => {
                  const studentName = studentNames.get(request.student_id) ?? 'A scholar'

                  return (
                    <tr key={request.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3 text-[13px] text-ink">{studentName}</td>
                      <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                        {day(request.created_at.slice(0, 10))}
                      </td>
                      <td className="px-4 py-3">
                        <GuideRequestActions
                          assignmentId={request.id}
                          studentName={studentName}
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      <p className="text-[11px] text-ink-400">
        {pluralise(projects.length, 'project')}
        {projects.length === 200 ? ' · first 200 shown' : null}
      </p>

      {projects.length === 0 ? (
        <EmptyState
          icon={<FolderKanban aria-hidden="true" strokeWidth={1.5} className="size-4" />}
          title="No projects yet"
          description="Create the first sanctioned project, then appoint its members from the project page."
          action={
            session.status === 'active' ? (
              <Link
                href="/projects/new"
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                New project
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-sm border border-line bg-surface">
          <table className="w-full min-w-[52rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {['Code', 'Project', 'Agency', 'PI', 'Period', 'Status', 'Members'].map(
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
              {projects.map((project) => {
                const count = counts.get(project.id) ?? { active: 0, pending: 0 }

                return (
                  <tr
                    key={project.id}
                    className="border-b border-line last:border-0 hover:bg-paper/70"
                  >
                    <td className="px-4 py-3 whitespace-nowrap">
                      <Link
                        href={`/projects/${project.code}`}
                        className="rounded-xs font-mono text-[11px] text-ink-600 hover:text-ink hover:underline hover:underline-offset-4"
                      >
                        {project.code}
                      </Link>
                    </td>
                    <td className="max-w-[20rem] px-4 py-3">
                      <Link
                        href={`/projects/${project.code}`}
                        className="line-clamp-2 rounded-xs text-[13px] text-ink hover:underline hover:underline-offset-4"
                      >
                        {project.title}
                      </Link>
                    </td>
                    <td className="max-w-[12rem] truncate px-4 py-3 text-[12px] text-ink-500">
                      {project.agency ?? '—'}
                    </td>
                    <td className="max-w-[12rem] truncate px-4 py-3 text-[12px] text-ink-500">
                      {project.pi_id
                        ? (piNames.get(project.pi_id) ?? 'Not visible')
                        : 'Unassigned'}
                    </td>
                    <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                      {period(project.starts_on, project.ends_on)}
                    </td>
                    <td className="px-4 py-3">
                      <StatusStamp variant={projectStatusStamp(project.status)}>
                        {projectStatusLabel(project.status)}
                      </StatusStamp>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="tnum font-mono text-[12px] text-ink">
                        {count.active}
                      </span>
                      {count.pending > 0 ? (
                        <span className="ml-2 text-[11px] text-gold-700">
                          +{count.pending} pending
                        </span>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
