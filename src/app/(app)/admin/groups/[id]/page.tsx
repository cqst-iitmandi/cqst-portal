import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, FolderKanban } from 'lucide-react'

import { GroupEditForm } from '@/components/admin/group-form'
import { GroupMemberActions } from '@/components/admin/group-member-actions'
import { GroupMemberForm } from '@/components/admin/group-member-form'
import {
  profileStatusLabel,
  profileStatusStampVariant,
} from '@/components/admin/status'
import { Avatar } from '@/components/ui/avatar'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import {
  period,
  projectStatusLabel,
  projectStatusStamp,
} from '@/components/projects/labels'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import { listScholars } from '../_lib/people'

export const metadata: Metadata = { title: 'Group' }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const

export default async function GroupDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  // Shared surface: see the note in ../page.tsx (professors cannot open /admin).
  const session = await requirePageAccess('/projects')
  const { id } = await params
  const supabase = await createClient()

  const groupQuery = supabase
    .from('prof_groups')
    .select('id, name, code, advisor_id, description, created_at')
    .eq('id', id)

  const { data: group } = await (session.orgId
    ? groupQuery.eq('org_id', session.orgId)
    : groupQuery
  ).maybeSingle()

  if (!group) notFound()

  const isCentre = hasAnyRole(session.roles, CENTRE_ROLES)
  const canManage = session.status === 'active' && (isCentre || group.advisor_id === session.id)

  // `profiles.group_id` is hidden from a colleague by `profiles_select`; the
  // name/email/status fields below are exactly what the shared directory view
  // already exposes, so the narrow service read leaks nothing new.
  const admin = createAdminClient()

  const [{ data: advisor }, { data: memberRows }, { data: projectRows }] =
    await Promise.all([
      supabase
        .from('directory')
        .select('id, full_name, email')
        .eq('id', group.advisor_id)
        .maybeSingle(),
      admin
        .from('profiles')
        .select('id, full_name, email, status')
        .eq('group_id', group.id)
        .order('full_name', { ascending: true }),
      supabase
        .from('projects')
        .select('id, code, title, status, starts_on, ends_on')
        .eq('pi_id', group.advisor_id)
        .order('code', { ascending: true })
        .limit(50),
    ])

  const members = memberRows ?? []
  const projects = projectRows ?? []

  let candidates: Array<{ id: string; name: string }> = []
  if (canManage) {
    const memberIds = new Set(members.map((member) => member.id))
    const scholars = await listScholars()
    candidates = scholars.filter((person) => !memberIds.has(person.id))
  }

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/admin/groups"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All groups
        </Link>

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">{group.name}</h1>
        <p className="mt-1.5 text-[13px] text-ink-500">
          Guided by{' '}
          <span className="text-ink">{advisor?.full_name ?? 'a professor not visible to you'}</span>
          {advisor?.email ? (
            <span className="ml-2 font-mono text-[11px] text-ink-400">{advisor.email}</span>
          ) : null}
        </p>
      </div>

      <Card>
        <CardContent>
          <dl className="grid grid-cols-2 gap-5 sm:grid-cols-3">
            <div>
              <dt className="text-stamp text-ink-400">Professor</dt>
              <dd className="mt-1 text-[13px] leading-snug text-ink">
                {advisor?.full_name ?? 'Not visible'}
              </dd>
            </div>
            <div>
              <dt className="text-stamp text-ink-400">Scholars</dt>
              <dd className="tnum mt-1 font-mono text-[13px] leading-snug text-ink">
                {members.length}
              </dd>
            </div>
            <div>
              <dt className="text-stamp text-ink-400">Projects</dt>
              <dd className="tnum mt-1 font-mono text-[13px] leading-snug text-ink">
                {projects.length}
              </dd>
            </div>
          </dl>

          {group.description ? (
            <p className="mt-5 border-t border-line pt-4 text-[13px] leading-relaxed whitespace-pre-line text-ink-600">
              {group.description}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Scholars</CardTitle>
          <p className="text-[12px] text-ink-400">
            {pluralise(members.length, 'scholar')} in this group
          </p>
        </CardHeader>

        {members.length === 0 ? (
          <CardContent>
            <p className="text-[13px] leading-relaxed text-ink-500">
              No scholars yet.
              {canManage ? ' Add the first one below.' : ' The professor adds them.'}
            </p>
          </CardContent>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  {['Scholar', 'Status', 'Actions'].map((heading) => (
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
                {members.map((member) => (
                  <tr key={member.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={member.full_name} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate text-[13px] text-ink">{member.full_name}</p>
                          <p className="truncate font-mono text-[10px] text-ink-400">
                            {member.email}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <StatusStamp variant={profileStatusStampVariant(member.status)}>
                        {profileStatusLabel(member.status)}
                      </StatusStamp>
                    </td>
                    <td className="px-4 py-3">
                      {canManage ? (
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

        {canManage ? (
          <div className="border-t border-line px-5 py-4">
            <GroupMemberForm groupId={group.id} candidates={candidates} />
          </div>
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Projects</CardTitle>
          <p className="text-[12px] text-ink-400">
            Sanctioned projects led by this group&apos;s professor.
          </p>
        </CardHeader>

        {projects.length === 0 ? (
          <EmptyState
            icon={<FolderKanban aria-hidden="true" strokeWidth={1.5} className="size-4" />}
            title="No projects yet"
            description="Projects led by this professor appear here."
            className="py-8"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  {['Code', 'Project', 'Period', 'Status'].map((heading) => (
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
                {projects.map((project) => (
                  <tr key={project.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="font-mono text-[11px] text-ink-600">{project.code}</span>
                    </td>
                    <td className="max-w-[22rem] px-4 py-3">
                      <Link
                        href={`/projects/${project.code}`}
                        className="line-clamp-2 rounded-xs text-[13px] text-ink hover:underline hover:underline-offset-4"
                      >
                        {project.title}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                      {period(project.starts_on, project.ends_on)}
                    </td>
                    <td className="px-4 py-3">
                      <StatusStamp variant={projectStatusStamp(project.status)}>
                        {projectStatusLabel(project.status)}
                      </StatusStamp>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Edit group</CardTitle>
            <p className="text-[12px] text-ink-400">
              The professor of a group does not change; create another group instead.
            </p>
          </CardHeader>
          <CardContent>
            <div className="max-w-xl">
              <GroupEditForm
                group={{
                  id: group.id,
                  name: group.name,
                  code: group.code,
                  description: group.description,
                }}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
