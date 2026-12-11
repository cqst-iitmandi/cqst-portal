import type { Metadata } from 'next'
import Link from 'next/link'
import { Download, Plus, ReceiptIndianRupee } from 'lucide-react'

import { buttonVariants } from '@/components/ui/button'
import { CustomExportForm } from '@/components/ui/custom-export-form'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { routeSummary } from '@/components/claims/routing'
import {
  canDecideClaims,
  canRaiseFor as canRaiseForRole,
  canSubmitClaims,
} from '@/lib/access'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import type { ClaimStatus } from '@/types/database'

export const metadata: Metadata = { title: 'Claims' }

const LABELS: Record<ClaimStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  under_review: 'In review',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
}

const KIND_LABEL = {
  bill: 'Bill',
  contingency: 'Contingency',
} as const

type KindFilter = 'all' | 'bill' | 'contingency'

const KIND_FILTERS: ReadonlyArray<{ value: KindFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'bill', label: 'Bills' },
  { value: 'contingency', label: 'Contingency' },
]

function stamp(status: ClaimStatus): StampVariant {
  if (status === 'approved') return 'approved'
  if (status === 'rejected' || status === 'cancelled') return 'rejected'
  if (status === 'under_review') return 'info'
  if (status === 'draft') return 'neutral'
  return 'pending'
}

function inr(value: number) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(value)
}

function day(iso: string) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

export default async function ClaimsPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string }>
}) {
  const session = await requirePageAccess('/claims')
  const { kind: kindParam } = await searchParams
  const kindFilter: KindFilter =
    kindParam === 'bill' || kindParam === 'contingency' ? kindParam : 'all'

  const supabase = await createClient()

  const canSubmit = canSubmitClaims(session.roles)
  const canProxy = canRaiseForRole(session.roles)
  const canOpenForm = session.status === 'active' && (canSubmit || canProxy)
  const canExport = canDecideClaims(session.roles)

  const now = new Date()
  const quarter = Math.floor(now.getUTCMonth() / 3) + 1
  const year = now.getUTCFullYear()

  let query = supabase
    .from('claims')
    .select(
      'id, ref, kind, scheme, title, incurred_on, total_amount, status, stage, route, created_at',
    )

  if (kindFilter !== 'all') {
    query = query.eq('kind', kindFilter)
  }

  const { data: claims } = await query
    .order('created_at', { ascending: false })
    .limit(100)

  const rows = claims ?? []
  const pending = rows.filter((row) => row.status === 'submitted' || row.status === 'under_review')
  const totalPending = pending.reduce((sum, row) => sum + Number(row.total_amount), 0)

  return (
    <div className="space-y-7">
      <header className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-stamp text-gold-700">Receipts</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Claims</h1>
          <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
            Submit a bill or a contingency claim with a receipt for each line item.
            Bills are decided by the office; a contingency claim goes to your guide,
            and scholars&rsquo; claims then to the Chairperson.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {canExport ? (
            <>
              <a
                href={`/api/export/claims?quarter=${quarter}&year=${year}`}
                className={buttonVariants({ variant: 'outline', size: 'md' })}
              >
                <Download aria-hidden="true" strokeWidth={1.75} className="size-4" />
                Export bills Q{quarter} {year}
              </a>
              <CustomExportForm endpoint="/api/export/claims" label="Custom range:" />
            </>
          ) : null}

          {canOpenForm ? (
            <Link
              href="/claims/new"
              className={buttonVariants({ variant: 'primary', size: 'md' })}
            >
              <Plus aria-hidden="true" strokeWidth={1.75} className="size-4" />
              {canSubmit ? 'Submit claim' : 'Raise bill on behalf'}
            </Link>
          ) : (
            <p className="max-w-[14rem] text-[11px] leading-relaxed text-ink-400 sm:text-right">
              {session.status !== 'active'
                ? 'Read-only mode: claims cannot be submitted while your account is inactive.'
                : 'Claims are submitted by scholars, project staff and faculty.'}
            </p>
          )}
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">Claims</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">{rows.length}</dd>
        </div>
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">In review</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">{pending.length}</dd>
        </div>
        <div className="rounded-sm border border-line bg-surface px-4 py-3">
          <dt className="text-stamp text-ink-400">Awaiting approval</dt>
          <dd className="tnum mt-1 font-mono text-[20px] text-ink">{inr(totalPending)}</dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-stamp text-ink-400">Kind</span>
        {KIND_FILTERS.map((filter) => (
          <Link
            key={filter.value}
            href={filter.value === 'all' ? '/claims' : `/claims?kind=${filter.value}`}
            aria-current={kindFilter === filter.value ? 'page' : undefined}
            className={buttonVariants({
              variant: kindFilter === filter.value ? 'primary' : 'ghost',
              size: 'sm',
            })}
          >
            {filter.label}
          </Link>
        ))}
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={<ReceiptIndianRupee aria-hidden="true" className="size-4" />}
          title="No claims yet"
          description="Submit your first bill or contingency claim with a receipt for each line item."
          action={
            canOpenForm ? (
              <Link href="/claims/new" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                {canSubmit ? 'Submit claim' : 'Raise claim on behalf'}
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-hidden rounded-sm border border-line bg-surface">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {['Reference', 'Kind', 'Title', 'Incurred', 'Amount', 'Status'].map(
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
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-0 hover:bg-paper/70">
                  <td className="px-4 py-3">
                    <Link
                      href={`/claims/${row.id}`}
                      className="rounded-xs font-mono text-[11px] text-ink-600 hover:text-ink hover:underline hover:underline-offset-4"
                    >
                      {row.ref ?? row.id.slice(0, 8)}
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    <p className="text-[12px] text-ink">{KIND_LABEL[row.kind]}</p>
                    {row.kind === 'contingency' && row.scheme ? (
                      <p className="mt-0.5 max-w-[12rem] truncate text-[11px] text-ink-400">
                        {row.scheme}
                      </p>
                    ) : null}
                    {row.kind === 'contingency' ? (
                      <p className="mt-0.5 text-[11px] text-ink-400">
                        {routeSummary(row.route, row.stage)}
                      </p>
                    ) : null}
                  </td>
                  <td className="max-w-[22rem] truncate px-4 py-3 text-[13px] text-ink">
                    {row.title}
                  </td>
                  <td className="tnum px-4 py-3 text-[12px] text-ink-500">
                    {day(row.incurred_on)}
                  </td>
                  <td className="tnum px-4 py-3 font-mono text-[12px] text-ink">
                    {inr(Number(row.total_amount))}
                  </td>
                  <td className="px-4 py-3">
                    <StatusStamp variant={stamp(row.status)}>
                      {LABELS[row.status]}
                    </StatusStamp>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
