'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  REQUEST_COPY,
  requestStatusLabel,
  type OfficeRequestDecision,
} from '@/components/requests/copy'
import { decideOfficeRequestAction } from '@/server/actions/office-requests'

const DECISIONS: readonly OfficeRequestDecision[] = [
  'under_review',
  'approved',
  'rejected',
  'fulfilled',
]

function initialDecision(status: string): OfficeRequestDecision {
  return DECISIONS.includes(status as OfficeRequestDecision)
    ? (status as OfficeRequestDecision)
    : 'under_review'
}

/** Office / chair / super-admin decision form. Rejection requires a note. */
export function DecisionPanel({
  requestId,
  status,
  note,
}: {
  requestId: string
  status: string
  note: string | null
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [decision, setDecision] = useState<OfficeRequestDecision>(initialDecision(status))
  const [text, setText] = useState(note ?? '')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const copy = REQUEST_COPY.decision

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setMessage(null)

    if (decision === 'rejected' && text.trim().length < 5) {
      setError(copy.rejectedNoteRequired)
      return
    }

    startTransition(async () => {
      const result = await decideOfficeRequestAction({
        requestId,
        status: decision,
        note: text.trim() || undefined,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setMessage(result.message)
      router.refresh()
    })
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <div>
        <h3 className="font-display text-base text-ink">{copy.heading}</h3>
        <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-ink-500">
          {copy.hint}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
        <Field id="request-decision" label={copy.statusLabel}>
          <Select
            id="request-decision"
            name="status"
            value={decision}
            onChange={(event) =>
              setDecision(event.target.value as OfficeRequestDecision)
            }
          >
            {DECISIONS.map((value) => (
              <option key={value} value={value}>
                {requestStatusLabel(value)}
              </option>
            ))}
          </Select>
        </Field>

        <Field id="request-decision-note" label={copy.noteLabel}>
          <Textarea
            id="request-decision-note"
            name="note"
            rows={3}
            maxLength={2000}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={copy.notePlaceholder}
          />
        </Field>
      </div>

      {error ? (
        <p role="alert" className="text-[12px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}
      {message ? <p className="text-[12px] text-ink-500">{message}</p> : null}

      <Button type="submit" size="sm" disabled={pending}>
        {pending ? copy.saving : copy.save}
      </Button>
    </form>
  )
}
