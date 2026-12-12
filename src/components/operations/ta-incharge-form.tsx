'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { assignTaInchargeAction } from '@/server/actions/ta'
import { operationsCopy } from './copy'
import type { OperationOption } from './freeze-form'

const copy = operationsCopy.ta

export interface TaInchargeFormProps {
  professors: readonly OperationOption[]
  today: string
}

/** Office/chair: hand the TA incharge seat to a professor. */
export function TaInchargeForm({ professors, today }: TaInchargeFormProps) {
  const router = useRouter()
  const [holderId, setHolderId] = useState('')
  const [startsOn, setStartsOn] = useState(today)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)

    try {
      const result = await assignTaInchargeAction({
        holderId,
        startsOn: startsOn || undefined,
        notes,
      })

      if (result.ok) {
        setNotice({ ok: true, text: operationsCopy.common.saved })
        setHolderId('')
        setNotes('')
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
      <p className="text-[12px] leading-relaxed text-ink-500">{copy.assignHint}</p>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ta-incharge-holder" label={copy.holder} required>
          <Select
            id="ta-incharge-holder"
            value={holderId}
            onChange={(event) => setHolderId(event.target.value)}
            required
          >
            <option value="">—</option>
            {professors.map((professor) => (
              <option key={professor.id} value={professor.id}>
                {professor.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field id="ta-incharge-start" label={copy.startsOn}>
          <Input
            id="ta-incharge-start"
            type="date"
            value={startsOn}
            onChange={(event) => setStartsOn(event.target.value)}
          />
        </Field>
      </div>

      <Field id="ta-incharge-notes" label={copy.notes}>
        <Textarea
          id="ta-incharge-notes"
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
          disabled={busy || holderId.length === 0}
        >
          {copy.assign}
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
