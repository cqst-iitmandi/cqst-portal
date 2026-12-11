'use client'

import { useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { toggleOnboardingAction } from '@/server/actions/onboarding-admin'
import { onboardingAdminCopy } from './admin-copy'

export interface OnboardingToggleFormProps {
  initialEnabled: boolean
}

/** Opens or closes the public join form through the `onboarding.enabled` flag. */
export function OnboardingToggleForm({ initialEnabled }: OnboardingToggleFormProps) {
  const copy = onboardingAdminCopy.toggle
  const [enabled, setEnabled] = useState(initialEnabled)
  const [savedEnabled, setSavedEnabled] = useState(initialEnabled)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)
    try {
      const result = await toggleOnboardingAction({ enabled })
      if (result.ok) {
        setSavedEnabled(enabled)
        setNotice({ ok: true, text: result.message })
      } else {
        setEnabled(savedEnabled)
        setNotice({ ok: false, text: result.message })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-2 rounded-sm border border-line bg-surface px-4 py-3"
    >
      <label className="flex items-center gap-2.5 text-[13px] font-medium text-ink">
        <Checkbox
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
          disabled={busy}
        />
        {enabled ? copy.on : copy.off}
      </label>
      <p className="text-[11px] leading-relaxed text-ink-400">{copy.hint}</p>
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          variant="outline"
          loading={busy}
          disabled={busy || enabled === savedEnabled}
        >
          {copy.save}
        </Button>
        {notice ? (
          <span
            role="status"
            className={
              notice.ok ? 'text-[11px] text-success' : 'text-[11px] text-danger'
            }
          >
            {notice.text}
          </span>
        ) : null}
      </div>
    </form>
  )
}
