'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { completeMeeting } from '@/server/actions/meetings'

export interface CompleteMeetingButtonProps {
  id: string
}

/**
 * Close a meeting that has already taken place. Two-step, because completion is
 * the record that minutes and the hall history hang from and it is not undone.
 */
export function CompleteMeetingButton({ id }: CompleteMeetingButtonProps) {
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function complete() {
    setError(null)
    setBusy(true)
    try {
      const result = await completeMeeting(id)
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
