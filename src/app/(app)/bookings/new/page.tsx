import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'

import { BookingForm, type BookingRoomOption } from '@/components/bookings/booking-form'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import type { BookingWindow } from '@/server/services/booking-policy'

export const metadata: Metadata = { title: 'Book the hall' }

const LOOKAHEAD_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

export default async function NewBookingPage() {
  await requirePageAccess('/bookings/new')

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
        .from('hall_bookings')
        .select('id, room_id, starts_at, ends_at, status, title, ref')
        .in('status', ['requested', 'confirmed', 'completed'])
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

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/bookings"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All bookings
        </Link>
        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          Book the hall
        </h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Pick a room and a window. The form checks clashes and turnaround time before
          anything is sent; the office then confirms the request.
        </p>
      </div>

      <BookingForm rooms={rooms} existing={existing} />
    </div>
  )
}
