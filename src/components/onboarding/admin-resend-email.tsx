'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Send } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { resendOnboardingEmailAction } from '@/server/actions/onboarding-admin'

export interface OnboardingEmailResendProps {
  applicationId: string
  label: string
  description: string
}

/** Resend the account welcome link (and, while a legacy row waits, nothing else). */
export function OnboardingEmailResend({
  applicationId,
  label,
  description,
}: OnboardingEmailResendProps) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function resend() {
    setBusy(true)
    setNotice(null)
    try {
      const result = await resendOnboardingEmailAction({ applicationId })
      if (!result.ok) {
        setNotice({ ok: false, text: result.message })
        return
      }
      setNotice({ ok: true, text: result.message ?? 'Email queued.' })
      router.refresh()
    } catch {
      setNotice({
        ok: false,
        text: 'The email could not be queued. Check your connection and try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-[12px] leading-relaxed text-ink-600">{description}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={busy}
        disabled={busy}
        onClick={resend}
      >
        <Send aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        {label}
      </Button>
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
    </div>
  )
}
