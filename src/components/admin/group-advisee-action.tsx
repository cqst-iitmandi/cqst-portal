'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { UserPlus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { syncAdviseeGroup } from '@/server/actions/groups'

/**
 * Office confirmation for one accepted guide.
 *
 * The professor's acceptance normally places the scholar in the group; this is
 * the repair path for assignments accepted before that rule, and it also moves
 * a scholar who still sits in a previous guide's group.
 */
export function GroupAdviseeAction({
  studentId,
  studentName,
  guideName,
  groupExists,
}: {
  studentId: string
  studentName: string
  guideName: string
  groupExists: boolean
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function onConfirm() {
    startTransition(async () => {
      const result = await syncAdviseeGroup({ studentId })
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
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={pending}
        onClick={onConfirm}
      >
        <UserPlus aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        {groupExists ? 'Move to group' : 'Create group'}
        <span className="sr-only">{` for ${studentName} under ${guideName}`}</span>
      </Button>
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
