import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, Inbox } from 'lucide-react'

import {
  isRequestQueueFilter,
  REQUEST_COPY,
  REQUEST_QUEUE_FILTERS,
  requestCategoryLabel,
  requestStatusLabel,
  requestStatusVariant,
  type RequestQueueFilter,
} from '@/components/requests/copy'
import { requestDay, requestMoney } from '@/components/requests/format'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Office requests · Administration' }

const LIST_COLUMNS =
  'id, ref, title, category, status, requested_by, needed_by, estimated_cost, currency, created_at' as const

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function AdminRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>
}) {
  await requirePageAccess('/admin/requests')
  const params = await searchParams

  const statusParam = first(params.status)
  const filter: RequestQueueFilter = isRequestQueueFilter(statusParam) ? statusParam : 'all'

  const supabase = await createClient()
  const { data: rows } = await supabase
    .from('office_requests')
    .select(LIST_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(500)

  const all = rows ?? []
  const visible = filter === 'all' ? all : all.filter((row) => row.status === filter)

  const counts = new Map<string, number>()
  for (const row of all) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)

  const requestIds = visible.map((row) => row.id)
  const requesterIds = [...new Set(visible.map((row) => row.requested_by))]

  // Names are outside `profiles_select` for a scholar; the guard above gates this page.
  const admin = createAdminClient()

  const [{ data: supportRows }, { data: requesters }] = await Promise.all([
    requestIds.length > 0
      ? supabase
          .from('office_request_supporters')
          .select('request_id')
          .in('request_id', requestIds)
      : Promise.resolve({ data: [] as Array<{ request_id: string }> }),
    requesterIds.length > 0
      ? admin.from('profiles').select('id, full_name').in('id', requesterIds)
      : Promise.resolve({ data: [] as Array<{ id: string; full_name: string }> }),
  ])

  const supportCount = new Map<string, number>()
  for (const row of supportRows ?? []) {
    supportCount.set(row.request_id, (supportCount.get(row.request_id) ?? 0) + 1)
  }

  const requesterName = new Map(
    (requesters ?? []).map((profile) => [profile.id, profile.full_name]),
  )

  const copy = REQUEST_COPY.queue

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{copy.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">{copy.title}</h1>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
            {copy.intro}
          </p>
        </div>

        <Link href="/admin" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {copy.back}
        </Link>
      </header>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-stamp text-ink-400">{REQUEST_COPY.list.statusFilter}</span>
        {REQUEST_QUEUE_FILTERS.map((entry) => {
          const active = entry.value === filter
          const count = entry.value === 'all' ? all.length : (counts.get(entry.value) ?? 0)
          return (
            <Link
              key={entry.value}
              href={
                entry.value === 'all'
                  ? '/admin/requests'
                  : `/admin/requests?status=${entry.value}`
              }
              aria-current={active ? 'page' : undefined}
              className={buttonVariants({
                variant: active ? 'primary' : 'ghost',
                size: 'sm',
                className: 'gap-1.5',
              })}
            >
              {entry.label}
              <Badge>{count}</Badge>
            </Link>
          )
        })}
      </div>

      <p className="text-[11px] text-ink-400">
        {visible.length} {copy.resultCount}
      </p>

      {visible.length === 0 ? (
        <EmptyState
          icon={<Inbox aria-hidden="true" strokeWidth={1.5} className="size-4" />}
          title={copy.emptyTitle}
          description={copy.emptyDescription}
        />
      ) : (
        <div className="overflow-x-auto rounded-sm border border-line bg-surface">
          <table className="w-full min-w-[62rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-line bg-paper">
                {[
                  copy.columns.ref,
                  copy.columns.title,
                  copy.columns.requester,
                  copy.columns.category,
                  copy.columns.neededBy,
                  copy.columns.estimate,
                  copy.columns.support,
                  copy.columns.status,
                  copy.columns.raised,
                  copy.columns.actions,
                ].map((heading) => (
                  <th
                    key={heading || 'actions'}
                    scope="col"
                    className="text-stamp px-4 py-2.5 font-normal text-ink-400"
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const supporters = supportCount.get(row.id) ?? 0
                return (
                  <tr
                    key={row.id}
                    className="border-b border-line align-top last:border-0 hover:bg-paper/70"
                  >
                    <td className="px-4 py-3 font-mono text-[11px] whitespace-nowrap text-ink-500">
                      {row.ref ?? row.id.slice(0, 8)}
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/requests/${row.id}`}
                        className="block max-w-[18rem] truncate rounded-xs text-[13px] font-medium text-ink hover:underline hover:underline-offset-4"
                      >
                        {row.title}
                      </Link>
                    </td>
                    <td className="max-w-[12rem] truncate px-4 py-3 text-[12px] text-ink-600">
                      {requesterName.get(row.requested_by) ?? copy.unknownMember}
                    </td>
                    <td className="px-4 py-3 text-[12px] text-ink-600">
                      {requestCategoryLabel(row.category)}
                    </td>
                    <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                      {requestDay(row.needed_by)}
                    </td>
                    <td className="tnum px-4 py-3 text-[12px] whitespace-nowrap text-ink-600">
                      {row.estimated_cost !== null
                        ? requestMoney(row.estimated_cost, row.currency)
                        : '—'}
                    </td>
                    <td className="tnum px-4 py-3 text-[12px] text-ink-600">{supporters}</td>
                    <td className="px-4 py-3">
                      <StatusStamp variant={requestStatusVariant(row.status)}>
                        {requestStatusLabel(row.status)}
                      </StatusStamp>
                    </td>
                    <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                      {requestDay(row.created_at)}
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/requests/${row.id}`}
                        className={buttonVariants({ variant: 'outline', size: 'sm' })}
                      >
                        {copy.open}
                      </Link>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
