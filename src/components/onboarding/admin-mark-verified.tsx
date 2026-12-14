'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { markOnboardingEmailVerifiedAction } from '@/server/actions/onboarding-admin'

export interface OnboardingMarkVerifiedProps {
  applicationId: string
}

/** Manual fallback when the applicant cannot open the institute inbox. */
export function OnboardingMarkVerified({ applicationId }: OnboardingMarkVerifiedProps) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function mark() {
    setBusy(true)
    setNotice(null)
    try {
      const result = await markOnboardingEmailVerifiedAction({ applicationId })
      setNotice({ ok: result.ok, text: result.message })
      if (result.ok) router.refresh()
    } catch {
      setNotice({ ok: false, text: 'The application could not be updated.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-[12px] leading-relaxed text-ink-600">
        Use this only after confirming the person controls the institute address by another
        route. It records the verification, clears the code and moves the application to the
        office queue. A professor application then creates its account automatically.
      </p>
      <Button type="button" variant="outline" size="sm" loading={busy} disabled={busy} onClick={mark}>
        <Check aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        Mark email verified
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
