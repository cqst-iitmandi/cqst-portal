import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, CalendarX, DoorOpen } from 'lucide-react'

import { bookingDay, bookingTimeRange, toDateTimeLocalValue } from '@/components/bookings/format'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import {
  blockRoomAction,
  createRoomAction,
  deleteRoomBlockAction,
  updateRoomAction,
} from '@/server/actions/bookings'

export const metadata: Metadata = { title: 'Rooms & maintenance' }

/** Codes returned by the room actions, mapped to sentences here. */
const ERRORS: Record<string, string> = {
  forbidden: 'Only the office or the chair can change the room inventory.',
  duplicate: 'A room with that name already exists.',
  invalid: 'Check the room name, capacity and turnaround.',
  'invalid-reason': 'Give the maintenance block a reason of at least 3 characters.',
  'invalid-window': 'Choose a start and an end, with the end after the start.',
  past: 'A maintenance block cannot start in the past.',
  'room-inactive': 'That room is out of service; reactivate it before blocking it.',
  overlap: 'A live booking or another block already occupies that window.',
  'not-found': 'That room or block could not be found.',
  failed: 'That change could not be saved. Try again.',
}

const NOTICES: Record<string, string> = {
  'room-created': 'Room added.',
  'room-updated': 'Room updated.',
  'block-created': 'Maintenance block created.',
  'block-removed': 'Maintenance block removed.',
}

