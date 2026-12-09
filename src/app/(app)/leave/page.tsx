import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, Plus } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { BalanceMeter } from '@/components/dashboard/balance-meter'
import {
  formatRange,
  LEAVE_BALANCE,
  MY_REQUESTS,
  STATUS_LABELS,
  type LeaveRow,
} from '@/lib/leave-sample'
import {
  availableDays,
  LEAVE_TYPE_CONFIG,
  type LeaveStatus,
} from '@/server/services/leave-policy'
import { cn, pluralise } from '@/lib/utils'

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
    match: (s) =>
      s === 'submitted' || s === 'advisor_review' || s === 'chair_review',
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

function stampVariant(status: LeaveStatus): StampVariant {
  if (status === 'approved' || status === 'active' || status === 'completed') {
    return 'approved'
  }
  if (status === 'rejected') return 'rejected'
  if (status === 'returned') return 'info'
  if (status === 'draft' || status === 'withdrawn' || status === 'cancelled') {
    return 'neutral'
  }
  return 'pending'
}

export default async function LeavePage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>
}) {
  const { status: activeFilter } = await searchParams
  const filter = FILTERS.find((f) => f.key === activeFilter) ?? ALL_FILTER

  const requests = MY_REQUESTS.filter((request) => filter.match(request.status))
  const available = availableDays(LEAVE_BALANCE)
  const used = LEAVE_BALANCE.used
  const pending = LEAVE_BALANCE.pending

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Academic year 2026–27</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Leave</h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            One balance for all leave types. Every request is recommended by your
            advisor and decided by the Chairperson.
          </p>
        </div>

        <Link
          href="/leave/new"
          className={buttonVariants({ variant: 'primary', size: 'md' })}
        >
          <Plus aria-hidden="true" strokeWidth={1.75} className="size-4" />
          New request
        </Link>
      </header>

      <Card>
        <CardHeader className="flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Balance</CardTitle>
            <p className="mt-1 text-[12px] text-ink-400">
              Master entitlement · unused days do not carry forward
            </p>
          </div>
          <div className="text-right">
            <p className="tnum font-mono text-[22px] leading-none text-ink">
              {available}
            </p>
            <p className="mt-1 text-[11px] text-ink-400">days available</p>
          </div>
        </CardHeader>

        <CardContent>
          <BalanceMeter
            used={used}
            pending={pending}
            available={available}
            total={LEAVE_BALANCE.entitled}
          />

          <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-line pt-4">
            {[
              { label: 'Used', value: used },
              { label: 'Pending', value: pending },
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

      <section aria-labelledby="requests-heading">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2
            id="requests-heading"
            className="font-display text-xl leading-tight text-ink"
          >
            Your requests
          </h2>

          <nav aria-label="Filter requests" className="flex flex-wrap gap-1">
            {FILTERS.map((item) => {
              const active = item.key === filter.key
              const count = MY_REQUESTS.filter((r) => item.match(r.status)).length
              return (
                <Link
                  key={item.key}
                  href={item.key === 'all' ? '/leave' : `/leave?status=${item.key}`}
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

        <div className="mt-4">
          {requests.length === 0 ? (
            <EmptyState
              title="Nothing here"
              description="No requests match this filter."
            />
          ) : (
            <>
              {/* Table on wide screens */}
              <div className="hidden overflow-hidden rounded-sm border border-line bg-surface md:block">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper">
                      {['Reference', 'Type', 'Dates', 'Days', 'Status', ''].map(
                        (heading) => (
                          <th
                            key={heading}
                            scope="col"
                            className="px-4 py-2.5 text-stamp font-normal text-ink-400"
                          >
                            {heading}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((request) => (
                      <RequestRow key={request.id} request={request} />
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Cards on narrow screens */}
              <ul className="space-y-3 md:hidden">
                {requests.map((request) => (
                  <li key={request.id}>
                    <Link
                      href={`/leave/${request.reference.split('/').pop() ?? request.id}`}
                      className="block rounded-sm border border-line bg-surface p-4 transition-colors duration-150 hover:border-line-strong"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-mono text-[10px] tracking-wide text-ink-400">
                            {request.reference}
                          </p>
                          <p className="mt-1 text-[13px] font-medium text-ink">
                            {LEAVE_TYPE_CONFIG[request.leaveType].label}
                          </p>
                        </div>
                        <StatusStamp variant={stampVariant(request.status)}>
                          {STATUS_LABELS[request.status]}
                        </StatusStamp>
                      </div>
                      <p className="tnum mt-2 text-[12px] text-ink-500">
                        {formatRange(request.startsOn, request.endsOn)} ·{' '}
                        {pluralise(request.days, 'day')}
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

function RequestRow({ request }: { request: LeaveRow }) {
  const href = `/leave/${request.reference.split('/').pop() ?? request.id}`

  return (
    <tr className="border-b border-line last:border-0 hover:bg-paper/70">
      <td className="px-4 py-3">
        <Link
          href={href}
          className="rounded-xs font-mono text-[11px] tracking-wide text-ink-600 hover:text-ink hover:underline hover:underline-offset-4"
        >
          {request.reference}
        </Link>
      </td>
      <td className="px-4 py-3 text-[13px] text-ink">
        {LEAVE_TYPE_CONFIG[request.leaveType].label}
      </td>
      <td className="tnum px-4 py-3 text-[12px] text-ink-500">
        {formatRange(request.startsOn, request.endsOn)}
      </td>
      <td className="tnum px-4 py-3 font-mono text-[12px] text-ink">
        {request.days}
      </td>
      <td className="px-4 py-3">
        <StatusStamp variant={stampVariant(request.status)}>
          {STATUS_LABELS[request.status]}
        </StatusStamp>
      </td>
      <td className="px-4 py-3 text-right">
        <Link
          href={href}
          aria-label={`Open ${request.reference}`}
          className="inline-flex size-7 items-center justify-center rounded-xs text-ink-400 transition-colors duration-150 hover:bg-ink-50 hover:text-ink"
        >
          <ArrowRight aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
        </Link>
      </td>
    </tr>
  )
}
