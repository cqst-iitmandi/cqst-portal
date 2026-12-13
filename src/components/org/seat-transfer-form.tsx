'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { orgCopy } from '@/components/operations/copy'
import { transferOrgSeatAction } from '@/server/actions/org-seat'
import {
  transferableSeats,
  type SeatRole,
  type SeatTransferActor,
} from '@/server/services/org-seat'

export interface SeatCandidate {
  id: string
  label: string
}

export interface SeatTransferFormProps {
  officeCandidates: readonly SeatCandidate[]
  chairCandidates: readonly SeatCandidate[]
  officeHolderId: string | null
  chairHolderId: string | null
  today: string
  /** The org whose seat moves; the action and the RPC re-check authority. */
  orgId: string
  /**
   * Who this person is in this org (0071). The offered seats come from
   * `transferableSeats()`: the office moves the office seat only, so the chair
   * control is not shown to it at all — a control that can only fail is worse
   * than no control. The action and `public.transfer_chair()` re-check the same
   * rule.
   */
  seatAccess: SeatTransferActor
}

/**
 * Transfer the office or chair seat. The transfer changes the holder of the
 * seat only; the action and the database function enforce eligibility and
 * authority.
 */
export function SeatTransferForm({
  officeCandidates,
  chairCandidates,
  officeHolderId,
  chairHolderId,
  today,
  orgId,
  seatAccess,
}: SeatTransferFormProps) {
  const router = useRouter()
  const [role, setRole] = useState<SeatRole>('office')
  const [holderId, setHolderId] = useState('')
  const [effectiveOn, setEffectiveOn] = useState(today)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  // Only the seats this person may actually move. A chair user still sees both;
  // an office user sees the office seat and a sentence saying why the chair is
  // not here (a silent omission reads like a bug).
  const seats = transferableSeats(seatAccess)
  const canTransferChair = seats.includes('chair')

  const candidates = role === 'office' ? officeCandidates : chairCandidates
  const currentHolderId = role === 'office' ? officeHolderId : chairHolderId

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice(null)

    try {
      const result = await transferOrgSeatAction({
        role,
        holderId,
        effectiveOn,
        reason,
        orgId,
      })

      if (result.ok) {
        setNotice({ ok: true, text: orgCopy.transferred })
        setHolderId('')
        setReason('')
        router.refresh()
      } else {
        setNotice({ ok: false, text: result.message })
      }
    } finally {
      setBusy(false)
    }
  }

  const filtered = candidates.filter((candidate) => candidate.id !== currentHolderId)

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="seat-role"
          label={orgCopy.seat}
          required
          hint={canTransferChair ? undefined : orgCopy.chairTransferNote}
        >
          <Select
            id="seat-role"
            value={role}
            onChange={(event) => {
              const next = event.target.value as SeatRole
              // The chair option is not rendered for an office user; ignore a
              // value the browser cannot have produced.
              if (!seats.includes(next)) return
              setRole(next)
              setHolderId('')
            }}
          >
            {seats.map((seat) => (
              <option key={seat} value={seat}>
                {seat === 'office' ? orgCopy.office : orgCopy.chair}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          id="seat-holder"
          label={orgCopy.holder}
          required
          hint={filtered.length === 0 ? orgCopy.noCandidates : undefined}
        >
          <Select
            id="seat-holder"
            value={holderId}
            onChange={(event) => setHolderId(event.target.value)}
            required
            disabled={filtered.length === 0}
          >
            <option value="">{orgCopy.chooseHolder}</option>
            {filtered.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field id="seat-effective" label={orgCopy.effectiveOn} required>
          <Input
            id="seat-effective"
            type="date"
            value={effectiveOn}
            onChange={(event) => setEffectiveOn(event.target.value)}
            required
          />
        </Field>
      </div>

      <p className="text-[11px] leading-relaxed text-ink-400">
        {role === 'office' ? orgCopy.officeTransferNote : orgCopy.chairTransferNote}
      </p>

      <Field id="seat-reason" label={orgCopy.reason} hint={orgCopy.reasonHint} required>
        <Textarea
          id="seat-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={2}
          maxLength={500}
          required
        />
      </Field>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          size="sm"
          loading={busy}
          disabled={busy || holderId.length === 0 || reason.trim().length < 5}
        >
          {orgCopy.submit}
        </Button>
        {notice ? (
          <p
            role="status"
            className={notice.ok ? 'text-[12px] text-success' : 'text-[12px] text-danger'}
          >
            {notice.text}
          </p>
        ) : null}
      </div>
    </form>
  )
}
