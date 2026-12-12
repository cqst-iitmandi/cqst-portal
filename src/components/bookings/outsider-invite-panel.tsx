'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { inviteOutsiderToBookingAction } from '@/server/actions/bookings'

export function OutsiderInvitePanel({
  bookingId,
  invites,
}: {
  bookingId: string
  invites: Array<{
    id: string
    guest_name: string
    guest_email: string
    invite_role: string
    checked_in_at: string | null
  }>
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [guestName, setGuestName] = useState('')
  const [guestEmail, setGuestEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'outsider' | 'viewer' | 'speaker' | 'dc'>('outsider')
  const [msg, setMsg] = useState<string | null>(null)

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setMsg(null)
    startTransition(async () => {
      const res = await inviteOutsiderToBookingAction({
        bookingId,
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
      setMsg('Invite sent. The guest receives the ticket by email.')
      router.refresh()
    })
  }

  return (
    <section className="space-y-4 rounded-sm border border-line bg-surface p-5">
      <div>
        <h2 className="font-display text-lg text-ink">Outsider invites &amp; QR attendance</h2>
        <p className="text-[12px] text-ink-500">
          Invite external guests with QR ticketing for attendance tracking.
        </p>
      </div>
      <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-4">
        <Input required value={guestName} onChange={(e) => setGuestName(e.target.value)} placeholder="Guest name" />
        <Input type="email" required value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} placeholder="guest@example.com" />
        <select
          value={inviteRole}
          onChange={(e) => setInviteRole(e.target.value as typeof inviteRole)}
          className="rounded-xs border border-line bg-paper px-3 py-2 text-[13px] text-ink"
        >
          <option value="outsider">Outsider (with QR)</option>
          <option value="viewer">Viewer (with QR)</option>
          <option value="speaker">Speaker (no QR)</option>
          <option value="dc">DC member (no QR)</option>
        </select>
        <Button type="submit" size="sm" disabled={pending}>
          Invite guest
        </Button>
      </form>
      {msg ? <p className="text-[12px] text-ink-600">{msg}</p> : null}
      {invites.length > 0 ? (
        <div className="divide-y divide-line rounded-xs border border-line">
          {invites.map((inv) => (
            <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
              <span>
                <strong>{inv.guest_name}</strong> ({inv.guest_email}) · {inv.invite_role}
              </span>
              <span className="font-mono text-[11px] text-ink-500">
                {inv.checked_in_at
                  ? `Checked in: ${new Date(inv.checked_in_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`
                  : 'QR ticket issued'}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}
