'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { committeeCopy } from '@/components/committees/copy'
import {
  committeeKindDescription,
  committeeKindLabel,
  type CommitteeKind,
} from '@/components/committees/format'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Select } from '@/components/ui/select'
import { createCommitteeAction } from '@/server/actions/committees'

/**
 * Form the DC or APC. The page offers only the kinds that do not exist yet; a
 * guide sees the one their scholar's degree implies, the office may choose.
 */
export function CommitteeCreateForm({
  scholarId,
  kinds,
  defaultKind,
  canOverride,
}: {
  scholarId: string
  kinds: readonly CommitteeKind[]
  defaultKind: CommitteeKind
  canOverride: boolean
}) {
  const router = useRouter()
  const [kind, setKind] = useState<CommitteeKind>(defaultKind)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onCreate() {
    setError(null)
    setBusy(true)
    try {
      const result = await createCommitteeAction({ scholarId, kind })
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
    <div className="space-y-4">
      <p className="max-w-xl text-[12px] leading-relaxed text-ink-500">
        {canOverride
          ? committeeCopy.detail.kindOverride
          : committeeKindDescription(defaultKind)}
      </p>

      {kinds.length > 1 && canOverride ? (
        <Field id="committeeKind" label="Kind">
          <Select
            id="committeeKind"
            value={kind}
            onChange={(event) => setKind(event.target.value === 'dc' ? 'dc' : 'apc')}
          >
            {kinds.map((option) => (
              <option key={option} value={option}>
                {committeeKindLabel(option)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}

      <Button type="button" onClick={onCreate} loading={busy}>
        {committeeCopy.detail.create}
      </Button>

      {error ? (
        <p role="alert" className="text-[12px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
