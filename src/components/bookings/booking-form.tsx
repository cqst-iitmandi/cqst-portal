'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarCheck, Clock } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { createBooking } from '@/server/actions/bookings'
import {
  checkBooking,
  type BookingWindow,
} from '@/server/services/booking-policy'

import {
  bookingDayShort,
  bookingDurationMinutes,
  bookingTimeRange,
  isoFromLocalInput,
  toDateTimeLocalValue,
} from './format'
import { evaluateSlot, HALL_UTC_OFFSET_MINUTES } from './policy'
import {
  expandRecurrence,
  MAX_OCCURRENCES,
  type RecurrenceRule,
} from './recurrence'

export interface BookingRoomOption {
  id: string
  name: string
  capacity: number | null
  bufferMinutes: number
}

export interface BookingFormProps {
  rooms: ReadonlyArray<BookingRoomOption>
  /** Live windows for every room, so the clash check runs before the write. */
  existing: ReadonlyArray<BookingWindow>
  /** Prefills a slot clicked on the room × day grid. */
  initial?: {
    roomId?: string
    startsAt?: string
    endsAt?: string
  }
  /** Staff roles skip the approval queue. */
  autoConfirm?: boolean
  /** Name of the signed-in person the booking is recorded under. */
  bookerName?: string
}

