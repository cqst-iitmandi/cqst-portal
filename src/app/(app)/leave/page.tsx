import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, Plus } from 'lucide-react'

import { BalanceMeter } from '@/components/dashboard/balance-meter'
import { buttonVariants } from '@/components/ui/button'
import { CustomExportForm } from '@/components/ui/custom-export-form'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import {
  academicHalfLabel,
  academicYearLabel,
  daysLabel,
  formatMoment,
  formatRange,
  LEAVE_COPY,
  leaveTypeLabel,
  STATUS_LABELS,
  statusVariant,
} from '@/components/leave/copy'
import {
  academicHalfFor,
  academicYearFor,
  isProxyRequest,
  listLeaveRequests,
  namesFor,
  proratedEntitlement,
  readApplicantMeta,
  readBalance,
  type LeaveRecord,
  type PersonRef,
} from '@/components/leave/data'
import { canAccessPath } from '@/lib/access'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { cn } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'
import { availableDays, type LeaveStatus } from '@/server/services/leave-policy'

export const metadata: Metadata = {
  title: 'Leave',
}

interface Filter {
  key: string
  label: string
  match: (status: LeaveStatus) => boolean
}

const ALL_FILTER: Filter = { key: 'all', label: 'All', match: () => true }

const FILTERS: readonly Filter[] = [
  ALL_FILTER,
  {
    key: 'pending',
    label: 'In review',
    match: (s) => s === 'submitted' || s === 'advisor_review' || s === 'chair_review',
  },
  {
    key: 'approved',
    label: 'Approved',
    match: (s) => s === 'approved' || s === 'active' || s === 'completed',
  },
  {
    key: 'closed',
    label: 'Closed',
    match: (s) => s === 'rejected' || s === 'withdrawn' || s === 'cancelled',
  },
]

function hrefFor(statusKey: string, scope: 'mine' | 'all'): string {
  const query = new URLSearchParams()
  if (statusKey !== 'all') query.set('status', statusKey)
  if (scope === 'all') query.set('scope', 'all')
  const qs = query.toString()
  return qs ? `/leave?${qs}` : '/leave'
}

