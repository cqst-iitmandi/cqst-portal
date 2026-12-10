'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CircleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { decideClaim } from '@/server/actions/claims'

import { CLAIM_COPY } from './copy'

type ClaimDecision = 'approve' | 'return' | 'reject'

export interface ClaimDecisionFormProps {
  claimId: string
  reference: string
  /** True when approval at this stage closes the claim. */
  finalStage: boolean
  /** Overrides the approve button label (recommend vs approve). */
  approveLabel?: string
  className?: string
}

/**
 * Approve / return / reject with the comment the trail stores.
 *
 * The form never decides which stage it acts on: the action re-reads the claim's
 * stage and the signed-in approver from the database, so a stale page cannot
 * record a decision at the wrong stage.
 */
export function ClaimDecisionForm({
  claimId,
  reference,
  finalStage,
  approveLabel,
  className,
}: ClaimDecisionFormProps) {
  const router = useRouter()
  const [comments, setComments] = useState('')
  const [pending, setPending] = useState<ClaimDecision | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function record(decision: ClaimDecision) {
    setError(null)

    if (decision !== 'approve' && comments.trim().length < 5) {
      setError('Give a short reason so the claimant knows what to correct.')
      return
    }

    setPending(decision)
    try {
      const result = await decideClaim(claimId, decision, comments)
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
        id={`claim-comments-${claimId}`}
        label={CLAIM_COPY.comments}
        hint={CLAIM_COPY.commentsHint}
      >
        <Textarea
          id={`claim-comments-${claimId}`}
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
          {approveLabel ??
            (finalStage ? CLAIM_COPY.approveFinal : CLAIM_COPY.approveGuide)}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={pending === 'return'}
          disabled={pending !== null}
          onClick={() => void record('return')}
        >
          {CLAIM_COPY.decideReturn}
        </Button>
        <Button
          type="button"
          variant="danger"
          size="sm"
          loading={pending === 'reject'}
          disabled={pending !== null}
          onClick={() => void record('reject')}
        >
          {CLAIM_COPY.decideReject}
        </Button>
      </div>
    </div>
  )
}
