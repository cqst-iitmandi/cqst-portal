import type { Metadata } from 'next'
import Link from 'next/link'
import { ClipboardList } from 'lucide-react'

import { CreateRequestForm } from '@/components/requests/create-request-form'
import {
  matchesRequestFilter,
  REQUEST_COPY,
  REQUEST_FILTERS,
  requestCategoryLabel,
  requestStatusLabel,
  requestStatusVariant,
  isRequestFilter,
  type RequestFilter,
} from '@/components/requests/copy'
import { requestDay, requestMoney } from '@/components/requests/format'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Office requests' }

/** Only the list columns; the detail page reads the description and decision. */
const LIST_COLUMNS =
  'id, ref, title, category, status, requested_by, needed_by, estimated_cost, currency, created_at' as const

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** Open requests first, then newest; a decided request never buries a live one. */
const STATUS_ORDER: Record<string, number> = {
  open: 0,
  under_review: 1,
  approved: 2,
  fulfilled: 3,
  rejected: 4,
  cancelled: 5,
}

export default async function OfficeRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>
}) {
  const session = await requirePageAccess('/requests')
  const params = await searchParams

  const statusParam = first(params.status)
  const filter: RequestFilter = isRequestFilter(statusParam) ? statusParam : 'open'

  const supabase = await createClient()
  const { data: rows } = await supabase
    .from('office_requests')
    .select(LIST_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(200)

  // Names are not readable through `profiles_select` for a scholar, so the
  // lookup runs as the service role after the page guard has asserted access.
  const admin = createAdminClient()

  const all = [...(rows ?? [])].sort((left, right) => {
    const rank = (STATUS_ORDER[left.status] ?? 9) - (STATUS_ORDER[right.status] ?? 9)
    return rank !== 0 ? rank : right.created_at.localeCompare(left.created_at)
  })

  const visible = all.filter((row) => matchesRequestFilter(row.status, filter))

  const requestIds = visible.map((row) => row.id)
  const requesterIds = [...new Set(visible.map((row) => row.requested_by))]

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

  const counts = new Map<RequestFilter, number>()
  for (const filterEntry of REQUEST_FILTERS) {
    counts.set(
      filterEntry.value,
      all.filter((row) => matchesRequestFilter(row.status, filterEntry.value)).length,
    )
  }

  const copy = REQUEST_COPY

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">{copy.eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">{copy.title}</h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {copy.intro}
        </p>
      </header>

      <p className="max-w-2xl border-l-2 border-gold bg-gold-50/50 px-4 py-3 text-[12px] leading-relaxed text-ink-600">
        {copy.supportNote}
      </p>

      {session.status === 'active' ? <CreateRequestForm /> : null}

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="font-display text-xl text-ink">{copy.list.heading}</h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-stamp text-ink-400">{copy.list.statusFilter}</span>
            {REQUEST_FILTERS.map((entry) => {
              const active = entry.value === filter
              return (
                <Link
                  key={entry.value}
                  href={entry.value === 'open' ? '/requests' : `/requests?status=${entry.value}`}
                  aria-current={active ? 'page' : undefined}
                  className={buttonVariants({
                    variant: active ? 'primary' : 'ghost',
                    size: 'sm',
                    className: 'gap-1.5',
                  })}
                >
                  {entry.label}
                  <Badge>{counts.get(entry.value) ?? 0}</Badge>
                </Link>
              )
            })}
          </div>
        </div>

        {visible.length === 0 ? (
          <EmptyState
            icon={<ClipboardList aria-hidden="true" strokeWidth={1.5} className="size-4" />}
            title={copy.list.emptyTitle}
            description={copy.list.emptyDescription}
          />
        ) : (
          <div className="divide-y divide-line rounded-sm border border-line bg-surface">
            {visible.map((row) => {
              const supporters = supportCount.get(row.id) ?? 0
              const meta = [
                row.needed_by ? `${copy.detail.neededBy}: ${requestDay(row.needed_by)}` : null,
                row.estimated_cost !== null
                  ? requestMoney(row.estimated_cost, row.currency)
                  : null,
                `${supporters} ${
                  supporters === 1 ? copy.list.supporterOne : copy.list.supporterMany
                }`,
              ].filter((part): part is string => part !== null)

              return (
                <Link
                  key={row.id}
                  href={`/requests/${row.id}`}
                  className="flex flex-wrap items-start justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-paper"
                >
                  <div className="min-w-0">
                    <p className="font-mono text-[11px] text-ink-400">
                      {row.ref ?? row.id.slice(0, 8)} · {requestCategoryLabel(row.category)}
                    </p>
                    <p className="mt-0.5 truncate text-[14px] font-medium text-ink">
                      {row.title}
                    </p>
                    <p className="mt-1 text-[12px] text-ink-500">
                      {requesterName.get(row.requested_by) ?? copy.detail.unknownMember}
                      <span aria-hidden="true" className="mx-1.5 text-ink-300">
                        ·
                      </span>
                      {meta.join(' · ')}
                    </p>
                  </div>
                  <StatusStamp variant={requestStatusVariant(row.status)}>
                    {requestStatusLabel(row.status)}
                  </StatusStamp>
                </Link>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