export default async function LeavePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; scope?: string }>
}) {
  const session = await requirePageAccess('/leave')
  const params = await searchParams
  const supabase = await createClient()

  const year = academicYearFor()
  const half = academicHalfFor()
  const isCentreOffice =
    hasAnyRole(session.roles, ['office', 'chair', 'super_admin']) ||
    session.isOrgOffice ||
    session.isOrgChair ||
    session.isSuperAdmin
  const isFaculty = hasAnyRole(session.roles, ['prof'])
  // The portal holds scholar leave. Faculty, office and chair do not have a
  // personal "mine" view; they see the requests their role may read (a
  // professor sees advisees/project members, the office and chair see all).
  const hasScholarLeave = hasAnyRole(session.roles, [
    'phd',
    'iphd',
    'joint_phd',
    'mtech',
    'mtech_coursework',
    'btech',
    'msc',
    'postdoc',
    'project_staff',
  ])
  const canViewRegister = isCentreOffice
  const canChooseScope = canViewRegister && hasScholarLeave
  const canRaise =
    session.status === 'active' &&
    (hasScholarLeave || isCentreOffice) &&
    canAccessPath(session.roles, '/leave/new', session)
  const scope: 'mine' | 'all' = canChooseScope
    ? params.scope === 'all'
      ? 'all'
      : 'mine'
    : canViewRegister || isFaculty
      ? 'all'
      : 'mine'
  const filter = FILTERS.find((item) => item.key === params.status) ?? ALL_FILTER

  const [balance, records, meta] = await Promise.all([
    hasScholarLeave ? readBalance(supabase, session.id, year) : Promise.resolve(null),
    listLeaveRequests(
      supabase,
      scope === 'all' ? { limit: 200 } : { applicantId: session.id, limit: 100 },
    ),
    hasScholarLeave ? readApplicantMeta(session.id) : Promise.resolve(null),
  ])

  const names =
    scope === 'all'
      ? await namesFor(
          supabase,
          records.map((record) => record.applicantId),
        )
      : new Map<string, PersonRef>()

  const visible = records.filter((record) => filter.match(record.status))
  const available = balance ? availableDays(balance) : 0
  const prorated =
    balance && meta
      ? proratedEntitlement(meta.joinedOn, year, balance.entitled)
      : 0

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">
            {LEAVE_COPY.academicYear} {academicYearLabel(year)} ·{' '}
            {academicHalfLabel(half)}
          </p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Leave</h1>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
            30 days/AY Personal Leave quota (1 Aug – 31 Jul, 21-day continuous stretch cap).
            Medical (30 d/AY), Duty, Research Visit, Maternity, and Paternity leave draw
            from separate pools and do not reduce Personal Leave.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canViewRegister ? (
            <CustomExportForm endpoint="/api/export/leave" label="Leave register:" />
          ) : null}
          {canRaise ? (
            <Link
              href="/leave/new"
              className={buttonVariants({ variant: 'primary', size: 'md' })}
            >
              <Plus aria-hidden="true" strokeWidth={1.75} className="size-4" />
              {LEAVE_COPY.newRequest}
            </Link>
          ) : null}
        </div>
      </header>

      {hasScholarLeave && balance && meta ? (
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-4">
            <div>
              <CardTitle>{LEAVE_COPY.balance}</CardTitle>
              <p className="mt-1 text-[12px] text-ink-400">{LEAVE_COPY.balanceHint}</p>
              {prorated < balance.entitled && meta.joinedOn ? (
                <p className="mt-1 text-[12px] text-warning">
                  Mid-year joining ({meta.joinedOn}): informational pro-rata entitlement is{' '}
                  {prorated} d.
                </p>
              ) : null}
            </div>
            <div className="text-right">
              <p className="tnum font-mono text-[22px] leading-none text-ink">
                {available}
              </p>
              <p className="mt-1 text-[11px] text-ink-400">{LEAVE_COPY.daysAvailable}</p>
            </div>
          </CardHeader>

          <CardContent>
            <BalanceMeter
              used={balance.used}
              pending={balance.pending}
              available={available}
              total={Math.max(1, Math.round(balance.entitled + balance.carryForward))}
            />

            <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-line pt-4">
              {[
                { label: 'Used', value: balance.used },
                { label: 'Pending', value: balance.pending },
                { label: 'Available', value: available },
              ].map((item) => (
                <div key={item.label}>
                  <dt className="text-stamp text-ink-400">{item.label}</dt>
                  <dd className="tnum mt-1 font-mono text-[15px] text-ink">
                    {item.value}
                    <span className="ml-1 text-[11px] text-ink-400">d</span>
                  </dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      ) : null}

      <section aria-labelledby="requests-heading">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2
              id="requests-heading"
              className="font-display text-xl leading-tight text-ink"
            >
              {scope === 'all'
                ? isCentreOffice
                  ? LEAVE_COPY.scopeAll
                  : 'Advisee and project requests'
                : LEAVE_COPY.scopeMine}
            </h2>
            {scope === 'all' ? (
              <p className="mt-1 text-[12px] text-ink-500">
                {isCentreOffice
                  ? 'Everything you can see across the centre, newest first.'
                  : 'Leave requests of your advisees and project members, with their approval status.'}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canChooseScope ? (
              <nav
                aria-label="Choose whose requests"
                className="flex gap-1 rounded-xs border border-line bg-paper p-0.5"
              >
                {(
                  [
                    { key: 'mine', label: 'Mine' },
                    { key: 'all', label: 'Everyone' },
                  ] as const
                ).map((item) => (
                  <Link
                    key={item.key}
                    href={hrefFor(filter.key, item.key)}
                    aria-current={scope === item.key ? 'true' : undefined}
                    className={cn(
                      'rounded-xs px-2.5 py-1 text-[11px] font-medium transition-colors duration-150',
                      scope === item.key
                        ? 'bg-surface text-ink shadow-[0_0_0_1px_var(--color-line)]'
                        : 'text-ink-500 hover:text-ink',
                    )}
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
            ) : null}

            <nav aria-label="Filter requests" className="flex flex-wrap gap-1">
              {FILTERS.map((item) => {
                const active = item.key === filter.key
                const count = records.filter((record) => item.match(record.status)).length
                return (
                  <Link
                    key={item.key}
                    href={hrefFor(item.key, scope)}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'rounded-xs border px-2.5 py-1.5 text-[12px] font-medium transition-colors duration-150',
                      active
                        ? 'border-ink bg-ink text-paper'
                        : 'border-line bg-surface text-ink-500 hover:border-line-strong hover:text-ink',
                    )}
                  >
                    {item.label}
                    <span
                      className={cn(
                        'ml-1.5 font-mono text-[10px]',
                        active ? 'text-ink-200' : 'text-ink-400',
                      )}
                    >
                      {count}
                    </span>
                  </Link>
                )
              })}
            </nav>
          </div>
        </div>

        <div className="mt-4">
          {visible.length === 0 ? (
            <EmptyState
              title={LEAVE_COPY.emptyTitle}
              description={
                records.length === 0 && filter.key === 'all'
                  ? 'No leave has been raised yet. A request starts with a type, a date range and a reason.'
                  : LEAVE_COPY.emptyDescription
              }
              action={
                records.length === 0 && canRaise ? (
                  <Link
                    href="/leave/new"
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                  >
                    {LEAVE_COPY.emptyAction}
                  </Link>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="hidden overflow-hidden rounded-sm border border-line bg-surface md:block">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {[
                        LEAVE_COPY.reference,
                        ...(scope === 'all' ? [LEAVE_COPY.applicant] : []),
                        LEAVE_COPY.type,
                        LEAVE_COPY.dates,
                        LEAVE_COPY.days,
                        LEAVE_COPY.status,
                        '',
                      ].map((heading) => (
                        <th
                          key={heading || 'open'}
                          scope="col"
                          className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                        >
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((record) => (
                      <RequestRow
                        key={record.id}
                        record={record}
                        showApplicant={scope === 'all'}
                        applicantName={names.get(record.applicantId)?.fullName ?? null}
                      />
                    ))}
                  </tbody>
                </table>
              </div>

              <ul className="space-y-3 md:hidden">
                {visible.map((record) => (
                  <li key={record.id}>
                    <Link
                      href={`/leave/${record.ref?.split('/').pop() ?? record.id}`}
                      className="block rounded-sm border border-line bg-surface p-4 transition-colors duration-150 hover:border-line-strong"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-mono text-[10px] tracking-wide text-ink-400">
                            {record.ref ?? record.id.slice(0, 8)}
                          </p>
                          <p className="mt-1 text-[13px] font-medium text-ink">
                            {leaveTypeLabel(record.leaveType)}
                          </p>
                          {scope === 'all' ? (
                            <p className="mt-0.5 truncate text-[11px] text-ink-400">
                              {names.get(record.applicantId)?.fullName ??
                                'Unknown applicant'}
                            </p>
                          ) : null}
                        </div>
                        <StatusStamp variant={statusVariant(record.status)}>
                          {STATUS_LABELS[record.status]}
                        </StatusStamp>
                      </div>
                      <p className="tnum mt-2 text-[12px] text-ink-500">
                        {formatRange(record.startsOn, record.endsOn)} ·{' '}
                        {daysLabel(record.totalDays)}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </section>
    </div>
  )
}

function RequestRow({
  record,
  showApplicant,
  applicantName,
}: {
  record: LeaveRecord
  showApplicant: boolean
  applicantName: string | null
}) {
  const href = `/leave/${record.ref?.split('/').pop() ?? record.id}`

  return (
    <tr className="border-b border-line last:border-0 hover:bg-paper/70">
      <td className="px-4 py-3">
        <Link
          href={href}
          className="rounded-xs font-mono text-[11px] tracking-wide text-ink-600 hover:text-ink hover:underline hover:underline-offset-4"
        >
          {record.ref ?? record.id.slice(0, 8)}
        </Link>
        {isProxyRequest(record) ? (
          <span className="ml-2 align-middle text-[10px] text-gold-700">on behalf</span>
        ) : null}
      </td>
      {showApplicant ? (
        <td className="max-w-[12rem] truncate px-4 py-3 text-[13px] text-ink">
          {applicantName ?? 'Unknown applicant'}
        </td>
      ) : null}
      <td className="px-4 py-3 text-[13px] text-ink">
        {leaveTypeLabel(record.leaveType)}
      </td>
      <td className="tnum px-4 py-3 text-[12px] text-ink-500">
        {formatRange(record.startsOn, record.endsOn)}
      </td>
      <td className="tnum px-4 py-3 font-mono text-[12px] text-ink">
        {record.totalDays}
      </td>
      <td className="px-4 py-3">
        <StatusStamp variant={statusVariant(record.status)}>
          {STATUS_LABELS[record.status]}
        </StatusStamp>
      </td>
      <td className="px-4 py-3 text-right">
        <span className="sr-only">Submitted {formatMoment(record.submittedAt)}</span>
        <Link
          href={href}
          aria-label={`Open ${record.ref ?? 'request'}`}
          className="inline-flex size-7 items-center justify-center rounded-xs text-ink-400 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
        >
          <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        </Link>
      </td>
    </tr>
  )
}
