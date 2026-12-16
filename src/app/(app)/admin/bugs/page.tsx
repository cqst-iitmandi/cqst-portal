import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeft, Bug } from 'lucide-react'

import { BugDecisionPanel } from '@/components/bugs/bug-decision-panel'
import {
  BUG_STATUS_VALUES,
  bugCategoryLabel,
  bugCopy,
  bugSeverityLabel,
  bugStatusLabel,
  bugStatusVariant,
  type BugStatus,
} from '@/components/bugs/copy'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { listBugStaff } from '@/server/queries/bug-reports'

export const metadata: Metadata = { title: 'Bug reports · Administration' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function isStatus(value: string | undefined): value is BugStatus {
  return value !== undefined && BUG_STATUS_VALUES.includes(value as BugStatus)
}

function receivedOn(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

export default async function AdminBugsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; report?: string | string[] }>
}) {
  await requirePageAccess('/admin/bugs')
  const params = await searchParams

  const statusParam = first(params.status)
  const status: BugStatus | 'all' = isStatus(statusParam) ? statusParam : 'all'
  const reportParam = first(params.report)
  const selectedId = reportParam && UUID.test(reportParam) ? reportParam : null

  const supabase = await createClient()
  const [{ data: reports }, staff] = await Promise.all([
    supabase
      .from('bug_reports')
      .select(
        'id, ref, title, description, category, severity, page_url, browser_info, status, created_by, assigned_to, resolution_note, resolved_at, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(500),
    listBugStaff(),
  ])

  const all = reports ?? []
  const counts = new Map<string, number>()
  for (const report of all) counts.set(report.status, (counts.get(report.status) ?? 0) + 1)

  const visible = status === 'all' ? all : all.filter((report) => report.status === status)
  const selected = selectedId ? (all.find((report) => report.id === selectedId) ?? null) : null

  const profileIds = [
    ...new Set(
      [...visible, ...(selected ? [selected] : [])]
        .flatMap((report) => [report.created_by, report.assigned_to])
        .filter((value): value is string => Boolean(value)),
    ),
  ]

  const { data: profiles } = profileIds.length
    ? await supabase.from('profiles').select('id, full_name').in('id', profileIds)
    : { data: [] as Array<{ id: string; full_name: string }> }

  const nameById = new Map((profiles ?? []).map((profile) => [profile.id, profile.full_name]))

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-stamp text-gold-700">{bugCopy.admin.eyebrow}</p>
          <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
            {bugCopy.admin.title}
          </h1>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
            {bugCopy.admin.description}
          </p>
        </div>
        <Link
          href="/admin"
          className={buttonVariants({ variant: 'ghost', size: 'sm', className: 'self-start' })}
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          {bugCopy.admin.backToAdmin}
        </Link>
      </header>

      <dl className="grid grid-cols-3 gap-3 lg:grid-cols-6">
        {(['all', ...BUG_STATUS_VALUES] as const).map((value) => {
          const count = value === 'all' ? all.length : (counts.get(value) ?? 0)
          return (
            <div
              key={value}
              className="rounded-sm border border-line bg-surface px-4 py-3"
            >
              <dt className="text-stamp text-ink-400">
                {value === 'all' ? 'All' : bugStatusLabel(value)}
              </dt>
              <dd className="tnum mt-1 font-mono text-[22px] leading-none text-ink">{count}</dd>
            </div>
          )
        })}
      </dl>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-stamp text-ink-400">{bugCopy.admin.filter}</span>
        {(['all', ...BUG_STATUS_VALUES] as const).map((value) => {
          const active = value === status
          const href = value === 'all' ? '/admin/bugs' : `/admin/bugs?status=${value}`
          return (
            <Link
              key={value}
              href={href}
              aria-current={active ? 'page' : undefined}
              className={buttonVariants({
                variant: active ? 'primary' : 'ghost',
                size: 'sm',
              })}
            >
              {value === 'all' ? 'All' : bugStatusLabel(value)}
            </Link>
          )
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-3">
          {visible.length === 0 ? (
            <EmptyState
              icon={<Bug aria-hidden="true" className="size-4" />}
              title={bugCopy.admin.emptyTitle}
              description={bugCopy.admin.emptyDescription}
            />
          ) : (
            <div className="overflow-x-auto rounded-sm border border-line bg-surface">
              <table className="w-full min-w-[46rem] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-paper">
                    {[
                      bugCopy.admin.columns.ref,
                      bugCopy.admin.columns.report,
                      bugCopy.admin.columns.reporter,
                      bugCopy.admin.columns.severity,
                      bugCopy.admin.columns.status,
                      bugCopy.admin.columns.created,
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
                  {visible.map((report) => {
                    const href = `/admin/bugs?report=${report.id}${
                      status === 'all' ? '' : `&status=${status}`
                    }`
                    return (
                      <tr
                        key={report.id}
                        className={`border-b border-line align-top last:border-0 hover:bg-paper/70 ${
                          selected?.id === report.id ? 'bg-paper' : ''
                        }`}
                      >
                        <td className="px-4 py-3 font-mono text-[11px] whitespace-nowrap text-ink-500">
                          {report.ref ?? report.id.slice(0, 8)}
                        </td>
                        <td className="px-4 py-3">
                          <Link
                            href={`/bugs/${report.id}`}
                            className="block max-w-[20rem] truncate rounded-xs text-[13px] font-medium text-ink hover:underline hover:underline-offset-4"
                          >
                            {report.title}
                          </Link>
                          <p className="mt-0.5 text-[11px] text-ink-400">
                            {bugCategoryLabel(report.category)}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-600">
                          {nameById.get(report.created_by) ?? '—'}
                        </td>
                        <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-600">
                          {bugSeverityLabel(report.severity)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusStamp variant={bugStatusVariant(report.status)}>
                            {bugStatusLabel(report.status)}
                          </StatusStamp>
                        </td>
                        <td className="px-4 py-3 text-[12px] whitespace-nowrap text-ink-500">
                          <p>{receivedOn(report.created_at)}</p>
                          <Link
                            href={href}
                            className="mt-1 inline-block rounded-xs text-[11px] font-medium text-gold-700 hover:underline hover:underline-offset-4"
                          >
                            {bugCopy.admin.triage}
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

        <aside className="space-y-3">
          {selected ? (
            <>
              <div className="rounded-sm border border-line bg-surface p-4">
                <p className="font-mono text-[11px] text-ink-400">
                  {selected.ref ?? selected.id.slice(0, 8)}
                </p>
                <Link
                  href={`/bugs/${selected.id}`}
                  className="mt-1 block text-[14px] font-medium text-ink hover:underline hover:underline-offset-4"
                >
                  {selected.title}
                </Link>
                <p className="mt-1 text-[12px] text-ink-500">
                  {nameById.get(selected.created_by) ?? 'Member'} ·{' '}
                  {bugSeverityLabel(selected.severity)} severity ·{' '}
                  {receivedOn(selected.created_at)}
                </p>
                <p className="mt-1 text-[11px] text-ink-400">
                  {bugCategoryLabel(selected.category)}
                </p>
                <div className="mt-3 border-t border-line pt-3">
                  <p className="text-stamp text-ink-400">What happened</p>
                  <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed text-ink-600">
                    {selected.description}
                  </p>
                </div>
                <dl className="mt-3 space-y-1.5 border-t border-line pt-3 text-[11px]">
                  <div className="flex gap-2">
                    <dt className="w-16 shrink-0 text-ink-400">Page</dt>
                    <dd className="min-w-0 break-all text-ink-600">
                      {selected.page_url ?? '—'}
                    </dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="w-16 shrink-0 text-ink-400">Browser</dt>
                    <dd className="min-w-0 break-all text-ink-600">
                      {selected.browser_info ?? '—'}
                    </dd>
                  </div>
                  {selected.resolution_note ? (
                    <div className="flex gap-2">
                      <dt className="w-16 shrink-0 text-ink-400">Resolution</dt>
                      <dd className="min-w-0 whitespace-pre-wrap text-ink-600">
                        {selected.resolution_note}
                      </dd>
                    </div>
                  ) : null}
                </dl>
              </div>
              <BugDecisionPanel
                reportId={selected.id}
                currentStatus={selected.status}
                currentAssignee={selected.assigned_to}
                staff={staff}
                idPrefix={`queue-${selected.id.slice(0, 8)}`}
              />
            </>
          ) : (
            <div className="rounded-sm border border-line bg-surface p-4 text-[12px] leading-relaxed text-ink-500">
              {bugCopy.admin.selectPrompt}
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
