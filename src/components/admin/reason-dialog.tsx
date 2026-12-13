'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'

import { Button, type ButtonVariant } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Textarea } from '@/components/ui/input'
import { useFocusTrap } from '@/components/ui/use-focus-trap'
import { adminCopy } from './copy'

export interface ReasonDialogProps {
  title: string
  description: string
  confirmLabel: string
  tone?: ButtonVariant
  busy: boolean
  serverError?: string | null
  onCancel: () => void
  onConfirm: (reason: string) => void
}

/** A small reasoned-action dialog. The action re-validates the reason. */
export function ReasonDialog({
  title,
  description,
  confirmLabel,
  tone = 'primary',
  busy,
  serverError = null,
  onCancel,
  onConfirm,
}: ReasonDialogProps) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) onCancel()
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [busy, onCancel])

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = reason.trim()
    if (trimmed.length < 5) {
      setError(adminCopy.actions.reasonRequired)
      return
    }
    setError(null)
    onConfirm(trimmed)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label={adminCopy.common.close}
        tabIndex={-1}
        onClick={onCancel}
        disabled={busy}
        className="animate-fade absolute inset-0 h-full w-full cursor-default bg-ink-900/50"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="reason-dialog-title"
        aria-describedby="reason-dialog-description"
        className="animate-fade relative w-full max-w-md rounded-sm border border-line bg-surface shadow-modal"
      >
        <div className="border-b border-line px-5 py-4">
          <h2
            id="reason-dialog-title"
            className="font-display text-lg leading-snug text-ink"
          >
            {title}
          </h2>
          <p
            id="reason-dialog-description"
            className="mt-1 text-[12px] leading-relaxed text-ink-500"
          >
            {description}
          </p>
        </div>

        <form onSubmit={onSubmit}>
          <div className="px-5 py-4">
            <Field
              id="reason"
              label={adminCopy.actions.reasonLabel}
              hint={adminCopy.actions.reasonHint}
              error={error ?? undefined}
              required
            >
              <Textarea
                id="reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                autoFocus
                invalid={error !== null}
                placeholder="Recorded in the audit log"
              />
            </Field>
          </div>

          {serverError ? (
            <p
              role="alert"
              className="border-t border-danger/30 bg-danger-soft/40 px-5 py-2.5 text-[12px] leading-relaxed text-danger"
            >
              {serverError}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onCancel}
              disabled={busy}
            >
              {adminCopy.common.cancel}
            </Button>
            <Button type="submit" variant={tone} size="sm" loading={busy}>
              {confirmLabel}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
