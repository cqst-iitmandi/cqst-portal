import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, CalendarClock, ClipboardCheck, Snowflake, UsersRound } from 'lucide-react'

import { formatDateTime, formatDay } from '@/components/admin/format'
import { CycleForm } from '@/components/operations/cycle-form'
import { CycleRowActions } from '@/components/operations/cycle-row-actions'
import { operationsCopy } from '@/components/operations/copy'
import { FreezeForm, type OperationOption } from '@/components/operations/freeze-form'
import { FreezeRowActions } from '@/components/operations/freeze-row-actions'
import { TaDutyActions } from '@/components/operations/ta-duty-actions'
import { TaDutyForm } from '@/components/operations/ta-duty-form'
import { TaInchargeForm } from '@/components/operations/ta-incharge-form'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { orgBranding } from '@/lib/branding'
import type { RoleKey } from '@/lib/rbac'
import { requirePageAccess } from '@/server/auth/guard'
import { loadOperationsData, loadUpcomingEvents } from '@/server/queries/operations'
import { listAccounts } from '../_lib/data'

export const metadata: Metadata = {
  title: 'Operations · Administration',
}

const TA_SCHOLAR_ROLES: readonly RoleKey[] = ['phd', 'iphd', 'joint_phd', 'mtech']

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function isLiveAssignment(
  assignment: { starts_on: string; ends_on: string | null },
  today: string,
): boolean {
  return assignment.starts_on <= today && (assignment.ends_on === null || assignment.ends_on >= today)
}

function windowState(active: boolean, frozenAt: string | null, startsAt?: string): string {
  if (!active) return operationsCopy.freeze.inactive
  if (frozenAt) return operationsCopy.freeze.frozenNow
  if (startsAt && Date.parse(startsAt) > Date.now()) return operationsCopy.freeze.scheduled
  return operationsCopy.freeze.active
}

function stateVariant(value: string): 'approved' | 'pending' | 'neutral' | 'rejected' {
  if (value === operationsCopy.freeze.frozenNow) return 'rejected'
  if (value === operationsCopy.freeze.active) return 'approved'
  if (value === operationsCopy.freeze.scheduled) return 'pending'
  return 'neutral'
}

