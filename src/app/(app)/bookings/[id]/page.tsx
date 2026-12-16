import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { CancelBookingButton } from '@/components/bookings/cancel-button'
import { CompleteBookingButton } from '@/components/bookings/complete-button'
import { BookingDecisionPanel } from '@/components/bookings/decision-panel'
import { OutsiderInvitePanel } from '@/components/bookings/outsider-invite-panel'
import { bookingDay, bookingStamp, bookingTimeRange } from '@/components/bookings/format'
import { BOOKING_STATUS_LABELS, bookingStampVariant } from '@/components/bookings/status'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { hasAnyRole } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'
import { requesterCancelVerdict } from '@/server/services/booking-policy'

export const metadata: Metadata = { title: 'Booking' }

const DECIDERS = ['office', 'chair', 'super_admin'] as const
const ADVISORY = ['prof', 'chair', 'super_admin'] as const

export default async function BookingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await requirePageAccess('/bookings')
  const { id } = await params

  const supabase = await createClient()

  const { data: booking } = await supabase
    .from('hall_bookings')
    .select(
      'id, ref, room_id, requested_by, title, purpose, starts_at, ends_at, status, decided_by, decided_at, decision_note, created_at, recurrence_rule, recurrence_count, parent_booking_id',
    )
    .eq('id', id)
    .maybeSingle()

  if (!booking) notFound()

  const peopleIds = [booking.requested_by]
  if (booking.decided_by) peopleIds.push(booking.decided_by)

  const [{ data: room }, { data: people }] = await Promise.all([
    supabase
      .from('rooms')
      .select('id, name, capacity, buffer_minutes')
      .eq('id', booking.room_id)
      .maybeSingle(),
    supabase
      .from('directory')
      .select('id, full_name, email')
      .in('id', [...new Set(peopleIds)]),
  ])

  // The hold may be the room for a scheduled meeting. Naming it here (and in
  // the decision/cancel text) removes the failure mode where the two records
  // silently disagree.
  const { data: linkedMeeting } = await supabase
    .from('meetings')
    .select('id, title, status')
    .eq('room_booking_id', booking.id)
    .maybeSingle()

  const requester = people?.find((person) => person.id === booking.requested_by)
  const decider = booking.decided_by
    ? people?.find((person) => person.id === booking.decided_by)
    : undefined

  const isActive = session.status === 'active'
  const isDecider = hasAnyRole(session.roles, DECIDERS)

  // A scholar's guide is a second approver; Postgres expresses the same rule in
  // `hall_bookings_update_advisor` (0018).
  let advisesRequester = false
  if (!isDecider && isActive && hasAnyRole(session.roles, ADVISORY)) {
    const { data: assignment } = await supabase
      .from('advisor_assignments')
      .select('id')
      .eq('student_id', booking.requested_by)
      .eq('advisor_id', session.id)
      .eq('status', 'accepted')
      .is('effective_to', null)
      .maybeSingle()
    advisesRequester = assignment !== null
  }

  const canDecide =
    isActive && booking.status === 'requested' && (isDecider || advisesRequester)

  const liveStatus = booking.status === 'requested' || booking.status === 'confirmed'
  const cancelVerdict = requesterCancelVerdict(
    { status: booking.status, startsAt: booking.starts_at },
    new Date().getTime(),
  )
  const isRequester = booking.requested_by === session.id
  const canCancel =
    isActive &&
    ((isDecider && liveStatus) || (isRequester && cancelVerdict.ok))

  const meetingIsLive = linkedMeeting?.status === 'scheduled'
  const autoConfirmed = booking.decided_by === booking.requested_by
  const windowPassed = Date.parse(booking.ends_at) <= new Date().getTime()
  const canComplete =
    isActive &&
    booking.status === 'confirmed' &&
    windowPassed &&
    !meetingIsLive &&
    (isRequester || isDecider)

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

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] text-ink-400">
              {booking.ref ?? booking.id.slice(0, 8)}
            </p>
            <h1 className="mt-1.5 font-display text-3xl leading-tight text-ink">
              {booking.title}
            </h1>
            <p className="tnum mt-1 text-[13px] text-ink-500">
              {bookingDay(booking.starts_at)} ·{' '}
              {bookingTimeRange(booking.starts_at, booking.ends_at)}
            </p>
          </div>
          <StatusStamp variant={bookingStampVariant(booking.status)}>
            {BOOKING_STATUS_LABELS[booking.status]}
          </StatusStamp>
        </div>
      </div>

      <Card>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            <div>
              <dt className="text-stamp text-ink-400">Room</dt>
              <dd className="mt-1 text-[13px] text-ink">
                {room?.name ?? 'Room'}
                {room?.capacity ? (
                  <span className="ml-1.5 text-[11px] text-ink-400">
                    · {room.capacity} seats
                  </span>
                ) : null}
              </dd>
            </div>

            <div>
              <dt className="text-stamp text-ink-400">Window</dt>
              <dd className="tnum mt-1 text-[13px] text-ink">
                {bookingDay(booking.starts_at)} ·{' '}
                {bookingTimeRange(booking.starts_at, booking.ends_at)}
                {booking.parent_booking_id ? (
                  <span className="ml-1.5 text-[11px] text-ink-400">· part of a series</span>
                ) : booking.recurrence_rule !== 'none' && booking.recurrence_count > 1 ? (
                  <span className="ml-1.5 text-[11px] text-ink-400">
                    · {booking.recurrence_count} occurrences, {booking.recurrence_rule}
                  </span>
                ) : null}
              </dd>
            </div>

            <div>
              <dt className="text-stamp text-ink-400">By whom</dt>
              <dd className="mt-1 text-[13px] text-ink">
                {requester?.full_name ?? 'A member'}
                {requester?.email ? (
                  <span className="ml-1.5 text-[11px] text-ink-400">
                    {requester.email}
                  </span>
                ) : null}
              </dd>
            </div>

            <div>
              <dt className="text-stamp text-ink-400">Requested</dt>
              <dd className="tnum mt-1 text-[13px] text-ink">
                {bookingStamp(booking.created_at)}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      {booking.purpose ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Why — reason for booking</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-[13px] leading-relaxed whitespace-pre-line text-ink-600">
              {booking.purpose}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {linkedMeeting ? (
        <div className="border-l-2 border-gold bg-gold-50/50 px-4 py-3 text-[12px] leading-relaxed text-ink-600">
          This hold is the room for{' '}
          <Link href={`/meetings/${linkedMeeting.id}`} className="font-medium underline">
            {linkedMeeting.title}
          </Link>
          {meetingIsLive
            ? '. Cancelling the meeting releases this room; this hold cannot be cancelled on its own.'
            : `, which is ${linkedMeeting.status.replace('_', ' ')}.`}
        </div>
      ) : null}

      {booking.decided_at || booking.decision_note ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {booking.status === 'rejected' ? 'Why this was rejected' : 'Decision'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {booking.decision_note ? (
              <p className="text-[13px] leading-relaxed whitespace-pre-line text-ink-600">
                {booking.decision_note}
              </p>
            ) : null}
            <p className="text-[11px] text-ink-400">
              {autoConfirmed
                ? `${decider?.full_name ?? 'The requester'} · booked directly`
                : (decider?.full_name ?? 'The office')}
              {booking.decided_at ? ` · ${bookingStamp(booking.decided_at)}` : null}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {canDecide ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Decide this request</CardTitle>
            <p className="text-[12px] text-ink-400">
              {meetingIsLive
                ? 'Confirming holds the room for the meeting. A rejection is refused while the meeting is live — cancel the meeting instead. A recurring series is decided as a whole.'
                : 'Confirming holds the room; rejecting frees it immediately. A recurring series is decided as a whole.'}
            </p>
          </CardHeader>
          <CardContent>
            <BookingDecisionPanel id={booking.id} />
          </CardContent>
        </Card>
      ) : null}

      {canCancel ? (
        <div className="border-t border-line pt-5">
          <CancelBookingButton id={booking.id} />
          <p className="mt-2 text-[11px] text-ink-400">
            Cancelling releases the room right away, for every occurrence in a series.
          </p>
        </div>
      ) : null}

      {!canCancel && isRequester && liveStatus ? (
        <p className="border-l-2 border-gold bg-gold-50/50 px-4 py-3 text-[12px] leading-relaxed text-ink-600">
          {meetingIsLive
            ? 'This hold is the room for a scheduled meeting. Cancel the meeting instead; it releases the room in one step.'
            : !cancelVerdict.ok
              ? cancelVerdict.message
              : 'You can cancel this booking from here.'}
        </p>
      ) : null}

      {!canDecide && !canCancel && booking.status === 'requested' ? (
        <p className="border-l-2 border-gold bg-gold-50/50 px-4 py-3 text-[12px] leading-relaxed text-ink-600">
          This request is with the office and, for a scholar, their guide. Whichever
          confirms first holds the room; the other approval becomes moot. A pending
          request already blocks the slot.
        </p>
      ) : null}

      {canComplete ? (
        <div className="border-t border-line pt-5">
          <CompleteBookingButton id={booking.id} />
          <p className="mt-2 text-[11px] text-ink-400">
            The slot has passed. Marking it completed keeps an honest record of the hall;
            it no longer occupies the room.
          </p>
        </div>
      ) : null}

      {booking.status === 'confirmed' &&
      (booking.requested_by === session.id ||
        hasAnyRole(session.roles, ['office', 'chair', 'super_admin'])) ? (
        <OutsiderInvitePanel
          bookingId={booking.id}
          invites={
            (
              await supabase
                .from('booking_invites')
                .select('id, guest_name, guest_email, invite_role, checked_in_at')
                .eq('booking_id', booking.id)
                .order('created_at', { ascending: false })
            ).data ?? []
          }
        />
      ) : null}
    </div>
  )
}
