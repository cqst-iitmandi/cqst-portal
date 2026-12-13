'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import {
  expireAbandonedApplicationsAction,
  releaseOnboardingApplication,
} from '@/server/actions/onboarding-admin'

export interface OnboardingReleaseProps {
  applicationId: string
  reference: string
  /** The status the row is in; the release is only offered for a live row. */
  status: string
}

/**
 * Release one abandoned application (audit 04, H2).
 *
 * The unique institute-email index ignores `withdrawn`, so releasing the row is
 * what lets a person who lost their verify mail apply again. The action keeps
 * the row, its files and its audit trail, and does not email the applicant.
 */
export function OnboardingReleaseButton({
  applicationId,
  reference,
  status,
}: OnboardingReleaseProps) {
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function onRelease() {
    const trimmed = note.trim()
    if (trimmed.length < 10) {
      setError('Give a reason of at least 10 characters.')
      return
    }

    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await releaseOnboardingApplication({ applicationId, note: trimmed })
      if (result.ok) {
        setNotice(result.message)
        setConfirming(false)
        setNote('')
        router.refresh()
      } else {
        setError(result.message)
      }
    } finally {
      setBusy(false)
    }
  }

  // Only a live row holds the email; a closed one has nothing to release.
  if (['rejected', 'withdrawn', 'expired', 'approved'].includes(status)) return null

  return (
    <div className="space-y-2">
      {confirming ? (
        <div className="space-y-3 rounded-sm border border-line bg-paper/60 px-3 py-3">
          <p className="text-[12px] leading-relaxed text-ink-600">
            Release <strong>{reference}</strong> and free its institute email? The
            application becomes “released”, the record and its files stay, and the
            applicant is not emailed.
          </p>
          <Field
            id="release-note"
            label="Reason"
            hint="Recorded on the application and in the audit log."
            error={error ?? undefined}
          >
            <Textarea
              id="release-note"
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              invalid={error !== null}
              disabled={busy}
              placeholder="For example: applicant lost the verification mail and asked to reapply"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={busy}
              onClick={onRelease}
            >
              Release application
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setConfirming(false)
                setError(null)
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setConfirming(true)}
        >
          Release abandoned application
        </Button>
      )}

      {error && !confirming ? (
        <p role="alert" className="text-[11px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-[11px] leading-relaxed text-success">
          {notice}
        </p>
      ) : null}
    </div>
  )
}

/**
 * The release control as it appears on the application detail page: a card that
 * renders nothing once the row is closed.
 */
export function OnboardingReleasePanel({
  applicationId,
  reference,
  status,
}: OnboardingReleaseProps) {
  if (['rejected', 'withdrawn', 'expired', 'approved'].includes(status)) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle>Release</CardTitle>
        <CardDescription>
          Free the institute email when the applicant has abandoned the application. The
          record, the reason and the uploaded files are kept.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <OnboardingReleaseButton
          applicationId={applicationId}
          reference={reference}
          status={status}
        />
      </CardContent>
    </Card>
  )
}

/**
 * Bulk cleanup for the queue: release every application that has sat undecided
 * longer than the window. Without this, a dropped application holds an
 * institute email for ever.
 */
export function OnboardingExpireForm() {
  const router = useRouter()
  const [days, setDays] = useState('30')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function onExpire() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const result = await expireAbandonedApplicationsAction({ olderThanDays: days })
      if (result.ok) {
        setNotice(result.message)
        router.refresh()
      } else {
        setError(result.message)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2 rounded-sm border border-line bg-surface px-4 py-3">
      <p className="text-[13px] font-medium text-ink">Release abandoned applications</p>
      <p className="text-[11px] leading-relaxed text-ink-400">
        An unverified or undecided application holds its institute email. Releasing it
        lets the person apply again; the record and files are kept.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[11px] text-ink-400">
          Older than (days)
          <Input
            type="number"
            min={1}
            max={3650}
            value={days}
            onChange={(event) => setDays(event.target.value)}
            className="h-8 w-[110px] text-[12px]"
          />
        </label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={busy}
          onClick={onExpire}
        >
          Release
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-[11px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-[11px] leading-relaxed text-success">
          {notice}
        </p>
      ) : null}
    </div>
  )
}
