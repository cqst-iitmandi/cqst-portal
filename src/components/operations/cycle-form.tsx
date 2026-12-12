'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { setClaimCycleAction } from '@/server/actions/claims'
import { setReviewCycleAction } from '@/server/actions/progress'
import { operationsCopy } from './copy'

export interface CycleFormProps {
  mode: 'claims' | 'reports'
  defaultYear: number
}

/**
 * Set or update a claim cycle or a DC/APC review window. The same occurrence
 * (year, kind/scope) is updated rather than duplicated by the actions.
 */
export function CycleForm({ mode, defaultYear }: CycleFormProps) {
  const router = useRouter()
  const copy = mode === 'claims' ? operationsCopy.claims : operationsCopy.reviews
  const [year, setYear] = useState(String(defaultYear))
  const [kind, setKind] = useState<'dc' | 'apc'>('dc')
  const [opensOn, setOpensOn] = useState('')
  const [closesOn, setClosesOn] = useState('')
  const [graceUntil, setGraceUntil] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)

    try {
      const result =
        mode === 'claims'
          ? await setClaimCycleAction({
              year: Number(year),
              opensOn,
              closesOn,
              graceUntil: graceUntil || undefined,
              scopeType: 'org',
            })
          : await setReviewCycleAction({
              year: Number(year),
              kind,
              opensOn,
              closesOn,
              graceUntil: graceUntil || undefined,
            })

      if (result.ok) {
        setNotice({ ok: true, text: operationsCopy.common.saved })
        setOpensOn('')
        setClosesOn('')
        setGraceUntil('')
        router.refresh()
      } else {
        setNotice({ ok: false, text: result.message })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${mode}-year`} label={copy.year} required>
          <Input
            id={`${mode}-year`}
            type="number"
            min={2000}
            max={2100}
            value={year}
            onChange={(event) => setYear(event.target.value)}
            required
          />
        </Field>

        {mode === 'reports' ? (
          <Field id="review-kind" label={operationsCopy.reviews.kind} required>
            <Select
              id="review-kind"
              value={kind}
              onChange={(event) => setKind(event.target.value as 'dc' | 'apc')}
            >
              <option value="dc">{operationsCopy.reviews.kindDc}</option>
              <option value="apc">{operationsCopy.reviews.kindApc}</option>
            </Select>
          </Field>
        ) : null}

        <Field id={`${mode}-opens`} label={copy.opensOn} required>
          <Input
            id={`${mode}-opens`}
            type="date"
            value={opensOn}
            onChange={(event) => setOpensOn(event.target.value)}
            required
          />
        </Field>

        <Field id={`${mode}-closes`} label={copy.closesOn} required>
          <Input
            id={`${mode}-closes`}
            type="date"
            min={opensOn || undefined}
            value={closesOn}
            onChange={(event) => setClosesOn(event.target.value)}
            required
          />
        </Field>

        <Field id={`${mode}-grace`} label={copy.graceUntil}>
          <Input
            id={`${mode}-grace`}
            type="date"
            min={closesOn || opensOn || undefined}
            value={graceUntil}
            onChange={(event) => setGraceUntil(event.target.value)}
          />
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={busy} disabled={busy}>
          {copy.submit}
        </Button>
        {notice ? (
          <p
            role="status"
            className={
              notice.ok ? 'text-[12px] text-success' : 'text-[12px] text-danger'
            }
          >
            {notice.text}
          </p>
        ) : null}
      </div>
    </form>
  )
}
