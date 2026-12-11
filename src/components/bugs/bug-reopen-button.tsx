'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { bugCopy } from '@/components/bugs/copy'
import { Button } from '@/components/ui/button'
import { reopenOwnBugAction } from '@/server/actions/bug-reports'

export function BugReopenButton({ reportId }: { reportId: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [message, setMessage] = useState<string | null>(null)

  function onReopen() {
    setMessage(null)
    startTransition(async () => {
      const result = await reopenOwnBugAction({ reportId })
      if (!result.ok) {
        setMessage(result.message)
        return
      }
      setMessage(bugCopy.detail.reopened)
      router.refresh()
    })
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="outline" size="sm" onClick={onReopen} disabled={pending}>
        {pending ? bugCopy.detail.reopening : bugCopy.detail.reopen}
      </Button>
      {message ? <p className="text-[12px] text-ink-600">{message}</p> : null}
    </div>
  )
}
