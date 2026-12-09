'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CircleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { decideLeave } from '@/server/actions/leave'
import { LEAVE_COPY } from './copy'

type Decision = 'approve' | 'return' | 'reject'

export interface DecisionFormProps {
  requestId: string
  reference: string
  /** True at the chair stage, where approval is final. */
  finalStage: boolean
  /** Overrides the approve button label (verify vs recommend at stage 1). */
  approveLabel?: string
  className?: string
}

/**
 * Approve / return / reject, with the comment the trail will store.
 *
 * The form never decides which stage it is acting on: the server reads the
 * request's current stage and the approver's turn from the database, so a stale
 * page cannot record a decision at the wrong stage.
 */
export function DecisionForm({
  requestId,
  reference,
  finalStage,
  approveLabel,
  className,
}: DecisionFormProps) {
  const router = useRouter()
  const [comments, setComments] = useState('')
  const [pending, setPending] = useState<Decision | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function record(decision: Decision) {
    setError(null)

    if (decision !== 'approve' && comments.trim().length < 5) {
      setError('Give a short reason so the applicant knows what to correct.')
      return
    }

    setPending(decision)
    try {
      const result = await decideLeave(requestId, decision, comments)
      if (!result.ok) {
        setError(result.message)
        return
      }

      setComments('')
      router.refresh()
    } finally {
      setPending(null)
    }
  }

  return (
    <div className={className}>
      <Field
        id={`comments-${requestId}`}
        label={LEAVE_COPY.comments}
        hint={LEAVE_COPY.commentsHint}
      >
        <Textarea
          id={`comments-${requestId}`}
          rows={2}
          value={comments}
          onChange={(event) => {
            setComments(event.target.value)
            setError(null)
          }}
          placeholder={`Decision on ${reference}`}
        />
      </Field>

      {error ? (
        <p
          role="alert"
          className="mt-2 flex items-start gap-2 text-[12px] leading-relaxed text-danger"
        >
          <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={pending === 'approve'}
          disabled={pending !== null}
          onClick={() => void record('approve')}
        >
          {approveLabel ?? (finalStage ? 'Approve — final' : 'Recommend')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={pending === 'return'}
          disabled={pending !== null}
          onClick={() => void record('return')}
        >
          {LEAVE_COPY.decideReturn}
        </Button>
        <Button
          type="button"
          variant="danger"
          size="sm"
          loading={pending === 'reject'}
          disabled={pending !== null}
          onClick={() => void record('reject')}
        >
          {LEAVE_COPY.decideReject}
        </Button>
      </div>
    </div>
  )
}
