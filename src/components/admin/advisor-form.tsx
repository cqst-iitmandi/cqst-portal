'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Check } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { requestGuide } from '@/server/actions/groups'

export interface PersonOption {
  id: string
  name: string
}

export interface AdvisorFormProps {
  scholars: readonly PersonOption[]
  advisors: readonly PersonOption[]
  /** Accepted primary guides, keyed by scholar. */
  current: ReadonlyArray<{ studentId: string; advisorName: string }>
  /** Requests still waiting for the professor's answer. */
  pending: ReadonlyArray<{ studentId: string; advisorName: string }>
}

/**
 * Office flow: file a guide request. The assignment starts as `pending` and the
 * named professor accepts or declines it from /projects. Any accepted guide is
 * closed when the request is filed; a pending request never blocks another.
 */
export function AdvisorForm({ scholars, advisors, current, pending }: AdvisorFormProps) {
  const router = useRouter()

  const [studentId, setStudentId] = useState(scholars[0]?.id ?? '')
  const [advisorId, setAdvisorId] = useState(advisors[0]?.id ?? '')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const currentName = current.find((row) => row.studentId === studentId)?.advisorName
  const pendingName = pending.find((row) => row.studentId === studentId)?.advisorName

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!studentId || !advisorId) return
    setBusy(true)
    setNotice(null)
    try {
      const result = await requestGuide({ studentId, advisorId, reason })
      setNotice({ ok: result.ok, text: result.message })
      if (result.ok) {
        setReason('')
        router.refresh()
      }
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

      <div className="space-y-1 text-[12px]">
        {currentName ? (
          <p className="text-ink-500">
            Current guide: <span className="text-ink">{currentName}</span>
          </p>
        ) : (
          <p className="text-warning">No guide is assigned.</p>
        )}
        {pendingName ? (
          <p className="text-gold-700">
            Awaiting a response from <span className="text-ink">{pendingName}</span>.
          </p>
        ) : null}
      </div>

      <Field id="advisor" label="New guide" required>
        <Select id="advisor" value={advisorId} onChange={(e) => setAdvisorId(e.target.value)}>
          {advisors.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      </Field>

      <Field
        id="reason"
        label="Reason"
        hint="Recorded in the audit trail and shown to no one but the office."
        required
      >
        <Input
          id="reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          minLength={5}
          maxLength={400}
          required
        />
      </Field>

      <p className="text-[11px] leading-relaxed text-ink-400">
        Filing the request ends the scholar&apos;s current guide. The new guide becomes
        active when the professor accepts; a declined request leaves the scholar without one.
      </p>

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
        Send guide request
      </Button>
    </form>
  )
}
