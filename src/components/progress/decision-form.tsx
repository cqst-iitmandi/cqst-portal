'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { progressCopy } from '@/components/progress/copy'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { decideProgressReportAction } from '@/server/actions/progress'

/**
 * Guide / office decision on one submitted report.
 *
 * The note is required when returning; the action re-checks that, so the client
 * hint is only here to save a round trip.
 */
export function ProgressDecisionForm({
  reportId,
  periodLabel,
}: {
  reportId: string
  periodLabel: string
}) {
  const router = useRouter()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'approved' | 'returned' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function decide(decision: 'approved' | 'returned') {
    setError(null)

    if (decision === 'returned' && note.trim().length < 3) {
      setError('Say what needs to change before returning the report.')
      return
    }

    setBusy(decision)
    try {
      const result = await decideProgressReportAction({ reportId, decision, note })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setNote('')
      router.refresh()
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-3 border-t border-line pt-4">
      <Field
        id={`note-${reportId}`}
        label={`${progressCopy.decisionNote} — ${periodLabel}`}
        hint={progressCopy.decisionHint}
      >
        <Textarea
          id={`note-${reportId}`}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={3}
          maxLength={2000}
        />
      </Field>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          loading={busy === 'approved'}
          disabled={busy !== null}
          onClick={() => decide('approved')}
        >
          {progressCopy.approve}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={busy === 'returned'}
          disabled={busy !== null}
          onClick={() => decide('returned')}
        >
          {progressCopy.return}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="text-[12px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
