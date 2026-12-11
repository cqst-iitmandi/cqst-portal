'use client'

import { useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { progressCopy } from '@/components/progress/copy'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { submitProgressReportAction } from '@/server/actions/progress'

const MAX_PDF_BYTES = 10 * 1024 * 1024

/** Scholar form: period, summary and an optional PDF, posted as `FormData`. */
export function ProgressSubmitForm() {
  const router = useRouter()
  const formRef = useRef<HTMLFormElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setMessage(null)

    const form = event.currentTarget
    const data = new FormData(form)
    const document = data.get('document')
    if (document instanceof File && document.size > MAX_PDF_BYTES) {
      setError('The PDF must be 10 MB or smaller.')
      return
    }

    setBusy(true)
    try {
      const result = await submitProgressReportAction(data)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setMessage(result.message)
      formRef.current?.reset()
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="periodLabel" label={progressCopy.periodLabel} required>
          <Input
            id="periodLabel"
            name="periodLabel"
            placeholder={progressCopy.periodLabelPlaceholder}
            maxLength={120}
            required
          />
        </Field>
        <Field id="periodStart" label={progressCopy.periodStart}>
          <Input id="periodStart" name="periodStart" type="date" />
        </Field>
        <Field id="periodEnd" label={progressCopy.periodEnd}>
          <Input id="periodEnd" name="periodEnd" type="date" />
        </Field>
      </div>

      <Field id="summary" label={progressCopy.summary} required>
        <Textarea
          id="summary"
          name="summary"
          rows={7}
          maxLength={20_000}
          placeholder={progressCopy.summaryPlaceholder}
          required
        />
      </Field>

      <Field id="document" label={progressCopy.document} hint={progressCopy.documentHint}>
        <Input id="document" name="document" type="file" accept="application/pdf,.pdf" />
      </Field>

      <div className="flex flex-col gap-2">
        <Button type="submit" loading={busy} className="self-start">
          {progressCopy.submit}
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
      </div>
    </form>
  )
}
