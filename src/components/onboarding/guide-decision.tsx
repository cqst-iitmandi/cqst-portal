'use client'

import { useState } from 'react'
import { Check, CircleAlert, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { decideOnboardingGuideAction } from '@/server/actions/onboarding'

import { GUIDE_COPY } from './copy'

export interface GuideDecisionProps {
  /** `guide_token` from the link emailed to the guide. */
  token: string
}

export function GuideDecision({ token }: GuideDecisionProps) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [decided, setDecided] = useState<'approve' | 'reject' | null>(null)

  async function decide(decision: 'approve' | 'reject') {
    setError(null)
    setBusy(decision)
    try {
      const result = await decideOnboardingGuideAction(token, decision, note)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setDecided(result.decision)
    } catch {
      setError('The decision could not be recorded. Check your connection and try again.')
    } finally {
      setBusy(null)
    }
  }

  if (decided) {
    const approved = decided === 'approve'
    return (
      <div
        className={
          approved
            ? 'rounded-sm border border-success/40 bg-success-soft/40 p-5'
            : 'rounded-sm border border-danger/30 bg-danger-soft/30 p-5'
        }
      >
        <p
          className={
            approved
              ? 'flex items-center gap-2 text-stamp text-success'
              : 'flex items-center gap-2 text-stamp text-danger'
          }
        >
          {approved ? (
            <Check aria-hidden="true" className="size-3.5" />
          ) : (
            <X aria-hidden="true" className="size-3.5" />
          )}
          {approved ? 'Approved' : 'Rejected'}
        </p>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-600">
          {approved ? GUIDE_COPY.approved : GUIDE_COPY.rejected}
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <Field
        id="guideNote"
        label={GUIDE_COPY.noteLabel}
        hint={GUIDE_COPY.noteHint}
        required={false}
      >
        <Textarea
          id="guideNote"
          rows={4}
          maxLength={2000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Anything the office should know about this applicant."
        />
      </Field>

      {error ? (
        <p
          role="alert"
          className="flex items-start gap-2 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger"
        >
          <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="primary"
          loading={busy === 'approve'}
          disabled={busy !== null}
          onClick={() => decide('approve')}
        >
          {GUIDE_COPY.approve}
        </Button>
        <Button
          type="button"
          variant="danger"
          loading={busy === 'reject'}
          disabled={busy !== null || note.trim().length < 5}
          onClick={() => decide('reject')}
          title={
            note.trim().length < 5 ? 'Add a short note before rejecting.' : undefined
          }
        >
          {GUIDE_COPY.reject}
        </Button>
      </div>
      {note.trim().length < 5 ? (
        <p className="text-[11px] text-ink-400">
          Rejecting needs a short note for the applicant.
        </p>
      ) : null}
    </div>
  )
}
