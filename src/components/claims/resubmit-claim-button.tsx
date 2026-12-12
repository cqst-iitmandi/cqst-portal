'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { resubmitClaimAction } from '@/server/actions/claims'

/**
 * Shown to the claimant after a reviewer returns the claim. Until this is
 * pressed, the decision action refuses to let a reviewer approve the same
 * unchanged claim.
 */
export function ResubmitClaimButton({ claimId }: { claimId: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function onClick() {
    setError(null)
    startTransition(async () => {
      const result = await resubmitClaimAction(claimId)
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    })
  }

  return (
    <div className="rounded-sm border border-gold bg-gold-50/50 px-4 py-3">
      <p className="text-stamp text-gold-700">Returned for correction</p>
      <p className="mt-1 text-[12px] leading-relaxed text-ink-600">
        Correct the claim, then confirm it is ready for another review.
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-[12px] text-danger">
          {error}
        </p>
      ) : null}
      <Button
        type="button"
        variant="gold"
        size="sm"
        className="mt-3"
        loading={pending}
        onClick={onClick}
      >
        Resubmit claim
      </Button>
    </div>
  )
}
