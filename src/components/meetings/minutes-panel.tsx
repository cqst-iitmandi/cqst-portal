'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import { StatusStamp } from '@/components/ui/stamp'
import {
  minutesRevisionMode,
  type MinutesRevisionStatus,
} from '@/components/meetings/minutes-policy'
import {
  decideMinutesAction,
  reviseMinutesAction,
  submitMinutesAction,
} from '@/server/actions/minutes'

export interface MinutesItem {
  id: string
  summary: string
  decisions: string | null
  action_items: string | null
  status: MinutesRevisionStatus
  approval_note: string | null
  submitted_by: string
  version: number
  /** The version this row corrects, if any (0063). */
  revises_id: string | null
  created_at: string
}

export function MinutesPanel({
  meetingId,
  eventId,
  viewerId,
  canSubmit,
  canApprove,
  submitHint,
  entries,
}: {
  meetingId?: string
  eventId?: string
  /** The signed-in member, so nobody is offered approval of their own minutes. */
  viewerId: string
  canSubmit: boolean
  canApprove: boolean
  /** Why the submit form is not offered, when `canSubmit` is false. */
  submitHint?: string
  entries: MinutesItem[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [summary, setSummary] = useState('')
  const [decisions, setDecisions] = useState('')
  const [actionItems, setActionItems] = useState('')
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  // Inline correction: one entry open at a time, prefilled with its own words.
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editSummary, setEditSummary] = useState('')
  const [editDecisions, setEditDecisions] = useState('')
  const [editActionItems, setEditActionItems] = useState('')
  const [editMode, setEditMode] = useState<'in-place' | 'new-version'>('in-place')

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
      setMsg('Minutes submitted for approval.')
      router.refresh()
    })
  }

  function onDecide(minutesId: string, decision: 'approved' | 'rejected') {
    setMsg(null)
    if (decision === 'rejected' && note.trim().length < 5) {
      setMsg('Add a short note explaining why the minutes are rejected.')
      return
    }

    startTransition(async () => {
      const result = await decideMinutesAction({ minutesId, decision, note: note.trim() || undefined })
      if (!result.ok) {
        setMsg(result.message)
        return
      }
      setNote('')
      router.refresh()
    })
  }

  function startEdit(entry: MinutesItem) {
    const mode = minutesRevisionMode(
      {
        status: entry.status,
        submittedBy: entry.submitted_by,
        canManage: canApprove,
      },
      viewerId,
    )
    if (mode === 'forbidden') return

    setMsg(null)
    setEditingId(entry.id)
    setEditMode(mode)
    setEditSummary(entry.summary)
    setEditDecisions(entry.decisions ?? '')
    setEditActionItems(entry.action_items ?? '')
  }

  function onRevise(e: React.FormEvent) {
    e.preventDefault()
    if (!editingId) return
    setMsg(null)

    startTransition(async () => {
      const result = await reviseMinutesAction({
        minutesId: editingId,
        summary: editSummary,
        decisions: editDecisions.trim() || undefined,
        actionItems: editActionItems.trim() || undefined,
      })
      if (!result.ok) {
        setMsg(result.message)
        return
      }
      setEditingId(null)
      setMsg(
        result.mode === 'in-place'
          ? 'Correction saved.'
          : `Correction saved as version ${result.version}. It is awaiting approval.`,
      )
      router.refresh()
    })
  }

  return (
    <section className="space-y-4 rounded-sm border border-line bg-surface p-5">
      <div>
        <h2 className="font-display text-lg text-ink">Minutes of Meeting (MoM)</h2>
        <p className="text-[12px] text-ink-500">
          Minutes are filed after the session has taken place. The professor or organiser
          who conducted it approves them; when they wrote the minutes themselves, the chair
          or the office approves instead. A correction is kept as a version, never deleted.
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
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? 'Submitting…' : 'Submit minutes'}
          </Button>
        </form>
      ) : submitHint ? (
        <p className="border-l-2 border-line bg-paper px-3 py-2 text-[12px] leading-relaxed text-ink-500">
          {submitHint}
        </p>
      ) : null}

      {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}

      <div className="space-y-3">
        {entries.length === 0 ? (
          <p className="text-[12px] text-ink-400">No minutes recorded yet.</p>
        ) : (
          entries.map((m) => {
            const mode = minutesRevisionMode(
              {
                status: m.status,
                submittedBy: m.submitted_by,
                // `canApprove` is the same convener/chair/office set the decide
                // path accepts, so a correction by any of them is a new version.
                canManage: canApprove,
              },
              viewerId,
            )
            const revising = editingId === m.id

            return (
              <div key={m.id} className="rounded-xs border border-line bg-paper p-3.5 text-[13px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-ink-400">
                    {new Date(m.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                    {m.version > 1 ? ` · version ${m.version}` : ''}
                    {m.revises_id ? ' · correction' : ''}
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
                {m.approval_note ? (
                  <p className="mt-1.5 text-[12px] text-ink-500">
                    <strong>Decision note:</strong> {m.approval_note}
                  </p>
                ) : null}

                {revising ? (
                  <form onSubmit={onRevise} className="mt-3 space-y-2 border-t border-line pt-3">
                    <p className="text-[11px] text-ink-500">
                      {editMode === 'in-place'
                        ? 'These minutes are still awaiting approval, so the correction replaces this draft. It stays a single pending version.'
                        : 'These minutes have been decided or were written by someone else, so the correction is saved as a new version. The old one is kept.'}
                    </p>
                    <Textarea
                      required
                      rows={3}
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                      placeholder="Discussion summary…"
                    />
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Textarea
                        rows={2}
                        value={editDecisions}
                        onChange={(e) => setEditDecisions(e.target.value)}
                        placeholder="Key decisions (optional)"
                      />
                      <Textarea
                        rows={2}
                        value={editActionItems}
                        onChange={(e) => setEditActionItems(e.target.value)}
                        placeholder="Action items & owners (optional)"
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button type="submit" size="sm" disabled={pending}>
                        {editMode === 'in-place' ? 'Save correction' : 'Save as new version'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : mode !== 'forbidden' ? (
                  <div className="mt-3">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => startEdit(m)}
                    >
                      {mode === 'in-place' ? 'Correct these minutes' : 'Correct as a new version'}
                    </Button>
                  </div>
                ) : null}

                {canApprove && m.status === 'pending_approval' && m.submitted_by !== viewerId ? (
                  <div className="mt-3 space-y-2">
                    <Input
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                      placeholder="Reason (required to reject)"
                      className="max-w-md"
                    />
                    <div className="flex gap-2">
                      <Button size="sm" disabled={pending} onClick={() => onDecide(m.id, 'approved')}>
                        Approve MoM
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => onDecide(m.id, 'rejected')}
                      >
                        Reject
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}
