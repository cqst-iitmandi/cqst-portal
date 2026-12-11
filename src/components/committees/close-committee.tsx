'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Lock } from 'lucide-react'

import { committeeCopy } from '@/components/committees/copy'
import { Button } from '@/components/ui/button'
import { closeCommitteeAction } from '@/server/actions/committees'

/** Close a committee. Its review links are revoked in the same action. */
export function CloseCommitteeButton({
  committeeId,
  kindLabel,
}: {
  committeeId: string
  kindLabel: string
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onClose() {
    if (
      !window.confirm(
        `Close the ${kindLabel}? Every review link issued to its members stops working.`,
      )
    ) {
      return
    }

    setError(null)
    setBusy(true)
    try {
      const result = await closeCommitteeAction({ committeeId })
      if (!result.ok) {
        setError(result.message)
        return
      }
      router.refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button type="button" variant="ghost" size="sm" loading={busy} onClick={onClose}>
        <Lock aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        {committeeCopy.detail.close}
      </Button>
      {error ? (
        <p role="alert" className="text-right text-[11px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