export default async function RoomsAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string; detail?: string }>
}) {
  const session = await requirePageAccess('/admin/rooms')
  if (!session) notFound()

  const params = await searchParams
  const error = params.error ? (ERRORS[params.error] ?? ERRORS['failed']) : null
  const notice = params.ok ? (NOTICES[params.ok] ?? null) : null

  const supabase = await createClient()
  const nowMs = new Date().getTime()
  const nowIso = new Date(nowMs).toISOString()
  const laterIso = new Date(nowMs + 2 * 60 * 60 * 1000).toISOString()

  const [{ data: roomRows }, { data: blockRows }] = await Promise.all([
    supabase
      .from('rooms')
      .select('id, name, capacity, buffer_minutes, active')
      .order('name'),
    supabase
      .from('room_blocks')
      .select('id, room_id, starts_at, ends_at, reason')
      .gte('ends_at', nowIso)
      .order('starts_at', { ascending: true })
      .limit(30),
  ])

  const rooms = roomRows ?? []
  const blocks = blockRows ?? []
  const roomNameById = new Map(rooms.map((room) => [room.id, room.name]))

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/bookings"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Hall booking
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-stamp text-gold-700">Hall booking</p>
            <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
              Rooms &amp; maintenance
            </h1>
            <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
              Add a room, change its capacity or turnaround, take it out of service, or
              block it for maintenance. Every window is checked against live bookings
              before it is saved.
            </p>
          </div>
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-4 py-3 text-[12px] leading-relaxed text-danger"
        >
          {error}
          {params.detail ? ` ${params.detail}` : ''}
        </p>
      ) : null}

      {notice ? (
        <p className="border-l-2 border-success bg-success-soft/50 px-4 py-3 text-[12px] leading-relaxed text-success">
          {notice}
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          <section aria-labelledby="rooms-heading">
            <h2 id="rooms-heading" className="font-display text-xl leading-tight text-ink">
              Rooms
            </h2>

            <div className="mt-3 space-y-3">
              {rooms.length === 0 ? (
                <p className="rounded-sm border border-line bg-surface px-4 py-6 text-[12px] text-ink-400">
                  <DoorOpen aria-hidden="true" className="mr-1.5 inline size-4" />
                  No rooms yet. Add the first one on the right.
                </p>
              ) : (
                rooms.map((room) => (
                  <Card key={room.id}>
                    <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-base">{room.name}</CardTitle>
                      <StatusStamp variant={room.active ? 'approved' : 'neutral'}>
                        {room.active ? 'Bookable' : 'Out of service'}
                      </StatusStamp>
                    </CardHeader>
                    <CardContent>
                      <form action={updateRoomAction} className="grid gap-3 sm:grid-cols-4">
                        <input type="hidden" name="roomId" value={room.id} />
                        <Field id={`name-${room.id}`} label="Name">
                          <Input
                            id={`name-${room.id}`}
                            name="name"
                            defaultValue={room.name}
                            required
                          />
                        </Field>
                        <Field id={`capacity-${room.id}`} label="Seats">
                          <Input
                            id={`capacity-${room.id}`}
                            name="capacity"
                            type="number"
                            min={0}
                            defaultValue={room.capacity ?? ''}
                          />
                        </Field>
                        <Field
                          id={`buffer-${room.id}`}
                          label="Turnaround (min)"
                          hint="Gap required after a booking."
                        >
                          <Input
                            id={`buffer-${room.id}`}
                            name="bufferMinutes"
                            type="number"
                            min={0}
                            max={240}
                            defaultValue={room.buffer_minutes}
                            required
                          />
                        </Field>
                        <div className="flex flex-col justify-end gap-2">
                          <label className="inline-flex items-center gap-2 text-[12px] text-ink">
                            <input
                              type="checkbox"
                              name="active"
                              defaultChecked={room.active}
                              className="size-3.5 accent-ink"
                            />
                            Bookable
                          </label>
                          <Button type="submit" size="sm" variant="outline">
                            Save room
                          </Button>
                        </div>
                      </form>
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          </section>

          <section aria-labelledby="blocks-heading">
            <h2 id="blocks-heading" className="font-display text-xl leading-tight text-ink">
              Upcoming maintenance
            </h2>
            <p className="mt-1 text-[12px] text-ink-500">
              A block is treated exactly like a confirmed booking: nobody can book over it.
            </p>

            <div className="mt-3 overflow-hidden rounded-sm border border-line bg-surface">
              {blocks.length === 0 ? (
                <p className="px-4 py-6 text-[12px] text-ink-400">
                  <CalendarX aria-hidden="true" className="mr-1.5 inline size-4" />
                  No room is blocked.
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {blocks.map((block) => (
                    <li
                      key={block.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5"
                    >
                      <span className="tnum font-mono text-[11px] text-ink">
                        {bookingDay(block.starts_at)}
                      </span>
                      <span className="tnum text-[11px] text-ink-500">
                        {bookingTimeRange(block.starts_at, block.ends_at)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                        {block.reason}
                      </span>
                      <span className="text-[11px] text-ink-400">
                        {roomNameById.get(block.room_id) ?? 'Room'}
                      </span>
                      <form action={deleteRoomBlockAction}>
                        <input type="hidden" name="blockId" value={block.id} />
                        <Button type="submit" size="sm" variant="outline">
                          Remove
                        </Button>
                      </form>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>

        <div className="space-y-6 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Add a room</CardTitle>
            </CardHeader>
            <CardContent>
              <form action={createRoomAction} className="space-y-3">
                <Field id="new-room-name" label="Name" required>
                  <Input
                    id="new-room-name"
                    name="name"
                    placeholder="Committee Room"
                    required
                  />
                </Field>
                <Field id="new-room-capacity" label="Seats">
                  <Input id="new-room-capacity" name="capacity" type="number" min={0} />
                </Field>
                <Field
                  id="new-room-buffer"
                  label="Turnaround (min)"
                  hint="Default 15."
                >
                  <Input
                    id="new-room-buffer"
                    name="bufferMinutes"
                    type="number"
                    min={0}
                    max={240}
                    defaultValue={15}
                    required
                  />
                </Field>
                <Button type="submit" size="sm" variant="primary">
                  Add room
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Block a room</CardTitle>
            </CardHeader>
            <CardContent>
              <form action={blockRoomAction} className="space-y-3">
                <Field id="block-room" label="Room" required>
                  <select
                    id="block-room"
                    name="roomId"
                    required
                    className="h-10 w-full rounded-xs border border-line bg-surface px-3 text-sm text-ink"
                  >
                    {rooms
                      .filter((room) => room.active)
                      .map((room) => (
                        <option key={room.id} value={room.id}>
                          {room.name}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field id="block-start" label="Starts" required>
                  <Input
                    id="block-start"
                    name="startsAt"
                    type="datetime-local"
                    defaultValue={toDateTimeLocalValue(nowIso)}
                    required
                  />
                </Field>
                <Field id="block-end" label="Ends" required>
                  <Input
                    id="block-end"
                    name="endsAt"
                    type="datetime-local"
                    defaultValue={toDateTimeLocalValue(laterIso)}
                    required
                  />
                </Field>
                <Field id="block-reason" label="Reason" required>
                  <Input
                    id="block-reason"
                    name="reason"
                    placeholder="Floor polishing"
                    required
                  />
                </Field>
                <Button type="submit" size="sm" variant="outline">
                  Block the window
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}
