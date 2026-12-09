'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CircleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { cancelLeave } from '@/server/actions/leave'

export interface CancelLeaveFormProps {
  requestId: string
  reference: string
}

/**
 * Withdrawal. The reason is stored on the request, not in correspondence, and
 * the database only accepts it while the request is still the applicant's to
 * withdraw.
 */
export function CancelLeaveForm({ requestId, reference }: CancelLeaveFormProps) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit() {
    setError(null)
    setBusy(true)
    try {
      const result = await cancelLeave(requestId, reason)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setOpen(false)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        Withdraw request
      </Button>
    )
  }

  return (
    <div className="rounded-sm border border-line bg-paper px-4 py-4">
      <Field
        id={`cancel-${requestId}`}
        label="Why are you withdrawing it?"
        hint={`Stored on ${reference}. This cannot be undone.`}
        required
      >
        <Textarea
          id={`cancel-${requestId}`}
          rows={2}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value)
            setError(null)
          }}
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
        <Button
          type="button"
          variant="danger"
          size="sm"
          loading={busy}
          onClick={() => void submit()}
        >
          Withdraw
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setOpen(false)
            setError(null)
          }}
        >
          Keep it
        </Button>
      </div>
    </div>
  )
}
