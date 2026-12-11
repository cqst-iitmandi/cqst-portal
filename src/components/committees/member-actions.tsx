'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { RefreshCw, UserMinus } from 'lucide-react'

import { ReviewLink } from '@/components/committees/review-link'
import { Button } from '@/components/ui/button'
import {
  removeCommitteeMemberAction,
  rotateCommitteeTokenAction,
} from '@/server/actions/committees'

/** Rotate a member's review link or remove them from the committee. */
export function CommitteeMemberActions({
  memberId,
  memberName,
}: {
  memberId: string
  memberName: string
}) {
  const router = useRouter()
  const [busy, setBusy] = useState<'rotate' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [token, setToken] = useState<string | null>(null)

  async function onRotate() {
    setError(null)
    setBusy('rotate')
    try {
      const result = await rotateCommitteeTokenAction({ memberId })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setToken(result.token ?? null)
      router.refresh()
    } finally {
      setBusy(null)
    }
  }

  async function onRemove() {
    if (!window.confirm(`Remove ${memberName} from this committee?`)) return

    setError(null)
    setBusy('remove')
    try {
      const result = await removeCommitteeMemberAction({ memberId })
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy !== null}
          onClick={onRotate}
        >
          <RefreshCw aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          New link
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy !== null}
          onClick={onRemove}
          className="text-ink-400 hover:text-danger"
        >
          <UserMinus aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          Remove
        </Button>
      </div>

      {token ? <ReviewLink token={token} /> : null}

      {error ? (
        <p
          role="alert"
          className="max-w-[18rem] text-right text-[11px] leading-snug text-danger"
        >
          {error}
        </p>
      ) : null}
    </div>
  )
}