export default async function AdminOperationsPage() {
  const session = await requirePageAccess('/admin')
  const today = todayIso()
  const org = orgBranding({ code: session.orgCode, name: session.orgName })

  const [data, accounts, events] = await Promise.all([
    loadOperationsData(),
    listAccounts({
      canReadRoles: session.roles.includes('chair') || session.roles.includes('super_admin'),
    }),
    loadUpcomingEvents(),
  ])

  const activeAccounts = accounts.filter((account) => account.status === 'active')
  const peopleById = new Map(accounts.map((account) => [account.id, account]))
  const groupNameById = new Map(data.groups.map((group) => [group.id, group.name]))

  const personOptions: OperationOption[] = activeAccounts.map((account) => ({
    id: account.id,
    label: `${account.fullName} · ${account.email}`,
  }))
  const groupOptions: OperationOption[] = data.groups.map((group) => ({
    id: group.id,
    label: group.name,
  }))
  const professorOptions: OperationOption[] = activeAccounts
    .filter((account) => account.roles.some((role) => role === 'prof' || role === 'chair'))
    .map((account) => ({ id: account.id, label: `${account.fullName} · ${account.email}` }))
  const scholarOptions: OperationOption[] = activeAccounts
    .filter((account) => account.roles.some((role) => TA_SCHOLAR_ROLES.includes(role)))
    .map((account) => ({ id: account.id, label: `${account.fullName} · ${account.email}` }))
  const eventOptions: OperationOption[] = events.map((item) => ({
    id: item.id,
    label: `${formatDay(item.starts_at)} · ${item.title}`,
  }))

  const inchargeLabelById = new Map(
    data.inchargeAssignments.map((assignment) => [
      assignment.id,
      peopleById.get(assignment.holder_id)?.fullName ?? 'Unknown holder',
    ]),
  )

  const liveIncharge = data.inchargeAssignments.find((assignment) =>
    isLiveAssignment(assignment, today),
  )
  const canSignOff = liveIncharge?.holder_id === session.id
  const canOperate =
    session.roles.includes('office') ||
    session.roles.includes('chair') ||
    session.isOrgOffice ||
    session.isOrgChair

  function scopeLabel(row: {
    scope_type: 'individual' | 'group' | 'org'
    scope_id: string | null
  }): string {
    if (row.scope_type === 'org') return operationsCopy.freeze.scopeOrg
    if (!row.scope_id) return '—'
    if (row.scope_type === 'group') {
      return groupNameById.get(row.scope_id) ?? 'Unknown group'
    }
    return peopleById.get(row.scope_id)?.fullName ?? 'Unknown member'
  }

  const statusLabels: Record<string, string> = {
    proposed: operationsCopy.ta.statusProposed,
    approved: operationsCopy.ta.statusApproved,
    completed: operationsCopy.ta.statusCompleted,
    cancelled: operationsCopy.ta.statusCancelled,
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{operationsCopy.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {operationsCopy.title}
          </h1>
          <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-ink-500">
            {operationsCopy.description}
          </p>
        </div>
        <Link href="/admin" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {operationsCopy.backToAdmin}
        </Link>
      </header>

      {!canOperate ? (
        <p
          role="status"
          className="border-l-2 border-warning bg-warning-soft/40 px-4 py-3 text-[12px] leading-relaxed text-ink"
        >
          Read-only: only the {org.shortName} office or the Chairperson may change windows, cycles
          or TA duties.
        </p>
      ) : null}

      {/* ── Leave freezes ─────────────────────────────────────────────────── */}
      <section aria-labelledby="leave-freeze-heading" className="space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="leave-freeze-heading"
              className="flex items-center gap-2 font-display text-xl leading-tight text-ink"
            >
              <Snowflake aria-hidden="true" strokeWidth={1.5} className="size-4 text-ink-300" />
              {operationsCopy.freeze.title}
            </h2>
            <p className="mt-1 max-w-3xl text-[12px] leading-relaxed text-ink-500">
              {operationsCopy.freeze.description}
            </p>
          </div>
          <Badge>{data.leaveFreezes.filter((row) => row.active).length} active</Badge>
        </div>

        {canOperate ? (
          <Card>
            <CardHeader>
              <CardTitle>{operationsCopy.freeze.formTitle}</CardTitle>
            </CardHeader>
            <CardContent>
              <FreezeForm people={personOptions} groups={groupOptions} today={today} />
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>{operationsCopy.freeze.tableTitle}</CardTitle>
          </CardHeader>
          <CardContent className="px-0 py-0">
            {data.leaveFreezes.length === 0 ? (
              <div className="px-5 py-5">
                <EmptyState
                  icon={<Snowflake aria-hidden="true" className="size-4" />}
                  title={operationsCopy.freeze.empty}
                  description={operationsCopy.freeze.emptyHint}
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[52rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {[
                        operationsCopy.freeze.columns.scope,
                        operationsCopy.freeze.columns.dates,
                        operationsCopy.freeze.columns.frozen,
                        operationsCopy.freeze.columns.notes,
                        operationsCopy.freeze.columns.actions,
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
                    {data.leaveFreezes.map((row) => {
                      const state = windowState(row.active, row.frozen_at, row.starts_at)
                      return (
                        <tr
                          key={row.id}
                          className="border-b border-line align-top last:border-0"
                        >
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {scopeLabel(row)}
                            <p className="mt-0.5 text-[11px] text-ink-400">
                              {row.scope_type}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {formatDateTime(row.starts_at)} → {formatDateTime(row.ends_at)}
                            {row.grace_until ? (
                              <p className="mt-0.5 text-[11px] text-ink-400">
                                Grace until {formatDateTime(row.grace_until)}
                              </p>
                            ) : null}
                          </td>
                          <td className="px-4 py-3">
                            <StatusStamp variant={stateVariant(state)}>{state}</StatusStamp>
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-500">
                            {row.notes ?? '—'}
                          </td>
                          <td className="px-4 py-3">
                            <FreezeRowActions windowId={row.id} active={row.active} />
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
      </section>

      {/* ── Claim cycle ───────────────────────────────────────────────────── */}
      <section aria-labelledby="claim-cycle-heading" className="space-y-4">
        <div>
          <h2
            id="claim-cycle-heading"
            className="flex items-center gap-2 font-display text-xl leading-tight text-ink"
          >
            <ClipboardCheck aria-hidden="true" strokeWidth={1.5} className="size-4 text-ink-300" />
            {operationsCopy.claims.title}
          </h2>
          <p className="mt-1 max-w-3xl text-[12px] leading-relaxed text-ink-500">
            {operationsCopy.claims.description}
          </p>
        </div>

        {canOperate ? (
          <Card>
            <CardHeader>
              <CardTitle>{operationsCopy.claims.formTitle}</CardTitle>
            </CardHeader>
            <CardContent>
              <CycleForm mode="claims" defaultYear={new Date().getFullYear()} />
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>{operationsCopy.claims.tableTitle}</CardTitle>
          </CardHeader>
          <CardContent className="px-0 py-0">
            {data.claimCycles.length === 0 ? (
              <div className="px-5 py-5">
                <EmptyState
                  icon={<ClipboardCheck aria-hidden="true" className="size-4" />}
                  title={operationsCopy.claims.empty}
                  description={operationsCopy.claims.emptyHint}
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[44rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {[
                        operationsCopy.claims.columns.year,
                        operationsCopy.claims.columns.window,
                        operationsCopy.claims.columns.grace,
                        operationsCopy.claims.columns.state,
                        operationsCopy.claims.columns.actions,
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
                    {data.claimCycles.map((row) => {
                      const frozen = row.frozen_at !== null
                      return (
                        <tr
                          key={row.id}
                          className="border-b border-line align-top last:border-0"
                        >
                          <td className="tnum px-4 py-3 font-mono text-[12px] text-ink">
                            {row.year}
                            <p className="mt-0.5 font-sans text-[11px] text-ink-400">
                              {row.scope_type}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {formatDay(row.opens_on)} → {formatDay(row.closes_on)}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {row.grace_until ? formatDay(row.grace_until) : '—'}
                          </td>
                          <td className="px-4 py-3">
                            <StatusStamp variant={frozen ? 'rejected' : 'approved'}>
                              {frozen ? operationsCopy.claims.frozen : operationsCopy.claims.open}
                            </StatusStamp>
                          </td>
                          <td className="px-4 py-3">
                            {canOperate ? (
                              <CycleRowActions
                                mode="claims"
                                cycleId={row.id}
                                frozen={frozen}
                              />
                            ) : (
                              <span className="text-[12px] text-ink-400">—</span>
                            )}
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
      </section>

      {/* ── DC/APC review cycle ───────────────────────────────────────────── */}
      <section aria-labelledby="review-cycle-heading" className="space-y-4">
        <div>
          <h2
            id="review-cycle-heading"
            className="flex items-center gap-2 font-display text-xl leading-tight text-ink"
          >
            <CalendarClock aria-hidden="true" strokeWidth={1.5} className="size-4 text-ink-300" />
            {operationsCopy.reviews.title}
          </h2>
          <p className="mt-1 max-w-3xl text-[12px] leading-relaxed text-ink-500">
            {operationsCopy.reviews.description}
          </p>
        </div>

        {canOperate ? (
          <Card>
            <CardHeader>
              <CardTitle>{operationsCopy.reviews.formTitle}</CardTitle>
            </CardHeader>
            <CardContent>
              <CycleForm mode="reports" defaultYear={new Date().getFullYear()} />
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>{operationsCopy.reviews.tableTitle}</CardTitle>
          </CardHeader>
          <CardContent className="px-0 py-0">
            {data.reviewCycles.length === 0 ? (
              <div className="px-5 py-5">
                <EmptyState
                  icon={<CalendarClock aria-hidden="true" className="size-4" />}
                  title={operationsCopy.reviews.empty}
                  description={operationsCopy.reviews.emptyHint}
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[48rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {[
                        operationsCopy.reviews.columns.year,
                        operationsCopy.reviews.columns.kind,
                        operationsCopy.reviews.columns.window,
                        operationsCopy.reviews.columns.grace,
                        operationsCopy.reviews.columns.state,
                        operationsCopy.reviews.columns.actions,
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
                    {data.reviewCycles.map((row) => {
                      const frozen = row.frozen_at !== null
                      return (
                        <tr
                          key={row.id}
                          className="border-b border-line align-top last:border-0"
                        >
                          <td className="tnum px-4 py-3 font-mono text-[12px] text-ink">
                            {row.year}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {row.kind.toUpperCase()}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {formatDay(row.opens_on)} → {formatDay(row.closes_on)}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {row.grace_until ? formatDay(row.grace_until) : '—'}
                          </td>
                          <td className="px-4 py-3">
                            <StatusStamp variant={frozen ? 'rejected' : 'approved'}>
                              {frozen ? operationsCopy.reviews.frozen : operationsCopy.reviews.open}
                            </StatusStamp>
                          </td>
                          <td className="px-4 py-3">
                            {canOperate ? (
                              <CycleRowActions
                                mode="reports"
                                cycleId={row.id}
                                frozen={frozen}
                              />
                            ) : (
                              <span className="text-[12px] text-ink-400">—</span>
                            )}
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
      </section>

      {/* ── TA duties ─────────────────────────────────────────────────────── */}
      <section aria-labelledby="ta-heading" className="space-y-4">
        <div>
          <h2
            id="ta-heading"
            className="flex items-center gap-2 font-display text-xl leading-tight text-ink"
          >
            <UsersRound aria-hidden="true" strokeWidth={1.5} className="size-4 text-ink-300" />
            {operationsCopy.ta.title}
          </h2>
          <p className="mt-1 max-w-3xl text-[12px] leading-relaxed text-ink-500">
            {operationsCopy.ta.description}
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{operationsCopy.ta.inchargeTitle}</CardTitle>
              <CardDescription>{operationsCopy.ta.inchargeDescription}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-xs border border-line bg-paper px-4 py-3">
                <p className="text-stamp text-ink-400">{operationsCopy.ta.current}</p>
                <p className="mt-1 text-[13px] font-medium text-ink">
                  {liveIncharge
                    ? (peopleById.get(liveIncharge.holder_id)?.fullName ?? 'Unknown holder')
                    : operationsCopy.ta.none}
                </p>
                {liveIncharge ? (
                  <p className="mt-0.5 text-[11px] text-ink-400">
                    Since {formatDay(liveIncharge.starts_on)}
                  </p>
                ) : null}
              </div>

              {canOperate ? (
                <TaInchargeForm professors={professorOptions} today={today} />
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{operationsCopy.ta.historyTitle}</CardTitle>
            </CardHeader>
            <CardContent className="px-0 py-0">
              {data.inchargeAssignments.length === 0 ? (
                <p className="px-5 py-5 text-[12px] text-ink-500">{operationsCopy.ta.none}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[32rem] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-line bg-paper">
                        {[
                          operationsCopy.ta.historyColumns.holder,
                          operationsCopy.ta.historyColumns.from,
                          operationsCopy.ta.historyColumns.to,
                          operationsCopy.ta.historyColumns.notes,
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
                      {data.inchargeAssignments.map((assignment) => (
                        <tr
                          key={assignment.id}
                          className="border-b border-line align-top last:border-0"
                        >
                          <td className="px-4 py-3 text-[12px] text-ink-600">
                            {peopleById.get(assignment.holder_id)?.fullName ?? 'Unknown holder'}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-500">
                            {formatDay(assignment.starts_on)}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-500">
                            {assignment.ends_on ? formatDay(assignment.ends_on) : 'Open'}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-500">
                            {assignment.notes ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {canOperate ? (
          <Card>
            <CardHeader>
              <CardTitle>{operationsCopy.ta.dutyTitle}</CardTitle>
            </CardHeader>
            <CardContent>
              <TaDutyForm
                scholars={scholarOptions}
                professors={professorOptions}
                events={eventOptions}
                today={today}
              />
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>{operationsCopy.ta.dutiesTitle}</CardTitle>
          </CardHeader>
          <CardContent className="px-0 py-0">
            {data.duties.length === 0 ? (
              <div className="px-5 py-5">
                <EmptyState
                  icon={<UsersRound aria-hidden="true" className="size-4" />}
                  title={operationsCopy.ta.noDuties}
                  description={operationsCopy.ta.noDutiesHint}
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[62rem] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {[
                        operationsCopy.ta.dutiesColumns.scholar,
                        operationsCopy.ta.dutiesColumns.duty,
                        operationsCopy.ta.dutiesColumns.dates,
                        operationsCopy.ta.dutiesColumns.hours,
                        operationsCopy.ta.dutiesColumns.incharge,
                        operationsCopy.ta.dutiesColumns.status,
                        operationsCopy.ta.dutiesColumns.actions,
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
                    {data.duties.map((duty) => (
                      <tr
                        key={duty.id}
                        className="border-b border-line align-top last:border-0"
                      >
                        <td className="px-4 py-3 text-[12px] text-ink-600">
                          {peopleById.get(duty.scholar_id)?.fullName ?? 'Unknown scholar'}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-600">
                          {duty.title}
                          <p className="mt-0.5 text-[11px] text-ink-400">{duty.duty_type}</p>
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-500">
                          {formatDay(duty.starts_on)} → {formatDay(duty.ends_on)}
                        </td>
                        <td className="tnum px-4 py-3 font-mono text-[12px] text-ink">
                          {Number(duty.hours)}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-600">
                          {duty.incharge_id
                            ? (inchargeLabelById.get(duty.incharge_id) ?? '—')
                            : '—'}
                        </td>
                        <td className="px-4 py-3">
                          <StatusStamp
                            variant={
                              duty.status === 'approved'
                                ? 'approved'
                                : duty.status === 'proposed'
                                  ? 'pending'
                                  : duty.status === 'cancelled'
                                    ? 'rejected'
                                    : 'neutral'
                            }
                          >
                            {statusLabels[duty.status] ?? duty.status}
                          </StatusStamp>
                        </td>
                        <td className="px-4 py-3">
                          <TaDutyActions
                            dutyId={duty.id}
                            status={duty.status}
                            canSignOff={canSignOff}
                            canManage={canOperate}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        {!canSignOff && data.duties.some((duty) => duty.status === 'proposed') ? (
          <p className="text-[12px] leading-relaxed text-ink-500">
            {operationsCopy.ta.notIncharge}
          </p>
        ) : null}
      </section>
    </div>
  )
}
