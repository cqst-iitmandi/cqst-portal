'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { CircleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { resubmitLeave } from '@/server/actions/leave'

import { LEAVE_COPY } from './copy'

export interface ResubmitFormProps {
  requestId: string
  reference: string
  startsOn: string
  endsOn: string
  halfDayStart: boolean
  halfDayEnd: boolean
  reason: string
}

/**
 * Correction of a returned request. The leave type and the declarations stay
 * as they were recorded; only the terms the approver asked to fix are editable.
 * The server re-validates everything and bumps the attempt.
 */
export function ResubmitForm({
  requestId,
  reference,
  startsOn: initialStartsOn,
  endsOn: initialEndsOn,
  halfDayStart: initialHalfDayStart,
  halfDayEnd: initialHalfDayEnd,
  reason: initialReason,
}: ResubmitFormProps) {
  const router = useRouter()
  const [startsOn, setStartsOn] = useState(initialStartsOn)
  const [endsOn, setEndsOn] = useState(initialEndsOn)
  const [halfDayStart, setHalfDayStart] = useState(initialHalfDayStart)
  const [halfDayEnd, setHalfDayEnd] = useState(initialHalfDayEnd)
  const [reason, setReason] = useState(initialReason)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function reset() {
    setStartsOn(initialStartsOn)
    setEndsOn(initialEndsOn)
    setHalfDayStart(initialHalfDayStart)
    setHalfDayEnd(initialHalfDayEnd)
    setReason(initialReason)
    setError(null)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    startTransition(async () => {
      const result = await resubmitLeave(requestId, {
        startsOn,
        endsOn,
        halfDayStart,
        halfDayEnd,
        reason,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    })
  }

  return (
    <form onSubmit={submit} className="rounded-sm border border-line bg-paper px-4 py-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="resubmit-starts-on" label="From" required>
          <Input
            id="resubmit-starts-on"
            type="date"
            value={startsOn}
            onChange={(event) => {
              setStartsOn(event.target.value)
              setError(null)
            }}
            disabled={pending}
            required
          />
        </Field>

        <Field id="resubmit-ends-on" label="To" required>
          <Input
            id="resubmit-ends-on"
            type="date"
            value={endsOn}
            min={startsOn || undefined}
            onChange={(event) => {
              setEndsOn(event.target.value)
              setError(null)
            }}
            disabled={pending}
            required
          />
        </Field>
      </div>

      <fieldset className="mt-4 rounded-sm border border-line bg-surface px-4 py-3">
        <legend className="text-stamp px-1 text-ink-400">Half days</legend>
        <div className="mt-1 space-y-2">
          <label className="flex items-center gap-2.5 text-[13px] text-ink-600">
            <input
              type="checkbox"
              className="size-4 accent-gold"
              checked={halfDayStart}
              disabled={pending}
              onChange={(event) => setHalfDayStart(event.target.checked)}
            />
            First day is a half day
          </label>
          <label className="flex items-center gap-2.5 text-[13px] text-ink-600">
            <input
              type="checkbox"
              className="size-4 accent-gold"
              checked={halfDayEnd}
              disabled={pending}
              onChange={(event) => setHalfDayEnd(event.target.checked)}
            />
            Last day is a half day
          </label>
        </div>
      </fieldset>

      <Field
        id="resubmit-reason"
        label={LEAVE_COPY.resubmitReasonLabel}
        hint={`Stored on ${reference} as the corrected reason.`}
        className="mt-4"
        required
      >
        <Textarea
          id="resubmit-reason"
          rows={3}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value)
            setError(null)
          }}
          disabled={pending}
          required
        />
      </Field>

      {error ? (
        <p
          role="alert"
          className="mt-2 flex items-start gap-2 text-[12px] leading-relaxed text-danger"
        >
          <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" variant="gold" size="sm" loading={pending}>
          {pending ? LEAVE_COPY.resubmitPending : LEAVE_COPY.resubmitAction}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={reset}
        >
          {LEAVE_COPY.resubmitReset}
        </Button>
      </div>
    </form>
  )
}
