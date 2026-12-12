'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { completeTaDutyAction, decideTaDutyAction, type TaDecision } from '@/server/actions/ta'
import { operationsCopy } from './copy'

const copy = operationsCopy.ta

export interface TaDutyActionsProps {
  dutyId: string
  status: 'proposed' | 'approved' | 'completed' | 'cancelled'
  /** The signed-in person is the live TA incharge. */
  canSignOff: boolean
  /** The signed-in person is office/chair (or a platform super admin). */
  canManage: boolean
}

/**
 * Duty decisions. The action re-checks the seat: a proposed duty is signed by
 * the live incharge, an approved duty is completed by the office/chair.
 */
export function TaDutyActions({
  dutyId,
  status,
  canSignOff,
  canManage,
}: TaDutyActionsProps) {
  const router = useRouter()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function decide(decision: TaDecision) {
    setBusy(true)
    setError(null)
    try {
      const result = await decideTaDutyAction({ dutyId, decision, note })
      if (result.ok) {
        setNote('')
        router.refresh()
      } else {
        setError(result.message)
      }
    } finally {
      setBusy(false)
    }
  }

  async function complete() {
    setBusy(true)
    setError(null)
    try {
      const result = await completeTaDutyAction(dutyId)
      if (result.ok) {
        router.refresh()
      } else {
        setError(result.message)
      }
    } finally {
      setBusy(false)
    }
  }

  if (status === 'proposed' && canSignOff) {
    return (
      <div className="flex min-w-52 flex-col gap-2">
        <Input
          aria-label={copy.signOffNote}
          placeholder={copy.signOffNote}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={500}
        />
        {error ? (
          <p role="alert" className="text-[11px] text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            loading={busy}
            disabled={busy}
            onClick={() => decide('approve')}
          >
            {copy.signOff}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() => decide('cancel')}
          >
            {copy.cancelDuty}
          </Button>
        </div>
      </div>
    )
  }

  if (status === 'approved' && canManage) {
    return (
      <div className="flex flex-col gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={busy}
          disabled={busy}
          onClick={complete}
        >
          {copy.complete}
        </Button>
        {error ? (
          <p role="alert" className="text-[11px] text-danger">
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <span className="text-[12px] text-ink-400">
      {status === 'proposed' ? copy.notIncharge : '—'}
    </span>
  )
}
