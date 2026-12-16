import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, Download, ExternalLink, MapPin, Pencil, Users, Video } from 'lucide-react'

import {
  MeetingAttendanceScanner,
  ScannerAssignment,
} from '@/components/meetings/attendance-panel'
import { CancelMeetingButton } from '@/components/meetings/cancel-button'
import { CompleteMeetingButton } from '@/components/meetings/complete-button'
import { MinutesPanel } from '@/components/meetings/minutes-panel'
import { meetingDay, meetingStamp, meetingTimeRange } from '@/components/meetings/format'
import { RsvpButtons } from '@/components/meetings/rsvp-buttons'
import {
  MEETING_RESPONSE_LABELS,
  MEETING_STATUS_LABELS,
  meetingStampVariant,
  responseStampVariant,
} from '@/components/meetings/status'
import { Avatar } from '@/components/ui/avatar'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { env } from '@/lib/env'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Meeting' }

const STAFF = ['office', 'chair', 'super_admin'] as const

function httpHref(value: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.href
  } catch {
    return null
  }
}

export default async function MeetingDetailPage({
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
      'id, ref, title, agenda, room_id, join_url, starts_at, ends_at, status, called_by, scanner_id, room_booking_id, created_at',
    )
    .eq('id', id)
    .maybeSingle()

  if (!meeting) notFound()

  let room: { name: string; capacity: number | null } | null = null
  if (meeting.room_id) {
    const { data } = await supabase
      .from('rooms')
      .select('name, capacity')
      .eq('id', meeting.room_id)
      .maybeSingle()
    room = data
  }

  // A room is only "booked" when the linked hall hold is confirmed. A
  // professor's meeting hold starts as a request, and a rejected hold has left
  // the meeting without a room at all (0059): the page must say so instead of
  // claiming a room the record does not hold.
  const { data: hold } = meeting.room_booking_id
    ? await supabase
        .from('hall_booking_directory')
        .select('id, status')
        .eq('id', meeting.room_booking_id)
        .maybeSingle()
    : { data: null }

  const roomConfirmed = hold?.status === 'confirmed'
  const roomRequested = hold?.status === 'requested'

  const { data: inviteeRows } = await supabase
    .from('meeting_invitees')
    .select('id, user_id, response, responded_at, qr_token, attended_at, attended_by')
    .eq('meeting_id', id)
    .order('created_at', { ascending: true })

  const invitees = inviteeRows ?? []
  const peopleIds = [
    ...new Set([
      meeting.called_by,
      ...(meeting.scanner_id ? [meeting.scanner_id] : []),
      ...invitees.flatMap((invitee) =>
        invitee.attended_by ? [invitee.user_id, invitee.attended_by] : [invitee.user_id],
      ),
    ]),
  ]

  const [{ data: people }, { data: directoryPeople }] = await Promise.all([
    supabase.from('directory').select('id, full_name, email').in('id', peopleIds),
    supabase
      .from('directory')
      .select('id, full_name')
      .order('full_name', { ascending: true })
      .limit(300),
  ])

  const personById = new Map((people ?? []).map((person) => [person.id, person]))
  const organiser = personById.get(meeting.called_by)
  const myInvite = invitees.find((invitee) => invitee.user_id === session.id) ?? null

  const responseCounts = {
    accepted: invitees.filter((invitee) => invitee.response === 'accepted').length,
    tentative: invitees.filter((invitee) => invitee.response === 'tentative').length,
    declined: invitees.filter((invitee) => invitee.response === 'declined').length,
    pending: invitees.filter((invitee) => invitee.response === 'pending').length,
  }

  const joinHref = httpHref(meeting.join_url)
  const now = new Date().getTime()
  const hasEnded = Date.parse(meeting.ends_at) <= now
  const canManage =
    meeting.called_by === session.id || hasAnyRole(session.roles, STAFF)
  const isScanner = meeting.scanner_id === session.id
  const canScan = canManage || isScanner
  const isLive =
    meeting.status === 'scheduled' &&
    Date.parse(meeting.starts_at) <= now &&
    Date.parse(meeting.ends_at) >= now
  const canRsvp = meeting.status === 'scheduled' && myInvite !== null
  const canCancel = meeting.status === 'scheduled' && canManage
  const canExportAttendance =
    meeting.status === 'completed' &&
    (canManage || isScanner || hasAnyRole(session.roles, STAFF))

  const scannerOptions = (directoryPeople ?? [])
    .filter((person) => person.id !== meeting.called_by)
    .map((person) => ({ id: person.id, name: person.full_name }))
    .filter((person, index, all) => all.findIndex((p) => p.id === person.id) === index)

  let myQrDataUrl: string | null = null
  if (isLive && myInvite?.qr_token) {
    const QRCode = (await import('qrcode')).default
    const checkinUrl = `${env.appUrl}/api/checkin?type=meeting&token=${encodeURIComponent(myInvite.qr_token)}`
    myQrDataUrl = await QRCode.toDataURL(checkinUrl, { width: 220, margin: 1 })
  }
  const scannerInvitees = invitees.map((invitee) => ({
    id: invitee.id,
    name: personById.get(invitee.user_id)?.full_name ?? 'Member',
    token: invitee.qr_token,
    attendedAt: invitee.attended_at,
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

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] text-ink-400">
              {meeting.ref ?? meeting.id.slice(0, 8)}
            </p>
            <h1 className="mt-1.5 font-display text-3xl leading-tight text-ink">
              {meeting.title}
            </h1>
            <p className="tnum mt-1 text-[13px] text-ink-500">
              {meetingDay(meeting.starts_at)} ·{' '}
              {meetingTimeRange(meeting.starts_at, meeting.ends_at)}
            </p>
          </div>
          <StatusStamp variant={meetingStampVariant(meeting.status)}>
            {MEETING_STATUS_LABELS[meeting.status]}
          </StatusStamp>
        </div>

        {canManage && meeting.status === 'scheduled' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href={`/meetings/${meeting.id}/edit`}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <Pencil aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              Edit meeting
            </Link>
            <p className="text-[11px] text-ink-400">
              Change the time, room or guest list without cancelling.
            </p>
          </div>
        ) : null}

        {canExportAttendance ? (
          <div className="mt-3">
            <a
              href={`/api/export/meetings/${meeting.id}/attendance`}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <Download aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
              Download attendance Excel
            </a>
          </div>
        ) : null}
      </div>

      <Card>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            <div>
              <dt className="text-stamp text-ink-400">When</dt>
              <dd className="tnum mt-1 text-[13px] text-ink">
                {meetingDay(meeting.starts_at)} ·{' '}
                {meetingTimeRange(meeting.starts_at, meeting.ends_at)}
              </dd>
            </div>

            <div>
              <dt className="text-stamp text-ink-400">Place</dt>
              <dd className="mt-1 flex items-center gap-1.5 text-[13px] text-ink">
                {room && roomConfirmed ? (
                  <>
                    <MapPin
                      aria-hidden="true"
                      className="size-3.5 text-ink-400"
                      strokeWidth={1.75}
                    />
                    {room.name}
                    {room.capacity ? (
                      <span className="text-[11px] text-ink-400">
                        · {room.capacity} seats
                      </span>
                    ) : null}
                  </>
                ) : room && roomRequested ? (
                  <>
                    <MapPin
                      aria-hidden="true"
                      className="size-3.5 text-gold-700"
                      strokeWidth={1.75}
                    />
                    {room.name}
                    <span className="text-[11px] text-gold-700">
                      · room requested, awaiting the office
                    </span>
                  </>
                ) : joinHref ? (
                  <>
                    <Video
                      aria-hidden="true"
                      className="size-3.5 text-ink-400"
                      strokeWidth={1.75}
                    />
                    Online
                  </>
                ) : (
                  <span className="text-ink-500">
                    {meeting.room_booking_id ? 'Room withdrawn' : 'Venue to be confirmed'}
                  </span>
                )}
              </dd>
              {room && !roomConfirmed ? (
                <p className="mt-1 text-[11px] leading-relaxed text-ink-400">
                  The meeting is scheduled, but the room is not confirmed yet. The office
                  decides the request; cancelling the hold clears this room.
                </p>
              ) : null}
            </div>

            <div>
              <dt className="text-stamp text-ink-400">Organiser</dt>
              <dd className="mt-1 text-[13px] text-ink">
                {organiser?.full_name ?? 'A colleague'}
                {organiser?.email ? (
                  <span className="ml-1.5 text-[11px] text-ink-400">
                    {organiser.email}
                  </span>
                ) : null}
              </dd>
            </div>

            <div>
              <dt className="text-stamp text-ink-400">Called</dt>
              <dd className="tnum mt-1 text-[13px] text-ink">
                {meetingStamp(meeting.created_at)}
              </dd>
            </div>

            {meeting.scanner_id ? (
              <div>
                <dt className="text-stamp text-ink-400">Attendance scanner</dt>
                <dd className="mt-1 text-[13px] text-ink">
                  {personById.get(meeting.scanner_id)?.full_name ?? 'Assigned member'}
                </dd>
              </div>
            ) : null}
          </dl>

          {joinHref ? (
            <a
              href={joinHref}
              target="_blank"
              rel="noreferrer noopener"
              className="mt-4 inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink underline underline-offset-4 hover:text-ink-600"
            >
              Join the call
              <ExternalLink aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
            </a>
          ) : null}
        </CardContent>
      </Card>

      {meeting.agenda ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Agenda</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-[13px] leading-relaxed whitespace-pre-line text-ink-600">
              {meeting.agenda}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {isLive && myInvite ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your attendance QR</CardTitle>
            <p className="text-[12px] text-ink-400">
              Show this QR to the organiser or the assigned scanner during the meeting.
            </p>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-5">
            {myQrDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={myQrDataUrl}
                alt="Meeting attendance QR code"
                width={220}
                height={220}
                className="rounded-sm border border-line bg-surface p-2"
              />
            ) : null}
            <div className="space-y-2">
              {myInvite.attended_at ? (
                <StatusStamp variant="approved">Attendance marked</StatusStamp>
              ) : (
                <StatusStamp variant="pending">Not marked yet</StatusStamp>
              )}
              <p className="text-[12px] leading-relaxed text-ink-500">
                {myInvite.attended_at
                  ? `Marked present at ${meetingStamp(myInvite.attended_at)}.`
                  : 'Attendance can only be marked while the meeting is running.'}
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {canManage && meeting.status === 'scheduled' ? (
        <ScannerAssignment
          meetingId={meeting.id}
          currentScannerId={meeting.scanner_id}
          options={scannerOptions}
        />
      ) : null}

      {isLive && canScan ? (
        <MeetingAttendanceScanner invitees={scannerInvitees} />
      ) : null}

      {canRsvp && myInvite ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your reply</CardTitle>
            <p className="text-[12px] text-ink-400">
              The organiser sees your answer against your name.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-2">
              <span className="text-stamp text-ink-400">Current</span>
              <StatusStamp variant={responseStampVariant(myInvite.response)}>
                {MEETING_RESPONSE_LABELS[myInvite.response]}
              </StatusStamp>
            </div>
            <RsvpButtons meetingId={meeting.id} current={myInvite.response} />
          </CardContent>
        </Card>
      ) : null}

      <section aria-labelledby="invitees-heading">
        <div className="flex items-end justify-between gap-3">
          <h2
            id="invitees-heading"
            className="font-display text-xl leading-tight text-ink"
          >
            Invitees
          </h2>
          <p className="text-[11px] text-ink-400">
            {invitees.length} {invitees.length === 1 ? 'person' : 'people'}
          </p>
        </div>

        {invitees.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-500">
            <span className="tnum">{responseCounts.accepted} accepted</span>
            <span className="tnum">{responseCounts.tentative} tentative</span>
            <span className="tnum">{responseCounts.declined} declined</span>
            <span className="tnum">{responseCounts.pending} awaiting a reply</span>
          </div>
        ) : null}

        <div className="mt-3 overflow-hidden rounded-sm border border-line bg-surface">
          {invitees.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-6 text-[12px] text-ink-400">
              <Users aria-hidden="true" className="size-4" strokeWidth={1.75} />
              No invitees on this meeting.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {invitees.map((invitee) => {
                const person = personById.get(invitee.user_id)
                const name = person?.full_name ?? 'A colleague'
                const isMe = invitee.user_id === session.id

                return (
                  <li key={invitee.id} className="flex items-center gap-3 px-4 py-3">
                    <Avatar name={name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] text-ink">
                        {name}
                        {isMe ? (
                          <span className="ml-1.5 text-[10px] tracking-wide text-gold-700 uppercase">
                            you
                          </span>
                        ) : null}
                      </p>
                      {person?.email ? (
                        <p className="truncate text-[11px] text-ink-400">
                          {person.email}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <StatusStamp variant={responseStampVariant(invitee.response)}>
                        {MEETING_RESPONSE_LABELS[invitee.response]}
                      </StatusStamp>
                      {invitee.attended_at ? (
                        <StatusStamp variant="approved">Present</StatusStamp>
                      ) : canScan && hasEnded ? (
                        <StatusStamp variant="neutral">Not marked</StatusStamp>
                      ) : null}
                      {invitee.responded_at ? (
                        <span className="text-[10px] text-ink-400">
                          {meetingStamp(invitee.responded_at)}
                        </span>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>

      {meeting.status === 'cancelled' ? (
        <p className="border-l-2 border-line bg-paper px-4 py-3 text-[12px] leading-relaxed text-ink-500">
          This meeting was cancelled. The record is kept for reference.
        </p>
      ) : null}

      {meeting.status === 'completed' ? (
        <p className="border-l-2 border-line bg-paper px-4 py-3 text-[12px] leading-relaxed text-ink-500">
          This meeting has taken place and is closed. Its minutes stay below and can
          still be filed or corrected.
        </p>
      ) : null}

      {canCancel ? (
        <div className="border-t border-line pt-5">
          <CancelMeetingButton id={meeting.id} />
          <p className="mt-2 text-[11px] text-ink-400">
            Cancelling closes the meeting for everyone on the invitee list.
          </p>
        </div>
      ) : null}

      {canManage && meeting.status === 'scheduled' && hasEnded ? (
        <div className="border-t border-line pt-5">
          <CompleteMeetingButton id={meeting.id} />
          <p className="mt-2 text-[11px] text-ink-400">
            The meeting has ended. Marking it completed closes the record and its hall
            hold; minutes can still be filed afterwards.
          </p>
        </div>
      ) : null}

      <MinutesPanel
        meetingId={meeting.id}
        viewerId={session.id}
        canSubmit={
          meeting.status !== 'cancelled' &&
          hasEnded &&
          (Boolean(myInvite) ||
            meeting.called_by === session.id ||
            hasAnyRole(session.roles, ['prof', 'chair', 'office', 'super_admin']))
        }
        submitHint={
          meeting.status === 'cancelled'
            ? 'This meeting was cancelled; there are no minutes to file.'
            : !hasEnded
              ? 'Minutes can be filed once the meeting has taken place.'
              : 'Only participants of this meeting can file its minutes.'
        }
        canApprove={
          meeting.called_by === session.id ||
          hasAnyRole(session.roles, ['chair', 'office', 'super_admin'])
        }
        entries={
          (
            await supabase
              .from('meeting_minutes')
              .select(
                'id, summary, decisions, action_items, status, approval_note, submitted_by, version, revises_id, created_at',
              )
              .eq('meeting_id', meeting.id)
              .order('version', { ascending: false })
          ).data ?? []
        }
      />
    </div>
  )
}
