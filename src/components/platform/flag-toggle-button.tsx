'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { setFeatureFlagAction } from '@/server/actions/platform'
import { platformCopy } from './copy'

export interface FlagToggleButtonProps {
  flagKey: string
  enabled: boolean
  editable: boolean
}

/** One flag's switch. The server action re-checks the caller and the allowlist. */
export function FlagToggleButton({ flagKey, enabled, editable }: FlagToggleButtonProps) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  async function toggle() {
    setBusy(true)
    setNotice(null)

    try {
      const result = await setFeatureFlagAction({ key: flagKey, enabled: !enabled })
      if (result.ok) {
        router.refresh()
      } else {
        setNotice(result.message)
      }
    } finally {
      setBusy(false)
    }
  }

  if (!editable) {
    return (
      <span title={platformCopy.flags.readonlyNote} className="text-[11px] text-ink-400">
        {platformCopy.flags.readonlyNote}
      </span>
    )
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        loading={busy}
        disabled={busy}
        onClick={toggle}
        aria-pressed={enabled}
      >
        {enabled ? platformCopy.flags.disable : platformCopy.flags.enable}
      </Button>
      {notice ? (
        <p role="status" className="max-w-[18rem] text-[11px] text-danger">
          {notice}
        </p>
      ) : null}
    </div>
  )
}
