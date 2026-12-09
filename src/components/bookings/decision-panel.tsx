'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { decideBooking, type BookingDecision } from '@/server/actions/bookings'

export interface BookingDecisionPanelProps {
  id: string
}

/**
 * Office / chair / super admin decision. A rejection needs a reason; a
 * confirmation note is optional but travels with the record either way.
 */
export function BookingDecisionPanel({ id }: BookingDecisionPanelProps) {
  const router = useRouter()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<BookingDecision | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function decide(decision: BookingDecision) {
    setError(null)

    if (decision === 'rejected' && note.trim().length < 5) {
      setError('Add a short note explaining why the booking is rejected.')
      return
    }

    setBusy(decision)
    try {
      const result = await decideBooking(id, decision, note)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setNote('')
      router.refresh()
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <Field
        id="decisionNote"
        label="Decision note"
        hint="Required when rejecting. The requester reads it on the booking."
      >
        <Textarea
          id="decisionNote"
          rows={3}
          value={note}
          maxLength={2000}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Common Hall is held for the winter school that morning."
        />
      </Field>

      {error ? (
        <p
          role="alert"
          className="border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="primary"
          size="md"
          loading={busy === 'confirmed'}
          disabled={busy !== null}
          onClick={() => decide('confirmed')}
        >
          Confirm booking
        </Button>
        <Button
          type="button"
          variant="outline"
          size="md"
          loading={busy === 'rejected'}
          disabled={busy !== null}
          className="text-danger"
          onClick={() => decide('rejected')}
        >
          Reject
        </Button>
      </div>
    </div>
  )
}
