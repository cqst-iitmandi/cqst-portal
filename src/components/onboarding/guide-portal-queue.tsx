'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check, CircleAlert, X } from 'lucide-react'

import { formatDay } from '@/components/admin/format'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { affiliationLabel, roleLabel } from '@/lib/onboarding'
import { decideOnboardingGuideInPortalAction } from '@/server/actions/onboarding'
import { onboardingStatusLabel, onboardingStatusVariant } from './status'
import { StatusStamp } from '@/components/ui/stamp'
import type { OnboardingStatus } from '@/types/database'

import { GUIDE_QUEUE_COPY } from './copy'

export interface GuideQueueItem {
  id: string
  ref: string | null
  full_name: string
  role_key: string
  affiliation: string
  affiliation_other: string | null
  joined_on: string | null
  tenure_end: string | null
}

/**
 * The signed-in guide's queue.
 *
 * The action re-reads the row and requires `guide_id = session.id`, so this
 * list is a convenience: it never carries authority of its own.
 */
export interface GuideApprovedItem {
  id: string
  ref: string | null
  full_name: string
  role_key: string
  affiliation: string
  affiliation_other: string | null
  joined_on: string | null
  guide_approved_at: string
  status: string
}

/** Students this professor already approved as guide; read-only history. */
export function GuideApprovedList({ rows }: { rows: readonly GuideApprovedItem[] }) {
  if (rows.length === 0) {
    return <p className="mt-4 text-[12px] text-ink-400">No students approved as guide yet.</p>
  }
  return (
    <ul className="mt-4 divide-y divide-line rounded-sm border border-line bg-surface">
      {rows.map((row) => (
        <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="font-mono text-[11px] tracking-wide text-ink-400">
              {row.ref ?? row.id.slice(0, 8)}
            </p>
            <p className="mt-0.5 truncate font-display text-base leading-snug text-ink">
              {row.full_name}
            </p>
            <p className="mt-0.5 text-[12px] text-ink-500">
              {roleLabel(row.role_key)}
              <span aria-hidden="true" className="mx-1.5 text-ink-300">·</span>
              {row.affiliation === 'other'
                ? row.affiliation_other?.trim() || 'Other'
                : affiliationLabel(row.affiliation)}
              <span aria-hidden="true" className="mx-1.5 text-ink-300">·</span>
              Approved as guide on {formatDay(row.guide_approved_at)}
            </p>
          </div>
          <StatusStamp variant={onboardingStatusVariant(row.status as OnboardingStatus)}>
            {onboardingStatusLabel(row.status)}
          </StatusStamp>
        </li>
      ))}
    </ul>
  )
}

export function GuidePortalQueue({ rows }: { rows: readonly GuideQueueItem[] }) {
  if (rows.length === 0) {
    return <p className="mt-4 text-[12px] text-ink-400">{GUIDE_QUEUE_COPY.empty}</p>
  }

  return (
    <div className="mt-4 space-y-4">
      {rows.map((row) => (
        <GuideQueueCard key={row.id} row={row} />
      ))}
    </div>
  )
}

function GuideQueueCard({ row }: { row: GuideQueueItem }) {
  const router = useRouter()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [decided, setDecided] = useState<'approve' | 'reject' | null>(null)

  async function decide(decision: 'approve' | 'reject') {
    setError(null)
    setBusy(decision)
    try {
      const result = await decideOnboardingGuideInPortalAction({
        applicationId: row.id,
        decision,
        note: note.trim().length > 0 ? note.trim() : undefined,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setDecided(result.decision)
      router.refresh()
    } catch {
      setError('The decision could not be recorded. Check your connection and try again.')
    } finally {
      setBusy(null)
    }
  }

  const dates =
    row.joined_on && row.tenure_end
      ? `${formatDay(row.joined_on)} — ${formatDay(row.tenure_end)}`
      : row.joined_on
        ? `${formatDay(row.joined_on)} — ${GUIDE_QUEUE_COPY.openEnded}`
        : GUIDE_QUEUE_COPY.openEnded

  return (
    <article className="rounded-sm border border-line bg-surface px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-[11px] tracking-wide text-ink-400">
            {row.ref ?? row.id.slice(0, 8)}
          </p>
          <h3 className="mt-1 truncate font-display text-base leading-snug text-ink">
            {row.full_name}
          </h3>
          <p className="mt-1 text-[12px] text-ink-500">
            {roleLabel(row.role_key)}
            <span aria-hidden="true" className="mx-1.5 text-ink-300">
              ·
            </span>
            {row.affiliation === 'other'
              ? row.affiliation_other?.trim() || 'Other'
              : affiliationLabel(row.affiliation)}
          </p>
          <p className="tnum mt-1 text-[11px] text-ink-400">
            {GUIDE_QUEUE_COPY.dates}: {dates}
          </p>
        </div>
      </div>

      {decided ? (
        <p
          className={
            decided === 'approve'
              ? 'mt-3 flex items-center gap-2 border-l-2 border-success bg-success-soft/50 px-3 py-2 text-[12px] text-success'
              : 'mt-3 flex items-center gap-2 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger'
          }
        >
          {decided === 'approve' ? (
            <Check aria-hidden="true" className="size-3.5" />
          ) : (
            <X aria-hidden="true" className="size-3.5" />
          )}
          {decided === 'approve' ? GUIDE_QUEUE_COPY.approved : GUIDE_QUEUE_COPY.rejected}
        </p>
      ) : (
        <>
          <div className="mt-3">
            <Field
              id={`guide-note-${row.id}`}
              label={GUIDE_QUEUE_COPY.noteLabel}
              hint={GUIDE_QUEUE_COPY.noteHint}
              required={false}
            >
              <Textarea
                id={`guide-note-${row.id}`}
                rows={2}
                maxLength={2000}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                disabled={busy !== null}
              />
            </Field>
          </div>

          {error ? (
            <p
              role="alert"
              className="mt-2 flex items-start gap-2 border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] leading-relaxed text-danger"
            >
              <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
              <span>{error}</span>
            </p>
          ) : null}

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy === 'approve'}
              disabled={busy !== null}
              onClick={() => decide('approve')}
            >
              {GUIDE_QUEUE_COPY.approve}
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              loading={busy === 'reject'}
              disabled={busy !== null || note.trim().length < 5}
              onClick={() => decide('reject')}
              title={note.trim().length < 5 ? GUIDE_QUEUE_COPY.rejectRequired : undefined}
            >
              {GUIDE_QUEUE_COPY.reject}
            </Button>
            {note.trim().length < 5 ? (
              <p className="text-[11px] text-ink-400">
                {GUIDE_QUEUE_COPY.rejectRequired}
              </p>
            ) : null}
          </div>
        </>
      )}
    </article>
  )
}
