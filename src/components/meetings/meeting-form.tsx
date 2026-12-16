'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { createMeeting, updateMeeting } from '@/server/actions/meetings'

import { isoFromLocalInput } from './format'

export interface MeetingRoomOption {
  id: string
  name: string
  capacity: number | null
}

export interface MeetingPerson {
  id: string
  full_name: string
  email: string
  role_title: string | null
}

/** A named set of people (my group, one project) for one-click selection. */
export interface MeetingShortcut {
  id: string
  label: string
  memberIds: ReadonlyArray<string>
}

/** Prefilled values when the form edits an existing meeting (0063). */
export interface MeetingFormInitial {
  title: string
  agenda: string
  /** `datetime-local` values already in IST, from `toDateTimeLocalValue`. */
  startsAt: string
  endsAt: string
  roomId: string
  joinUrl: string
  inviteeIds: ReadonlyArray<string>
}

export interface MeetingFormProps {
  rooms: ReadonlyArray<MeetingRoomOption>
  people: ReadonlyArray<MeetingPerson>
  /** `edit` saves in place instead of calling a new meeting. */
  mode?: 'create' | 'edit'
  meetingId?: string
  initial?: MeetingFormInitial
  /** Prefill for a call started from the group or a project shortcut. */
  defaultTitle?: string
  defaultInviteeIds?: ReadonlyArray<string>
  /** Quick-select sets for the invitee picker (my group, my projects). */
  shortcuts?: ReadonlyArray<MeetingShortcut>
}

