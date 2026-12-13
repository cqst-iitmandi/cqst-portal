'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Send } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { resendGuideInvitationAction } from '@/server/actions/onboarding'

import { onboardingAdminCopy } from './admin-copy'

export interface OnboardingGuideResendProps {
  applicationId: string
  hasGuide: boolean
}

/**
 * Re-mints the guide token and emails the link again. Shown only for a row in
 * `guide_pending`; the action re-checks the status, the org and the guide's live
 * professor grant.
 */
export function OnboardingGuideResend({
  applicationId,
  hasGuide,
}: OnboardingGuideResendProps) {
  const copy = onboardingAdminCopy.resend
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  if (!hasGuide) {
    return <p className="text-[12px] text-ink-500">{copy.missingGuide}</p>
  }

  async function resend() {
    setBusy(true)
    setNotice(null)
    try {
      const result = await resendGuideInvitationAction({ applicationId })
      if (!result.ok) {
        setNotice({ ok: false, text: result.message })
        return
      }
      setNotice({
        ok: true,
        text: `A fresh invitation was emailed to ${result.sentTo}. The previous link no longer works.`,
      })
      router.refresh()
    } catch {
      setNotice({
        ok: false,
        text: 'The invitation could not be sent. Check your connection and try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-[12px] leading-relaxed text-ink-600">{copy.description}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={busy}
        disabled={busy}
        onClick={resend}
      >
        <Send aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        {copy.button}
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
