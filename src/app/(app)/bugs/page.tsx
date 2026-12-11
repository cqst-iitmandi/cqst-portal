import type { Metadata } from 'next'
import Link from 'next/link'
import { headers } from 'next/headers'

import { BugReportForm } from '@/components/bugs/bug-report-form'
import {
  bugCategoryLabel,
  bugCopy,
  bugSeverityLabel,
  bugStatusLabel,
  bugStatusVariant,
} from '@/components/bugs/copy'
import { StatusStamp } from '@/components/ui/stamp'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Report a bug' }

function reportedOn(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

/**
 * The page the member came from, for the "where did it happen" field.
 *
 * A same-origin Referer is the useful answer; the bug form itself is never a
 * useful answer, and an external or missing referrer falls back to the form.
 */
function pageFromReferer(referer: string, host: string | null): string {
  if (referer.length === 0) return '/bugs'
  try {
    const url = new URL(referer)
    if (host && url.host !== host) return '/bugs'
    const path = `${url.pathname}${url.search}`
    return path.startsWith('/bugs') ? '/bugs' : path
  } catch {
    return '/bugs'
  }
}

export default async function BugsPage() {
  const session = await requirePageAccess('/bugs')
  const headerList = await headers()
  const supabase = await createClient()

  // Explicitly scoped to the signed-in member: staff have the queue at
  // /admin/bugs, and RLS also returns every report to them.
  const { data: reports } = await supabase
    .from('bug_reports')
    .select('id, ref, title, category, severity, status, created_at')
    .eq('created_by', session.id)
    .order('created_at', { ascending: false })
    .limit(100)

  const rows = reports ?? []

  return (
    <div className="space-y-8">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">{bugCopy.list.eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">
          {bugCopy.list.title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {bugCopy.list.description}
        </p>
      </header>

      {session.status === 'active' ? (
        <BugReportForm
          defaultPageUrl={pageFromReferer(
            headerList.get('referer') ?? '',
            headerList.get('host'),
          )}
          defaultBrowserInfo={(headerList.get('user-agent') ?? '').slice(0, 500)}
        />
      ) : null}

      <section className="space-y-3">
        <h2 className="font-display text-xl text-ink">
          {bugCopy.list.yourReports} ({rows.length})
        </h2>

        {rows.length === 0 ? (
          <div className="rounded-sm border border-line bg-surface p-6">
            <p className="text-[14px] font-medium text-ink">{bugCopy.list.emptyTitle}</p>
            <p className="mt-1 text-[12px] text-ink-500">{bugCopy.list.emptyDescription}</p>
          </div>
        ) : (
          <div className="divide-y divide-line rounded-sm border border-line bg-surface">
            {rows.map((report) => (
              <Link
                key={report.id}
                href={`/bugs/${report.id}`}
                className="flex flex-wrap items-start justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-paper"
              >
                <div className="min-w-0">
                  <p className="font-mono text-[11px] text-ink-400">
                    {report.ref ?? report.id.slice(0, 8)} · {bugCategoryLabel(report.category)}
                  </p>
                  <p className="mt-0.5 truncate text-[14px] font-medium text-ink">
                    {report.title}
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-400">
                    {bugSeverityLabel(report.severity)} severity · {reportedOn(report.created_at)}
                  </p>
                </div>
                <StatusStamp variant={bugStatusVariant(report.status)}>
                  {bugStatusLabel(report.status)}
                </StatusStamp>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
