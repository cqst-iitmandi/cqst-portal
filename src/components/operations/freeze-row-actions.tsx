'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { clearLeaveFreezeAction } from '@/server/actions/leave'
import { operationsCopy } from './copy'

const copy = operationsCopy.freeze

export interface FreezeRowActionsProps {
  windowId: string
  active: boolean
}

/** Lift a leave freeze with a mandatory reason. */
export function FreezeRowActions({ windowId, active }: FreezeRowActionsProps) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!active) {
    return <span className="text-[12px] text-ink-400">—</span>
  }

  async function onLift() {
    setBusy(true)
    setError(null)
    try {
      const result = await clearLeaveFreezeAction(windowId, reason)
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
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        {copy.lift}
      </Button>
    )
  }

  return (
    <div className="flex min-w-52 flex-col gap-2">
      <label htmlFor={`lift-${windowId}`} className="text-[11px] text-ink-500">
        {copy.liftReason}
      </label>
      <Input
        id={`lift-${windowId}`}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        invalid={error !== null}
        maxLength={500}
      />
      {error ? (
        <p role="alert" className="text-[11px] text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="danger"
          loading={busy}
          disabled={busy || reason.trim().length < 5}
          onClick={onLift}
        >
          {copy.liftConfirm}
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
