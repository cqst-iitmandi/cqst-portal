import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { BookingForm, type BookingRoomOption } from '@/components/bookings/booking-form'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'
import type { BookingWindow } from '@/server/services/booking-policy'

export const metadata: Metadata = { title: 'Book the hall' }

const LOOKAHEAD_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000
const AUTO_CONFIRM = ['prof', 'chair', 'office', 'super_admin'] as const

function instantOrUndefined(value: string | undefined): string | undefined {
  if (!value) return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString()
}

export default async function NewBookingPage({
  searchParams,
}: {
  searchParams: Promise<{ room?: string; start?: string; end?: string }>
}) {
  const session = await requirePageAccess('/bookings/new')
  const params = await searchParams

  const supabase = await createClient()
  const now = new Date().getTime()
  const from = new Date(now - DAY_MS).toISOString()
  const to = new Date(now + LOOKAHEAD_DAYS * DAY_MS).toISOString()

  const [{ data: roomRows }, { data: bookingRows }, { data: blockRows }] =
    await Promise.all([
      supabase
        .from('rooms')
        .select('id, name, capacity, buffer_minutes')
        .eq('active', true)
        .order('name'),
      supabase
        .from('hall_booking_directory')
        .select('id, room_id, starts_at, ends_at, status, title, ref')
        .in('status', ['requested', 'confirmed'])
        .gte('ends_at', from)
        .lt('starts_at', to),
      supabase
        .from('room_blocks')
        .select('id, room_id, starts_at, ends_at, reason')
        .gte('ends_at', from)
        .lt('starts_at', to),
    ])

  const rooms: BookingRoomOption[] = (roomRows ?? []).map((room) => ({
    id: room.id,
    name: room.name,
    capacity: room.capacity,
    bufferMinutes: room.buffer_minutes,
  }))

  const requestedRoom = rooms.find((room) => room.id === params.room)

  // Maintenance holds are real conflicts even though only bookings are guarded
  // by the exclusion constraint, so both are handed to the same policy check.
  const existing: BookingWindow[] = [
    ...(bookingRows ?? []).map((row) => ({
      id: row.id,
      roomId: row.room_id,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      status: row.status,
      purpose: row.title,
      reference: row.ref ?? undefined,
    })),
    ...(blockRows ?? []).map((block) => ({
      id: `block-${block.id}`,
      roomId: block.room_id,
      startsAt: block.starts_at,
      endsAt: block.ends_at,
      status: 'confirmed' as const,
      purpose: `Room blocked — ${block.reason}`,
    })),
  ]

  const autoConfirm = hasAnyRole(session.roles, AUTO_CONFIRM)

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/bookings"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Hall calendar
        </Link>
        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          Book the hall
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Pick a room and a window. Professor and staff bookings are confirmed
          immediately; a scholar&apos;s request goes to the office and to their guide,
          and the first approval wins.
        </p>
      </div>

      <BookingForm
        rooms={rooms}
        existing={existing}
        autoConfirm={autoConfirm}
        bookerName={session.fullName}
        initial={{
          roomId: requestedRoom?.id,
          startsAt: instantOrUndefined(params.start),
          endsAt: instantOrUndefined(params.end),
        }}
      />
    </div>
  )
}
