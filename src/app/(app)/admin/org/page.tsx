import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, Building2, ShieldCheck } from 'lucide-react'

import { formatDay } from '@/components/admin/format'
import { orgCopy } from '@/components/operations/copy'
import { SeatTransferForm, type SeatCandidate } from '@/components/org/seat-transfer-form'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import type { OrgRoleSeatRow } from '@/types/database'
import { requirePageAccess } from '@/server/auth/guard'
import { listAccounts } from '../_lib/data'

export const metadata: Metadata = {
  title: 'Seats · Administration',
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function isLiveSeat(seat: Pick<OrgRoleSeatRow, 'starts_on' | 'ends_on'>, today: string): boolean {
  return seat.starts_on <= today && (seat.ends_on === null || seat.ends_on > today)
}

function seatState(seat: OrgRoleSeatRow, today: string): string {
  if (isLiveSeat(seat, today)) return orgCopy.current
  if (seat.starts_on > today) return orgCopy.scheduled
  return orgCopy.ended
}

function seatStateVariant(state: string): 'approved' | 'pending' | 'neutral' {
  if (state === orgCopy.current) return 'approved'
  if (state === orgCopy.scheduled) return 'pending'
  return 'neutral'
}

export default async function AdminOrgPage() {
  const session = await requirePageAccess('/admin')
  const today = todayIso()
  const supabase = await createClient()

  let org = session.orgs.find((row) => row.code.toUpperCase() === 'CQST') ?? null
  let orgUnit:
    | { id: string; code: string; name: string; kind: string }
    | null = null

  if (org) {
    const { data } = await supabase
      .from('org_units')
      .select('id, code, name, kind')
      .eq('id', org.id)
      .maybeSingle()
    orgUnit = data ?? null
  }

  if (!orgUnit) {
    const { data } = await supabase
      .from('org_units')
      .select('id, code, name, kind')
      .eq('code', 'CQST')
      .eq('active', true)
      .maybeSingle()
    orgUnit = data ?? null
    if (data) {
      org = session.orgs.find((row) => row.id === data.id) ?? null
    }
  }

  if (!orgUnit) {
    return (
      <div className="space-y-6">
        <header className="border-b border-line pb-6">
          <p className="text-stamp text-gold-700">{orgCopy.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {orgCopy.title}
          </h1>
        </header>
        <EmptyState
          icon={<Building2 aria-hidden="true" className="size-4" />}
          title={orgCopy.unavailable}
          description={orgCopy.boundary}
        />
      </div>
    )
  }

  const [{ data: seatRows }, { data: membershipRows }] = await Promise.all([
    supabase
      .from('org_role_seats')
      .select('id, org_id, role_key, holder_id, starts_on, ends_on, created_by, created_at, updated_at')
      .eq('org_id', orgUnit.id)
      .order('starts_on', { ascending: false })
      .limit(60),
    supabase
      .from('org_memberships')
      .select('user_id, effective_from, effective_to')
      .eq('org_id', orgUnit.id)
      .eq('status', 'active')
      .limit(500),
  ])

  const seats = seatRows ?? []
  const memberIds = new Set(
    (membershipRows ?? [])
      .filter(
        (row) =>
          row.effective_from <= today &&
          (row.effective_to === null || row.effective_to >= today),
      )
      .map((row) => row.user_id),
  )

  const holderIds = [...new Set(seats.map((seat) => seat.holder_id).filter((id): id is string => Boolean(id)))]

  const [{ data: holderProfiles }, accounts] = await Promise.all([
    holderIds.length > 0
      ? supabase.from('profiles').select('id, full_name, email').in('id', holderIds)
      : Promise.resolve({ data: [] as Array<{ id: string; full_name: string; email: string }> }),
    listAccounts({ canReadRoles: false }),
  ])

  const holderById = new Map(
    (holderProfiles ?? []).map((person) => [person.id, person]),
  )
  const accountById = new Map(accounts.map((account) => [account.id, account]))

  const liveSeats = seats.filter((seat) => isLiveSeat(seat, today))
  const officeSeat = liveSeats.find((seat) => seat.role_key === 'office') ?? null
  const chairSeat = liveSeats.find((seat) => seat.role_key === 'chair') ?? null

  function candidateLabel(id: string): string {
    const account = accountById.get(id)
    if (account) return `${account.fullName} · ${account.email}`
    return id
  }

  const officeCandidates: SeatCandidate[] = accounts
    .filter(
      (account) =>
        account.status === 'active' &&
        memberIds.has(account.id) &&
        account.id !== officeSeat?.holder_id,
    )
    .map((account) => ({ id: account.id, label: candidateLabel(account.id) }))

  const chairCandidates: SeatCandidate[] = accounts
    .filter(
      (account) =>
        account.status === 'active' &&
        memberIds.has(account.id) &&
        account.roles.includes('prof') &&
        !account.roles.includes('chair') &&
        !account.roles.includes('super_admin') &&
        account.id !== chairSeat?.holder_id,
    )
    .map((account) => ({ id: account.id, label: candidateLabel(account.id) }))

  const canTransfer =
    session.isOrgOffice ||
    session.isOrgChair ||
    session.roles.includes('office') ||
    session.roles.includes('chair') ||
    session.roles.includes('super_admin')

  function holderName(holderId: string | null): string {
    if (!holderId) return orgCopy.vacant
    return holderById.get(holderId)?.full_name ?? 'Unknown holder'
  }

  function holderEmail(holderId: string | null): string {
    if (!holderId) return ''
    return holderById.get(holderId)?.email ?? ''
  }

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{orgCopy.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {orgCopy.title}
          </h1>
          <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-ink-500">
            {orgCopy.description}
          </p>
          <p className="mt-2 max-w-3xl text-[12px] leading-relaxed text-ink-500">
            {orgUnit.name} ({orgUnit.code}) · {orgUnit.kind}
          </p>
        </div>
        <Link href="/admin" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {orgCopy.backToAdmin}
        </Link>
      </header>

      <div className="border-l-2 border-gold bg-gold-50/40 px-4 py-3">
        <p className="text-[12px] leading-relaxed text-ink-600">{orgCopy.boundary}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{orgCopy.seatsTitle}</CardTitle>
        </CardHeader>
        <CardContent className="px-0 py-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-paper">
                  {[
                    orgCopy.seatsColumns.role,
                    orgCopy.seatsColumns.holder,
                    orgCopy.seatsColumns.contact,
                    orgCopy.seatsColumns.since,
                  ].map((heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[officeSeat, chairSeat].map((seat, index) => {
                  const role = index === 0 ? orgCopy.office : orgCopy.chair
                  return (
                    <tr key={role} className="border-b border-line align-top last:border-0">
                      <td className="px-4 py-3 text-[12px] font-medium text-ink">{role}</td>
                      <td className="px-4 py-3 text-[12px] text-ink-600">
                        {seat ? holderName(seat.holder_id) : orgCopy.vacant}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-ink-500">
                        {seat && holderEmail(seat.holder_id)
                          ? holderEmail(seat.holder_id)
                          : orgCopy.noContact}
                      </td>
                      <td className="px-4 py-3 text-[12px] text-ink-500">
                        {seat ? formatDay(seat.starts_on) : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {canTransfer ? (
        <Card>
          <CardHeader>
            <CardTitle>{orgCopy.transferTitle}</CardTitle>
            <CardDescription>{orgCopy.transferDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <SeatTransferForm
              officeCandidates={officeCandidates}
              chairCandidates={chairCandidates}
              officeHolderId={officeSeat?.holder_id ?? null}
              chairHolderId={chairSeat?.holder_id ?? null}
              today={today}
            />
          </CardContent>
        </Card>
      ) : (
        <p
          role="status"
          className="border-l-2 border-warning bg-warning-soft/40 px-4 py-3 text-[12px] leading-relaxed text-ink"
        >
          <ShieldCheck aria-hidden="true" strokeWidth={1.75} className="mr-1.5 inline size-3.5" />
          Only the CQST office or the Chairperson may transfer a seat.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{orgCopy.historyTitle}</CardTitle>
        </CardHeader>
        <CardContent className="px-0 py-0">
          {seats.length === 0 ? (
            <div className="px-5 py-5">
              <EmptyState
                icon={<Building2 aria-hidden="true" className="size-4" />}
                title={orgCopy.noHistory}
                description={orgCopy.noHistoryHint}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[44rem] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-paper">
                    {[
                      orgCopy.historyColumns.role,
                      orgCopy.historyColumns.holder,
                      orgCopy.historyColumns.from,
                      orgCopy.historyColumns.to,
                      orgCopy.historyColumns.state,
                    ].map((heading) => (
                      <th
                        key={heading}
                        scope="col"
                        className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {seats.map((seat) => {
                    const state = seatState(seat, today)
                    return (
                      <tr
                        key={seat.id}
                        className="border-b border-line align-top last:border-0"
                      >
                        <td className="px-4 py-3 text-[12px] font-medium text-ink">
                          {seat.role_key === 'office' ? orgCopy.office : orgCopy.chair}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-600">
                          {holderName(seat.holder_id)}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-500">
                          {formatDay(seat.starts_on)}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-500">
                          {seat.ends_on ? formatDay(seat.ends_on) : 'Open'}
                        </td>
                        <td className="px-4 py-3">
                          <StatusStamp variant={seatStateVariant(state)}>{state}</StatusStamp>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
