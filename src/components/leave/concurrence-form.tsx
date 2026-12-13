'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { CircleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { recordLeaveConcurrenceAction } from '@/server/actions/leave'

/**
 * TA supervisor / incharge concurrence.
 *
 * This records an opinion against the request. It is deliberately not a third
 * approval stage: the request stays with its current approver and the printed
 * record shows the concurrence beside the guide/PI decision.
 */
export function ConcurrenceForm({ requestId }: { requestId: string }) {
  const router = useRouter()
  const [comments, setComments] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function record(decision: 'concur' | 'object') {
    setError(null)
    if (decision === 'object' && comments.trim().length < 5) {
      setError('Say what needs to change before concurrence.')
      return
    }

    startTransition(async () => {
      const result = await recordLeaveConcurrenceAction(requestId, decision, comments)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setComments('')
      router.refresh()
    })
  }

  return (
    <div className="rounded-sm border border-line bg-paper px-4 py-4">
      <Field
        id={`ta-concurrence-${requestId}`}
        label="TA supervisor / incharge note"
        hint="Recorded on the request; does not move it to another stage."
      >
        <Textarea
          id={`ta-concurrence-${requestId}`}
          rows={2}
          value={comments}
          onChange={(event) => {
            setComments(event.target.value)
            setError(null)
          }}
          disabled={pending}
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
          size="sm"
          variant="primary"
          loading={pending}
          disabled={pending}
          onClick={() => record('concur')}
        >
          Record concurrence
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => record('object')}
        >
          Record objection
        </Button>
      </div>
    </div>
  )
}
