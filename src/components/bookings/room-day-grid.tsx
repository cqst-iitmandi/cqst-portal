import Link from 'next/link'

import {
  bookingTime,
  bookingTimeRange,
  istDateKeyMs,
  istInstant,
} from '@/components/bookings/format'
import { cn } from '@/lib/utils'
import type { HallBookingStatus } from '@/types/database'

/** The hall opens at 08:00 and closes at 21:00 IST. */
const GRID_START_MINUTES = 8 * 60
const GRID_END_MINUTES = 21 * 60
const HOUR_HEIGHT = 52
const BODY_HEIGHT = ((GRID_END_MINUTES - GRID_START_MINUTES) / 60) * HOUR_HEIGHT

export interface RoomDayRoom {
  id: string
  name: string
  capacity: number | null
  bufferMinutes: number
}

export interface RoomDayBooking {
  id: string
  roomId: string
  title: string
  startsAt: string
  endsAt: string
  status: HallBookingStatus
  requesterName: string
  /** False when the viewer may not read this record through RLS. */
  canOpen: boolean
}

export interface RoomDayBlock {
  id: string
  roomId: string
  startsAt: string
  endsAt: string
  reason: string
}

export interface RoomDayGridProps {
  rooms: ReadonlyArray<RoomDayRoom>
  dateKey: string
  bookings: ReadonlyArray<RoomDayBooking>
  blocks: ReadonlyArray<RoomDayBlock>
}

interface Position {
  top: number
  height: number
}

function positionOf(startsAt: string, endsAt: string, dateKey: string): Position | null {
  const dayStart = istDateKeyMs(dateKey)
  const gridStart = dayStart + GRID_START_MINUTES * 60_000
  const gridEnd = dayStart + GRID_END_MINUTES * 60_000

  const rawStart = Date.parse(startsAt)
  const rawEnd = Date.parse(endsAt)
  if (Number.isNaN(rawStart) || Number.isNaN(rawEnd)) return null

  const start = Math.max(rawStart, gridStart)
  const end = Math.min(rawEnd, gridEnd)
  if (end <= start) return null

  const startMinutes = (start - dayStart) / 60_000
  const duration = (end - start) / 60_000

  return {
    top: ((startMinutes - GRID_START_MINUTES) / 60) * HOUR_HEIGHT,
    height: Math.max((duration / 60) * HOUR_HEIGHT, 16),
  }
}

function bookingClass(status: HallBookingStatus): string {
  if (status === 'confirmed') return 'border-ink bg-ink text-paper'
  if (status === 'requested') return 'border-gold border-dashed bg-gold-50 text-ink'
  if (status === 'completed') return 'border-line bg-ink-100 text-ink-600'
  return 'border-line bg-paper text-ink-500'
}

function hours(): number[] {
  const values: number[] = []
  for (let hour = 8; hour <= 21; hour += 1) values.push(hour)
  return values
}

