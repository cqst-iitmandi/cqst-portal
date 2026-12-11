import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { BugDecisionPanel } from '@/components/bugs/bug-decision-panel'
import { BugReopenButton } from '@/components/bugs/bug-reopen-button'
import {
  bugCategoryLabel,
  bugCopy,
  bugSeverityLabel,
  bugStatusLabel,
  bugStatusVariant,
} from '@/components/bugs/copy'
import { StatusStamp } from '@/components/ui/stamp'
import { hasAnyRole } from '@/lib/rbac'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'
import { listBugStaff } from '@/server/queries/bug-reports'

export const metadata: Metadata = { title: 'Bug report' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function timestamp(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export default async function BugReportDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const session = await requirePageAccess('/bugs')
  const { id } = await params
  if (!UUID.test(id)) notFound()

  const isStaff = hasAnyRole(session.roles, ['office', 'chair', 'super_admin'])
  const supabase = await createClient()

  const { data: report } = await supabase
    .from('bug_reports')
    .select(
      'id, ref, title, description, category, severity, page_url, browser_info, status, created_by, assigned_to, resolution_note, resolved_at, created_at',
    )
    .eq('id', id)
    .maybeSingle()

  if (!report) notFound()

  // RLS already hides other people's reports; this keeps a staff member from
  // opening a report in a role that has no way to act on it.
  if (report.created_by !== session.id && !isStaff) notFound()

  const profileIds = [report.created_by, report.assigned_to].filter(
    (value): value is string => Boolean(value),
  )

  const { data: profiles } = profileIds.length
    ? await supabase.from('profiles').select('id, full_name').in('id', profileIds)
    : { data: [] as Array<{ id: string; full_name: string }> }

  const nameById = new Map((profiles ?? []).map((profile) => [profile.id, profile.full_name]))
  const reporterName = nameById.get(report.created_by) ?? 'Member'
  const assigneeName = report.assigned_to ? (nameById.get(report.assigned_to) ?? '—') : '—'
  const staff = isStaff ? await listBugStaff() : []

  return (
    <div className="space-y-6">
      <Link
        href={isStaff ? '/admin/bugs' : '/bugs'}
        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-ink-500 hover:text-ink"
      >
        <ArrowLeft className="size-3.5" />
        {isStaff ? bugCopy.detail.backToQueue : bugCopy.detail.back}
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
        <div className="min-w-0">
          <p className="font-mono text-[11px] text-ink-400">
            {report.ref ?? report.id.slice(0, 8)} · {bugCategoryLabel(report.category)} ·{' '}
            {bugSeverityLabel(report.severity)} severity
          </p>
          <h1 className="mt-1 font-display text-2xl leading-tight text-ink">{report.title}</h1>
          <p className="mt-1 text-[12px] text-ink-400">
            {timestamp(report.created_at)} · {reporterName}
          </p>
        </div>
        <StatusStamp variant={bugStatusVariant(report.status)}>
          {bugStatusLabel(report.status)}
        </StatusStamp>
      </div>

      <div className="rounded-sm border border-line bg-surface p-5">
        <h2 className="text-stamp text-ink-400">{bugCopy.detail.description}</h2>
        <p className="mt-2 whitespace-pre-wrap text-[14px] leading-relaxed text-ink">
          {report.description}
        </p>
        {report.resolution_note ? (
          <div className="mt-4 border-t border-line pt-3">
            <p className="text-stamp text-ink-400">{bugCopy.detail.resolution}</p>
            <p className="mt-1 whitespace-pre-wrap text-[13px] text-ink-600">
              {report.resolution_note}
            </p>
          </div>
        ) : null}
      </div>

      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: bugCopy.detail.page, value: report.page_url ?? '—' },
          { label: bugCopy.detail.browser, value: report.browser_info ?? '—' },
          { label: bugCopy.detail.assignee, value: assigneeName },
          {
            label: bugCopy.detail.resolved,
            value: report.resolved_at ? timestamp(report.resolved_at) : '—',
          },
        ].map((item) => (
          <div key={item.label} className="rounded-sm border border-line bg-surface px-4 py-3">
            <dt className="text-stamp text-ink-400">{item.label}</dt>
            <dd className="mt-1 break-words text-[12px] leading-relaxed text-ink-600">
              {item.value}
            </dd>
          </div>
        ))}
      </dl>

      {isStaff ? (
        <BugDecisionPanel
          reportId={report.id}
          currentStatus={report.status}
          currentAssignee={report.assigned_to}
          staff={staff}
          idPrefix={`report-${report.id.slice(0, 8)}`}
        />
      ) : null}

      {!isStaff &&
      report.created_by === session.id &&
      (report.status === 'resolved' || report.status === 'closed') ? (
        <BugReopenButton reportId={report.id} />
      ) : null}
    </div>
  )
}
