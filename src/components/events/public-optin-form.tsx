'use client'

import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { publicEventOptInAction } from '@/server/actions/public-events'

export function PublicOptInForm({ eventId }: { eventId: string }) {
  const [pending, startTransition] = useTransition()
  const [guestName, setGuestName] = useState('')
  const [guestEmail, setGuestEmail] = useState('')
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    startTransition(async () => {
      const res = await publicEventOptInAction({ eventId, guestName, guestEmail })
      if (!res.ok) {
        setError(res.message)
        return
      }
      setDone(true)
    })
  }

  if (done) {
    return (
      <div className="rounded-sm border border-line bg-surface p-5">
        <p className="text-[14px] font-medium text-ink">
          You are registered. Your QR ticket and Google Calendar link have been sent to{' '}
          <strong>{guestEmail}</strong>.
        </p>
        <p className="mt-1 text-[12px] text-ink-500">
          If this address was already registered, check your inbox for the earlier ticket.
        </p>
      </div>
    )
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3 rounded-sm border border-line bg-surface p-5">
      <h2 className="font-display text-lg text-ink">Opt in to attend (no login required)</h2>
      <p className="text-[12px] text-ink-500">
        Any email address is accepted. You will receive the event details, a Google
        Calendar blocking link, and your attendance QR ticket.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          required
          value={guestName}
          onChange={(e) => setGuestName(e.target.value)}
          placeholder="Your full name"
        />
        <Input
          type="email"
          required
          value={guestEmail}
          onChange={(e) => setGuestEmail(e.target.value)}
          placeholder="you@example.com"
        />
      </div>
      {error ? <p className="text-[12px] text-danger">{error}</p> : null}
      <Button type="submit" disabled={pending}>
        {pending ? 'Registering…' : 'Opt in & get QR ticket'}
      </Button>
    </form>
  )
}
