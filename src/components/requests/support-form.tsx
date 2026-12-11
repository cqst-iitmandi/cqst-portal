'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { REQUEST_COPY } from '@/components/requests/copy'
import {
  supportOfficeRequestAction,
  withdrawSupportAction,
} from '@/server/actions/office-requests'

/**
 * Support is one row per member. The button flips between recording and
 * withdrawing; the database's unique key is the real guard against a double row.
 */
export function SupportForm({
  requestId,
  supported,
  canSupport,
}: {
  requestId: string
  supported: boolean
  canSupport: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [comment, setComment] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const copy = REQUEST_COPY.detail

  function onSupport(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setMessage(null)

    startTransition(async () => {
      const result = await supportOfficeRequestAction({
        requestId,
        comment: comment.trim() || undefined,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setComment('')
      setMessage(result.message)
      router.refresh()
    })
  }

  function onWithdraw() {
    setError(null)
    setMessage(null)

    startTransition(async () => {
      const result = await withdrawSupportAction({ requestId })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setMessage(result.message)
      router.refresh()
    })
  }

  if (supported) {
    return (
      <div className="space-y-3">
        <p className="text-[13px] text-ink-600">{copy.supported}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onWithdraw}
          disabled={pending}
        >
          {pending ? copy.withdrawing : copy.withdraw}
        </Button>
        {error ? (
          <p role="alert" className="text-[12px] text-danger">
            {error}
          </p>
        ) : null}
        {message ? <p className="text-[12px] text-ink-500">{message}</p> : null}
      </div>
    )
  }

  if (!canSupport) {
    return <p className="text-[13px] text-ink-400">{copy.closedHint}</p>
  }

  return (
    <form onSubmit={onSupport} className="space-y-3">
      <Field id="request-support-comment" label={copy.commentLabel}>
        <Textarea
          id="request-support-comment"
          name="comment"
          rows={3}
          maxLength={1000}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          placeholder={copy.commentPlaceholder}
        />
      </Field>

      {error ? (
        <p role="alert" className="text-[12px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}
      {message ? <p className="text-[12px] text-ink-500">{message}</p> : null}

      <Button type="submit" size="sm" disabled={pending}>
        {pending ? copy.supporting : copy.support}
      </Button>
    </form>
  )
}
