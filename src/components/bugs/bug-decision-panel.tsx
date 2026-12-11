'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import {
  BUG_DECISION_VALUES,
  BUG_STATUS_LABELS,
  bugCopy,
  type BugDecision,
  type BugStatus,
} from '@/components/bugs/copy'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/input'
import { updateBugReportAction } from '@/server/actions/bug-reports'

export interface BugStaffOption {
  id: string
  label: string
}

export function BugDecisionPanel({
  reportId,
  currentStatus,
  currentAssignee,
  staff,
  idPrefix = 'bug',
}: {
  reportId: string
  currentStatus: BugStatus
  currentAssignee: string | null
  staff: readonly BugStaffOption[]
  idPrefix?: string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [status, setStatus] = useState<BugDecision>(
    currentStatus === 'open' ? 'triaged' : currentStatus,
  )
  const [assignedTo, setAssignedTo] = useState(currentAssignee ?? '')
  const [note, setNote] = useState('')
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage(null)

    startTransition(async () => {
      const result = await updateBugReportAction({
        reportId,
        status,
        assignedTo: assignedTo.length > 0 ? assignedTo : undefined,
        note: note.trim().length > 0 ? note.trim() : undefined,
      })

      if (!result.ok) {
        setMessage({ ok: false, text: result.message })
        return
      }

      setMessage({ ok: true, text: bugCopy.decision.saved })
      setNote('')
      router.refresh()
    })
  }

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-3 rounded-sm border border-line bg-surface p-4"
    >
      <div>
        <h3 className="font-display text-base text-ink">{bugCopy.decision.title}</h3>
        <p className="mt-0.5 text-[12px] text-ink-500">{bugCopy.decision.description}</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor={`${idPrefix}-status`}
            className="mb-1 block text-[12px] font-medium text-ink"
          >
            {bugCopy.decision.status}
          </label>
          <select
            id={`${idPrefix}-status`}
            value={status}
            onChange={(event) => setStatus(event.target.value as BugDecision)}
            className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            {BUG_DECISION_VALUES.map((value) => (
              <option key={value} value={value}>
                {BUG_STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor={`${idPrefix}-assignee`}
            className="mb-1 block text-[12px] font-medium text-ink"
          >
            {bugCopy.decision.assignee}
          </label>
          <select
            id={`${idPrefix}-assignee`}
            value={assignedTo}
            onChange={(event) => setAssignedTo(event.target.value)}
            className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            <option value="">{bugCopy.decision.unassigned}</option>
            {staff.map((person) => (
              <option key={person.id} value={person.id}>
                {person.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label
          htmlFor={`${idPrefix}-note`}
          className="mb-1 block text-[12px] font-medium text-ink"
        >
          {bugCopy.decision.note}
        </label>
        <Textarea
          id={`${idPrefix}-note`}
          rows={3}
          maxLength={2000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={bugCopy.decision.notePlaceholder}
        />
        <p className="mt-1 text-[11px] text-ink-400">{bugCopy.decision.resolvedHint}</p>
      </div>

      {message ? (
        <p className={`text-[12px] ${message.ok ? 'text-success' : 'text-danger'}`}>
          {message.text}
        </p>
      ) : null}

      <Button type="submit" size="sm" disabled={pending}>
        {pending ? bugCopy.decision.saving : bugCopy.decision.save}
      </Button>
    </form>
  )
}
