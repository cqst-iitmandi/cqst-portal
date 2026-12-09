'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, UserMinus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  approveProjectMember,
  endProjectMember,
  type ProjectMemberResult,
} from '@/server/actions/projects'

export interface MemberActionsProps {
  memberId: string
  memberName: string
  status: string
  /** The project lead or the centre. */
  canManage: boolean
}

/**
 * Row actions for a membership. Approving is only offered while pending;
 * ending keeps the row and sets `left_on`.
 */
export function MemberActions({
  memberId,
  memberName,
  status,
  canManage,
}: MemberActionsProps) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  if (!canManage) return null
  if (status === 'inactive' || status === 'rejected') return null

  function run(task: () => Promise<ProjectMemberResult>) {
    startTransition(async () => {
      const result = await task()
      if (!result.ok) {
        setError(result.message)
        return
      }
      setError(null)
      router.refresh()
    })
  }

  function onEnd() {
    if (!window.confirm(`End ${memberName}'s membership on this project?`)) return
    run(() => endProjectMember({ memberId }))
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-1.5">
        {status === 'pending' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={pending}
            onClick={() => run(() => approveProjectMember({ memberId }))}
          >
            <Check aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            Approve
          </Button>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={onEnd}
          className="text-ink-400 hover:text-danger"
        >
          <UserMinus aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          End
        </Button>
      </div>

      {error ? (
        <p
          role="alert"
          className="max-w-[16rem] text-right text-[11px] leading-snug text-danger"
        >
          {error}
        </p>
      ) : null}
    </div>
  )
}
