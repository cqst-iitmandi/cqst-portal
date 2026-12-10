'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { UserMinus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { removeScholarFromGroup } from '@/server/actions/groups'

/** Remove a scholar from a group. The profile row stays; `group_id` becomes null. */
export function GroupMemberActions({
  groupId,
  studentId,
  studentName,
}: {
  groupId: string
  studentId: string
  studentName: string
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function onRemove() {
    if (!window.confirm(`Remove ${studentName} from this group?`)) return

    startTransition(async () => {
      const result = await removeScholarFromGroup({ groupId, studentId })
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
        variant="ghost"
        size="sm"
        disabled={pending}
        onClick={onRemove}
        className="text-ink-400 hover:text-danger"
      >
        <UserMinus aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        Remove
      </Button>
      {error ? (
        <p role="alert" className="max-w-[16rem] text-right text-[11px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
