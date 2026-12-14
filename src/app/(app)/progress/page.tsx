import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, CalendarDays, FileText, GraduationCap } from 'lucide-react'

import {
  PROGRESS_SCHOLAR_ROLES,
  committeeKindLabel,
  day,
  progressStatusLabel,
  progressStatusStamp,
  reportPeriod,
} from '@/components/committees/format'
import { progressCopy } from '@/components/progress/copy'
import { ProgressDecisionForm } from '@/components/progress/decision-form'
import {
  adviseeIds,
  listProgressScholars,
  loadScholarProgress,
} from '@/components/progress/data'
import { ProgressSubmitForm } from '@/components/progress/submit-form'
import { ProgressResubmitForm } from '@/components/progress/resubmit-form'
import {
  annualReportLabel,
  annualReportWindowRange,
  isAnnualReportForWindow,
  type AnnualReportWindowState,
} from '@/components/progress/window'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { StatusStamp } from '@/components/ui/stamp'
import { hasAnyRole } from '@/lib/rbac'
import { pluralise } from '@/lib/utils'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Annual DC/APC report' }

const CENTRE_ROLES = ['super_admin', 'chair', 'office'] as const
const FACULTY_ROLES = ['prof', 'chair'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The annual DC/APC report.
 *
 * This is the office's yearly record, not a monthly tracker. A scholar sees
 * their own report and files once inside the office-set window. A guide reaches
 * the same page with `?scholar=<id>` and decides on submitted reports; the
 * office, chair and administrator may open any scholar. The report list is read
 * with the user client, so `progress_reports_read` remains the authority.
 */
export default async function ProgressPage({
  searchParams,
}: {
  searchParams: Promise<{ scholar?: string }>
}) {
  const session = await requirePageAccess('/progress')
  const { scholar: requested } = await searchParams

  const isCentre = hasAnyRole(session.roles, CENTRE_ROLES)
  const isFaculty = hasAnyRole(session.roles, FACULTY_ROLES)
  const isScholar = hasAnyRole(session.roles, PROGRESS_SCHOLAR_ROLES)
  const canSubmit = isScholar && session.status === 'active'

  const requestedId = (requested ?? '').trim()
  let targetId: string | null = null

  if (requestedId.length > 0) {
    if (!UUID.test(requestedId)) notFound()
    if (requestedId === session.id) {
      targetId = session.id
    } else if (isCentre) {
      targetId = requestedId
    } else if (isFaculty) {
      const own = await adviseeIds(session.id)
      if (!own.has(requestedId)) notFound()
      targetId = requestedId
    } else {
      notFound()
    }
  } else if (canSubmit) {
    targetId = session.id
  }

  // A guide or staff member landing here without a scholar gets a picker
  // instead of an empty page; the scholar sees their own record directly.
  if (!targetId) {
    return <PickerView isCentre={isCentre} isFaculty={isFaculty} advisorId={session.id} />
  }

  const progress = await loadScholarProgress(targetId)
  if (!progress) notFound()

  const isSelf = targetId === session.id
  const canDecide = isCentre || (!isSelf && isFaculty)
  const canSubmitHere = isSelf && canSubmit

  const window = progress.window
  const filed = window
    ? (progress.reports.find((report) => isAnnualReportForWindow(report, window)) ??
      null)
    : null
  const formOpen =
    canSubmitHere && window !== null && progress.windowState === 'open' && !filed

  return (
    <div className="space-y-7">
      <header className="border-b border-line pb-6">
        {isSelf ? null : (
          <Link
            href="/progress"
            className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
          >
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            {progressCopy.backToOwn}
          </Link>
        )}

        <h1 className="mt-3 font-display text-3xl leading-tight text-ink">
          {isSelf ? progressCopy.title : progress.scholar.name}
        </h1>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-500">
          {progress.program}
          <span className="mx-2 text-ink-300">·</span>
          {progress.scholar.email}
        </p>
        <p className="mt-1 text-[12px] text-ink-500">
          Academic guide:{' '}
          <span className="text-ink">{progress.guideName ?? 'not recorded'}</span>
          {progress.taGuideName ? (
            <>
              <span className="mx-2 text-ink-300">·</span>
              TA guide: <span className="text-ink">{progress.taGuideName}</span>
            </>
          ) : null}
        </p>
        {isSelf ? (
          <p className="mt-2 max-w-2xl text-[12px] leading-relaxed text-ink-400">
            {progressCopy.description}
          </p>
        ) : null}
      </header>

      <WindowCard
        state={progress.windowState}
        range={window ? annualReportWindowRange(window) : null}
        kind={progress.kind ? committeeKindLabel(progress.kind) : null}
        year={window?.year ?? null}
        graceUntil={window?.graceUntil ?? null}
        filed={filed ? filed.periodLabel : null}
      />

      {formOpen ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText
                aria-hidden="true"
                strokeWidth={1.75}
                className="size-4 text-ink-300"
              />
              {progressCopy.submitTitle}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ProgressSubmitForm
              reportLabel={
                progress.kind && progress.window
                  ? annualReportLabel(progress.kind, progress.window.year)
                  : progressCopy.title
              }
            />
          </CardContent>
        </Card>
      ) : null}

      {canSubmitHere && progress.window && filed ? (
        <p className="border-l-2 border-line bg-paper px-4 py-3 text-[12px] leading-relaxed text-ink-600">
          <span className="font-medium text-ink">{progressCopy.alreadyFiled}.</span>{' '}
          {progressCopy.alreadyFiledHint}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{progressCopy.reportsTitle}</CardTitle>
          <p className="text-[12px] text-ink-400">
            {pluralise(progress.reports.length, 'annual report')}
            {isSelf ? null : ' · approved reports are visible to the committee'}
          </p>
        </CardHeader>

        {progress.reports.length === 0 ? (
          <CardContent>
            <EmptyState
              icon={<FileText aria-hidden="true" strokeWidth={1.5} className="size-4" />}
              title={progressCopy.noReports}
              description={
                canSubmitHere
                  ? 'File the report when the office opens the window.'
                  : 'The scholar has not filed a report yet.'
              }
            />
          </CardContent>
        ) : (
          <ul className="divide-y divide-line">
            {progress.reports.map((report) => (
              <li key={report.id} className="space-y-3 px-5 py-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[14px] font-medium text-ink">
                      {report.periodLabel}
                    </p>
                    <p className="mt-0.5 text-[11px] text-ink-400">
                      {reportPeriod(
                        report.periodStart,
                        report.periodEnd,
                        report.periodLabel,
                      )}
                      {report.attempt > 1
                        ? ` · ${progressCopy.attempt} ${report.attempt}`
                        : null}
                      {report.decidedByName
                        ? ` · ${progressCopy.decidedBy} ${report.decidedByName}`
                        : null}
                      {report.decidedAt
                        ? ` · ${report.decidedAt.slice(0, 10)}`
                        : report.approvedAt
                          ? ` · approved ${report.approvedAt.slice(0, 10)}`
                          : report.returnedAt
                            ? ` · returned ${report.returnedAt.slice(0, 10)}`
                            : null}
                    </p>
                  </div>
                  <StatusStamp variant={progressStatusStamp(report.status)}>
                    {progressStatusLabel(report.status)}
                  </StatusStamp>
                </div>

                <p className="max-w-3xl text-[13px] leading-relaxed whitespace-pre-line text-ink-600">
                  {report.summary}
                </p>

                <div className="flex flex-wrap items-center gap-4">
                  {report.fileUrl ? (
                    <a
                      href={report.fileUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-xs text-[12px] font-medium text-gold-700 hover:underline hover:underline-offset-4"
                    >
                      {progressCopy.download}
                    </a>
                  ) : (
                    <span className="text-[11px] text-ink-400">
                      {progressCopy.noFile}
                    </span>
                  )}
                </div>

                {report.guideNote ? (
                  <div className="rounded-xs border border-line bg-paper px-3 py-2.5">
                    <p className="text-stamp text-ink-400">{progressCopy.guideNote}</p>
                    <p className="mt-1 text-[12px] leading-relaxed whitespace-pre-line text-ink-600">
                      {report.guideNote}
                    </p>
                  </div>
                ) : null}

                {canSubmitHere && report.status === 'returned' ? (
                  <div className="space-y-2">
                    <p className="text-[11px] leading-relaxed text-ink-400">
                      {progressCopy.returnedHint}
                    </p>
                    <ProgressResubmitForm
                      reportId={report.id}
                      summary={report.summary}
                      periodLabel={report.periodLabel}
                    />
                  </div>
                ) : null}

                {canDecide && report.status === 'submitted' ? (
                  <ProgressDecisionForm
                    reportId={report.id}
                    periodLabel={report.periodLabel}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

const WINDOW_STAMP: Record<
  AnnualReportWindowState,
  { variant: 'approved' | 'pending' | 'rejected' | 'neutral'; label: string }
> = {
  open: { variant: 'approved', label: progressCopy.windowOpen },
  upcoming: { variant: 'pending', label: progressCopy.windowUpcoming },
  closed: { variant: 'neutral', label: progressCopy.windowClosed },
  frozen: { variant: 'rejected', label: progressCopy.windowFrozen },
  'not-set': { variant: 'neutral', label: progressCopy.windowNotSet },
}

const WINDOW_HINT: Record<AnnualReportWindowState, string> = {
  open: progressCopy.windowOpenHint,
  upcoming: progressCopy.windowUpcomingHint,
  closed: progressCopy.windowClosedHint,
  frozen: progressCopy.windowFrozenHint,
  'not-set': progressCopy.windowNotSetHint,
}

function WindowCard({
  state,
  range,
  kind,
  year,
  graceUntil,
  filed,
}: {
  state: AnnualReportWindowState
  range: string | null
  kind: string | null
  year: number | null
  graceUntil: string | null
  filed: string | null
}) {
  const stamp = WINDOW_STAMP[state]

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <CalendarDays
              aria-hidden="true"
              strokeWidth={1.75}
              className="size-4 text-ink-300"
            />
            {progressCopy.windowTitle}
            <StatusStamp variant={stamp.variant}>{stamp.label}</StatusStamp>
          </CardTitle>
          <p className="mt-1 text-[12px] text-ink-400">
            {kind ? `${kind}${year ? ` · ${year}` : ''}` : progressCopy.windowTitle}
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="max-w-2xl text-[13px] leading-relaxed text-ink-600">
          {WINDOW_HINT[state]}
        </p>
        {range ? (
          <p className="text-[12px] text-ink-500">
            {progressCopy.windowRange}: <span className="text-ink">{range}</span>
            {graceUntil ? (
              <>
                <span className="mx-2 text-ink-300">·</span>
                {progressCopy.windowGrace}:{' '}
                <span className="text-ink">{day(graceUntil)}</span>
              </>
            ) : null}
          </p>
        ) : null}
        {filed ? (
          <p className="text-[12px] text-ink-500">
            {progressCopy.filedOn}: <span className="text-ink">{filed}</span>
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

async function PickerView({
  isCentre,
  isFaculty,
  advisorId,
}: {
  isCentre: boolean
  isFaculty: boolean
  advisorId: string
}) {
  const scholars = await listProgressScholars()
  const own = isCentre
    ? null
    : isFaculty
      ? await adviseeIds(advisorId)
      : new Set<string>()
  const visible =
    own === null ? scholars : scholars.filter((scholar) => own.has(scholar.id))

  return (
    <div className="space-y-7">
      <header className="border-b border-line pb-6">
        <h1 className="font-display text-3xl leading-tight text-ink">
          {progressCopy.title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-500">
          {progressCopy.pickerDescription}
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <GraduationCap
              aria-hidden="true"
              strokeWidth={1.75}
              className="size-4 text-ink-300"
            />
            {progressCopy.pickerTitle}
          </CardTitle>
        </CardHeader>

        {visible.length === 0 ? (
          <CardContent>
            <p className="text-[13px] leading-relaxed text-ink-500">
              {progressCopy.pickerEmpty}
            </p>
          </CardContent>
        ) : (
          <ul className="divide-y divide-line">
            {visible.map((scholar) => (
              <li key={scholar.id}>
                <Link
                  href={`/progress?scholar=${scholar.id}`}
                  className="flex items-center justify-between gap-4 px-5 py-3 transition-colors duration-150 hover:bg-paper"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] text-ink">
                      {scholar.name}
                    </span>
                    <span className="block text-[11px] text-ink-400">
                      {scholar.program}
                    </span>
                  </span>
                  <span className="text-[12px] font-medium text-gold-700">Open</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}
