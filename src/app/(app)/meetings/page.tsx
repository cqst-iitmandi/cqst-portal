import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, CalendarClock, CalendarDays, MapPin, Plus, Users, Video } from 'lucide-react'

import { MEETING_COPY } from '@/components/meetings/copy'
import {
  meetingDay,
  meetingDayShort,
  meetingTimeRange,
} from '@/components/meetings/format'
import {
  MEETING_RESPONSE_LABELS,
  MEETING_STATUS_LABELS,
  meetingStampVariant,
  responseStampVariant,
} from '@/components/meetings/status'
import { buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'
import type { MeetingResponse, MeetingRow, MeetingStatus } from '@/types/database'

export const metadata: Metadata = { title: 'Meetings' }

const CALLERS = ['prof', 'chair', 'office', 'super_admin'] as const

const MEETING_COLUMNS =
  'id, title, starts_at, ends_at, status, room_id, room_booking_id, join_url, called_by'

type MeetingSource = Pick<
  MeetingRow,
  | 'id'
  | 'title'
  | 'starts_at'
  | 'ends_at'
  | 'status'
  | 'room_id'
  | 'room_booking_id'
  | 'join_url'
  | 'called_by'
>

interface MeetingItem {
  id: string
  title: string
  startsAt: string
  endsAt: string
  status: MeetingStatus
  roomId: string | null
  roomBookingId: string | null
  joinUrl: string | null
  organiserName: string
  organiser: boolean
  response: MeetingResponse | null
}

export default async function MeetingsPage() {
  const session = await requirePageAccess('/meetings')
  const supabase = await createClient()
  const canCall = hasAnyRole(session.roles, CALLERS)

  const [{ data: calledData }, { data: inviteRows }, { data: roomRows }, { data: myGroup }] =
    await Promise.all([
      supabase.from('meetings').select(MEETING_COLUMNS).eq('called_by', session.id),
      supabase
        .from('meeting_invitees')
        .select('meeting_id, response')
        .eq('user_id', session.id),
      supabase.from('rooms').select('id, name').order('name'),
      hasAnyRole(session.roles, ['prof', 'chair'])
        ? supabase
            .from('prof_groups')
            .select('id')
            .eq('advisor_id', session.id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ])

  const called = calledData ?? []
  const responseByMeeting = new Map<string, MeetingResponse>(
    (inviteRows ?? []).map((row) => [row.meeting_id, row.response]),
  )

  const calledIds = new Set(called.map((meeting) => meeting.id))
  const invitedIds = [...responseByMeeting.keys()].filter((id) => !calledIds.has(id))

  let invited: MeetingSource[] = []
  if (invitedIds.length > 0) {
    const { data } = await supabase
      .from('meetings')
      .select(MEETING_COLUMNS)
      .in('id', invitedIds)
    invited = data ?? []
  }

  const sourceRows: MeetingSource[] = [...called, ...invited]

  const organiserIds = [...new Set(sourceRows.map((meeting) => meeting.called_by))]
  const { data: people } = organiserIds.length
    ? await supabase.from('directory').select('id, full_name').in('id', organiserIds)
    : { data: [] }

  const nameById = new Map<string, string>(
    (people ?? []).map((person) => [person.id, person.full_name]),
  )
  const roomNameById = new Map<string, string>(
    (roomRows ?? []).map((room) => [room.id, room.name]),
  )

  // A meeting only *has* a room once the linked hold is confirmed. A requested
  // hold is still with the office, and a withdrawn one is gone.
  const holdIds = [
    ...new Set(
      sourceRows
        .map((meeting) => meeting.room_booking_id)
        .filter((id): id is string => typeof id === 'string'),
    ),
  ]

  const { data: holdRows } = holdIds.length
    ? await supabase
        .from('hall_booking_directory')
        .select('id, status')
        .in('id', holdIds)
    : { data: [] as Array<{ id: string; status: string }> }

  const holdStatusById = new Map((holdRows ?? []).map((row) => [row.id, row.status]))

  const items: MeetingItem[] = sourceRows.map((meeting) => ({
    id: meeting.id,
    title: meeting.title,
    startsAt: meeting.starts_at,
    endsAt: meeting.ends_at,
    status: meeting.status,
    roomId: meeting.room_id,
    roomBookingId: meeting.room_booking_id,
    joinUrl: meeting.join_url,
    organiserName: nameById.get(meeting.called_by) ?? 'a colleague',
    organiser: meeting.called_by === session.id,
    response: responseByMeeting.get(meeting.id) ?? null,
  }))

  function placeOf(item: MeetingItem): string {
    if (item.roomId) {
      const name = roomNameById.get(item.roomId) ?? 'Room'
      const holdStatus = item.roomBookingId
        ? holdStatusById.get(item.roomBookingId)
        : null
      return holdStatus === 'requested' ? `${name} · room requested` : name
    }
    if (item.roomBookingId) return MEETING_COPY.roomWithdrawn
    if (item.joinUrl) return MEETING_COPY.online
    return MEETING_COPY.placeTbc
  }

  const now = new Date().getTime()
  const isLive = (item: MeetingItem) =>
    item.status === 'scheduled' && Date.parse(item.endsAt) >= now

  const upcoming = items
    .filter(isLive)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
  const past = items
    .filter((item) => !isLive(item))
    .sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt))

  const next = upcoming[0] ?? null
  const later = upcoming.slice(1)

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{MEETING_COPY.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {MEETING_COPY.title}
          </h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            {MEETING_COPY.description}
          </p>
        </div>

        {canCall ? (
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/calendar?view=agenda"
              className={buttonVariants({ variant: 'outline', size: 'md' })}
            >
              <CalendarDays aria-hidden="true" strokeWidth={1.75} className="size-4" />
              Calendar
            </Link>
            {myGroup ? (
              <Link
                href="/meetings/new?group=1"
                className={buttonVariants({ variant: 'outline', size: 'md' })}
              >
                <Users aria-hidden="true" strokeWidth={1.75} className="size-4" />
                Call with my group
              </Link>
            ) : null}
            <Link
              href="/meetings/new"
              className={buttonVariants({ variant: 'primary', size: 'md' })}
            >
              <Plus aria-hidden="true" strokeWidth={1.75} className="size-4" />
              {MEETING_COPY.callAction}
            </Link>
          </div>
        ) : (
          <p className="max-w-[14rem] text-right text-[11px] leading-relaxed text-ink-400">
            Meetings are called by faculty and staff.
          </p>
        )}
      </header>

      {items.length === 0 ? (
        <EmptyState
          icon={<CalendarClock aria-hidden="true" className="size-4" />}
          title={MEETING_COPY.emptyTitle}
          description={MEETING_COPY.emptyDescription}
        />
      ) : null}

      {next ? (
        <Card className="border-l-2 border-l-gold">
          <div className="flex flex-col gap-4 px-5 py-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-stamp text-gold-700">{MEETING_COPY.nextLabel}</p>
              <Link
                href={`/meetings/${next.id}`}
                className="mt-1.5 block font-display text-xl leading-snug text-ink hover:underline hover:underline-offset-4"
              >
                {next.title}
              </Link>
              <p className="tnum mt-1 text-[12px] text-ink-500">
                {meetingDay(next.startsAt)} ·{' '}
                {meetingTimeRange(next.startsAt, next.endsAt)}
              </p>
              <p className="mt-1 flex items-center gap-1.5 text-[11px] text-ink-400">
                {next.joinUrl && !next.roomId ? (
                  <Video aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
                ) : (
                  <MapPin aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
                )}
                {placeOf(next)}
                {next.organiser ? ' · you called it' : ` · ${next.organiserName}`}
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-3">
              {next.organiser ? (
                <span className="text-[10px] tracking-wide text-gold-700 uppercase">
                  Organiser
                </span>
              ) : next.response ? (
                <StatusStamp variant={responseStampVariant(next.response)}>
                  {MEETING_RESPONSE_LABELS[next.response]}
                </StatusStamp>
              ) : null}

              <Link
                href={`/meetings/${next.id}`}
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                Open
                <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              </Link>
            </div>
          </div>
        </Card>
      ) : null}

      {later.length > 0 ? (
        <MeetingSection id="later" heading="Later" items={later} placeOf={placeOf} />
      ) : null}

      {past.length > 0 ? (
        <MeetingSection
          id="past"
          heading="Past and closed"
          items={past}
          placeOf={placeOf}
        />
      ) : null}
    </div>
  )
}

