import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, DoorOpen, Plus } from 'lucide-react'

import { BOOKING_COPY } from '@/components/bookings/copy'
import {
  bookingDateKey,
  bookingDay,
  bookingDurationMinutes,
  bookingTimeRange,
} from '@/components/bookings/format'
import { BOOKING_STATUS_LABELS, bookingStampVariant } from '@/components/bookings/status'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { cn } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import type { HallBookingStatus } from '@/types/database'

export const metadata: Metadata = { title: 'Hall booking' }

interface BookingListRow {
  id: string
  title: string
  roomName: string
  requesterId: string
  requesterName: string
  startsAt: string
  endsAt: string
  status: HallBookingStatus
}

interface DayGroup {
  key: string
  label: string
  rows: BookingListRow[]
}

export default async function BookingsPage({
  searchParams,
}: {
  searchParams: Promise<{ room?: string | string[] }>
}) {
  const session = await requirePageAccess('/bookings')
  const params = await searchParams
  const roomParam = typeof params.room === 'string' ? params.room : undefined

  const supabase = await createClient()

  const { data: roomRows } = await supabase
    .from('rooms')
    .select('id, name, capacity, active')
    .order('name')

  const rooms = roomRows ?? []
  const selectedRoom = roomParam
    ? (rooms.find((room) => room.id === roomParam) ?? null)
    : null

  const nowIso = new Date().toISOString()

  let query = supabase
    .from('hall_bookings')
    .select('id, room_id, requested_by, title, starts_at, ends_at, status')
    .in('status', ['requested', 'confirmed'])
    .gte('ends_at', nowIso)
    .order('starts_at', { ascending: true })
    .limit(200)

  if (selectedRoom) {
    query = query.eq('room_id', selectedRoom.id)
  }

  const { data: bookingRows } = await query
  const rows = bookingRows ?? []

  const requesterIds = [...new Set(rows.map((row) => row.requested_by))]
  const { data: people } = requesterIds.length
    ? await supabase.from('directory').select('id, full_name').in('id', requesterIds)
    : { data: [] }

  const nameById = new Map<string, string>(
    (people ?? []).map((person) => [person.id, person.full_name]),
  )
  const roomNameById = new Map<string, string>(rooms.map((room) => [room.id, room.name]))

  const groups = new Map<string, DayGroup>()

  for (const row of rows) {
    const key = bookingDateKey(row.starts_at)
    const group = groups.get(key) ?? {
      key,
      label: bookingDay(row.starts_at),
      rows: [],
    }

    group.rows.push({
      id: row.id,
      title: row.title,
      roomName: roomNameById.get(row.room_id) ?? 'Room',
      requesterId: row.requested_by,
      requesterName: nameById.get(row.requested_by) ?? 'A member',
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      status: row.status,
    })

    groups.set(key, group)
  }

  const days = [...groups.values()]
  const awaiting = rows.filter((row) => row.status === 'requested').length
  const confirmed = rows.filter((row) => row.status === 'confirmed').length

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{BOOKING_COPY.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {BOOKING_COPY.title}
          </h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            {BOOKING_COPY.description}
          </p>
        </div>

        <Link
          href="/bookings/new"
          className={buttonVariants({ variant: 'primary', size: 'md' })}
        >
          <Plus aria-hidden="true" strokeWidth={1.75} className="size-4" />
          {BOOKING_COPY.bookAction}
        </Link>
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">Upcoming</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">{rows.length}</dd>
        </div>
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">Awaiting decision</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">{awaiting}</dd>
        </div>
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">Confirmed</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">{confirmed}</dd>
        </div>
      </dl>

      <nav aria-label="Filter by room" className="flex flex-wrap gap-1">
        <Link
          href="/bookings"
          aria-current={selectedRoom ? undefined : 'page'}
          className={cn(
            'rounded-xs border px-2.5 py-1.5 text-[12px] font-medium transition-colors duration-150',
            selectedRoom
              ? 'border-line bg-surface text-ink-500 hover:border-line-strong hover:text-ink'
              : 'border-ink bg-ink text-paper',
          )}
        >
          All rooms
        </Link>

        {rooms.map((room) => {
          const active = selectedRoom?.id === room.id
          return (
            <Link
              key={room.id}
              href={`/bookings?room=${room.id}`}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'rounded-xs border px-2.5 py-1.5 text-[12px] font-medium transition-colors duration-150',
                active
                  ? 'border-ink bg-ink text-paper'
                  : 'border-line bg-surface text-ink-500 hover:border-line-strong hover:text-ink',
              )}
            >
              {room.name}
            </Link>
          )
        })}
      </nav>

      {rows.length === 0 ? (
        <EmptyState
          icon={<DoorOpen aria-hidden="true" className="size-4" />}
          title={BOOKING_COPY.emptyTitle}
          description={BOOKING_COPY.emptyDescription}
          action={
            <Link
              href="/bookings/new"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              {BOOKING_COPY.bookAction}
            </Link>
          }
        />
      ) : (
        <div className="space-y-6">
          {days.map((day) => (
            <section key={day.key} aria-labelledby={`day-${day.key}`}>
              <h2 id={`day-${day.key}`} className="text-stamp font-normal text-gold-700">
                {day.label}
              </h2>

              <div className="mt-2 overflow-hidden rounded-sm border border-line bg-surface">
                <ul className="divide-y divide-line">
                  {day.rows.map((row) => (
                    <li key={row.id}>
                      <Link
                        href={`/bookings/${row.id}`}
                        className="flex flex-col gap-2 px-4 py-3.5 transition-colors duration-150 hover:bg-paper/70 sm:flex-row sm:items-center sm:gap-5"
                      >
                        <div className="w-[8.5rem] shrink-0">
                          <p className="tnum font-mono text-[12px] text-ink">
                            {bookingTimeRange(row.startsAt, row.endsAt)}
                          </p>
                          <p className="tnum text-[10px] text-ink-400">
                            {bookingDurationMinutes(row.startsAt, row.endsAt) ?? 0} min
                          </p>
                        </div>

                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium text-ink">
                            {row.title}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-ink-400">
                            {row.roomName} · {row.requesterName}
                          </p>
                        </div>

                        <div className="flex items-center gap-3">
                          {row.requesterId === session.id ? (
                            <span className="text-[10px] tracking-wide text-gold-700 uppercase">
                              Yours
                            </span>
                          ) : null}
                          <StatusStamp variant={bookingStampVariant(row.status)}>
                            {BOOKING_STATUS_LABELS[row.status]}
                          </StatusStamp>
                          <ArrowRight
                            aria-hidden="true"
                            strokeWidth={1.75}
                            className="size-3.5 text-ink-300"
                          />
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
