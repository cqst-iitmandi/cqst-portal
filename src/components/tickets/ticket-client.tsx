'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import { createTicketAction } from '@/server/actions/tickets'

export function NewTicketForm() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [category, setCategory] = useState<
    'complaint' | 'improvement' | 'maintenance' | 'it_support' | 'other' | 'arrangement' | 'procurement'
  >('complaint')
  const [priority, setPriority] = useState<'low' | 'normal' | 'high' | 'urgent'>('normal')
  const [subject, setSubject] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState<string | null>(null)

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    startTransition(async () => {
      const res = await createTicketAction({ category, priority, subject, description })
      if (!res.ok) {
        setError(res.message)
        return
      }
      setSubject('')
      setDescription('')
      router.push(`/tickets/${res.id}`)
    })
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-sm border border-line bg-surface p-5">
      <h2 className="font-display text-lg text-ink">Raise a ticket</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="ticket-category" className="mb-1 block text-[12px] font-medium text-ink">Category</label>
          <select
            id="ticket-category"
            value={category}
            onChange={(e) => setCategory(e.target.value as typeof category)}
            className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            <option value="complaint">Complaint</option>
            <option value="improvement">Improvement / Suggestion</option>
            <option value="maintenance">Facility / Maintenance</option>
            <option value="it_support">IT / Server / HPC Support</option>
            <option value="arrangement">Office arrangement</option>
            <option value="procurement">Procurement</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div>
          <label htmlFor="ticket-priority" className="mb-1 block text-[12px] font-medium text-ink">Priority</label>
          <select
            id="ticket-priority"
            value={priority}
            onChange={(e) => setPriority(e.target.value as typeof priority)}
            className="w-full rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
          >
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="ticket-subject" className="mb-1 block text-[12px] font-medium text-ink">Subject</label>
        <Input
          id="ticket-subject"
          required
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder="Brief summary of the complaint or improvement"
        />
      </div>
      <div>
        <label htmlFor="ticket-description" className="mb-1 block text-[12px] font-medium text-ink">Description</label>
        <Textarea
          id="ticket-description"
          required
          rows={4}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Provide details, location, or suggested improvement"
        />
      </div>
      {error ? (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? 'Submitting…' : 'Submit ticket'}
      </Button>
    </form>
  )
}
