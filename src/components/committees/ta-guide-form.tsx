'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { committeeCopy } from '@/components/committees/copy'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { assignTaGuideAction } from '@/server/actions/committees'

export interface GuideOption {
  id: string
  name: string
}

/**
 * Assign the TA guide. The server closes the previous history row, inserts the
 * new one, updates the profile and mails both people.
 */
export function TaGuideForm({
  scholarId,
  guides,
  currentGuideId,
}: {
  scholarId: string
  guides: readonly GuideOption[]
  currentGuideId: string | null
}) {
  const router = useRouter()
  const [taGuideId, setTaGuideId] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setMessage(null)

    if (!taGuideId) {
      setError('Choose a professor.')
      return
    }
    if (taGuideId === currentGuideId) {
      setError('That professor is already the TA guide.')
      return
    }

    setBusy(true)
    try {
      const result = await assignTaGuideAction({
        scholarId,
        taGuideId,
        reason: reason.trim().length > 0 ? reason : undefined,
      })
      if (!result.ok) {
        setError(result.message)
        return
      }
      setMessage(result.message)
      setTaGuideId('')
      setReason('')
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  if (guides.length === 0) {
    return (
      <p className="text-[12px] leading-relaxed text-ink-400">
        No professor account is available to take TA-guide duty.
      </p>
    )
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="taGuide" label={committeeCopy.detail.taChoose}>
          <Select
            id="taGuide"
            value={taGuideId}
            onChange={(event) => setTaGuideId(event.target.value)}
          >
            <option value="">Choose a professor</option>
            {guides.map((guide) => (
              <option key={guide.id} value={guide.id}>
                {guide.name}
                {guide.id === currentGuideId ? ' (current)' : ''}
              </option>
            ))}
          </Select>
        </Field>

        <Field id="taReason" label={committeeCopy.detail.taReason}>
          <Input
            id="taReason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={400}
            placeholder="Rotation of teaching duty"
          />
        </Field>
      </div>

      <div className="flex flex-col gap-2">
        <Button type="submit" variant="outline" loading={busy} className="self-start">
          {committeeCopy.detail.taAssign}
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
