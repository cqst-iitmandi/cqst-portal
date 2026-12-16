import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import {
  MeetingForm,
  type MeetingPerson,
  type MeetingRoomOption,
  type MeetingShortcut,
} from '@/components/meetings/meeting-form'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Call a meeting' }

interface ShortcutProject {
  id: string
  code: string
  title: string
}

export default async function NewMeetingPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string; project?: string }>
}) {
  const session = await requirePageAccess('/meetings/new')
  const params = await searchParams
  const supabase = await createClient()

  const [{ data: roomRows }, { data: peopleRows }] = await Promise.all([
    supabase.from('rooms').select('id, name, capacity').eq('active', true).order('name'),
    supabase
      .from('directory')
      .select('id, full_name, email, role_title')
      .order('full_name')
      .limit(500),
  ])

  const rooms: MeetingRoomOption[] = (roomRows ?? []).map((room) => ({
    id: room.id,
    name: room.name,
    capacity: room.capacity,
  }))

  const people: MeetingPerson[] = (peopleRows ?? [])
    .filter((person) => person.id !== session.id)
    .map((person) => ({
      id: person.id,
      full_name: person.full_name,
      email: person.email,
      role_title: person.role_title,
    }))

  const selectableIds = new Set(people.map((person) => person.id))

  // Shortcuts for the caller's own group and projects: one click selects the
  // whole roster, or a link from /group lands with it already selected.
  const { data: group } = await supabase
    .from('prof_groups')
    .select('id, name')
    .eq('advisor_id', session.id)
    .maybeSingle()

  let groupMemberIds: string[] = []
  if (group) {
    const admin = createAdminClient()
    const { data } = await admin
      .from('profiles')
      .select('id, group_id')
      .eq('group_id', group.id)
    groupMemberIds = (data ?? [])
      .map((row) => row.id)
      .filter((id) => selectableIds.has(id))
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
    .select('id, code, title')
    .order('code', { ascending: true })
    .limit(50)

  projectQuery =
    memberProjectIds.length > 0
      ? projectQuery.or(`pi_id.eq.${session.id},id.in.(${memberProjectIds.join(',')})`)
      : projectQuery.eq('pi_id', session.id)

  const { data: projectRows } = await projectQuery
  const projects: ShortcutProject[] = projectRows ?? []
  const projectIds = projects.map((project) => project.id)

  const { data: projectMemberRows } =
    projectIds.length > 0
      ? await supabase
          .from('project_members')
          .select('project_id, user_id')
          .in('project_id', projectIds)
          .neq('status', 'rejected')
      : { data: [] as Array<{ project_id: string; user_id: string }> }

  const memberIdsByProject = new Map<string, string[]>()
  for (const row of projectMemberRows ?? []) {
    if (row.user_id === session.id || !selectableIds.has(row.user_id)) continue
    const list = memberIdsByProject.get(row.project_id) ?? []
    list.push(row.user_id)
    memberIdsByProject.set(row.project_id, list)
  }

  const shortcuts: MeetingShortcut[] = []
  if (group) {
    shortcuts.push({
      id: 'group',
      label: `My group · ${group.name}`,
      memberIds: groupMemberIds,
    })
  }
  for (const project of projects) {
    const ids = [...new Set(memberIdsByProject.get(project.id) ?? [])]
    shortcuts.push({
      id: `project:${project.id}`,
      label: `${project.code} project`,
      memberIds: ids,
    })
  }

  const requestedProject = params.project
    ? projects.find(
        (project) => project.code.toLowerCase() === params.project?.toLowerCase(),
      )
    : undefined

  const shortcut = params.group
    ? shortcuts.find((entry) => entry.id === 'group')
    : requestedProject
      ? shortcuts.find((entry) => entry.id === `project:${requestedProject.id}`)
      : undefined

  const defaultTitle = params.group && group
    ? `${group.name} meeting`
    : requestedProject
      ? `${requestedProject.code} — project meeting`
      : undefined

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/meetings"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All meetings
        </Link>
        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          Call a meeting
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Set a time and place, add the agenda, and invite the people who should be there.
          Invitees reply from their own meeting list.
        </p>
      </div>

      <MeetingForm
        rooms={rooms}
        people={people}
        shortcuts={shortcuts}
        defaultTitle={defaultTitle}
        defaultInviteeIds={shortcut?.memberIds ?? []}
      />
    </div>
  )
}
