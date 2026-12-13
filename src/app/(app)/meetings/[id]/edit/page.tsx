import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { toDateTimeLocalValue } from '@/components/bookings/format'
import {
  MeetingForm,
  type MeetingPerson,
  type MeetingRoomOption,
} from '@/components/meetings/meeting-form'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Edit meeting' }

const MANAGERS = ['office', 'chair', 'super_admin'] as const

export default async function EditMeetingPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await requirePageAccess('/meetings')
  const { id } = await params
  const supabase = await createClient()

  const { data: meeting } = await supabase
    .from('meetings')
    .select(
      'id, title, agenda, starts_at, ends_at, room_id, join_url, status, called_by',
    )
    .eq('id', id)
    .maybeSingle()

  if (!meeting) notFound()

  const canManage =
    meeting.called_by === session.id || hasAnyRole(session.roles, MANAGERS)

  // Editing a past or cancelled record is not an edit; it is a rewrite of
  // history. Send the viewer back to the page that explains the state.
  if (!canManage || meeting.status !== 'scheduled') {
    redirect(`/meetings/${meeting.id}`)
  }

  const [{ data: inviteeRows }, { data: roomRows }, { data: peopleRows }] =
    await Promise.all([
      supabase.from('meeting_invitees').select('user_id').eq('meeting_id', meeting.id),
      supabase.from('rooms').select('id, name, capacity').eq('active', true).order('name'),
      supabase
        .from('directory')
        .select('id, full_name, email, role_title')
        .order('full_name')
        .limit(500),
    ])

  const inviteeIds = (inviteeRows ?? []).map((row) => row.user_id)

  // The directory page above is capped at 500. An existing invitee outside that
  // page must still be listed and stay selected, or saving the edit would
  // silently remove them.
  const known = new Set((peopleRows ?? []).map((person) => person.id))
  const missingIds = inviteeIds.filter((userId) => !known.has(userId))

  const { data: missingPeople } =
    missingIds.length > 0
      ? await supabase
          .from('directory')
          .select('id, full_name, email, role_title')
          .in('id', missingIds)
      : { data: [] as Array<{
          id: string
          full_name: string
          email: string
          role_title: string | null
        }> }

  // `directory` only lists active members, and the invitee policy refuses an
  // inactive one. Keep a resolvable guest selected; count the ones who cannot be
  // invited any more so the loss is stated rather than silent.
  const resolvable = new Set([
    ...known,
    ...(missingPeople ?? []).map((person) => person.id),
  ])
  const selectableInviteeIds = inviteeIds.filter((userId) => resolvable.has(userId))
  const droppedInvitees = inviteeIds.length - selectableInviteeIds.length

  const rooms: MeetingRoomOption[] = (roomRows ?? []).map((room) => ({
    id: room.id,
    name: room.name,
    capacity: room.capacity,
  }))

  const people: MeetingPerson[] = [...(peopleRows ?? []), ...(missingPeople ?? [])]
    .filter((person) => person.id !== session.id)
    .map((person) => ({
      id: person.id,
      full_name: person.full_name,
      email: person.email,
      role_title: person.role_title,
    }))

  return (
    <div className="space-y-7">
      <div>
        <Link
          href={`/meetings/${meeting.id}`}
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All meetings
        </Link>
        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          Edit meeting
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Change the time, room, agenda or guest list. A moved meeting keeps its
          reference and the replies of people who stay on it; only the people
          affected are mailed.
        </p>
      </div>

      <MeetingForm
        mode="edit"
        meetingId={meeting.id}
        rooms={rooms}
        people={people}
        initial={{
          title: meeting.title,
          agenda: meeting.agenda ?? '',
          startsAt: toDateTimeLocalValue(meeting.starts_at),
          endsAt: toDateTimeLocalValue(meeting.ends_at),
          roomId: meeting.room_id ?? '',
          joinUrl: meeting.join_url ?? '',
          inviteeIds: selectableInviteeIds,
        }}
      />

      {droppedInvitees > 0 ? (
        <p className="border-l-2 border-warning bg-warning-soft/50 px-4 py-3 text-[12px] leading-relaxed text-warning">
          {droppedInvitees === 1
            ? 'One invitee is no longer an active member and will be removed from the guest list when you save.'
            : `${droppedInvitees} invitees are no longer active members and will be removed from the guest list when you save.`}
        </p>
      ) : null}
    </div>
  )
}
