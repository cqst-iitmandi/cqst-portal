'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { REQUEST_COPY } from '@/components/requests/copy'
import { cancelOwnRequestAction } from '@/server/actions/office-requests'

/** Two-step cancel: one click arms it, the second records it. No browser dialog. */
export function CancelRequestButton({ requestId }: { requestId: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const copy = REQUEST_COPY.detail

  function onCancel() {
    setError(null)

    startTransition(async () => {
      const result = await cancelOwnRequestAction({ requestId })
      if (!result.ok) {
        setError(result.message)
        setConfirming(false)
        return
      }
      setConfirming(false)
      router.refresh()
    })
  }

  return (
    <div className="space-y-2">
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={onCancel}
            disabled={pending}
          >
            {pending ? copy.cancelling : copy.confirmCancel}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setConfirming(false)}
            disabled={pending}
          >
            {copy.keepRequest}
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setConfirming(true)}
          disabled={pending}
        >
          {copy.cancel}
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
