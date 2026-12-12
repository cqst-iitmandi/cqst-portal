'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { freezeClaimCycleAction } from '@/server/actions/claims'
import { freezeReviewCycleAction } from '@/server/actions/progress'
import { operationsCopy } from './copy'

export interface CycleRowActionsProps {
  mode: 'claims' | 'reports'
  cycleId: string
  frozen: boolean
}

/** Freeze or reopen a claim cycle or review window with a recorded reason. */
export function CycleRowActions({ mode, cycleId, frozen }: CycleRowActionsProps) {
  const router = useRouter()
  const copy = mode === 'claims' ? operationsCopy.claims : operationsCopy.reviews
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onToggle() {
    setBusy(true)
    setError(null)
    try {
      const result =
        mode === 'claims'
          ? await freezeClaimCycleAction(cycleId, !frozen, reason)
          : await freezeReviewCycleAction(cycleId, !frozen, reason)

      if (result.ok) {
        setOpen(false)
        setReason('')
        router.refresh()
      } else {
        setError(result.message)
      }
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <Button
        type="button"
        variant={frozen ? 'outline' : 'danger'}
        size="sm"
        onClick={() => setOpen(true)}
      >
        {frozen ? copy.unfreeze : copy.freeze}
      </Button>
    )
  }

  return (
    <div className="flex min-w-52 flex-col gap-2">
      <label htmlFor={`cycle-${cycleId}`} className="text-[11px] text-ink-500">
        {copy.reason}
      </label>
      <Input
        id={`cycle-${cycleId}`}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        invalid={error !== null}
        maxLength={500}
      />
      <p className="text-[11px] text-ink-400">{copy.reasonHint}</p>
      {error ? (
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={frozen ? 'primary' : 'danger'}
          loading={busy}
          disabled={busy || reason.trim().length < 5}
          onClick={onToggle}
        >
          {frozen ? copy.unfreeze : copy.freeze}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setOpen(false)
            setReason('')
            setError(null)
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}
