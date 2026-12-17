import type { Metadata } from 'next'
import Link from 'next/link'
import { CalendarPlus, FileText, FolderKanban, GraduationCap, Users } from 'lucide-react'

import {
  profileStatusLabel,
  profileStatusStampVariant,
} from '@/components/admin/status'
import { GuideRequestActions } from '@/components/projects/guide-request-actions'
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

export const metadata: Metadata = { title: 'My group' }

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

interface GuideRequestRow {
  id: string
  student_id: string
  effective_from: string
  created_at: string
}

interface ActiveAssignment {
  student_id: string
  effective_from: string
  status: string
}

interface RequestRow {
  kind: 'Leave' | 'Bill' | 'Hall booking'
  id: string
  ref: string | null
  personId: string
  title: string
  detail: string
  status: string
  href: string
  createdAt: string
}

function todayISO(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

/**
 * A professor's group and advisee tracker.
 *
 * Kept deliberately read-mostly: pending guide invitations can be answered,
 * accepted advisees are listed with their status, and every leave / bill / hall
 * booking raised by an advisee is shown with its current approval status. The
 * page no longer creates groups or projects; those are office records now.
 */
export default async function MyGroupPage() {
  const session = await requirePageAccess('/group')
  const supabase = await createClient()
  const admin = createAdminClient()
  const today = todayISO()

  const [{ data: pendingRows }, { data: acceptedRows }, { data: group }] =
    await Promise.all([
      admin
        .from('advisor_assignments')
        .select('id, student_id, effective_from, created_at')
        .eq('advisor_id', session.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(20),
      admin
        .from('advisor_assignments')
        .select('student_id, effective_from, status')
        .eq('advisor_id', session.id)
        .eq('is_primary', true)
        .eq('status', 'accepted')
        .lte('effective_from', today)
        .order('effective_from', { ascending: false }),
      supabase
        .from('prof_groups')
        .select('id, name, code, description')
        .eq('advisor_id', session.id)
        .maybeSingle(),
    ])

  const pending: GuideRequestRow[] = pendingRows ?? []
  const activeAssignments = ((acceptedRows ?? []) as ActiveAssignment[]).filter(
    (row) => row.student_id !== session.id,
  )
  // A scholar may have historical accepted rows; keep the most recent active one.
  const acceptedByStudent = new Map<string, ActiveAssignment>()
  for (const row of activeAssignments) {
    if (!acceptedByStudent.has(row.student_id)) {
      acceptedByStudent.set(row.student_id, row)
    }
  }
  const adviseeIds = [...acceptedByStudent.keys()]

  let groupMembers: Array<{
    id: string
    full_name: string
    email: string
    status: string
  }> = []
  if (group) {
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
    .neq('status', 'rejected')
    .limit(200)
  const memberProjectIds = [...new Set((memberships ?? []).map((row) => row.project_id))]

  let projectQuery = supabase
    .from('projects')
    .select('id, code, title, agency, status, starts_on, ends_on, pi_id')
    .order('code', { ascending: true })
    .limit(50)
  projectQuery =
    memberProjectIds.length > 0
      ? projectQuery.or(`pi_id.eq.${session.id},id.in.(${memberProjectIds.join(',')})`)
      : projectQuery.eq('pi_id', session.id)
  const { data: projectData } = await projectQuery
  const projects: ProjectRow[] = projectData ?? []
  const projectIds = projects.map((project) => project.id)

  const { data: memberData } =
    projectIds.length > 0
      ? await supabase
          .from('project_members')
          .select('id, project_id, user_id, member_role, status, joined_on, left_on')
          .in('project_id', projectIds)
          .neq('status', 'rejected')
          .order('created_at', { ascending: true })
      : { data: [] as ProjectMemberRow[] }
  const projectMembers: ProjectMemberRow[] = memberData ?? []

  const personIds = [
    ...new Set([
      ...adviseeIds,
      ...pending.map((row) => row.student_id),
      ...projects.map((project) => project.pi_id).filter((id): id is string => Boolean(id)),
      ...projectMembers.map((member) => member.user_id),
    ]),
  ]
  const { data: people } =
    personIds.length > 0
      ? await supabase.from('directory').select('id, full_name, email').in('id', personIds)
      : { data: [] as Array<{ id: string; full_name: string; email: string }> }
  const peopleById = new Map((people ?? []).map((person) => [person.id, person] as const))

  // Every request raised by an advisee, across leave / bills / hall bookings.
  let requests: RequestRow[] = []
  if (adviseeIds.length > 0) {
    const [leaveRes, claimRes, bookingRes] = await Promise.all([
      admin
        .from('leave_requests')
        .select('id, ref, applicant_id, leave_type, starts_on, ends_on, total_days, status, created_at')
        .in('applicant_id', adviseeIds)
        .order('created_at', { ascending: false })
        .limit(80),
      admin
        .from('claims')
        .select('id, ref, claimant_id, title, kind, total_amount, status, created_at')
        .in('claimant_id', adviseeIds)
        .order('created_at', { ascending: false })
        .limit(80),
      admin
        .from('hall_bookings')
        .select('id, ref, requested_by, title, starts_at, status, created_at')
        .in('requested_by', adviseeIds)
        .order('created_at', { ascending: false })
        .limit(80),
    ])

    requests = [
      ...(leaveRes.data ?? []).map((row) => ({
        kind: 'Leave' as const,
        id: row.id,
        ref: row.ref,
        personId: row.applicant_id,
        title: row.leave_type,
        detail: `${row.starts_on} to ${row.ends_on} · ${Number(row.total_days)} d`,
        status: row.status,
        href: `/leave/${row.ref?.split('/').pop() ?? row.id}`,
        createdAt: row.created_at,
      })),
      ...(claimRes.data ?? []).map((row) => ({
        kind: 'Bill' as const,
        id: row.id,
        ref: row.ref,
        personId: row.claimant_id,
        title: row.title,
        detail: `${row.kind === 'contingency' ? 'Contingency' : 'Bill'} · ₹${Number(row.total_amount).toFixed(2)}`,
        status: row.status,
        href: `/claims/${row.id}`,
        createdAt: row.created_at,
      })),
      ...(bookingRes.data ?? []).map((row) => ({
        kind: 'Hall booking' as const,
        id: row.id,
        ref: row.ref,
        personId: row.requested_by,
        title: row.title,
        detail: day(row.starts_at.slice(0, 10)),
        status: row.status,
        href: `/bookings/${row.id}`,
        createdAt: row.created_at,
      })),
    ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  const stampVariant = (status: string) => {
    if (['approved', 'active', 'completed', 'confirmed'].includes(status)) return 'approved'
    if (['rejected', 'cancelled', 'withdrawn'].includes(status)) return 'rejected'
    if (status === 'under_review') return 'info'
    if (status === 'draft') return 'neutral'
    return 'pending'
  }
  const statusLabel = (status: string) =>
    status
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Research roster</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">My group</h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            Accept guide requests, track your accepted advisees and see the approval
            status of every request they raise.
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

      {pending.length > 0 ? (
        <Card className="border-gold/60 bg-gold-50/30">
          <CardHeader>
            <div className="flex items-start justify-between gap-3">
              <div>
                <CardTitle className="text-base">Guide requests awaiting you</CardTitle>
                <p className="mt-1 text-[12px] text-ink-500">
                  Accepting makes the scholar your advisee and adds them to your group.
                </p>
              </div>
              <StatusStamp variant="pending">{pending.length} pending</StatusStamp>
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
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pending.map((request) => {
                  const studentName =
                    peopleById.get(request.student_id)?.full_name ?? 'A scholar'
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

      <section aria-labelledby="advisees-heading" className="space-y-3">
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle id="advisees-heading" className="flex items-center gap-2 text-base">
                <GraduationCap
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-4 text-ink-300"
                />
                Accepted advisees
              </CardTitle>
              <p className="mt-1 text-[12px] text-ink-400">
                {group
                  ? `${group.name} · ${pluralise(groupMembers.length, 'group member')}`
                  : `${pluralise(adviseeIds.length, 'accepted advisee')}`}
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

          {adviseeIds.length === 0 ? (
            <CardContent>
              <p className="text-[13px] leading-relaxed text-ink-500">
                No accepted advisee yet. Guide requests sent by the office appear above.
              </p>
            </CardContent>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[34rem] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-paper">
                    {['Advisee', 'Guide status', 'Since', 'Contact'].map((heading) => (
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
                  {adviseeIds.map((studentId) => {
                    const person = peopleById.get(studentId)
                    const assignment = acceptedByStudent.get(studentId)
                    const member = groupMembers.find((entry) => entry.id === studentId)
                    return (
                      <tr key={studentId} className="border-b border-line last:border-0">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <Avatar name={person?.full_name ?? 'Scholar'} size="sm" />
                            <div className="min-w-0">
                              <p className="truncate text-[13px] text-ink">
                                {person?.full_name ?? 'Scholar'}
                              </p>
                              {member ? (
                                <StatusStamp variant={profileStatusStampVariant(member.status)}>
                                  {profileStatusLabel(member.status)}
                                </StatusStamp>
                              ) : null}
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusStamp variant="approved">Accepted guide</StatusStamp>
                        </td>
                        <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                          {assignment ? day(assignment.effective_from) : '—'}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-ink-400">
                          {person?.email ?? '—'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </section>

      <section aria-labelledby="requests-heading" className="space-y-3">
        <div>
          <h2 id="requests-heading" className="font-display text-xl leading-tight text-ink">
            Advisee requests &amp; approval status
          </h2>
          <p className="mt-1 text-[12px] text-ink-500">
            Leave, bills and hall bookings raised by your advisees, newest first.
          </p>
        </div>
        {requests.length === 0 ? (
          <EmptyState
            icon={<FileText aria-hidden="true" strokeWidth={1.5} className="size-4" />}
            title="No requests yet"
            description="Requests raised by your advisees appear here with their current approval status."
          />
        ) : (
          <div className="overflow-x-auto rounded-sm border border-line bg-surface">
            <table className="w-full min-w-[46rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  {['Type', 'Reference', 'Advisee', 'Request', 'Status'].map((heading) => (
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
                {requests.map((request) => (
                  <tr
                    key={`${request.kind}-${request.id}`}
                    className="border-b border-line last:border-0"
                  >
                    <td className="px-4 py-3 text-[12px] text-ink-500">{request.kind}</td>
                    <td className="px-4 py-3 font-mono text-[11px] text-ink-400">
                      {request.ref ?? request.id.slice(0, 8)}
                    </td>
                    <td className="px-4 py-3 text-[13px] text-ink">
                      {peopleById.get(request.personId)?.full_name ?? 'Advisee'}
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={request.href}
                        className="text-[12px] font-medium text-ink hover:underline"
                      >
                        {request.title}
                      </Link>
                      <p className="mt-0.5 text-[11px] text-ink-400">{request.detail}</p>
                    </td>
                    <td className="px-4 py-3">
                      <StatusStamp variant={stampVariant(request.status)}>
                        {statusLabel(request.status)}
                      </StatusStamp>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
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
              const rows = projectMembers.filter((member) => member.project_id === project.id)
              const pi = project.pi_id ? peopleById.get(project.pi_id) : undefined
              return (
                <Card key={project.id} className="border-gold/50 bg-gold-50/20">
                  <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-mono text-[11px] text-gold-700">{project.code}</p>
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
                            {['Member', 'Role', 'Status', 'Joined'].map((heading) => (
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
                          {rows.map((member) => {
                            const person = peopleById.get(member.user_id)
                            const isSelf = member.user_id === session.id
                            return (
                              <tr
                                key={member.id}
                                className={`border-b border-line last:border-0 ${isSelf ? 'bg-gold-50/60' : ''}`}
                              >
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
                                  {member.left_on ? ` – ${day(member.left_on)}` : ''}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
