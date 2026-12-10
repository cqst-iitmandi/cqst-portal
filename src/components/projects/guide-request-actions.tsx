'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  respondToGuideRequest,
  type GroupActionResult,
} from '@/server/actions/groups'

export interface GuideRequestActionsProps {
  assignmentId: string
  studentName: string
}

/**
 * Accept or decline a guide request. Only the named professor sees this, and the
 * server checks authorship again before writing.
 */
export function GuideRequestActions({
  assignmentId,
  studentName,
}: GuideRequestActionsProps) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function run(decision: 'accept' | 'decline') {
    if (
      decision === 'decline' &&
      !window.confirm(`Decline the guide request from ${studentName}?`)
    ) {
      return
    }

    startTransition(async () => {
      const result: GroupActionResult = await respondToGuideRequest({
        assignmentId,
        decision,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setError(null)
      router.refresh()
    })
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={pending}
          onClick={() => run('accept')}
        >
          <Check aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Accept
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => run('decline')}
          className="text-ink-400 hover:text-danger"
        >
          <X aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Decline
        </Button>
      </div>
      {error ? (
        <p role="alert" className="max-w-[18rem] text-right text-[11px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