function MeetingSection({
  id,
  heading,
  items,
  placeOf,
}: {
  id: string
  heading: string
  items: ReadonlyArray<MeetingItem>
  placeOf: (item: MeetingItem) => string
}) {
  return (
    <section aria-labelledby={`meetings-${id}`}>
      <h2 id={`meetings-${id}`} className="font-display text-xl leading-tight text-ink">
        {heading}
      </h2>

      <div className="mt-3 overflow-hidden rounded-sm border border-line bg-surface">
        <ul className="divide-y divide-line">
          {items.map((item) => (
            <li key={item.id}>
              <Link
                href={`/meetings/${item.id}`}
                className="flex flex-col gap-2 px-4 py-3.5 transition-colors duration-150 hover:bg-paper/70 sm:flex-row sm:items-center sm:gap-5"
              >
                <div className="w-[8.5rem] shrink-0">
                  <p className="text-[11px] text-ink-500">
                    {meetingDayShort(item.startsAt)}
                  </p>
                  <p className="tnum font-mono text-[12px] text-ink">
                    {meetingTimeRange(item.startsAt, item.endsAt)}
                  </p>
                </div>

                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">
                    {item.title}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-ink-400">
                    {placeOf(item)}
                    {item.organiser
                      ? ' · you called it'
                      : ` · called by ${item.organiserName}`}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  {item.status !== 'scheduled' ? (
                    <StatusStamp variant={meetingStampVariant(item.status)}>
                      {MEETING_STATUS_LABELS[item.status]}
                    </StatusStamp>
                  ) : item.organiser ? (
                    <span className="text-[10px] tracking-wide text-gold-700 uppercase">
                      Organiser
                    </span>
                  ) : item.response ? (
                    <StatusStamp variant={responseStampVariant(item.response)}>
                      {MEETING_RESPONSE_LABELS[item.response]}
                    </StatusStamp>
                  ) : null}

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
  )
}
