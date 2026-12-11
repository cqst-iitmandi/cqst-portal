'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/input'
import { decideLeave, grantBridgeExemptionAction } from '@/server/actions/leave'

export function OfficeLeaveControls({
  requestId,
  canGrantBridge,
  canRaiseBack,
}: {
  requestId: string
  canGrantBridge: boolean
  canRaiseBack: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [reason, setReason] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  if (!canGrantBridge && !canRaiseBack) return null

  function onExempt() {
    setMsg(null)
    startTransition(async () => {
      const res = await grantBridgeExemptionAction(requestId)
      setMsg(res.ok ? `Exempted ${res.exemptDays} weekend/holiday day(s).` : res.message)
      if (res.ok) router.refresh()
    })
  }

  function onRaiseBack(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const res = await decideLeave(requestId, 'return', reason)
      setMsg(res.ok ? 'Leave raised back to applicant.' : res.message)
      if (res.ok) {
        setReason('')
        router.refresh()
      }
    })
  }

  return (
    <div className="space-y-4 rounded-sm border border-line bg-surface p-4">
      <h3 className="text-[13px] font-semibold text-ink">Office controls</h3>

      {canGrantBridge ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
          <p className="text-[12px] text-ink-600">
            Consecutive weekend / academic holiday bridge detected. Accept to exclude
            Sat/Sun &amp; holidays from quota.
          </p>
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onExempt}>
            Accept weekend / holiday exemption
          </Button>
        </div>
      ) : null}

      {canRaiseBack ? (
        <form onSubmit={onRaiseBack} className="space-y-2">
          <label className="block text-[12px] font-medium text-ink">
            Raise leave back (strong reason required, min 15 chars)
          </label>
          <Textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Strong administrative reason for raising this leave back…"
          />
          <Button type="submit" size="sm" variant="outline" disabled={pending}>
            Raise leave back
          </Button>
        </form>
      ) : null}

      {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}
    </div>
  )
}
