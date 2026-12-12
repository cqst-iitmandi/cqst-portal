'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Checkbox } from '@/components/ui/checkbox'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { setLeaveFreezeAction } from '@/server/actions/leave'
import { operationsCopy } from './copy'

export interface OperationOption {
  id: string
  label: string
}

export interface FreezeFormProps {
  people: readonly OperationOption[]
  groups: readonly OperationOption[]
  today: string
}

const copy = operationsCopy.freeze

/**
 * Set a leave freeze for one person, one group or the whole centre.
 * The action is the authority; this form only collects the fields.
 */
export function FreezeForm({ people, groups, today }: FreezeFormProps) {
  const router = useRouter()
  const [scopeType, setScopeType] = useState<'individual' | 'group' | 'org'>('individual')
  const [scopeId, setScopeId] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [graceUntil, setGraceUntil] = useState('')
  const [freezeNow, setFreezeNow] = useState(true)
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const options = scopeType === 'group' ? groups : people

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)

    try {
      const result = await setLeaveFreezeAction({
        scopeType,
        scopeId: scopeType === 'org' ? undefined : scopeId || undefined,
        endsAt,
        graceUntil: graceUntil || undefined,
        freezeNow,
        notes,
      })

      if (result.ok) {
        setNotice({ ok: true, text: operationsCopy.common.saved })
        setScopeId('')
        setEndsAt('')
        setGraceUntil('')
        setNotes('')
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
        <Field id="freeze-scope" label={copy.scope} required>
          <Select
            id="freeze-scope"
            value={scopeType}
            onChange={(event) => {
              const next = event.target.value as 'individual' | 'group' | 'org'
              setScopeType(next)
              setScopeId('')
            }}
          >
            <option value="individual">{copy.scopeIndividual}</option>
            <option value="group">{copy.scopeGroup}</option>
            <option value="org">{copy.scopeOrg}</option>
          </Select>
        </Field>

        {scopeType !== 'org' ? (
          <Field
            id="freeze-target"
            label={scopeType === 'group' ? copy.group : copy.person}
            required
            hint={options.length === 0 ? copy.emptyHint : undefined}
          >
            <Select
              id="freeze-target"
              value={scopeId}
              onChange={(event) => setScopeId(event.target.value)}
              required
            >
              <option value="">—</option>
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        <Field id="freeze-ends" label={copy.endsAt} required>
          <Input
            id="freeze-ends"
            type="date"
            min={today}
            value={endsAt}
            onChange={(event) => setEndsAt(event.target.value)}
            required
          />
        </Field>

        <Field id="freeze-grace" label={copy.graceUntil} hint={operationsCopy.common.today}>
          <Input
            id="freeze-grace"
            type="date"
            min={endsAt || today}
            value={graceUntil}
            onChange={(event) => setGraceUntil(event.target.value)}
          />
        </Field>
      </div>

      <label className="flex items-center gap-2.5 text-[13px] font-medium text-ink">
        <Checkbox
          checked={freezeNow}
          onChange={(event) => setFreezeNow(event.target.checked)}
          disabled={busy}
        />
        {copy.freezeNow}
      </label>

      <Field id="freeze-reason" label={copy.reason} hint={copy.reasonHint}>
        <Textarea
          id="freeze-reason"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          rows={2}
          maxLength={500}
        />
      </Field>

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
