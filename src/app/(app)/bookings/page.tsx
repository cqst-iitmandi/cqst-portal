import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, ChevronLeft, ChevronRight, DoorOpen, Plus } from 'lucide-react'

import { BOOKING_COPY } from '@/components/bookings/copy'
import {
  addIstDays,
  bookingDayFromKey,
  bookingDayShortFromKey,
  istDateKey,
  istDateKeyMs,
  istInstant,
  normaliseIstDateKey,
  todayIstKey,
} from '@/components/bookings/format'
import { RoomDayGrid } from '@/components/bookings/room-day-grid'
import { BOOKING_STATUS_LABELS, bookingStampVariant } from '@/components/bookings/status'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole, requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Hall booking' }

const DECIDERS = ['office', 'chair', 'super_admin'] as const
const ADVISORY = ['prof', 'chair', 'super_admin'] as const
const DAY_MS = 86_400_000

interface PendingRow {
  id: string
  title: string
  roomId: string
  startsAt: string
  occurrences: number
}

export default async function BookingsPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>
}) {
  const session = await requirePageAccess('/bookings')
  const params = await searchParams
  const dateKey = normaliseIstDateKey(params.date) ?? todayIstKey()

  const supabase = await createClient()

  const dayStartIso = new Date(istDateKeyMs(dateKey)).toISOString()
  const dayEndIso = new Date(istDateKeyMs(dateKey) + DAY_MS).toISOString()
  const nowIso = new Date().toISOString()

  const isDecider = hasAnyRole(session.roles, DECIDERS)
  const isAdvisory = hasAnyRole(session.roles, ADVISORY)

  // An advisor's queue is the requests raised by their accepted advisees. The
  // office sees every request, so it skips this lookup.
  let adviseeIds: string[] = []
  if (!isDecider && isAdvisory) {
    const { data: assignments } = await supabase
      .from('advisor_assignments')
      .select('student_id')
      .eq('advisor_id', session.id)
      .eq('status', 'accepted')
      .is('effective_to', null)

    adviseeIds = [...new Set((assignments ?? []).map((row) => row.student_id))]
  }

  const pendingQuery = supabase
    .from('hall_bookings')
    .select('id, room_id, title, starts_at, recurrence_count')
    .eq('status', 'requested')
    .is('parent_booking_id', null)
    .gte('ends_at', nowIso)
    .order('starts_at', { ascending: true })
    .limit(12)

  const pendingCountQuery = supabase
    .from('hall_bookings')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'requested')
    .is('parent_booking_id', null)
    .gte('ends_at', nowIso)

  if (!isDecider && adviseeIds.length > 0) {
    pendingQuery.in('requested_by', adviseeIds)
    pendingCountQuery.in('requested_by', adviseeIds)
  }

  const canSeePending = isDecider || adviseeIds.length > 0

  let pendingRows: PendingRow[] = []
  let pendingCount = 0

  if (canSeePending) {
    const [list, counted] = await Promise.all([pendingQuery, pendingCountQuery])
    pendingRows = (list.data ?? []).map((row) => ({
      id: row.id,
      title: row.title,
      roomId: row.room_id,
      startsAt: row.starts_at,
      occurrences: row.recurrence_count ?? 1,
    }))
    pendingCount = counted.count ?? 0
  }

  const [{ data: roomRows }, { data: bookingRows }, { data: blockRows }] =
    await Promise.all([
      supabase
        .from('rooms')
        .select('id, name, capacity, buffer_minutes, active')
        .eq('active', true)
        .order('name'),
      supabase
        .from('hall_booking_directory')
        .select('id, room_id, requested_by, title, starts_at, ends_at, status')
        .in('status', ['requested', 'confirmed'])
        .lt('starts_at', dayEndIso)
        .gt('ends_at', dayStartIso)
        .order('starts_at', { ascending: true }),
      supabase
        .from('room_blocks')
        .select('id, room_id, starts_at, ends_at, reason')
        .lt('starts_at', dayEndIso)
        .gt('ends_at', dayStartIso),
    ])

  const rooms = roomRows ?? []
  const bookings = bookingRows ?? []
  const blocks = blockRows ?? []

  const requesterIds = [...new Set(bookings.map((row) => row.requested_by))]
  const { data: people } = requesterIds.length
    ? await supabase.from('directory').select('id, full_name').in('id', requesterIds)
    : { data: [] }

  const nameById = new Map<string, string>(
    (people ?? []).map((person) => [person.id, person.full_name]),
  )
  const roomNameById = new Map(rooms.map((room) => [room.id, room.name]))

  // The grid is drawn from the definer directory, but the detail page reads
  // `hall_bookings` through RLS. A block therefore links to its record only
  // when the caller may actually open it; the rest stay plain labels instead of
  // dead links to notFound().
  const bookingIds = [...new Set(bookings.map((row) => row.id))]
  const { data: readableRows } = bookingIds.length
    ? await supabase.from('hall_bookings').select('id').in('id', bookingIds)
    : { data: [] as Array<{ id: string }> }

  const openableIds = new Set((readableRows ?? []).map((row) => row.id))

  const confirmedToday = bookings.filter((row) => row.status === 'confirmed').length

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

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/bookings/new?start=${encodeURIComponent(istInstant(dateKey, 9 * 60))}`}
            className={buttonVariants({ variant: 'primary', size: 'md' })}
          >
            <Plus aria-hidden="true" strokeWidth={1.75} className="size-4" />
            {BOOKING_COPY.bookAction}
          </Link>
          {isDecider ? (
            <Link
              href="/admin/rooms"
              className={buttonVariants({ variant: 'outline', size: 'md' })}
            >
              <DoorOpen aria-hidden="true" strokeWidth={1.75} className="size-4" />
              Rooms &amp; maintenance
            </Link>
          ) : null}
        </div>
      </header>

      <dl className="grid grid-cols-3 gap-3">
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">Today</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">{bookings.length}</dd>
        </div>
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">Confirmed</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">{confirmedToday}</dd>
        </div>
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">Awaiting you</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">
            {canSeePending ? pendingCount : '—'}
          </dd>
        </div>
      </dl>

      {canSeePending && pendingRows.length > 0 ? (
        <section
          aria-labelledby="pending-heading"
          className="rounded-sm border border-gold bg-gold-50/50"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gold/40 px-4 py-2.5">
            <h2 id="pending-heading" className="text-stamp font-normal text-gold-700">
              Waiting on you · {pendingCount}
            </h2>
            <p className="text-[11px] text-ink-500">
              Confirming holds the room; the first decision wins.
            </p>
          </div>

          <ul className="divide-y divide-gold/30">
            {pendingRows.map((row) => (
              <li key={row.id}>
                <Link
                  href={`/bookings/${row.id}`}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 transition-colors duration-150 hover:bg-gold-50"
                >
                  <span className="tnum font-mono text-[11px] text-ink">
                    {bookingDayShortFromKey(istDateKey(row.startsAt))}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                    {row.title}
                    {row.occurrences > 1 ? (
                      <span className="ml-1.5 font-mono text-[10px] text-ink-400">
                        ×{row.occurrences}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-[11px] text-ink-400">
                    {roomNameById.get(row.roomId) ?? 'Room'}
                  </span>
                  <StatusStamp variant={bookingStampVariant('requested')}>
                    {BOOKING_STATUS_LABELS.requested}
                  </StatusStamp>
                  <ArrowRight
                    aria-hidden="true"
                    strokeWidth={1.75}
                    className="size-3.5 text-ink-300"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="flex flex-col gap-3 border-y border-line py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-xs border border-line bg-surface">
            <Link
              href={`/bookings?date=${addIstDays(dateKey, -1)}`}
              aria-label="Previous day"
              className="inline-flex size-8 items-center justify-center text-ink-500 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
            >
              <ChevronLeft aria-hidden="true" strokeWidth={1.75} className="size-4" />
            </Link>
            <Link
              href={`/bookings?date=${addIstDays(dateKey, 1)}`}
              aria-label="Next day"
              className="inline-flex size-8 items-center justify-center border-l border-line text-ink-500 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
            >
              <ChevronRight aria-hidden="true" strokeWidth={1.75} className="size-4" />
            </Link>
          </div>

          <p className="tnum text-[13px] font-medium text-ink">
            {bookingDayFromKey(dateKey)}
          </p>

          <Link
            href="/bookings"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            Today
          </Link>
        </div>

        <form action="/bookings" method="get" className="flex items-center gap-2">
          <label htmlFor="booking-date" className="sr-only">
            Jump to a date
          </label>
          <input
            id="booking-date"
            type="date"
            name="date"
            defaultValue={dateKey}
            className="h-8 rounded-xs border border-line bg-surface px-2 font-mono text-[11px] text-ink"
          />
          <button
            type="submit"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            Go
          </button>
        </form>
      </div>

      {rooms.length === 0 ? (
        <EmptyState
          icon={<DoorOpen aria-hidden="true" className="size-4" />}
          title="No rooms are open"
          description="Ask the office to activate the hall or the seminar room."
        />
      ) : (
        <RoomDayGrid
          rooms={rooms.map((room) => ({
            id: room.id,
            name: room.name,
            capacity: room.capacity,
            bufferMinutes: room.buffer_minutes,
          }))}
          dateKey={dateKey}
          bookings={bookings.map((row) => ({
            id: row.id,
            roomId: row.room_id,
            title: row.title,
            startsAt: row.starts_at,
            endsAt: row.ends_at,
            status: row.status,
            requesterName: nameById.get(row.requested_by) ?? 'A member',
            canOpen: openableIds.has(row.id),
          }))}
          blocks={blocks.map((row) => ({
            id: row.id,
            roomId: row.room_id,
            startsAt: row.starts_at,
            endsAt: row.ends_at,
            reason: row.reason,
          }))}
        />
      )}

      <p className="text-[11px] leading-relaxed text-ink-400">
        A request already holds the slot while it waits. The office and the chair book
        directly; everyone else&apos;s request is approved by the office or their guide,
        whichever acts first.
      </p>
    </div>
  )
}