export function RoomDayGrid({ rooms, dateKey, bookings, blocks }: RoomDayGridProps) {
  const slots = hours()

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-sm border border-line bg-surface">
        <div
          className="grid"
          style={{
            gridTemplateColumns: `2.5rem repeat(${rooms.length}, minmax(0, 1fr))`,
            minWidth: `${rooms.length * 9 + 2.5}rem`,
          }}
        >
          <div className="border-b border-line bg-paper/70" />
          {rooms.map((room) => (
            <div
              key={room.id}
              className="min-w-0 border-b border-l border-line bg-paper/70 px-1.5 py-2"
            >
              <p className="truncate text-[11px] font-medium text-ink">{room.name}</p>
              <p className="tnum truncate text-[9px] text-ink-400">
                {room.capacity ? `${room.capacity} seats · ` : ''}
                {room.bufferMinutes} min gap
              </p>
            </div>
          ))}

          <div className="relative" style={{ height: BODY_HEIGHT }}>
            {slots.map((hour, index) => (
              <div
                key={hour}
                className="absolute right-1 -translate-y-1/2 font-mono text-[9px] text-ink-400"
                style={{ top: index * HOUR_HEIGHT }}
              >
                {String(hour).padStart(2, '0')}:00
              </div>
            ))}
          </div>

          {rooms.map((room) => {
            const roomBookings = bookings.filter((booking) => booking.roomId === room.id)
            const roomBlocks = blocks.filter((block) => block.roomId === room.id)

            return (
              <div
                key={room.id}
                role="group"
                className="relative border-l border-line"
                style={{ height: BODY_HEIGHT }}
                aria-label={`${room.name} on ${dateKey}`}
              >
                {/* Free hour slots sit underneath the blocks and open the form
                    already carrying the room, date and window. */}
                {slots.slice(0, -1).map((hour, index) => {
                  const start = istInstant(dateKey, hour * 60)
                  const end = istInstant(dateKey, (hour + 1) * 60)
                  return (
                    <Link
                      key={`${room.id}-${hour}`}
                      href={`/bookings/new?room=${room.id}&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`}
                      aria-label={`Book ${room.name} from ${String(hour).padStart(2, '0')}:00 to ${String(hour + 1).padStart(2, '0')}:00`}
                      className="absolute inset-x-0 z-0 border-t border-line/60 transition-colors duration-150 hover:bg-gold-50/70"
                      style={{ top: index * HOUR_HEIGHT, height: HOUR_HEIGHT }}
                    />
                  )
                })}

                <div
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 z-0 border-t border-line"
                />

                {roomBlocks.map((block) => {
                  const position = positionOf(block.startsAt, block.endsAt, dateKey)
                  if (!position) return null
                  return (
                    <div
                      key={`block-${block.id}`}
                      className="absolute inset-x-0.5 z-10 overflow-hidden rounded-xs border border-line-strong bg-paper px-1 py-0.5 text-[9px] leading-tight text-ink-500"
                      style={{ top: position.top, height: position.height }}
                    >
                      <span className="block truncate font-medium">Blocked</span>
                      <span className="block truncate text-ink-400">{block.reason}</span>
                    </div>
                  )
                })}

                {roomBookings.map((booking) => {
                  const position = positionOf(booking.startsAt, booking.endsAt, dateKey)
                  if (!position) return null

                  const className = cn(
                    'absolute inset-x-0.5 z-20 overflow-hidden rounded-xs border px-1 py-0.5 text-[9px] leading-tight transition-opacity duration-150 hover:opacity-90',
                    bookingClass(booking.status),
                  )
                  const title = `${booking.title} · ${bookingTimeRange(booking.startsAt, booking.endsAt)}`
                  const body = (
                    <>
                      <span className="tnum block truncate font-mono text-[8px] opacity-85">
                        {bookingTime(booking.startsAt)}–{bookingTime(booking.endsAt)}
                        {booking.status === 'requested' ? ' · requested' : ''}
                      </span>
                      <span className="block truncate font-medium">{booking.title}</span>
                      {position.height > 34 ? (
                        <span className="block truncate text-[8px] opacity-75">
                          {booking.requesterName}
                        </span>
                      ) : null}
                    </>
                  )

                  // A block the viewer cannot read through RLS gets no link: a
                  // dead link to notFound() looks like a broken calendar.
                  if (!booking.canOpen) {
                    return (
                      <div
                        key={booking.id}
                        title={title}
                        className={className}
                        style={{ top: position.top, height: position.height }}
                      >
                        {body}
                      </div>
                    )
                  }

                  return (
                    <Link
                      key={booking.id}
                      href={`/bookings/${booking.id}`}
                      title={title}
                      className={className}
                      style={{ top: position.top, height: position.height }}
                    >
                      {body}
                    </Link>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[10px] text-ink-500">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-xs bg-ink" />
          Confirmed
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-xs border border-dashed border-gold bg-gold-50"
          />
          Awaiting approval
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-xs border border-line-strong bg-paper"
          />
          Blocked
        </span>
        <span className="text-ink-400">Tap a free hour to book it.</span>
      </div>
    </div>
  )
}
