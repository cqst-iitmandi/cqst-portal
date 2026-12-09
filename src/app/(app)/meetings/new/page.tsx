import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import {
  MeetingForm,
  type MeetingPerson,
  type MeetingRoomOption,
} from '@/components/meetings/meeting-form'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Call a meeting' }

export default async function NewMeetingPage() {
  const session = await requirePageAccess('/meetings/new')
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

      <MeetingForm rooms={rooms} people={people} />
    </div>
  )
}