export function MeetingForm({
  rooms,
  people,
  mode = 'create',
  meetingId,
  initial,
  defaultTitle,
  defaultInviteeIds,
  shortcuts = [],
}: MeetingFormProps) {
  const router = useRouter()
  const editing = mode === 'edit' && Boolean(meetingId)

  const [title, setTitle] = useState(initial?.title ?? defaultTitle ?? '')
  const [agenda, setAgenda] = useState(initial?.agenda ?? '')
  const [start, setStart] = useState(initial?.startsAt ?? '')
  const [end, setEnd] = useState(initial?.endsAt ?? '')
  const [roomId, setRoomId] = useState(initial?.roomId ?? '')
  const [joinUrl, setJoinUrl] = useState(initial?.joinUrl ?? '')
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initial?.inviteeIds ?? defaultInviteeIds ?? []),
  )
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const needle = query.trim().toLowerCase()
  const shown = people.filter((person) => {
    if (!needle) return true
    return (
      person.full_name.toLowerCase().includes(needle) ||
      person.email.toLowerCase().includes(needle)
    )
  })

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function selectShown() {
    setSelected((current) => {
      const next = new Set(current)
      for (const person of shown) next.add(person.id)
      return next
    })
  }

  function addShortcut(ids: ReadonlyArray<string>) {
    const selectable = new Set(people.map((person) => person.id))
    setSelected((current) => {
      const next = new Set(current)
      for (const id of ids) if (selectable.has(id)) next.add(id)
      return next
    })
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)

    const startsAt = isoFromLocalInput(start)
    const endsAt = isoFromLocalInput(end)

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
      if (editing && meetingId) formData.set('meetingId', meetingId)
      formData.set('title', title)
      formData.set('agenda', agenda)
      formData.set('startsAt', startsAt)
      formData.set('endsAt', endsAt)
      formData.set('roomId', roomId)
      formData.set('joinUrl', joinUrl)
      for (const id of selected) formData.append('invitee', id)

      const result = editing
        ? await updateMeeting(formData)
        : await createMeeting(formData)
      if (!result.ok) {
        setError(result.message)
        return
      }

      router.push(`/meetings/${result.id}`)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <Field id="title" label="Title" required>
        <Input
          id="title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Open quantum systems reading group"
          maxLength={200}
          required
        />
      </Field>

      <Field
        id="agenda"
        label="Agenda"
        hint="One point per line. Everyone invited reads this."
      >
        <Textarea
          id="agenda"
          rows={4}
          value={agenda}
          maxLength={4000}
          onChange={(event) => setAgenda(event.target.value)}
        />
      </Field>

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
        <Field id="endsAt" label="Ends" required>
          <Input
            id="endsAt"
            type="datetime-local"
            value={end}
            onChange={(event) => setEnd(event.target.value)}
            required
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="roomId"
          label="Room"
          hint="Optional. Leave empty for a meeting with no assigned room."
        >
          <Select
            id="roomId"
            value={roomId}
            onChange={(event) => setRoomId(event.target.value)}
          >
            <option value="">No room</option>
            {rooms.map((room) => (
              <option key={room.id} value={room.id}>
                {room.name}
                {room.capacity ? ` — ${room.capacity} seats` : ''}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          id="joinUrl"
          label="Join link"
          hint="Optional. A video call link for remote attendees."
        >
          <Input
            id="joinUrl"
            type="url"
            value={joinUrl}
            onChange={(event) => setJoinUrl(event.target.value)}
            placeholder="https://meet.example.org/reading-group"
            maxLength={500}
          />
        </Field>
      </div>

      <div>
        <p id="invitees-label" className="text-[13px] font-medium text-ink">
          Invitees
        </p>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-400">
          You organise the meeting; everyone selected here receives an RSVP row.
          {editing
            ? ' Removing someone takes their reply with them; people who stay keep their answer.'
            : null}
        </p>

        <div
          aria-labelledby="invitees-label"
          className="mt-1.5 overflow-hidden rounded-sm border border-line bg-surface"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
            <p className="text-[11px] text-ink-400">
              {selected.size} {selected.size === 1 ? 'person' : 'people'} selected
            </p>
            <div className="flex items-center gap-3 text-[11px]">
              <button
                type="button"
                onClick={selectShown}
                className="rounded-xs text-ink-500 underline underline-offset-4 hover:text-ink"
              >
                Select all shown
              </button>
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="rounded-xs text-ink-500 underline underline-offset-4 hover:text-ink"
              >
                Clear
              </button>
            </div>
          </div>

          {shortcuts.length > 0 ? (
            <div className="border-b border-line bg-paper/50 px-3 py-2">
              <p className="text-stamp text-ink-400">Shortcut — select people</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {shortcuts.map((shortcut) => (
                  <button
                    key={shortcut.id}
                    type="button"
                    disabled={shortcut.memberIds.length === 0}
                    onClick={() => addShortcut(shortcut.memberIds)}
                    className="rounded-xs border border-line bg-surface px-2 py-1 text-[11px] text-ink-600 transition-colors duration-150 hover:border-gold hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {shortcut.label}
                    <span className="ml-1 font-mono text-[10px] text-ink-400">
                      {shortcut.memberIds.length}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="border-b border-line p-2">
            <Input
              aria-label="Filter invitees"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter by name or email"
              className="h-9"
            />
          </div>

          <ul className="max-h-72 divide-y divide-line overflow-y-auto">
            {shown.map((person) => (
              <li key={person.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 transition-colors duration-150 hover:bg-paper/70">
                  <Checkbox
                    checked={selected.has(person.id)}
                    onChange={() => toggle(person.id)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] text-ink">
                      {person.full_name}
                    </span>
                    <span className="block truncate text-[10px] text-ink-400">
                      {person.role_title ?? person.email}
                    </span>
                  </span>
                </label>
              </li>
            ))}

            {shown.length === 0 ? (
              <li className="px-3 py-6 text-center text-[12px] text-ink-400">
                No colleague matches that filter.
              </li>
            ) : null}
          </ul>
        </div>
      </div>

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
          {editing ? 'Save changes' : 'Call the meeting'}
        </Button>
        <p className="text-[12px] text-ink-400">
          {selected.size} {selected.size === 1 ? 'invitee' : 'invitees'} · they reply from
          their own meeting list.
          {editing ? ' The people affected are mailed only when the time, room or list changes.' : ''}
        </p>
      </div>
    </form>
  )
}
