'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { removeOnboardingApplication } from '@/server/actions/onboarding-admin'
import { onboardingAdminCopy } from './admin-copy'

export interface OnboardingRemoveButtonProps {
  applicationId: string
  reference: string
}

/** Super-administrator deletion, behind an explicit second click. */
export function OnboardingRemoveButton({
  applicationId,
  reference,
}: OnboardingRemoveButtonProps) {
  const copy = onboardingAdminCopy.remove
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onRemove() {
    setBusy(true)
    setError(null)
    try {
      const result = await removeOnboardingApplication({ applicationId })
      if (result.ok) {
        router.push('/admin/onboarding')
        router.refresh()
      } else {
        setError(result.message)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      {confirming ? (
        <div className="rounded-sm border border-danger/40 bg-danger-soft/30 px-3 py-3">
          <p className="text-[12px] leading-relaxed text-danger">
            Delete application <strong>{reference}</strong>? {copy.description}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <Button
              type="button"
              variant="danger"
              size="sm"
              loading={busy}
              onClick={onRemove}
            >
              {copy.confirm}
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
          <Trash2 aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {copy.title}
        </Button>
      )}

      {error ? (
        <p role="alert" className="text-[11px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
