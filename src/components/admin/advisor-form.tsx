'use client'

import { useState, type FormEvent } from 'react'
import { Check } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { assignAdvisor } from '@/server/actions/accounts'

export interface PersonOption {
  id: string
  name: string
}

export function AdvisorForm({
  scholars,
  advisors,
  current,
}: {
  scholars: PersonOption[]
  advisors: PersonOption[]
  current: Array<{ studentId: string; advisorName: string }>
}) {
  const [studentId, setStudentId] = useState(scholars[0]?.id ?? '')
  const [advisorId, setAdvisorId] = useState(advisors[0]?.id ?? '')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const currentName = current.find((row) => row.studentId === studentId)?.advisorName

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!studentId || !advisorId) return
    setBusy(true)
    setNotice(null)
    try {
      const result = await assignAdvisor({ studentId, advisorId, reason })
      setNotice({ ok: result.ok, text: result.message ?? (result.ok ? 'Saved.' : 'Failed.') })
      if (result.ok) setReason('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="max-w-xl space-y-4">
      <Field id="student" label="Scholar" required>
        <Select id="student" value={studentId} onChange={(e) => setStudentId(e.target.value)}>
          {scholars.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      </Field>

      {currentName ? (
        <p className="text-[12px] text-ink-500">
          Current advisor: <span className="text-ink">{currentName}</span>
        </p>
      ) : (
        <p className="text-[12px] text-warning">No advisor is assigned.</p>
      )}

      <Field id="advisor" label="New advisor" required>
        <Select id="advisor" value={advisorId} onChange={(e) => setAdvisorId(e.target.value)}>
          {advisors.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      </Field>

      <Field id="reason" label="Reason" hint="Recorded in the audit trail." required>
        <Input id="reason" value={reason} onChange={(e) => setReason(e.target.value)} required />
      </Field>

      {notice ? (
        <p
          role="status"
          className={
            notice.ok
              ? 'flex items-center gap-2 border-l-2 border-success bg-success-soft/50 px-3 py-2 text-[12px] text-success'
              : 'border-l-2 border-danger bg-danger-soft/40 px-3 py-2 text-[12px] text-danger'
          }
        >
          {notice.ok ? <Check aria-hidden="true" className="size-3.5" /> : null}
          {notice.text}
        </p>
      ) : null}

      <Button type="submit" variant="primary" loading={busy}>
        Assign advisor
      </Button>
    </form>
  )
}
