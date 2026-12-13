'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { completeBooking } from '@/server/actions/bookings'

export interface CompleteBookingButtonProps {
  id: string
}

/**
 * Close a confirmed booking whose window has passed. Two-step: `completed` is
 * the record that the slot was used (or that nobody turned up), and there is no
 * route back from it in the UI.
 */
export function CompleteBookingButton({ id }: CompleteBookingButtonProps) {
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function complete() {
    setError(null)
    setBusy(true)
    try {
      const result = await completeBooking(id)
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
            variant="primary"
            size="sm"
            loading={busy}
            onClick={complete}
          >
            Confirm completion
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Keep it open
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setConfirming(true)}
        >
          Mark completed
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