export function BookingForm({
  rooms,
  existing,
  initial,
  autoConfirm = false,
  bookerName,
}: BookingFormProps) {
  const router = useRouter()

  const initialRoom =
    initial?.roomId && rooms.some((room) => room.id === initial.roomId)
      ? initial.roomId
      : (rooms[0]?.id ?? '')

  const [roomId, setRoomId] = useState(initialRoom)
  const [title, setTitle] = useState('')
  const [purpose, setPurpose] = useState('')
  const [start, setStart] = useState(
    initial?.startsAt ? toDateTimeLocalValue(initial.startsAt) : '',
  )
  const [end, setEnd] = useState(
    initial?.endsAt ? toDateTimeLocalValue(initial.endsAt) : '',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [recurrenceRule, setRecurrenceRule] = useState<RecurrenceRule>('none')
  const [recurrenceCount, setRecurrenceCount] = useState(1)

  const room = rooms.find((item) => item.id === roomId) ?? null
  const startsAt = isoFromLocalInput(start)
  const endsAt = isoFromLocalInput(end)

  const roomHint = room
    ? [
        room.capacity ? `${room.capacity} seats` : null,
        `${room.bufferMinutes} min turnaround`,
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined

  const preview = useMemo(() => {
    if (!room || !startsAt || !endsAt) return null
    if (Date.parse(endsAt) <= Date.parse(startsAt)) return null
    return evaluateSlot(
      { roomId: room.id, startsAt, endsAt },
      existing,
      room.bufferMinutes,
    )
  }, [room, startsAt, endsAt, existing])

  const duration = startsAt && endsAt ? bookingDurationMinutes(startsAt, endsAt) : null

  // A repeat only makes sense with a repeat pattern; keep the pair consistent.
  const effectiveCount = recurrenceRule === 'none' ? 1 : recurrenceCount

  const seriesConflict = (() => {
    if (!room || !startsAt || !endsAt) return null
    if (recurrenceRule === 'none' || effectiveCount <= 1) return null
    if (Date.parse(endsAt) <= Date.parse(startsAt)) return null

    const occurrences = expandRecurrence({
      startsAt,
      endsAt,
      rule: recurrenceRule,
      count: effectiveCount,
    })

    for (let index = 0; index < occurrences.length; index += 1) {
      const occurrence = occurrences[index]
      if (!occurrence) continue

      const verdict = checkBooking(
        { roomId: room.id, startsAt: occurrence.startsAt, endsAt: occurrence.endsAt },
        existing,
        {
          bufferMinutes: room.bufferMinutes,
          timeZoneOffsetMinutes: HALL_UTC_OFFSET_MINUTES,
        },
      )

      if (!verdict.ok) {
        return {
          index,
          total: occurrences.length,
          occurrence,
          message: verdict.conflict.message,
        }
      }
    }

    return null
  })()

  function applySuggestion(slot: { startsAt: string; endsAt: string }) {
    setStart(toDateTimeLocalValue(slot.startsAt))
    setEnd(toDateTimeLocalValue(slot.endsAt))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)

    if (!room) {
      setError('Choose a room.')
      return
    }
    if (!startsAt || !endsAt) {
      setError('Enter a start and end time.')
      return
    }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      setError('The end time must be after the start time.')
      return
    }

    setBusy(true)
    try {
      const formData = new FormData()
      formData.set('roomId', room.id)
      formData.set('title', title)
      formData.set('purpose', purpose)
      formData.set('startsAt', startsAt)
      formData.set('endsAt', endsAt)
      formData.set('recurrenceRule', recurrenceRule)
      formData.set('recurrenceCount', String(effectiveCount))

      const result = await createBooking(formData)
      if (!result.ok) {
        setError(result.message)
        return
      }

      router.push(`/bookings/${result.id}`)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  if (rooms.length === 0) {
    return (
      <p className="rounded-sm border border-line bg-surface px-4 py-6 text-[13px] text-ink-500">
        No room is open for booking right now. Ask the office to activate one.
      </p>
    )
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="roomId" label="Room" required hint={roomHint}>
          <Select
            id="roomId"
            value={roomId}
            onChange={(event) => setRoomId(event.target.value)}
            required
          >
            {rooms.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          id="title"
          label="Title"
          required
          hint="Short and recognisable on the day board."
        >
          <Input
            id="title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="PhD defence — Rohan Iyer"
            maxLength={200}
            required
          />
        </Field>
      </div>

      {bookerName ? (
        <p className="text-[12px] text-ink-500">
          <span className="text-stamp mr-2 text-ink-400">By whom</span>
          <span className="font-medium text-ink">{bookerName}</span>
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="startsAt" label="Starts" required>
          <Input
            id="startsAt"
            type="datetime-local"
            value={start}
            onChange={(event) => setStart(event.target.value)}
            required
          />
        </Field>

        <Field
          id="endsAt"
          label="Ends"
          required
          hint={duration ? `${duration} minutes` : undefined}
        >
          <Input
            id="endsAt"
            type="datetime-local"
            value={end}
            onChange={(event) => setEnd(event.target.value)}
            required
          />
        </Field>
      </div>

      <Field
        id="purpose"
        label="Why — reason for booking"
        hint="What the room is for, and anything the office should know."
      >
        <Textarea
          id="purpose"
          rows={3}
          value={purpose}
          maxLength={2000}
          onChange={(event) => setPurpose(event.target.value)}
        />
      </Field>

      {preview && !preview.ok ? (
        <div
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-4 py-3"
        >
          <p className="flex items-center gap-1.5 text-[13px] font-medium text-danger">
            <Clock aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
            That slot is not free
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
            {preview.message}
          </p>

          {preview.suggestions.length > 0 ? (
            <div className="mt-3">
              <p className="text-stamp text-ink-400">Free instead</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {preview.suggestions.map((slot) => (
                  <button
                    key={slot.startsAt}
                    type="button"
                    onClick={() => applySuggestion(slot)}
                    className="rounded-xs border border-line bg-surface px-2.5 py-1.5 text-left text-[11px] text-ink-600 transition-colors duration-150 hover:border-gold hover:text-ink"
                  >
                    <span className="block font-mono text-[11px] text-ink">
                      {bookingTimeRange(slot.startsAt, slot.endsAt)}
                    </span>
                    <span className="block text-[10px] text-ink-400">
                      {bookingDayShort(slot.startsAt)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {preview && preview.ok ? (
        <p className="flex items-center gap-1.5 border-l-2 border-success bg-success-soft/40 px-4 py-2.5 text-[12px] text-success">
          <CalendarCheck aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          {room ? `${room.name} is free for that window.` : null}
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="recurrenceRule" className="mb-1 block text-[12px] font-medium text-ink">
            Repeat (recursive booking)
          </label>
          <select
            id="recurrenceRule"
            name="recurrenceRule"
            value={recurrenceRule}
            onChange={(event) => {
              const next = event.target.value as RecurrenceRule
              setRecurrenceRule(next)
              if (next === 'none') setRecurrenceCount(1)
            }}
            className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            <option value="none">One-time booking</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
          {recurrenceRule === 'monthly' ? (
            <p className="mt-1 text-[11px] text-ink-400">
              Repeats on the same day each month; short months use their last day.
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor="recurrenceCount" className="mb-1 block text-[12px] font-medium text-ink">
            Occurrences (1–{MAX_OCCURRENCES})
          </label>
          <input
            id="recurrenceCount"
            name="recurrenceCount"
            type="number"
            min={1}
            max={MAX_OCCURRENCES}
            value={effectiveCount}
            disabled={recurrenceRule === 'none'}
            onChange={(event) => {
              const next = Number(event.target.value)
              setRecurrenceCount(
                Number.isFinite(next)
                  ? Math.min(MAX_OCCURRENCES, Math.max(1, Math.trunc(next)))
                  : 1,
              )
            }}
            className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink disabled:opacity-50"
          />
          {recurrenceRule !== 'none' && effectiveCount > 1 ? (
            <p className="mt-1 text-[11px] text-ink-400">
              {effectiveCount} bookings, same time and duration, starting on the date above.
            </p>
          ) : null}
        </div>
      </div>

      {seriesConflict ? (
        <div
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-4 py-3"
        >
          <p className="text-[13px] font-medium text-danger">
            Occurrence {seriesConflict.index + 1} of {seriesConflict.total} clashes ·{' '}
            {bookingDayShort(seriesConflict.occurrence.startsAt)}{' '}
            {bookingTimeRange(seriesConflict.occurrence.startsAt, seriesConflict.occurrence.endsAt)}
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
            {seriesConflict.message} Adjust the series before submitting; nothing is booked
            until every occurrence fits.
          </p>
        </div>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          {autoConfirm ? 'Confirm booking' : 'Request the room'}
        </Button>
        <p className="max-w-sm text-[12px] leading-relaxed text-ink-400">
          {autoConfirm
            ? 'Your role books the hall directly. The room is held as soon as you submit.'
            : 'The office or your guide approves the request. A pending request already holds the room.'}
        </p>
      </div>
    </form>
  )
}
