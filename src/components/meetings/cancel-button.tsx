'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { cancelMeeting } from '@/server/actions/meetings'

export interface CancelMeetingButtonProps {
  id: string
}

/** Two-step cancel for the organiser (or staff acting on the record). */
export function CancelMeetingButton({ id }: CancelMeetingButtonProps) {
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function cancel() {
    setError(null)
    setBusy(true)
    try {
      const result = await cancelMeeting(id)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setConfirming(false)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="danger"
            size="sm"
            loading={busy}
            onClick={cancel}
          >
            Confirm cancellation
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Keep the meeting
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setConfirming(true)}
        >
          Cancel meeting
        </Button>
      )}

      {error ? (
        <p role="alert" className="text-[12px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
