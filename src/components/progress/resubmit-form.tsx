'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { progressCopy } from '@/components/progress/copy'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { resubmitProgressReportAction } from '@/server/actions/progress'

const MAX_PDF_BYTES = 10 * 1024 * 1024

/**
 * Scholar correction form for a returned report (0055).
 *
 * Only the summary and the attachment are editable; the period is part of the
 * record the committee already saw. Submitting puts the report back to
 * `submitted` as a new attempt and mails the assigned guide.
 */
export function ProgressResubmitForm({
  reportId,
  summary,
  periodLabel,
}: {
  reportId: string
  summary: string
  periodLabel: string
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setMessage(null)

    const data = new FormData(event.currentTarget)
    data.set('reportId', reportId)

    const document = data.get('document')
    if (document instanceof File && document.size > MAX_PDF_BYTES) {
      setError('The PDF must be 10 MB or smaller.')
      return
    }

    setBusy(true)
    try {
      const result = await resubmitProgressReportAction(data)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setMessage(result.message)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="rounded-xs border border-gold/60 bg-gold-50/40 px-3 py-2.5">
      <summary className="cursor-pointer text-[12px] font-medium text-gold-700">
        {progressCopy.correct}: {periodLabel}
      </summary>

      <form onSubmit={onSubmit} className="mt-3 space-y-3">
        <Field id={`summary-${reportId}`} label={progressCopy.summary} required>
          <Textarea
            id={`summary-${reportId}`}
            name="summary"
            rows={5}
            maxLength={20_000}
            defaultValue={summary}
            required
          />
        </Field>

        <Field
          id={`document-${reportId}`}
          label={progressCopy.replaceDocument}
          hint={progressCopy.replaceDocumentHint}
        >
          <Input
            id={`document-${reportId}`}
            name="document"
            type="file"
            accept="application/pdf,.pdf"
          />
        </Field>

        <Button type="submit" variant="gold" size="sm" loading={busy}>
          {progressCopy.resubmit}
        </Button>

        {error ? (
          <p role="alert" className="text-[12px] leading-snug text-danger">
            {error}
          </p>
        ) : null}
        {message ? (
          <p role="status" className="text-[12px] leading-snug text-success">
            {message}
          </p>
        ) : null}
      </form>
    </details>
  )
}
