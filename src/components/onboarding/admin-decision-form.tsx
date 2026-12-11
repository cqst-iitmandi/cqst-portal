'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import {
  approveOnboardingApplication,
  rejectOnboardingApplication,
} from '@/server/actions/onboarding-admin'
import { onboardingAdminCopy } from './admin-copy'

export interface OnboardingDecisionFormProps {
  applicationId: string
  /** False when the viewer's rank cannot create the role the application asks for. */
  canApprove: boolean
  approveBlockedReason?: string
}

/**
 * Approve or reject one application. The action re-reads the row, so a second
 * browser tab cannot double-decide it; the page refreshes to show the result.
 */
export function OnboardingDecisionForm({
  applicationId,
  canApprove,
  approveBlockedReason,
}: OnboardingDecisionFormProps) {
  const copy = onboardingAdminCopy.decision
  const router = useRouter()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function onApprove() {
    setError(null)
    setNotice(null)
    setBusy('approve')
    try {
      const result = await approveOnboardingApplication({
        applicationId,
        note: note.trim().length > 0 ? note.trim() : undefined,
      })
      setNotice({ ok: result.ok, text: result.message })
      if (result.ok) {
        setNote('')
        router.refresh()
      }
    } finally {
      setBusy(null)
    }
  }

  async function onReject() {
    const trimmed = note.trim()
    if (trimmed.length < 10) {
      setError(copy.rejectRequired)
      return
    }

    setError(null)
    setNotice(null)
    setBusy('reject')
    try {
      const result = await rejectOnboardingApplication({ applicationId, note: trimmed })
      setNotice({ ok: result.ok, text: result.message })
      if (result.ok) {
        setNote('')
        router.refresh()
      }
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      <Field
        id="office-note"
        label={copy.noteLabel}
        hint={copy.approveHint}
        error={error ?? undefined}
      >
        <Textarea
          id="office-note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={4}
          invalid={error !== null}
          placeholder="Recorded on the application and in the audit log"
          disabled={busy !== null}
        />
      </Field>

      {notice ? (
        <p
          role="status"
          className={
            notice.ok
              ? 'border-l-2 border-success bg-success-soft/50 px-3 py-2 text-[12px] leading-relaxed text-success'
              : 'border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger'
          }
        >
          {notice.text}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={busy === 'approve'}
          disabled={busy !== null || !canApprove}
          onClick={onApprove}
        >
          {copy.approve}
        </Button>
        <Button
          type="button"
          variant="danger"
          size="sm"
          loading={busy === 'reject'}
          disabled={busy !== null}
          onClick={onReject}
        >
          {copy.reject}
        </Button>
      </div>

      {!canApprove && approveBlockedReason ? (
        <p className="border-l-2 border-gold bg-gold-50/60 px-3 py-2 text-[12px] leading-relaxed text-ink-600">
          {approveBlockedReason}
        </p>
      ) : null}
    </div>
  )
}
