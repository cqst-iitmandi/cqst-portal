'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { createEvent, updateEvent } from '@/server/actions/events'

import { AUDIENCES, EVENT_KINDS, type AudiencePreset, type EventKind } from './copy'

interface Draft {
  title: string
  summary: string
  description: string
  kind: EventKind
  audience: AudiencePreset
  location: string
  joinUrl: string
  starts: string
  ends: string
  allDay: boolean
  state: 'draft' | 'published'
}

const INITIAL: Draft = {
  title: '',
  summary: '',
  description: '',
  kind: 'talk',
  audience: 'all',
  location: '',
  joinUrl: '',
  starts: '',
  ends: '',
  allDay: false,
  state: 'draft',
}

/** Switching to all-day keeps the day and drops or adds the clock. */
function normalise(value: string, allDay: boolean): string {
  if (value.length === 0) return value
  if (allDay) return value.slice(0, 10)
  return value.length === 10 ? `${value}T09:00` : value
}

export function EventForm({
  eventId,
  initial,
}: {
  /** When set the form updates that event instead of creating a new one. */
  eventId?: string
  initial?: Partial<Draft>
} = {}) {
  const router = useRouter()
  const [draft, setDraft] = useState<Draft>({ ...INITIAL, ...initial })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  function setAllDay(allDay: boolean) {
    setDraft((current) => ({
      ...current,
      allDay,
      starts: normalise(current.starts, allDay),
      ends: normalise(current.ends, allDay),
    }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setFields({})

    if (draft.starts.length === 0) {
      setError('Choose a start date.')
      setFields({ starts: 'Choose a start date.' })
      return
    }

    if (draft.ends.length > 0) {
      const starts = Date.parse(draft.starts)
      const ends = Date.parse(draft.ends)
      if (!Number.isNaN(starts) && !Number.isNaN(ends) && ends < starts) {
        setError('The event cannot end before it starts.')
        setFields({ ends: 'Choose an end after the start.' })
        return
      }
    }

    setBusy(true)
    try {
      const formData = new FormData()
      formData.set('title', draft.title)
      formData.set('summary', draft.summary)
      formData.set('description', draft.description)
      formData.set('kind', draft.kind)
      formData.set('audience', draft.audience)
      formData.set('location', draft.location)
      formData.set('joinUrl', draft.joinUrl)
      formData.set('starts', draft.starts)
      formData.set('ends', draft.ends)
      formData.set('allDay', draft.allDay ? 'on' : 'off')
      formData.set('state', draft.state)

      const result = await (
        eventId ? updateEvent(eventId, formData) : createEvent(formData)
      )
      if (!result.ok) {
        setError(result.message)
        setFields(result.fields ?? {})
        return
      }

      router.push(`/calendar/${result.slug}`)
      router.refresh()
    } catch {
      setError('The event could not be saved. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="title" label="Title" required error={fields['title']}>
          <Input
            id="title"
            value={draft.title}
            onChange={(event) => set('title', event.target.value)}
            placeholder="Quantum sensing with trapped ions"
            invalid={Boolean(fields['title'])}
            required
          />
        </Field>

        <Field id="kind" label="Kind">
          <Select
            id="kind"
            value={draft.kind}
            onChange={(event) => set('kind', event.target.value as EventKind)}
          >
            {EVENT_KINDS.map((kind) => (
              <option key={kind.value} value={kind.value}>
                {kind.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <Field
        id="summary"
        label="Summary"
        hint="One line, shown under the title in lists."
        error={fields['summary']}
      >
        <Input
          id="summary"
          value={draft.summary}
          onChange={(event) => set('summary', event.target.value)}
          placeholder="Prof. Meera Nair on ion traps for precision metrology"
          invalid={Boolean(fields['summary'])}
        />
      </Field>

      <Field
        id="description"
        label="Description"
        hint="Plain text. Blank lines start a new paragraph."
        error={fields['description']}
      >
        <Textarea
          id="description"
          rows={7}
          value={draft.description}
          onChange={(event) => set('description', event.target.value)}
          invalid={Boolean(fields['description'])}
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="starts" label="Starts" required error={fields['starts']}>
          <Input
            id="starts"
            type={draft.allDay ? 'date' : 'datetime-local'}
            value={draft.starts}
            onChange={(event) => set('starts', event.target.value)}
            invalid={Boolean(fields['starts'])}
            required
          />
        </Field>

        <Field
          id="ends"
          label="Ends"
          hint="Optional, but it must not precede the start."
          error={fields['ends']}
        >
          <Input
            id="ends"
            type={draft.allDay ? 'date' : 'datetime-local'}
            value={draft.ends}
            onChange={(event) => set('ends', event.target.value)}
            invalid={Boolean(fields['ends'])}
          />
        </Field>
      </div>

      <label className="inline-flex cursor-pointer items-center gap-2.5 text-[13px] text-ink">
        <Checkbox
          checked={draft.allDay}
          onChange={(event) => setAllDay(event.target.checked)}
        />
        All day
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="location"
          label="Location"
          hint="Room, building or venue."
          error={fields['location']}
        >
          <Input
            id="location"
            value={draft.location}
            onChange={(event) => set('location', event.target.value)}
            placeholder="A14 Seminar Room"
            invalid={Boolean(fields['location'])}
          />
        </Field>

        <Field
          id="joinUrl"
          label="Join link"
          hint="For a hybrid or online event."
          error={fields['joinUrl']}
        >
          <Input
            id="joinUrl"
            type="url"
            value={draft.joinUrl}
            onChange={(event) => set('joinUrl', event.target.value)}
            placeholder="https://meet.example.com/cqst-talk"
            invalid={Boolean(fields['joinUrl'])}
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="audience"
          label="Audience"
          hint="Recorded for the programme; membership still governs access."
        >
          <Select
            id="audience"
            value={draft.audience}
            onChange={(event) => set('audience', event.target.value as AudiencePreset)}
          >
            {AUDIENCES.map((audience) => (
              <option key={audience.value} value={audience.value}>
                {audience.label}
              </option>
            ))}
          </Select>
        </Field>

        {!eventId || draft.state === 'draft' ? (
          <Field id="state" label="Save as">
            <Select
              id="state"
              value={draft.state}
              onChange={(event) =>
                set('state', event.target.value === 'published' ? 'published' : 'draft')
              }
            >
              <option value="draft">Draft — staff only</option>
              <option value="published">Published — visible to the centre</option>
            </Select>
          </Field>
        ) : (
          <div className="flex flex-col justify-end">
            <input type="hidden" name="state" value="published" />
            <p className="text-[12px] leading-relaxed text-ink-500">
              This event is published. Editing it keeps it live and mails the people who
              registered when the time or venue changes; use Cancel on the event page to
              withdraw it.
            </p>
          </div>
        )}
      </div>

      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-3 border-t border-line pt-5">
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          {eventId
            ? 'Save changes'
            : draft.state === 'published'
              ? 'Publish event'
              : 'Save draft'}
        </Button>
        <p className="text-[12px] text-ink-400">
          Times are recorded in IST (Asia/Kolkata).
        </p>
      </div>
    </form>
  )
}
