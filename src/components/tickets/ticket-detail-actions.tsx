'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import {
  addTicketCommentAction,
  updateTicketStatusAction,
} from '@/server/actions/tickets'

export function TicketDetailActions({
  ticketId,
  currentStatus,
  isManager,
}: {
  ticketId: string
  currentStatus: 'open' | 'in_progress' | 'resolved' | 'closed'
  isManager: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [status, setStatus] = useState(currentStatus)
  const [note, setNote] = useState('')
  const [comment, setComment] = useState('')
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(
    null,
  )

  function onUpdateStatus(e: React.FormEvent) {
    e.preventDefault()
    setNotice(null)
    startTransition(async () => {
      const res = await updateTicketStatusAction({
        ticketId,
        status,
        resolutionNote: note.trim() || undefined,
      })
      setNotice(
        res.ok
          ? { tone: 'ok', text: 'Ticket updated.' }
          : { tone: 'error', text: res.message },
      )
      if (res.ok) router.refresh()
    })
  }

  function onAddComment(e: React.FormEvent) {
    e.preventDefault()
    setNotice(null)
    startTransition(async () => {
      const res = await addTicketCommentAction({ ticketId, body: comment })
      if (res.ok) {
        setComment('')
        router.refresh()
      } else {
        setNotice({ tone: 'error', text: res.message })
      }
    })
  }

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {isManager ? (
        <form
          onSubmit={onUpdateStatus}
          className="space-y-3 rounded-sm border border-line bg-surface p-4"
        >
          <h3 className="text-[13px] font-semibold text-ink">Update status</h3>
          <Field id="ticket-status" label="Status">
            <select
              id="ticket-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
            >
              <option value="open">Open</option>
              <option value="in_progress">In progress</option>
              <option value="resolved">Resolved</option>
              <option value="closed">Closed</option>
            </select>
          </Field>
          <Field
            id="ticket-note"
            label="Resolution note"
            hint="Optional. Visible on the ticket."
          >
            <Input
              id="ticket-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What was done"
            />
          </Field>
          <Button type="submit" size="sm" disabled={pending}>
            Save status
          </Button>
        </form>
      ) : null}

      <form
        onSubmit={onAddComment}
        className="space-y-3 rounded-sm border border-line bg-surface p-4"
      >
        <h3 className="text-[13px] font-semibold text-ink">Add comment</h3>
        <Field id="ticket-comment" label="Comment">
          <Textarea
            id="ticket-comment"
            required
            rows={2}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Write a reply or update…"
          />
        </Field>
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          Post comment
        </Button>
      </form>
      {notice ? (
        <p
          role={notice.tone === 'ok' ? 'status' : 'alert'}
          className={`text-[12px] md:col-span-2 ${
            notice.tone === 'ok' ? 'text-gold-700' : 'text-danger'
          }`}
        >
          {notice.text}
        </p>
      ) : null}
    </div>
  )
}
