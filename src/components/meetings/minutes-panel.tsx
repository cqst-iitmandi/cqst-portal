'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/input'
import { StatusStamp } from '@/components/ui/stamp'
import { decideMinutesAction, submitMinutesAction } from '@/server/actions/minutes'

export interface MinutesItem {
  id: string
  summary: string
  decisions: string | null
  action_items: string | null
  status: 'pending_approval' | 'approved' | 'rejected'
  created_at: string
}

export function MinutesPanel({
  meetingId,
  eventId,
  canSubmit,
  canApprove,
  entries,
}: {
  meetingId?: string
  eventId?: string
  canSubmit: boolean
  canApprove: boolean
  entries: MinutesItem[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [summary, setSummary] = useState('')
  const [decisions, setDecisions] = useState('')
  const [actionItems, setActionItems] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const res = await submitMinutesAction({
        meetingId,
        eventId,
        summary,
        decisions: decisions.trim() || undefined,
        actionItems: actionItems.trim() || undefined,
      })
      if (!res.ok) {
        setMsg(res.message)
        return
      }
      setSummary('')
      setDecisions('')
      setActionItems('')
      setMsg('Minutes submitted for conductor approval.')
      router.refresh()
    })
  }

  function onDecide(minutesId: string, decision: 'approved' | 'rejected') {
    startTransition(async () => {
      const result = await decideMinutesAction({ minutesId, decision })
      if (!result.ok) {
        setMsg(result.message)
        return
      }
      router.refresh()
    })
  }

  return (
    <section className="space-y-4 rounded-sm border border-line bg-surface p-5">
      <div>
        <h2 className="font-display text-lg text-ink">Minutes of Meeting (MoM)</h2>
        <p className="text-[12px] text-ink-500">
          Invited participants may submit minutes. The professor/organizer who conducted
          the session approves them for tracking.
        </p>
      </div>

      {canSubmit ? (
        <form onSubmit={onSubmit} className="space-y-3 border-b border-line pb-4">
          <Textarea
            required
            rows={3}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Discussion summary…"
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Textarea
              rows={2}
              value={decisions}
              onChange={(e) => setDecisions(e.target.value)}
              placeholder="Key decisions (optional)"
            />
            <Textarea
              rows={2}
              value={actionItems}
              onChange={(e) => setActionItems(e.target.value)}
              placeholder="Action items & owners (optional)"
            />
          </div>
          {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? 'Submitting…' : 'Submit minutes'}
          </Button>
        </form>
      ) : null}

      <div className="space-y-3">
        {entries.length === 0 ? (
          <p className="text-[12px] text-ink-400">No minutes recorded yet.</p>
        ) : (
          entries.map((m) => (
            <div key={m.id} className="rounded-xs border border-line bg-paper p-3.5 text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-ink-400">
                  {new Date(m.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                </span>
                <StatusStamp
                  variant={
                    m.status === 'approved'
                      ? 'approved'
                      : m.status === 'rejected'
                        ? 'rejected'
                        : 'pending'
                  }
                >
                  {m.status.replace('_', ' ')}
                </StatusStamp>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-ink">{m.summary}</p>
              {m.decisions ? (
                <p className="mt-1.5 text-[12px] text-ink-600">
                  <strong>Decisions:</strong> {m.decisions}
                </p>
              ) : null}
              {m.action_items ? (
                <p className="mt-1 text-[12px] text-ink-600">
                  <strong>Action items:</strong> {m.action_items}
                </p>
              ) : null}
              {canApprove && m.status === 'pending_approval' ? (
                <div className="mt-3 flex gap-2">
                  <Button size="sm" disabled={pending} onClick={() => onDecide(m.id, 'approved')}>
                    Approve MoM
                  </Button>
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => onDecide(m.id, 'rejected')}>
                    Reject
                  </Button>
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
    </section>
  )
}
