import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, FileText } from 'lucide-react'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusStamp, type StampVariant } from '@/components/ui/stamp'
import { TimelineRail } from '@/components/leave/timeline-rail'
import {
  CORRESPONDENCE,
  formatRange,
  LEAVE_BALANCE,
  MY_REQUESTS,
  STATUS_LABELS,
  TIMELINE,
} from '@/lib/leave-sample'
import { LEAVE_TYPE_CONFIG, type LeaveStatus } from '@/server/services/leave-policy'
import { pluralise } from '@/lib/utils'

export const metadata: Metadata = {
  title: 'Leave request',
}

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

export default async function LeaveDetailPage({
  params,
}: {
  params: Promise<{ ref: string }>
}) {
  const { ref } = await params
  const request = MY_REQUESTS.find(
    (row) => row.reference.split('/').pop() === ref || row.id === ref,
  )

  if (!request) notFound()

  const config = LEAVE_TYPE_CONFIG[request.leaveType]

  return (
    <div className="space-y-7">
      <div>
        <Link
          href="/leave"
          className="inline-flex items-center gap-1.5 rounded-xs text-[12px] font-medium text-ink-500 transition-colors duration-150 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
          All requests
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] tracking-wide text-ink-400">
              {request.reference}
            </p>
            <h1 className="mt-1.5 font-display text-3xl leading-tight text-ink">
              {config.label}
            </h1>
            <p className="tnum mt-1 text-[13px] text-ink-500">
              {formatRange(request.startsOn, request.endsOn)} ·{' '}
              {pluralise(request.days, 'day')}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <StatusStamp variant={stampVariant(request.status)}>
              {STATUS_LABELS[request.status]}
            </StatusStamp>
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Reason</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-[13px] leading-relaxed text-ink-600">
                {request.reason}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">Approval trail</CardTitle>
              <StatusStamp variant="neutral">2 stages</StatusStamp>
            </CardHeader>
            <CardContent>
              <TimelineRail steps={TIMELINE} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">Correspondence</CardTitle>
              <span className="font-mono text-[10px] text-ink-400">
                {CORRESPONDENCE.length} messages
              </span>
            </CardHeader>
            <CardContent className="px-0 py-0">
              {CORRESPONDENCE.map((item, index) => (
                <div
                  key={item.id}
                  className={
                    index > 0
                      ? 'border-t border-line px-5 py-3'
                      : 'px-5 py-3'
                  }
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="font-mono text-[10px] tracking-wide text-ink-400">
                      {item.receipt}
                    </p>
                    <p className="shrink-0 text-[11px] text-ink-400">{item.at}</p>
                  </div>
                  <p className="mt-1 truncate text-[12px] text-ink-700">
                    {item.subject}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-ink-400">
                    {item.direction === 'in' ? `From ${item.from}` : 'Sent by the portal'}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6 lg:col-span-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-[12px]">
              <DetailRow label="Applicant" value="Rohan Iyer" />
              <DetailRow label="Roll number" value="D24118" />
              <DetailRow label="Advisor" value="Prof. Meera Krishnan" />
              <DetailRow label="Submitted" value="9 Dec 2026, 11:12" />
              <DetailRow label="Current stage" value="Chairperson" />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Balance impact</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-[12px]">
              <DetailRow label="Available before" value={`${LEAVE_BALANCE.entitled - LEAVE_BALANCE.used - LEAVE_BALANCE.pending} d`} />
              <DetailRow label="This request" value={`${request.days} d`} />
              <DetailRow
                label="Available after"
                value={`${LEAVE_BALANCE.entitled - LEAVE_BALANCE.used - LEAVE_BALANCE.pending - request.days} d`}
                strong
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Documents</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center gap-3 rounded-xs border border-line px-3 py-2.5">
                <FileText
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="size-4 text-ink-300"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] text-ink">Medical certificate.pdf</p>
                  <p className="text-[10px] text-ink-400">Signed URL, 60 seconds</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}

function DetailRow({
  label,
  value,
  strong = false,
}: {
  label: string
  value: string
  strong?: boolean
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-ink-400">{label}</span>
      <span className={strong ? 'text-ink tnum' : 'text-ink-600 tnum'}>{value}</span>
    </div>
  )
}
