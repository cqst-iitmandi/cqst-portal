'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { inviteExternalToEventAction } from '@/server/actions/public-events'

export function ExternalInvitePanel({ eventId }: { eventId: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [guestName, setGuestName] = useState('')
  const [guestEmail, setGuestEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'viewer' | 'public' | 'speaker' | 'dc'>('viewer')
  const [msg, setMsg] = useState<string | null>(null)

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const res = await inviteExternalToEventAction({
        eventId,
        guestName,
        guestEmail,
        inviteRole,
      })
      if (!res.ok) {
        setMsg(res.message)
        return
      }
      setGuestName('')
      setGuestEmail('')
      setMsg('External invite sent with Google Calendar link.')
      router.refresh()
    })
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3 rounded-sm border border-line bg-surface p-5">
      <h2 className="font-display text-lg text-ink">Invite external guest</h2>
      <p className="text-[12px] text-ink-500">
        Sends event details and a Google Calendar blocking link. Viewers &amp; public
        attendees receive a QR ticket; Speakers &amp; DC members do not.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Input required value={guestName} onChange={(e) => setGuestName(e.target.value)} placeholder="Guest name" />
        <Input type="email" required value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} placeholder="guest@example.com" />
        <select
          value={inviteRole}
          onChange={(e) => setInviteRole(e.target.value as typeof inviteRole)}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="viewer">Viewer (with QR)</option>
          <option value="public">Public attendee (with QR)</option>
          <option value="speaker">Speaker (no QR)</option>
          <option value="dc">DC member (no QR)</option>
        </select>
      </div>
      {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? 'Sending…' : 'Send external invite'}
      </Button>
    </form>
  )
}
