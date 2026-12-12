'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { allocateTaDutyAction } from '@/server/actions/ta'
import { operationsCopy } from './copy'
import type { OperationOption } from './freeze-form'

const copy = operationsCopy.ta

export interface TaDutyFormProps {
  scholars: readonly OperationOption[]
  professors: readonly OperationOption[]
  events: readonly OperationOption[]
  today: string
}

/** Office/chair: allocate a semester or event duty to a scholar. */
export function TaDutyForm({ scholars, professors, events, today }: TaDutyFormProps) {
  const router = useRouter()
  const [scholarId, setScholarId] = useState('')
  const [guideId, setGuideId] = useState('')
  const [dutyType, setDutyType] = useState<'semester' | 'event'>('semester')
  const [eventId, setEventId] = useState('')
  const [title, setTitle] = useState('')
  const [startsOn, setStartsOn] = useState(today)
  const [endsOn, setEndsOn] = useState(today)
  const [hours, setHours] = useState('8')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)

    try {
      const result = await allocateTaDutyAction({
        scholarId,
        guideId: guideId || undefined,
        dutyType,
        title,
        startsOn,
        endsOn,
        hours: Number(hours),
        eventId: dutyType === 'event' ? eventId || undefined : undefined,
        notes,
      })

      if (result.ok) {
        setNotice({ ok: true, text: operationsCopy.common.saved })
        setTitle('')
        setNotes('')
        setEventId('')
        router.refresh()
      } else {
        setNotice({ ok: false, text: result.message })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <p className="text-[12px] leading-relaxed text-ink-500">{copy.loadRule}</p>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ta-scholar" label={copy.scholar} required>
          <Select
            id="ta-scholar"
            value={scholarId}
            onChange={(event) => setScholarId(event.target.value)}
            required
          >
            <option value="">—</option>
            {scholars.map((scholar) => (
              <option key={scholar.id} value={scholar.id}>
                {scholar.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field id="ta-guide" label={copy.guide}>
          <Select
            id="ta-guide"
            value={guideId}
            onChange={(event) => setGuideId(event.target.value)}
          >
            <option value="">{copy.noGuide}</option>
            {professors.map((professor) => (
              <option key={professor.id} value={professor.id}>
                {professor.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field id="ta-duty-type" label={copy.dutyType} required>
          <Select
            id="ta-duty-type"
            value={dutyType}
            onChange={(event) => {
              const next = event.target.value as 'semester' | 'event'
              setDutyType(next)
              if (next === 'semester') setEventId('')
            }}
          >
            <option value="semester">{copy.dutySemester}</option>
            <option value="event">{copy.dutyEvent}</option>
          </Select>
        </Field>

        {dutyType === 'event' ? (
          <Field id="ta-event" label={copy.event} required>
            <Select
              id="ta-event"
              value={eventId}
              onChange={(event) => setEventId(event.target.value)}
              required
            >
              <option value="">—</option>
              {events.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        <Field id="ta-title" label={copy.titleField} required className="sm:col-span-2">
          <Input
            id="ta-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={copy.titlePlaceholder}
            minLength={3}
            maxLength={200}
            required
          />
        </Field>

        <Field id="ta-start" label={copy.startsOnDuty} required>
          <Input
            id="ta-start"
            type="date"
            value={startsOn}
            onChange={(event) => setStartsOn(event.target.value)}
            required
          />
        </Field>

        <Field id="ta-end" label={copy.endsOnDuty} required>
          <Input
            id="ta-end"
            type="date"
            min={startsOn}
            value={endsOn}
            onChange={(event) => setEndsOn(event.target.value)}
            required
          />
        </Field>

        <Field id="ta-hours" label={copy.hours} required>
          <Input
            id="ta-hours"
            type="number"
            min={0}
            max={200}
            step={0.5}
            value={hours}
            onChange={(event) => setHours(event.target.value)}
            required
          />
        </Field>
      </div>

      <Field id="ta-notes" label={copy.notesDuty}>
        <Textarea
          id="ta-notes"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          rows={2}
          maxLength={500}
        />
      </Field>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          size="sm"
          loading={busy}
          disabled={busy || scholarId.length === 0 || (dutyType === 'event' && !eventId)}
        >
          {copy.allocate}
        </Button>
        {notice ? (
          <p
            role="status"
            className={
              notice.ok ? 'text-[12px] text-success' : 'text-[12px] text-danger'
            }
          >
            {notice.text}
          </p>
        ) : null}
      </div>
    </form>
  )
}
